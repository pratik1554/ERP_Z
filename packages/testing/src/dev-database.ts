import { spawn } from 'node:child_process';
import { startTestDatabase } from './test-database.js';

const database = await startTestDatabase();
const environment = {
  ...process.env,
  NODE_ENV: 'development',
  AUTH_MODE: 'development',
  DEV_AUTH_SECRET: 'development-only-secret-change-me-0123456789abcdef',
  AUTH_ISSUER: 'http://localhost:3000',
  AUTH_AUDIENCE: 'erp-api',
  AUDIT_CHECKPOINT_SECRET: 'development-checkpoint-secret-0123456789abcdef',
  DATABASE_URL: database.appUrl,
  WORKER_DATABASE_URL: database.workerUrl,
  MIGRATION_DATABASE_URL: database.migrationUrl,
};
const command = process.platform === 'win32' ? 'cmd.exe' : 'pnpm';
const args = process.platform === 'win32' ? ['/d', '/s', '/c', 'pnpm dev'] : ['dev'];
let child: ReturnType<typeof spawn>;
try {
  child = spawn(command, args, {
    env: environment,
    stdio: 'inherit',
  });
} catch (error) {
  await database.stop();
  throw error;
}
let stopping = false;

async function stop(exitCode: number): Promise<void> {
  if (stopping) return;
  stopping = true;
  if (child.exitCode === null) {
    child.kill('SIGTERM');
  }
  await database.stop();
  process.exitCode = exitCode;
}

process.once('SIGINT', () => { void stop(0); });
process.once('SIGTERM', () => { void stop(0); });
child.once('error', (error) => {
  console.error('Failed to start the development processes', error);
  void stop(1);
});
child.once('exit', (code) => { void stop(code ?? 0); });

console.log('Embedded PostgreSQL 18.7 is running for development');
