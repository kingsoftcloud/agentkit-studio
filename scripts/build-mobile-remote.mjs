import { appendFile, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, transform } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = resolve(root, 'src/mobile');
const output = resolve(root, 'dist/mobile-remote');
await mkdir(output, { recursive: true });
await build({ absWorkingDir: root, entryPoints: { app: 'src/mobile/app.mjs', 'pair-mobile': 'src/mobile/pair-cloud.mjs' }, outdir: output,
  bundle: true, format: 'esm', platform: 'browser', target: 'es2022', define: { 'process.env.NODE_ENV': '"production"' },
  charset: 'utf8', minify: true, legalComments: 'linked' });
// The lexer ships with the portal. Its package license is separate from its source comments.
await appendFile(resolve(output, 'app.js.LEGAL.txt'), '\nmarked\n' + await readFile(resolve(root, 'node_modules/marked/LICENSE'), 'utf8'));
const sheets = await Promise.all(['app.css', 'conversation.css'].map(file => readFile(resolve(source, file), 'utf8')));
const styles = await transform(sheets.join('\n'), { loader: 'css', minify: true });
await Promise.all([
  copyFile(resolve(source, 'index.html'), resolve(output, 'index.html')),
  copyFile(resolve(source, 'pair-mobile.html'), resolve(output, 'pair-mobile.html')),
  copyFile(resolve(source, 'manifest.webmanifest'), resolve(output, 'manifest.webmanifest')),
  copyFile(resolve(source, 'app-icon-192.png'), resolve(output, 'app-icon-192.png')),
  copyFile(resolve(source, 'app-icon-512.png'), resolve(output, 'app-icon-512.png')),
  copyFile(resolve(root, 'assets/agentkit-studio-macos.png'), resolve(output, 'app-icon.png')),
  writeFile(resolve(output, 'app.css'), styles.code),
]);
