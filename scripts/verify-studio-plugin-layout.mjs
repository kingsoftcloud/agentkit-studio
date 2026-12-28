import assert from 'node:assert/strict';

/** Measure the native plugin workspace in the installed Studio profile. */
export async function verifyStudioPluginLayout(page, screenshotPrefix) {
  const viewport = page.viewportSize();
  const panel = page.locator('[data-plugin-panel]');
  const body = panel.locator('[data-plugin-body]');
  const bar = panel.locator('[data-plugin-bar]');
  const list = panel.locator('[data-plugin-scroll-list]');
  const back = panel.getByRole('button', { name: '返回插件列表', exact: true });
  const codex = list.getByRole('button', { name: 'Codex 插件', exact: true });
  const harness = list.getByRole('button', { name: 'StarOrigin Harness', exact: true });
  const sidebar = page.locator('[data-sidebar-toggle]');
  const collapsed = page.locator('[data-sidebar-collapsed]');
  const checks = [];

  async function measure(name, width, height) {
    await page.setViewportSize({ width, height });
    if (name === 'drawer') {
      await page.locator('[data-sidebar-drawer][data-sidebar-collapsed]').waitFor();
      await back.click();
      await codex.waitFor({ state: 'visible' });
    }
    await body.evaluate(el => { el.scrollTop = 0; });
    await list.evaluate(el => { el.scrollTop = 0; });
    await page.waitForFunction(() => !document.querySelector('[data-animating], [data-sidebar-animating]'));
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    const layout = await panel.evaluate(el => {
      const body = el.querySelector('[data-plugin-body]');
      const header = el.querySelector('[data-plugin-bar] header');
      const tabs = [...header.querySelectorAll('[role="tab"]')];
      const labels = tabs.length ? tabs : [header.querySelector('h1')];
      const toolbar = header.querySelector('[data-plugin-toolbar]');
      const list = el.querySelector('[data-plugin-scroll-list]');
      const row = list.querySelector('[data-plugin-item="agentkit-codex-plugin-market"] button');
      const rect = node => node.getBoundingClientRect();
      const icon = rect(row.firstElementChild);
      const text = rect(row.children[1]);
      const column = rect(header);
      const controlsFit = [...header.querySelectorAll('button')].every(button => {
        const box = rect(button);
        return box.width > 0 && box.left >= rect(body).left && box.right <= rect(body).right + 1
          && box.top >= column.top - 1 && box.bottom <= column.bottom + 1;
      });
      return {
        pane: body.clientWidth, width: column.width,
        left: column.left - rect(body).left, right: rect(body).right - column.right,
        compact: list.closest('nav').hasAttribute('data-mobile'),
        listWidth: rect(list).width,
        iconSize: icon.width, gap: text.left - icon.right,
        overflow: Math.max(body.scrollWidth - body.clientWidth, list.scrollWidth - list.clientWidth),
        controlsFit: controlsFit && labels.every(label => rect(label).width > 0 && rect(label).right <= rect(toolbar).left),
      };
    });
    if (screenshotPrefix) await page.screenshot({ path: `${screenshotPrefix}-${name}.png` });
    assert.ok(layout.width <= 960 && layout.width > 0, name);
    assert.ok(Math.abs(layout.left - layout.right) <= 1, `${name}: header center`);
    assert.equal(layout.compact, name === 'drawer', name);
    assert.ok(layout.compact ? layout.listWidth >= layout.pane - 24 : layout.listWidth < layout.pane / 2, `${name}: navigation width`);
    assert.ok(Math.abs(layout.iconSize - 24) <= 1 && Math.abs(layout.gap - 6) <= 1, `${name}: plugin row`);
    assert.ok(layout.overflow <= 1 && layout.controlsFit, `${name}: overflow`);
    const add = bar.getByRole('button', { name: '添加插件', exact: true });
    assert.match(await add.innerText(), /添加插件/);
    await add.click({ trial: true });
    await bar.getByRole('button', { name: '刷新', exact: true }).click({ trial: true });
    if (await bar.getByRole('tablist').count()) await bar.getByRole('tab', { name: '发现', exact: true }).click({ trial: true });
    else await bar.getByRole('heading', { name: '插件', exact: true }).waitFor();
    checks.push({ name, ...layout });
  }

  try {
    await page.setViewportSize({ width: 1420, height: 892 });
    if (await collapsed.count()) await page.locator('[data-sidebar-opener], [data-sidebar-toggle]').filter({ visible: true }).first().click();
    await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '插件', exact: true }).click();
    await harness.waitFor({ state: 'visible', timeout: 30000 });
    await measure('wide', 1420, 892);
    assert.equal(checks[0].width, 960);
    // A new profile without optional bundles also needs a scrolling list.
    await page.setViewportSize({ width: 1420, height: 600 });
    const before = await sidebar.boundingBox();
    await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await page.waitForFunction(() => document.querySelector('[data-plugin-scroll-list]').scrollTop > 0);
    assert.equal(await body.evaluate(el => el.scrollTop), 0, 'scrolling the plugin list must not move the detail pane');
    assert.deepEqual(await sidebar.boundingBox(), before, 'the plugin list must scroll independently');
    await sidebar.click();
    await collapsed.waitFor();
    await measure('collapsed', 1200, 760);
    await measure('narrow', 820, 720);
    await codex.click();
    await panel.getByRole('searchbox', { name: '搜索 Codex 插件' }).waitFor();
    assert.ok(await list.isVisible(), 'both the plugin list and Codex detail must be visible');
    await measure('drawer', 390, 780);
    await harness.click();
    await panel.getByRole('region', { name: 'StarOrigin Harness 管理' }).waitFor();
    assert.ok(await list.isHidden(), 'the mobile detail replaces the list');
    await back.click();
    await harness.waitFor({ state: 'visible' });
    await bar.getByRole('button', { name: '添加插件', exact: true }).click();
    await page.getByRole('dialog', { name: '添加插件', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    return checks;
  } finally {
    if (viewport) await page.setViewportSize(viewport);
  }
}
