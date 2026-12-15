/** Mount DSH Web's token provider in the otherwise headless SDK proof profile. */
import assert from 'node:assert/strict';
import { copyFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function sdkHostAuthentication({ source, installation, installed, directory = join(installed, 'tests/fixtures'), fixture }) {
  const webApp = installation ? resolve(installation, 'node_modules/@deepseek-ai/dsh-web-app') : resolve(source, 'packages/bundle/web-app');
  const provider = createRequire(join(webApp, 'package.json')).resolve('@deepseek-ai/dsh-host-authentication-token');
  await mkdir(directory, { recursive: true });
  await copyFile(new URL(import.meta.url), join(directory, 'studio-sdk-auth.mjs'));
  if (fixture) await copyFile(new URL(fixture, import.meta.url), join(directory, fixture));
  return ['    - id: studio-proof-authentication-token', '      name: ' + JSON.stringify(pathToFileURL(provider).href)];
}

/** Exchange the token only with the owned listener, without publishing the URL. */
export async function sdkHostCookie(ctx, origin) {
  const endpoint = new URL('/connect', ctx.webServer.getOrigin());
  assert.ok(endpoint.origin === origin && endpoint.hostname === '127.0.0.1', 'Expected the SDK proof loopback listener');
  const entries = [];
  ctx.emit(ctx.webServer, 'webserver/entry-url', endpoint.href, entries);
  const login = entries.find(entry => entry.label === 'dsh web');
  assert.ok(login && URL.canParse(login.url), 'The SDK proof requires the Web token provider');
  const url = new URL(login.url);
  assert.ok(url.origin === endpoint.origin && url.pathname === endpoint.pathname && !url.username && !url.password
    && url.searchParams.getAll('token').length === 1 && url.searchParams.get('token'), 'Invalid SDK login entry');
  const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 302, 'SDK Host /connect authentication failed');
  const cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  assert.ok(cookie, 'SDK Host did not issue a credential');
  return cookie;
}
