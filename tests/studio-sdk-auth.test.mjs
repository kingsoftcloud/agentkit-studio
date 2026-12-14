import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { sdkHostAuthentication, sdkHostCookie } from './fixtures/studio-sdk-auth.mjs';

test('SDK proofs load the token provider from the selected DSH Web dependency graph', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-sdk-auth-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const mode of ['source', 'installation']) {
    const web = mode === 'source' ? 'packages/bundle/web-app' : 'node_modules/@deepseek-ai/dsh-web-app';
    const provider = join(root, mode, web, 'node_modules/@deepseek-ai/dsh-host-authentication-token');
    await mkdir(provider, { recursive: true });
    await writeFile(join(provider, 'index.js'), '');
    const installed = join(root, mode, 'studio');
    const rows = await sdkHostAuthentication({ [mode]: join(root, mode), installed });
    assert.equal(rows[1].trim(), 'name: ' + JSON.stringify(pathToFileURL(join(provider, 'index.js')).href));
    const staged = await import(pathToFileURL(join(installed, 'tests/fixtures/studio-sdk-auth.mjs')));
    assert.equal(typeof staged.sdkHostCookie, 'function');
  }
});

test('SDK proofs fail closed on a missing, foreign or ambiguous token entry', async () => {
  const origin = 'http://127.0.0.1:8088';
  for (const url of [undefined, 'https://example.org/connect?token=test', origin + '/?token=test', origin + '/connect?token=a&token=b']) {
    const ctx = {
      webServer: { getOrigin: () => origin },
      emit(owner, event, target, entries) {
        assert.equal(owner, this.webServer);
        assert.equal(event, 'webserver/entry-url');
        assert.equal(target, origin + '/connect');
        if (url) entries.push({ label: 'dsh web', url });
      },
    };
    await assert.rejects(sdkHostCookie(ctx, origin), /requires the Web token provider|Invalid SDK login entry/);
  }
});
