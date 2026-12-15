import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from '@playwright/test';

export async function verifyDesktopTemplateId({ launch, evidence, version }) {
  const slug = 'Studio-Editor-' + randomUUID().slice(0, 8);
  const name = '夜间版模板验收';
  const launches = [];
  let storedId;
  for (const phase of ['created', 'reopened']) {
    const app = await launch();
    try {
      assert.equal(await app.evaluate(({ app }) => app.getVersion()), version);
      launches.push(app.process().pid);
      const page = await app.firstWindow({ timeout: 120000 });
      const directory = page.getByRole('button', { name: '智能体', exact: true });
      await directory.click({ timeout: 120000 });
      const mine = page.getByRole('navigation', { name: '智能体页面' }).getByRole('button', { name: /^(智能体管理|我的智能体)$/ });
      await mine.click();
      if (phase === 'created') {
        await page.getByRole('button', { name: '新建', exact: true }).click();
        await page.getByRole('menuitem', { name: '从专家模板创建' }).click();
        const experts = page.getByLabel('专家模板', { exact: true });
        const first = experts.getByRole('button', { name: /^查看.+详情$/ }).first();
        const label = await first.getAttribute('aria-label');
        await page.getByLabel(/^(搜索专家模板|搜索所有资源)$/).fill(label.slice(2, -2));
        await experts.getByRole('button', { name: label, exact: true }).first().click();
        await page.getByRole('dialog').getByRole('button', { name: '自定义创建' }).click();
        await page.getByLabel('Agent ID', { exact: true }).fill(slug);
        await page.getByLabel('名称', { exact: true }).fill(name);
        const next = page.getByRole('button', { name: '下一步', exact: true });
        await next.click();
        await next.click();
        await expect(page.locator('.af-summary-row').filter({ hasText: 'Agent ID' })).toContainText(slug);
        await page.getByRole('button', { name: '创建 Agent', exact: true }).click();
        const receipt = page.getByRole('status').filter({ hasText: '已创建「' + name + '」' });
        await expect(receipt).toBeVisible({ timeout: 30000 });
        await receipt.getByRole('button', { name: '查看已创建的智能体', exact: true }).click();
        await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
        await expect(page.locator('.ak-workbench-id code')).toHaveText(slug);
        await page.getByRole('button', { name: '返回智能体列表', exact: true }).click();
      }
      await page.getByRole('button', { name: '仅本地', exact: true }).click();
      await page.getByRole('searchbox', { name: '搜索 Agent', exact: true }).fill(slug);
      const row = page.locator('[data-studio-agent-row]').filter({ hasText: slug });
      await expect(row).toHaveCount(1, { timeout: 15000 });
      await expect(row.locator('.ak-agent-byline')).toHaveText(slug);
      const id = await row.getAttribute('data-studio-agent-row');
      assert.match(id, /^ar-local-[a-f0-9]{16}$/);
      if (phase === 'created') storedId = id;
      else assert.equal(id, storedId);
      await row.getByRole('button', { name, exact: true }).click();
      await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
      await expect(page.locator('.ak-workbench-id code')).toHaveText(slug);
      await page.screenshot({ path: join(evidence, 'template-id-' + phase + '.png') });
    } catch (error) {
      const page = app.windows()[0];
      if (page) await page.screenshot({ path: join(evidence, 'template-id-failure.png') }).catch(() => {});
      throw error;
    } finally {
      await app.close();
    }
  }
  assert.notEqual(launches[0], launches[1]);
  await writeFile(join(evidence, 'template-id.json'), JSON.stringify({ version, slug, storedId, launches, searchedAndOpenedAfterRestart: true }, null, 2));
}
