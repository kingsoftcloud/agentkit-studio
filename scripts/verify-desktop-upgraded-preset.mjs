import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, normalize } from 'node:path';
import asar from '@electron/asar';
import { expect } from '@playwright/test';

/** Reopen the disposable installation profile with same-version packages left by an earlier install. */
export async function verifyDesktopUpgradedPreset({ archive, profile, launch }) {
  const modules = join(profile, 'node_modules', '@deepseek-ai');
  const staged = await mkdtemp(join(dirname(profile), 'retained-packages-'));
  const names = ['dsh-scope', 'dsh-agent-preset-registry'];
  const entries = asar.listPackage(archive).map(path => path.replaceAll('\\', '/').replace(/^\//, ''));
  await mkdir(modules, { recursive: true });
  for (const name of names) {
    const prefix = 'dsh/node_modules/@deepseek-ai/' + name + '/';
    const target = join(staged, name);
    for (const path of entries.filter(path => path.startsWith(prefix))) {
      const entry = asar.statFile(archive, normalize(path));
      if (entry.files) continue;
      assert.ok(!entry.link, 'Expected a physical package in the installed archive');
      const file = join(target, path.slice(prefix.length));
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, asar.extractFile(archive, normalize(path)));
    }
    await access(join(target, 'lib', 'index.js'));
    // Move any pnpm link aside in this test profile before placing a physical copy.
    try {
      await rename(join(modules, name), join(staged, name + '.original'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await rename(target, join(modules, name));
  }

  const app = await launch();
  let page;
  try {
    page = await app.firstWindow({ timeout: 120000 });
    page.on('pageerror', error => console.warn('[preset] renderer error', error.name));
    page.on('console', message => {
      if (/new session failed:/.test(message.text())) console.warn('[preset] workspace creation failed');
      if (/initial Session restoration failed:/.test(message.text())) console.warn('[preset] restore failed');
    });
    const start = Date.now();
    const calls = new Map();
    const activity = [];
    page.on('request', request => {
      const op = new URL(request.url()).pathname.split('/api/')[1];
      if (!op || !/^session[./](create|list|refreshProjections|getProjections)$|^workspaces?[./]list$/i.test(op)) return;
      const input = request.postDataJSON()?.payload?.args?.[0];
      const record = { start: Date.now() - start, op, reuse: Boolean(input?.sessionId), preset: Boolean(input?.agentPreset) };
      calls.set(request, record);
      activity.push(record);
    });
    page.on('requestfailed', request => {
      const record = calls.get(request);
      if (record) record.failed = Date.now() - start;
    });
    page.on('response', async response => {
      const record = calls.get(response.request());
      if (!record) return;
      record.end = Date.now() - start;
      record.status = response.status();
      const body = await response.json().catch(() => null);
      record.success = body?.result?.ok;
    });
    page.on('close', () => console.log('[preset] workspace requests', JSON.stringify(activity.slice(-18))));
    await page.getByRole('button', { name: /^(智能体|Agents)$/ }).click({ timeout: 120000 });
    await expect(page.getByRole('navigation', { name: '智能体页面' })).toBeVisible({ timeout: 30000 });
    // Record only control roles and visibility from the disposable installation.
    await page.evaluate(() => {
      const events = [];
      window.presetEvents = events;
      const time = () => Math.round(performance.now());
      // Observe navigation cancellation in the disposable renderer. Never log URLs or local paths.
      const frames = () => new Error().stack.split('\n').slice(2, 9)
        .map(line => /^\s*at ([a-zA-Z0-9_$.-]+) \(/.exec(line)?.[1] || '?');
      const any = AbortSignal.any.bind(AbortSignal);
      AbortSignal.any = signals => {
        const signal = any(signals);
        const site = frames();
        if (!site.some(fn => /Session|Workspace|restor|Navigat/.test(fn))) return signal;
        const id = events.length;
        if (events.length < 40) events.push([time(), 'signal', id, site]);
        signal.addEventListener('abort', () => {
          if (events.length < 40) events.push([time(), 'abort', id, frames()]);
        }, { once: true });
        return signal;
      };
      const action = button => /New session in Default workspace|在“默认工作区”中新建会话/.test(button?.ariaLabel);
      for (const type of ['pointerdown', 'pointerup', 'click']) {
        document.addEventListener(type, event => {
          const button = event.target.closest('button');
          events.push([time(), type, action(button) ? 'create' : button ? 'other button' : event.target.tagName,
            event.clientX, event.clientY, event.isTrusted]);
        }, true);
      }
      let previous;
      const inspect = () => {
        const visible = selector => [...document.querySelectorAll(selector)].some(n => n.offsetWidth > 0 && n.offsetHeight > 0);
        const state = { focused: document.hasFocus(), sessions: document.querySelectorAll('[data-conversation-session]').length,
          rows: document.querySelectorAll('[data-row-key^="session:"]').length,
          selected: document.querySelectorAll('[data-row-key^="session:"][aria-selected="true"]').length,
          restored: localStorage.getItem('agentkit-studio:active-panel') === 'studio-agents',
          chat: visible('[data-conversation-session]'), input: visible('[data-composer-input]'),
          agents: visible('nav[aria-label="智能体页面"]'), dialog: visible('[role=dialog]'),
          create: [...document.querySelectorAll('button')].some(n => action(n) && n.offsetWidth > 0) };
        if (JSON.stringify(state) !== previous && events.length < 40) events.push([time(), state]);
        previous = JSON.stringify(state);
      };
      let frame;
      new MutationObserver(() => {
        if (!frame) frame = requestAnimationFrame(() => { frame = undefined; inspect(); });
      }).observe(document.body, { childList: true, attributes: true, subtree: true });
      inspect();
    });
    const conversation = page.locator('[data-conversation-session]:visible');
    await expect(conversation).toHaveCount(0);
    const workspace = page.getByRole('treeitem').filter({ hasText: /Default workspace|默认工作区/ }).first();
    const create = workspace.getByRole('button', { name: /New session in Default workspace|在“默认工作区”中新建会话/ });
    // The first sidebar projection can replace the hovered row. Reacquire
    // its action as in DSH's workspace tests, but dispatch creation only once.
    await expect.poll(async () => {
      await workspace.hover({ timeout: 5000 });
      return create.isVisible();
    }, { timeout: 10000 }).toBe(true);
    console.log('[preset] dispatch at', Date.now() - start);
    await create.click();
    await expect(conversation).toHaveAttribute('data-conversation-session', /\S+/, { timeout: 30000 });
    await expect(conversation.locator('[data-composer-input]')).toBeEditable();
    for (const name of names) {
      const relative = 'dsh/node_modules/@deepseek-ai/' + name + '/lib/index.js';
      assert.deepEqual(await readFile(join(modules, name, 'lib', 'index.js')), asar.extractFile(archive, normalize(relative)));
    }
  } catch (error) {
    await page?.screenshot({ path: '.artifacts/windows-proof/retained-session-failure.png', timeout: 5000 }).catch(() => {});
    throw error;
  } finally {
    const events = await page?.evaluate(() => window.presetEvents).catch(() => undefined);
    console.log('[preset] input and visibility', JSON.stringify(events));
    await app.close();
  }
}
