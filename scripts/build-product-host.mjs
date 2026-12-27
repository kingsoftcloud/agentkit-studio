/** Invoke official DSH build scripts with explicit public product configuration. */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { resolveProductInputs } from './product-config.mjs';
import { packageManagerEnvironment, packageManagerInvocation } from './package-desktop.mjs';

const { values } = parseArgs({ options: { source: { type: 'string' }, script: { type: 'string' } } });
if (!values.source || !['build:official', 'build:web', 'build:desktop'].includes(values.script)) throw new Error('usage: build-product-host.mjs --source <DSH> --script <build:official|build:web|build:desktop>');
const product = resolveProductInputs();
const environment = packageManagerEnvironment({ ...process.env, ...product.environment });
const manager = packageManagerInvocation(process.platform, environment);
function build(script, env) {
  const result = spawnSync(manager.command, [...manager.args, 'run', script], { cwd: resolve(values.source), env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

// Keep the official client profile for local setup. A checkout without a Developer ID
// can use DSH's development helper without changing signed Desktop packaging.
if (process.platform === 'darwin' && values.script === 'build:official'
    && environment.DSH_SKIP_CUA_HELPER_BUILD === undefined
    && environment.DSH_CUA_SIGNING_IDENTITY === undefined && environment.DSH_CUA_SIGNING_KEYCHAIN === undefined) {
  build(values.script, { ...environment, DSH_SKIP_CUA_HELPER_BUILD: '1' });
  build('build:native-cua', { ...environment, DSH_BUILD_CLIENT_PROFILE: 'local' });
} else {
  build(values.script, environment);
}
