/** The miniature DSH used by CLI tests has a fake pnpm and no Apple toolchain. */
import { registerHooks } from 'node:module';

const provider = new URL('../../scripts/desktop-cua-helper.mjs', import.meta.url).href;
if (process.argv[1]?.endsWith('scripts/package-desktop.mjs')) {
  registerHooks({
    load(url, context, next) {
      if (url !== provider) return next(url, context);
      return { format: 'module', shortCircuit: true, source: `
        import { existsSync } from 'node:fs';
        export async function stageMacCuaHelper({ checkout, target }) {
          if (target !== 'mac-arm64') throw Error('wrong provider target');
          if (process.env.PACKAGE_CALLS && !existsSync(process.env.PACKAGE_CALLS)) throw Error('staged before install');
          return {
            verify(resources) {
              if (!resources.startsWith(checkout)) throw Error('live checkout');
              if (process.env.PACKAGE_CALLS && !existsSync(resources + '/app-update.yml')) throw Error('missing build');
              console.log('fixture provider verified');
            },
            dispose() { console.log('fixture provider disposed'); }
          };
        }` };
    },
  });
}
