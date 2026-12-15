import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, normalize } from 'node:path';
import asar from '@electron/asar';
import { expect } from '@playwright/test';

/** Reopen the disposable installation profile with same-version packages left by an earlier install. */
export async function verifyDesktopUpgradedPreset({ archive, profile, launch, evidence }) {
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
  try {
    const page = await app.firstWindow({ timeout: 120000 });
    await page.getByRole('button', { name: /^(智能体|Agents)$/ }).click({ timeout: 120000 });
    await expect(page.getByRole('navigation', { name: '智能体页面' })).toBeVisible({ timeout: 30000 });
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
    await create.click();
    await expect(conversation).toHaveAttribute('data-conversation-session', /\S+/, { timeout: 30000 });
    await expect(conversation.locator('[data-composer-input]')).toBeEditable();
    for (const name of names) {
      const relative = 'dsh/node_modules/@deepseek-ai/' + name + '/lib/index.js';
      assert.deepEqual(await readFile(join(modules, name, 'lib', 'index.js')), asar.extractFile(archive, normalize(relative)));
    }
    await page.screenshot({ path: join(evidence, 'retained-session.png') });
  } catch (error) {
    const page = app.windows()[0];
    await page?.screenshot({ path: join(evidence, 'retained-session-failure.png'), timeout: 5000 }).catch(() => {});
    throw error;
  } finally {
    await app.close();
  }
}
