import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { probeKsxcPayload } from '../../providers/ksxc-probe.mjs';
import trusted from './ksxc-terminal-integrity.json' with { type: 'json' };
import shipped from './ksxc-company.json' with { type: 'json' };

const targets = { 'darwin-arm64': 'aarch64-apple-darwin', 'darwin-x64': 'x86_64-apple-darwin',
  'win32-x64': 'x86_64-pc-windows-msvc' };

// Never search PATH, execute a shell wrapper, or inherit a different desktop profile's HOME.
export function terminalHome(env) {
  const home = env.AGENTKIT_USER_HOME || (process.platform === 'win32' ? env.USERPROFILE : env.HOME);
  if (!home || !isAbsolute(home)) return;
  if (env.AGENTKIT_HOME && resolve(env.AGENTKIT_HOME) !== resolve(home, '.agentkit')) return;
  return join(home, '.ksxc');
}

async function checkedFile(path, secret = false) {
  const stat = await lstat(path);
  if (!stat.isFile() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & (secret ? 0o077 : 0o022))))) {
    throw Error('Unsafe KSXC file');
  }
  return stat;
}

async function readJson(path, secret) {
  if ((await checkedFile(path, secret)).size > 65536) throw Error('Oversized KSXC file');
  return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
}

async function hash(path) {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk);
  return h.digest('hex');
}

// The installer switches "current" atomically (a junction on Windows). Pin the
// resolved release before probing it, so one turn cannot cross that boundary.
export function createTerminalRelease({ home, target, store, integrity = trusted, probe = probeKsxcPayload }) {
  if (!home || !Object.hasOwn(targets, target)) return;
  const root = join(home, 'packages', 'standalone');
  const entry = target === 'win32-x64' ? 'bin/codex.exe' : 'bin/codex';
  const components = Object.keys(Object.values(trusted[target])[0]);
  let cached;
  const receipt = version => join(store, 'verified', target + '-' + version + '.json');
  async function discover() {
    try {
      const directory = await realpath(join(root, 'current'));
      if (dirname(directory) !== join(await realpath(root), 'releases')) return;
      const metadata = await readJson(join(directory, 'codex-package.json'));
      const { version } = metadata;
      if (metadata.layoutVersion !== 1 || metadata.variant !== 'codex' || metadata.target !== targets[target]
        || metadata.entrypoint !== entry || typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) return;
      const files = integrity[target]?.[version] ?? (store && await readJson(receipt(version), true));
      if (!files || Object.keys(files).length !== components.length ||
        components.some(name => !/^[a-f0-9]{64}$/.test(files[name]))) return;
      const stamps = await Promise.all(components.map(async name => {
        const path = join(directory, name);
        if (await realpath(path) !== path) throw Error('Linked KSXC component');
        const { ino, size, mtimeMs, ctimeMs } = await checkedFile(path);
        return [files[name], ino, size, mtimeMs, ctimeMs];
      }));
      const key = JSON.stringify([directory, version, stamps]);
      if (cached?.key !== key) {
        const result = (async () => {
          for (const name of components) {
            if (await hash(join(directory, name)) !== files[name]) return;
          }
          const report = await probe({ executable: join(directory, entry), expectedSha256: files[entry] });
          if (report.version.detected !== version || !report.initialize.accepted) return;
          return { directory, version, sha256: files[entry] };
        })();
        cached = { key, result };
      }
      return await cached.result;
    } catch { cached = undefined; return; }
  }

  // The embedded fingerprints only avoid network I/O for known installations.
  // Learn future releases from Studio's checksum-verified archive, never from
  // the untrusted terminal directory. If both match, keep just the receipt.
  discover.learn = async (version, payload) => {
    if (!store || !/^\d+\.\d+\.\d+$/.test(version) || integrity[target]?.[version]) return false;
    try {
      const files = {};
      for (const name of components) files[name] = await hash(join(payload, name));
      const path = receipt(version);
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      const tmp = path + '.' + randomUUID();
      try {
        await writeFile(tmp, JSON.stringify(files), { mode: 0o600, flag: 'wx' });
        await rename(tmp, path);
      } finally { await rm(tmp, { force: true }); }
      return (await discover())?.version === version;
    } catch { return false; }
  };
  return discover;
}

// Read the CLI's grant in place. Only the trusted Studio origin may receive it.
// Account identity comes from the gateway, never from a stale user-info file.
export function createTerminalAccount({ home, companyConfig, gateway, fetchImpl = fetch, now = Date.now }) {
  if (!home || companyConfig.code !== shipped.code || new URL(companyConfig.baseUrl).origin !== new URL(shipped.baseUrl).origin
    || gateway.origin !== new URL(shipped.baseUrl).origin) return;
  const endpoint = new URL('/cli/userInfo', shipped.baseUrl);
  endpoint.search = new URLSearchParams({ client: 'ksxc-cli', company_id: shipped.code });
  let cached;
  async function credential() {
    try {
      const config = await readJson(join(home, 'config.json'));
      if (config.code !== shipped.code || typeof config.baseUrl !== 'string'
        || config.baseUrl.replace(/\/+$/, '') !== shipped.baseUrl) return;
      const { authToken } = await readJson(join(home, 'auth.json'), true);
      if (typeof authToken === 'string' && /^[\x21-\x7e]{1,8192}$/.test(authToken)) return authToken;
    } catch { /* Missing, logged out or not owned by this user. */ }
  }
  async function verify(token) {
    const response = await fetchImpl(endpoint, { redirect: 'error', signal: AbortSignal.timeout(3000),
      headers: { authorization: 'Bearer ' + token, 'x-ksc-company-code': shipped.code, 'ksyun-code-type': 'ksxc-cli' } });
    if (!response.ok) return;
    const { code, data } = await response.json();
    const id = data?.ex_user_id;
    if (code !== 200 || !['string', 'number'].includes(typeof id) || !String(id).trim()
      || (data.companyCode != null && data.companyCode !== shipped.code)) return;
    return { source: 'terminal', accountId: 'terminal:' + id, companyCode: shipped.code,
      displayName: String(data.user_name || id).slice(0, 100) };
  }
  return {
    available: async () => Boolean(await credential()),
    async read() {
      const token = await credential();
      if (!token) { cached = undefined; return null; }
      const key = createHash('sha256').update(token).digest('hex');
      if (cached?.key !== key || cached.until <= now()) {
        const entry = { key, until: now() + 60000 };
        entry.result = verify(token).catch(() => null).then(data => {
          if (!data) entry.until = now() + 5000;
          return data;
        });
        cached = entry;
      }
      const account = await cached.result;
      return account && await credential() === token ? { ...account, token } : null;
    },
  };
}
