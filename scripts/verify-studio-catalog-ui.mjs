/** Exercise catalog pages on the same installed Web/Electron surface as the assistant. */
import assert from 'node:assert/strict';

export async function verifyStudioCatalogUi(page) {
  const checks = [];
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
  const agentNav = page.getByRole('navigation', { name: '智能体页面', exact: true });
  const views = page.getByRole('navigation', { name: '资源库视图', exact: true });
  const types = page.getByRole('navigation', { name: '发现资源', exact: true });
  const search = page.getByLabel('搜索所有资源', { exact: true });
  const close = async dialog => {
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
  };

  await button('资源库').click();
  await button('我的资源', views).click();
  await page.getByRole('tablist', { name: '资源类型', exact: true }).waitFor();
  await button('发现', views).click();
  await types.waitFor();
  checks.push('one-library-with-management-and-discovery');

  for (const name of ['专家', '专家团', '技能', '连接器']) {
    await button(name, types).click();
    // The independent catalog may change. Use a visible name from that catalog.
    const list = page.getByLabel(name + '模板', { exact: true });
    const first = list.getByRole('button', { name: /^查看.+详情$/ }).first();
    const label = await first.getAttribute('aria-label');
    assert.ok(label?.length > 4);
    if (name === '专家') {
      await search.fill(label.slice(2, -2));
      await button('全部', types).waitFor();
    }
    await button(label, list).first().click();
    const dialog = page.getByRole('dialog', { name: label.slice(2), exact: true });
    await dialog.waitFor();
    if (name === '专家') await button('自定义创建', dialog).waitFor();
    if (name === '专家' || name === '专家团') {
      assert.doesNotMatch(await dialog.innerText(), /workb[ou]d{1,2}y/i);
    }
    await close(dialog);
    if (name === '专家') {
      await search.clear();
      await button('推荐', types).waitFor();
    }
    checks.push(name + '-detail-opens-and-closes');
  }

  await button('智能体').click();
  assert.equal(await button('我的智能体', agentNav).getAttribute('aria-current'), 'page');
  assert.equal(await agentNav.getByRole('button', { name: /^我的专家/ }).count(), 0);
  await button('智能体广场', agentNav).click();
  await page.getByLabel('搜索专家和专家团', { exact: true }).waitFor();
  await button('我的').click();
  await page.getByRole('menuitem', { name: '我的专家', exact: true }).click();
  await button('新建专家').click();
  await page.getByLabel('使用模型', { exact: true }).waitFor();
  await button('返回我的专家').click();
  await button('从模板添加').click();
  await page.getByLabel('搜索专家模板', { exact: true }).waitFor();
  await button('返回我的专家').click();
  await button('新建专家').waitFor();
  checks.push('personal-experts-create-and-browse-in-place');

  await button('我的专家').click();
  await page.getByRole('menuitem', { name: '我的专家团', exact: true }).click();
  await button('新建专家团').click();
  const editor = page.getByRole('dialog', { name: '新建专家团', exact: true });
  await editor.waitFor();
  await close(editor);
  checks.push('native-team-editor-opens-and-closes');

  await button('资源库').click();
  await button('智能体').click();
  await button('我的智能体', agentNav).waitFor();
  assert.equal(await button('我的智能体', agentNav).getAttribute('aria-current'), 'page');
  checks.push('agent-management-remains-default');
  await button('新建').click();
  await page.getByRole('menuitem', { name: '从专家模板创建', exact: true }).click();
  await page.getByLabel('专家模板', { exact: true }).waitFor();
  await page.getByLabel('搜索专家模板', { exact: true }).waitFor();
  await button('返回我的智能体').click();
  await button('新建').waitFor();
  checks.push('agent-editor-links-to-expert-library');
  return { passed: true, checks };
}
