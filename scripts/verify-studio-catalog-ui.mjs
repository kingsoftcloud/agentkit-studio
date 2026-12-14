/** Exercise catalog pages on the same installed Web/Electron surface as the assistant. */
import assert from 'node:assert/strict';

export async function verifyStudioCatalogUi(page) {
  const checks = [];
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
  const agentNav = page.getByRole('navigation', { name: '智能体页面', exact: true });
  const types = page.getByRole('navigation', { name: '模板类型', exact: true });
  const experts = page.getByLabel('专家模板目录', { exact: true });
  const openSquare = async () => {
    await button('智能体').click();
    await button('智能体广场', agentNav).click();
    await types.waitFor();
  };
  const closeDialog = async name => {
    const dialog = page.getByRole('dialog', name ? { name, exact: true } : {});
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
  };

  await openSquare();
  await button('专家', types).click();
  // Catalog content ships separately. Search for an actual visible entry.
  const first = experts.getByRole('button', { name: /^查看.+/ }).first();
  const label = await first.getAttribute('aria-label');
  const search = page.getByLabel('搜索专家', { exact: true });
  await search.fill(label.slice(2));
  await button(label, experts).first().click();
  checks.push('expert-catalog-renders-and-searches');
  await closeDialog();
  await search.clear();
  checks.push('expert-detail-opens-and-closes');

  await button('专家团', types).click();
  await button('查看分工').first().click();
  await closeDialog('专家团模板详情');
  checks.push('team-template-detail-opens-and-closes');
  await button('我的专家团', agentNav).click();
  await button('新建专家团').click();
  await closeDialog('编辑专家团');
  checks.push('native-team-editor-opens-and-closes');

  for (const name of ['技能', '连接器']) {
    await button('智能体广场', agentNav).click();
    await button(`${name}模板 ↗`).click();
    await page.getByLabel(`搜索${name}模板`, { exact: true }).waitFor();
    checks.push(`${name}-catalog-renders`);
    await button('智能体').click();
  }
  await button('我的智能体', agentNav).click();
  await button('新建').click();
  await page.getByRole('menuitem', { name: '从专家模板创建', exact: true }).click();
  await experts.waitFor();
  checks.push('ordinary-agent-list-remains-accessible');
  assert.equal(checks.length, 7);
  return { passed: true, checks };
}
