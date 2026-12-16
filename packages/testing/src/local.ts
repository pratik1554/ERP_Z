import { execFileSync, fork, type ChildProcess } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { connect, createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import { createMigrationPool, runMigrations, seedDatabase, seedIds, withTransaction } from '@erp/db';

if (process.platform !== 'win32' || process.arch !== 'x64' || !process.env.LOCALAPPDATA) {
  throw new Error('Local desktop deployment requires Windows x64.');
}

const root = resolve(import.meta.dirname, '../../..');
const home = join(process.env.LOCALAPPDATA, 'ERP-Financial-Control');
const data = join(home, 'postgres');
const log = join(home, 'application.log');
const keyFile = join(home, 'installation.key');
const port = 5173;
const url = `http://127.0.0.1:${port}`;
const databasePort = 55432;
const command = process.argv[2];
if (!['start', 'status', 'stop', 'serve'].includes(command ?? '')) {
  throw new Error('Expected start, status or stop.');
}

if (!existsSync(keyFile)) {
  if (existsSync(data)) throw new Error(`Restore the missing installation key: ${keyFile}`);
  if (command !== 'start') {
    console.log('ERP stopped');
    process.exit(0);
  }
  mkdirSync(home, { recursive: true });
  writeFileSync(keyFile, randomBytes(32), { flag: 'wx', mode: 0o600 });
}
const key = readFileSync(keyFile);
if (key.length !== 32) throw new Error(`Invalid installation key: ${keyFile}`);
const derive = (label: string) => createHmac('sha256', key).update(label).digest('hex');
const pipe = `\\\\.\\pipe\\erp-${derive('instance').slice(0, 24)}`;
const stopCommand = `stop:${derive('shutdown')}`;
const ready = `ERP ready: ${url} (web, API, PostgreSQL, worker)`;

// Use the native pg_ctl shipped with the pinned embedded distribution. On Windows
// EmbeddedPostgres.stop() force-kills the server, which is unsuitable for durable data.
const { pg_ctl: pgCtl } = createRequire(import.meta.resolve('embedded-postgres'))(
  '@embedded-postgres/windows-x64',
) as { pg_ctl: string };
function controlDatabase(...args: string[]) {
  execFileSync(pgCtl, ['-D', data, '-w', ...args], { windowsHide: true, stdio: 'inherit' });
}

function databaseUrl(role: string, database = 'erp') {
  return `postgresql://${role}:${derive(role)}@127.0.0.1:${databasePort}/${database}`;
}

async function prepareDatabase() {
  const admin = createMigrationPool(databaseUrl('postgres', 'postgres'));
  try {
    const result = await admin.query("SELECT 1 FROM pg_database WHERE datname = 'erp'");
    if (!result.rowCount) await admin.query('CREATE DATABASE erp');
    // Pre-create both roles before the migration's development fallback runs.
    for (const role of ['erp_app', 'erp_worker']) {
      const roles = await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
      if (!roles.rowCount) await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${derive(role)}'`);
    }
  } finally {
    await admin.end();
  }
  await runMigrations(databaseUrl('postgres'));
  const pool = createMigrationPool(databaseUrl('postgres'));
  try {
    await seedDatabase(pool);
    for (const [tenant, admin, email] of [
      [seedIds.tenantA, seedIds.admin, 'dev-admin@example.test'],
      [seedIds.tenantB, seedIds.otherAdmin, 'other-admin@example.test'],
    ] as const) {
      const file = join(home, `activate-${email}.txt`);
      await withTransaction(pool, async (client) => {
        const code = randomBytes(24).toString('base64url');
        const changed = await client.query(
          `UPDATE platform.tenant_memberships SET setup_hash=$3,setup_until=now()+interval '24 hours'
           WHERE tenant_id=$1 AND user_id=$2 AND enabled AND role='tenant_admin' AND password_hash IS NULL
             AND (setup_hash IS NULL OR setup_until<=now() OR $4)`,
          [tenant, admin, createHash('sha256').update(code).digest('hex'), !existsSync(file)],
        );
        if (!changed.rowCount) return;
        await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
        await client.query(`SELECT audit.append_event(uuidv7(),$1,$2,'auth.bootstrap','user',$2,
          NULL,NULL,'Local administrator activation',uuidv7(),uuidv7())`, [tenant,admin]);
        writeFileSync(file, `ERP administrator: ${email}\r\nSingle-use code (24 hours): ${code}\r\n`, { mode: 0o600 });
      });
    }
  } finally {
    await pool.end();
  }
}

async function checkWeb() {
  const [web, api] = await Promise.all(['/', '/api/v1/ready'].map((path) =>
    fetch(url + path, { signal: AbortSignal.timeout(4000) })));
  return web?.ok && api?.ok && (await web.text()).includes('ERP Financial Control Plane')
    && (await api.json() as { status: string }).status === 'ready';
}

async function serve() {
  let databaseRunning = false;
  let started = false;
  let stopping = false;
  const children: ChildProcess[] = [];
  const healthy = new Set<ChildProcess>();
  const server = createServer((socket) => {
    socket.on('error', () => socket.destroy());
    socket.setTimeout(10000, () => socket.destroy());
    socket.once('data', async (request) => {
      if (request.toString() === stopCommand && !stopping && started) {
        socket.setTimeout(0);
        await shutdown();
        socket.end('ERP stopped');
      } else {
        const ok = started && !stopping && healthy.size === 2 && await checkWeb().catch(() => false);
        socket.end(ok ? ready : 'ERP starting, stopping or unhealthy');
      }
    });
  });

  async function shutdown() {
    if (stopping) return;
    stopping = true;
    server.close();
    await Promise.all(children.map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
      const exited = once(child, 'exit');
      if (child.connected) child.disconnect();
      const timer = setTimeout(() => child.kill(), 10000);
      await exited;
      clearTimeout(timer);
    }));
    if (databaseRunning) controlDatabase('stop', '-m', 'fast');
  }

  function launch(name: 'api' | 'worker', env: NodeJS.ProcessEnv) {
    const child = fork(join(root, 'apps', name, 'dist', 'main.js'), [], {
      cwd: home,
      env: { ...process.env, NODE_ENV: 'production', ERP_LOCAL_DESKTOP: '1', LOG_LEVEL: 'warn', ...env },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    children.push(child);
    child.on('message', (message) => {
      if (message === 'ready') healthy.add(child);
      else healthy.delete(child);
    });
    child.once('exit', (code) => {
      healthy.delete(child);
      if (started && !stopping) {
        console.error(`${name} exited unexpectedly (${code})`);
        process.exitCode = 1;
        void shutdown();
      }
    });
    return new Promise<void>((resolveReady, reject) => {
      const timer = setTimeout(() => reject(new Error(`${name} startup timed out`)), 30000);
      child.once('message', () => { clearTimeout(timer); resolveReady(); });
      child.once('error', reject);
      child.once('exit', () => { clearTimeout(timer); reject(new Error(`${name} stopped`)); });
    });
  }

  server.listen(pipe);
  await once(server, 'listening');
  try {
    if (!existsSync(join(data, 'PG_VERSION'))) {
      const postgres = new EmbeddedPostgres({
        databaseDir: data, user: 'postgres', password: derive('postgres'),
        authMethod: 'scram-sha-256', initdbFlags: ['--encoding=UTF8'], persistent: true,
      });
      await postgres.initialise();
    }
    controlDatabase('start', '-l', join(home, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${databasePort}`);
    databaseRunning = true;
    await prepareDatabase();
    await Promise.all([
      launch('api', {
        PORT: String(port), DATABASE_URL: databaseUrl('erp_app'),
        AUTH_MODE: 'desktop',
        AUTH_ISSUER: url, AUTH_AUDIENCE: 'erp-api', AUDIT_CHECKPOINT_SECRET: derive('audit'),
      }),
      launch('worker', { WORKER_DATABASE_URL: databaseUrl('erp_worker') }),
    ]);
    if (!await checkWeb() || healthy.size !== 2) throw new Error('ERP readiness check failed');
    started = true;
    process.once('SIGINT', () => { void shutdown(); });
    process.once('SIGTERM', () => { void shutdown(); });
    process.send?.(ready);
  } catch (error) {
    await shutdown();
    throw error;
  }
}

function requestState(): Promise<string | undefined> {
  return new Promise((resolveState, reject) => {
    const socket = connect(pipe, () => socket.write(command === 'stop' ? stopCommand : 'status'));
    socket.setTimeout(80000, () => socket.destroy(new Error('ERP control request timed out')));
    socket.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED') resolveState(undefined);
      else reject(error);
    });
    let response = '';
    socket.on('data', (chunk) => { response += chunk; });
    socket.once('end', () => resolveState(response));
  });
}

async function start() {
  for (const file of ['api/dist/main.js', 'worker/dist/main.js', 'web/dist/index.html']) {
    if (!existsSync(join(root, 'apps', file))) throw new Error('Run pnpm build first.');
  }
  const fd = openSync(log, 'a');
  const child = fork(fileURLToPath(import.meta.url), ['serve'], {
    detached: true, stdio: ['ignore', fd, fd, 'ipc'], cwd: home,
  });
  closeSync(fd);
  await new Promise<void>((resolveStart, reject) => {
    child.once('error', reject);
    child.once('exit', () => reject(new Error(`ERP startup failed. Check ${log}`)));
    child.once('message', () => {
      child.disconnect();
      child.unref();
      resolveStart();
    });
  });
  console.log(ready);
}

if (command === 'serve') {
  await serve();
} else {
  const state = await requestState();
  if (state === undefined && command === 'start') await start();
  else {
    console.log(state ?? 'ERP stopped');
    if (command === 'stop' ? state && state !== 'ERP stopped' : state !== ready) process.exitCode = 1;
  }
}
