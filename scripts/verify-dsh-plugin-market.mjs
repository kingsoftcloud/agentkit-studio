/** Exercise Studio's default bundles in an isolated DSH profile and verify a cold restart. */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { DEFAULT_ENABLED_BUNDLES } from '../src/host/default-bundles.mjs';

export function probeOptions(args, env) {
  const { values } = parseArgs({ args, options: {
    execute: { type: 'boolean' }, all: { type: 'boolean' }, plugin: { type: 'string' },
  } });
  if (!values.execute || (values.all && values.plugin !== undefined)) {
    throw new Error('使用 --execute [--plugin 包名 | --all]');
  }
  const home = env.AGENTKIT_DSH_HOME?.trim() || env.DSH_HOME?.trim();
  if (!home) throw new Error('必须设置隔离的 AGENTKIT_DSH_HOME 或 DSH_HOME');
  const name = values.plugin ?? env.AGENTKIT_PLUGIN ?? DEFAULT_ENABLED_BUNDLES[0];
  if (!values.all && !DEFAULT_ENABLED_BUNDLES.includes(name)) throw new Error('插件不在 Studio 默认清单中');
  return {
    home: resolve(home),
    profile: env.AGENTKIT_DSH_PROFILE?.trim() || 'web',
    selected: values.all ? [...DEFAULT_ENABLED_BUNDLES] : [name],
  };
}

export async function configureBundles(manager, selected) {
  const applications = {};
  for (const name of selected) {
    const bundle = (await manager.listBundles()).find(item => item.name === name);
    if (!bundle) throw new Error(name + ': missing from Host catalog');
    if (bundle.availability === 'missing' && !bundle.installTarget?.spec) {
      throw new Error(name + ': no Host install target');
    }
    if (bundle.enabled && bundle.availability !== 'missing') {
      applications[name] = 'already-enabled';
      continue;
    }
    const change = bundle.availability === 'missing'
      ? await manager.installBundle(bundle.installTarget.spec, { enabled: true, saveExact: true })
      : await manager.setBundleEnabled(name, true);
    if (change?.error || !['applied', 'restart-required'].includes(change?.application)) {
      throw new Error(name + ': ' + (change?.error?.code || change?.application || 'no result'));
    }
    applications[name] = change.application;
  }
  return applications;
}

// "installed" means declared in this profile. DSH also loads optional bundles from the installation.
export function checkLoadedBundles(bundles, selected) {
  return selected.map(name => {
    const bundle = bundles.find(item => item.name === name);
    const readable = bundle?.availability === 'installation'
      || (bundle?.availability === 'profile' && bundle.installed === true);
    const live = bundle?.rows?.filter(row => typeof row.entryId === 'string' && row.entryId.length > 0).length;
    if (!readable || bundle.enabled !== true || bundle.error || !live || live !== bundle.rows.length) {
      throw new Error(name + ': not loaded after restart');
    }
    return { name, version: bundle.version, availability: bundle.availability,
      installed: bundle.installed, enabled: bundle.enabled, loadedEntries: live };
  });
}

export async function probeHost({ dshRoot, profile, selected, boot }, mode) {
  const require = createRequire(join(dshRoot, 'apps/cli/package.json'));
  const { loadLayeredEnv } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-app-boot')));
  const { runProfile } = await import(pathToFileURL(boot));
  const { ctx } = await runProfile({
    profile, environment: loadLayeredEnv('dsh', dshRoot), patchFiles: [],
    args: ['--no-open', '--host', '127.0.0.1', '--port', '0'],
  });
  try {
    const manager = ctx.get('pluginManager');
    return mode === 'configure' ? await configureBundles(manager, selected)
      : checkLoadedBundles(await manager.listBundles(), selected);
  } finally {
    await ctx.fiber.dispose();
  }
}

function run({ home, profile, selected }) {
  const studioRoot = dirname(dirname(fileURLToPath(import.meta.url)));
  const dshRoot = resolve(process.env.AGENTKIT_DSH_ROOT || process.env.DSH_ROOT || join(studioRoot, '../../deepseek-harness'));
  const built = join(dshRoot, 'apps/cli/lib/profile-boot.js');
  const boot = existsSync(built) ? built : join(dshRoot, 'apps/cli/src/profile-boot.ts');
  // Keep the Host's local login URL out of CI logs. Only fd 3 carries probe results.
  function invoke(mode) {
    const args = boot === built ? [] : ['--import', 'tsx/esm'];
    const proc = spawnSync(process.execPath, [...args, '--input-type=module'], {
      cwd: dshRoot, env: { ...process.env, DSH_HOME: home }, timeout: 180_000,
      stdio: ['pipe', 'ignore', 'inherit', 'pipe'], encoding: 'utf8',
      input: `
        import { writeFileSync } from 'node:fs';
        import { probeHost } from ${JSON.stringify(import.meta.url)};
        const result = await probeHost(${JSON.stringify({ dshRoot, profile, selected, boot })}, ${JSON.stringify(mode)});
        writeFileSync(3, JSON.stringify(result));
      `,
    });
    if (proc.error) throw proc.error;
    if (proc.status !== 0 || !proc.output[3]) throw new Error('DSH bundle probe failed during ' + mode);
    return JSON.parse(proc.output[3]);
  }
  const applications = invoke('configure');
  const results = invoke('verify').map(item => ({ ...item, spec: item.name, application: applications[item.name] }));
  console.log(JSON.stringify({ dshRoot, profile, results }, null, 2));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    run(probeOptions(process.argv.slice(2), process.env));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
