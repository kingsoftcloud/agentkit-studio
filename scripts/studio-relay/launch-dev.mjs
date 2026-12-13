import { spawn } from 'node:child_process';
import { appendFileSync, constants } from 'node:fs';
import { mkdir, mkdtemp, open, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { dshPin } from '../dsh-pin.mjs';
import { nodeVersionSupported, NODE_VERSION_GUIDANCE } from '../node-version.mjs';

const usage = 'node scripts/studio-relay/launch-dev.mjs --url https://relay.example/ --dsh-cli /path/to/dsh --studio-package /path/to/studio.tgz [--port 18096] [--studio-config /path/to/dev-only.yaml] [--native-dsh-config /path/to/dev-native.json] [--mobile-remote-config /path/to/dev-relay.json]';

async function main() {
  const { values } = parseArgs({ options: {
    url: { type: 'string' }, 'dsh-cli': { type: 'string' }, 'studio-package': { type: 'string' },
    'studio-config': { type: 'string' }, 'native-dsh-config': { type: 'string' },
    'mobile-remote-config': { type: 'string' },
    port: { type: 'string', default: '18096' }, help: { type: 'boolean' },
  } });
  if (values.help) { console.log(usage); return; }
  if (!values.url || !values['dsh-cli'] || !values['studio-package']) throw new Error(usage);
  if (!nodeVersionSupported(process.versions.node)) throw new Error(`请使用 ${NODE_VERSION_GUIDANCE}`);
  const publicUrl = new URL(values.url);
  if (publicUrl.protocol !== 'https:' || publicUrl.pathname !== '/' || publicUrl.search || publicUrl.hash || publicUrl.username || publicUrl.password) {
    throw new Error('--url 必须是专用 Relay 的 HTTPS 根地址');
  }
  const port = Number(values.port);
  if (!/^\d+$/.test(values.port) || !Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('--port 必须是 1024 到 65535 之间的端口');
  }
  const dshCli = await realpath(values['dsh-cli']);
  const cliManifest = JSON.parse(await readFile(join(dirname(dshCli), '..', 'package.json'), 'utf8'));
  if (cliManifest.name !== '@deepseek-ai/dsh' || cliManifest.version !== dshPin.version) {
    throw new Error(`请使用 Studio 固定的 DSH ${dshPin.version}`);
  }
  const archive = await realpath(values['studio-package']);
  if (!(await stat(archive)).isFile() || !archive.endsWith('.tgz')) throw new Error('--studio-package 必须是本地 Studio .tgz');

  const root = await mkdtemp(join(tmpdir(), 'studio-relay-dev-'));
  const dshHome = join(root, 'dsh');
  const agentkitHome = join(root, 'agentkit');
  const documents = join(root, 'documents');
  const workspace = join(documents, 'deepseek-harness', 'default-workspace');
  const logFile = join(root, 'host.log');
  const ownerFile = join(root, 'owner-url.private');
  await mkdir(agentkitHome, { mode: 0o700 });
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  await writeFile(logFile, '', { mode: 0o600, flag: 'wx' });
  if (values['studio-config']) {
    const config = await open(resolve(values['studio-config']), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = await config.stat();
      if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0 || info.size > 1024 * 1024) {
        throw new Error('--studio-config 必须是当前用户拥有的私有 DEV 配置文件（0600）');
      }
      await writeFile(join(agentkitHome, 'config.yaml'), await config.readFile(), { mode: 0o600, flag: 'wx' });
    } finally { await config.close(); }
  }

  const env = {
    PATH: [dirname(process.execPath), process.env.PATH].filter(Boolean).join(delimiter),
    ...(process.env.LANG ? { LANG: process.env.LANG } : {}),
    NO_COLOR: '1',
    DSH_HOME: dshHome,
    DSH_AGENTS_HOME: join(root, 'agents'),
    DSH_TELEMETRY_DISABLED: '1',
    AGENTKIT_HOME: agentkitHome,
    AGENTKIT_STUDIO_WORKSPACE: workspace,
    AGENTKIT_STUDIO_INHERIT_LEGACY_CONFIG: '0',
    ...(values['native-dsh-config'] ? { AGENTKIT_STUDIO_NATIVE_DSH_CONFIG_FILE: resolve(values['native-dsh-config']) } : {}),
    ...(values['mobile-remote-config'] ? { AGENTKIT_STUDIO_MOBILE_REMOTE_CONFIG_FILE: resolve(values['mobile-remote-config']) } : {}),
    AGENTKIT_STUDIO_DEFAULT_BUNDLES: '0',
    AGENTKIT_TELEMETRY_DISABLED: '1',
  };
  let child;
  let stopping = false;
  const stop = () => {
    stopping = true;
    child?.kill('SIGTERM');
  };
  const run = (args, onOutput = () => {}) => new Promise((resolve, reject) => {
    child = spawn(process.execPath, [dshCli, ...args], { cwd: workspace, env, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream, crlfDelay: Infinity }).on('line', line => {
        appendFileSync(logFile, line.replace(/([?&#](?:token|invite)=)[^\s&]+/gi, '$1[redacted]') + '\n');
        onOutput(line);
      });
    }
    child.once('error', reject);
    child.once('close', code => {
      child = null;
      if (code === 0 || stopping) resolve();
      else reject(new Error(`DSH 退出，诊断日志位于 ${logFile}`));
    });
  });

  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  console.log(`Studio DEV 隔离目录 ${root}`);
  try {
    await run(['plugin', '--profile', 'web', 'add', archive]);
    if (stopping) return;
    const overlay = join(dshHome, 'cordis.patch.yml');
    await writeFile(overlay, [
      '- id: workspace-controller', '  config:', `    documentsDirectory: ${JSON.stringify(documents)}`,
      '- id: session-persistence-jsonl', '  config:', `    root: ${JSON.stringify(join(root, 'sessions'))}`,
      '- id: session-log-deepseek', '  config:', '    enabled: false', '',
    ].join('\n'), { mode: 0o600 });

    let ready;
    await run(['--profile', 'web', '--host', '127.0.0.1', '--port', String(port), '--no-open',
      '--public-url', publicUrl.href, '--trusted-host', publicUrl.host], line => {
      const match = /^dsh web: (https:\/\/\S+)$/.exec(line);
      if (ready || !match) return;
      const advertised = new URL(match[1]);
      const token = advertised.searchParams.get('token');
      if (advertised.origin !== publicUrl.origin || advertised.pathname !== '/' || !token || !/^[A-Za-z0-9_-]+$/.test(token)) return;
      const localOwner = new URL(`http://127.0.0.1:${port}/`);
      localOwner.searchParams.set('token', token);
      ready = writeFile(ownerFile, `${localOwner.href}\n`, { mode: 0o600, flag: 'wx' }).then(() => {
        console.log(`Studio DEV 就绪，桌面登录入口位于 ${ownerFile}`);
      }).catch(error => { stop(); return error; });
    });
    const error = await ready;
    if (error) throw new Error(`无法保存桌面的私有登录入口（${error.code}）`);
    if (!ready && !stopping) throw new Error(`DSH 未提供桌面登录入口，诊断日志位于 ${logFile}`);
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

try {
  await main();
} catch (error) {
  console.error(error.code || (error.name === 'TypeError' ? '参数无效' : error.message));
  process.exitCode = 1;
}
