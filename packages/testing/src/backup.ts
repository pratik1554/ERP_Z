import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { cp, lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative, resolve, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';

async function digest(home: string) {
  const hash = createHash('sha256');
  async function visit(path: string) {
    const full = join(home, path);
    const stat = await lstat(full);
    if (stat.isSymbolicLink()) throw Error('External links and tablespaces are unsupported');
    if (stat.isDirectory()) {
      hash.update(JSON.stringify(['directory', path]));
      for (const child of (await readdir(full)).sort()) await visit(join(path, child));
    } else {
      if (!stat.isFile()) throw Error('Unsupported file type');
      hash.update(JSON.stringify(['file', path, stat.size]));
      for await (const chunk of createReadStream(full)) hash.update(chunk);
    }
  }
  if (existsSync(join(home, 'postgres', 'postmaster.pid'))) throw Error('Stop ERP before copying');
  if (
    (await readFile(join(home, 'postgres', 'PG_VERSION'), 'utf8')).trim() !== '18' ||
    (await lstat(join(home, 'installation.key'))).size !== 32
  )
    throw Error('Invalid installation');
  await visit('installation.key');
  await visit('postgres');
  return hash.digest('hex');
}

export async function copyOffline(source: string, dest: string, restore = false) {
  const rel = relative(source, dest);
  if (!isAbsolute(rel) && !rel.startsWith('..')) throw Error('Use a separate destination');
  const before = await digest(source);
  if (restore && (await readFile(join(source, 'SHA256'), 'utf8')).trim() !== before)
    throw Error('Backup checksum mismatch');
  await mkdir(dest, { mode: 0o700 });
  for (const name of ['installation.key', 'postgres']) {
    await cp(join(source, name), join(dest, name), {
      recursive: true,
      errorOnExist: true,
      force: false,
      filter: async (file) => {
        if ((await lstat(file)).isSymbolicLink()) throw Error('External links unsupported');
        return true;
      },
    });
  }
  if ((await digest(source)) !== before || (await digest(dest)) !== before)
    throw Error('Installation changed during copy');
  if (!restore) await writeFile(join(dest, 'SHA256'), before, { flag: 'wx', mode: 0o600 });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , action, path, target] = process.argv;
  if (action === 'backup' && path && process.env.LOCALAPPDATA && process.platform === 'win32')
    await copyOffline(join(process.env.LOCALAPPDATA, 'ERP-Financial-Control'), resolve(path));
  else if (action === 'restore' && path && target) await copyOffline(resolve(path), resolve(target), true);
  else throw Error('Expected backup NEW_DIRECTORY or restore BACKUP NEW_DIRECTORY');
  console.log('Offline copy verified. Protect this directory as a database secret.');
}
