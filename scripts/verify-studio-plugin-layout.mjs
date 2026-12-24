import assert from 'node:assert/strict';

/** Measure the visible native plugin center in the installed Studio profile. */
export async function verifyStudioPluginLayout(page, screenshotPrefix) {
  const viewport = page.viewportSize();
  const panel = page.locator('[data-plugin-panel]');
  const body = panel.locator('[data-plugin-body]');
  const bar = panel.locator('[data-plugin-bar]:not([data-measuring])');
  const sidebar = page.locator('[data-sidebar-toggle]');
  const collapsed = page.locator('[data-sidebar-collapsed]');
  const checks = [];
  async function measure(name, width, height) {
    await page.setViewportSize({ width, height });
    if (name === 'drawer') await page.locator('[data-sidebar-drawer][data-sidebar-collapsed]').waitFor();
    await body.evaluate(el => { el.scrollTop = 0; });
    // The host measures sticky header parts again after the sidebar's grid transition.
    await page.waitForFunction(() => {
      const header = document.querySelector('[data-plugin-bar][data-natural]');
      return header && !header.hasAttribute('data-scrolled')
        && !document.querySelector('[data-animating], [data-sidebar-animating]')
        && !header.closest('[data-rightbar-collapsed]')?.getAnimations().some(animation => animation.playState === 'running')
        && header.querySelector('header').offsetWidth > 0;
    });
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    const layout = await panel.evaluate(el => {
      const body = el.querySelector('[data-plugin-body]');
      const header = el.querySelector('[data-plugin-bar]:not([data-measuring]) header');
      const group = el.querySelector('[data-plugin-group="basic"]');
      const first = group.querySelector('li > div');
      const icon = first.firstElementChild;
      const text = icon.nextElementSibling;
      const toolbar = header.querySelector('[data-plugin-toolbar]');
      const title = header.querySelector('h1');
      const rect = node => node.getBoundingClientRect();
      const column = rect(group);
      const tabs = header.querySelector('[data-plugin-header-part="tabs"]');
      const switches = [...el.querySelectorAll('[data-plugin-group] [role="switch"]')];
      return {
        pane: body.clientWidth, width: column.width,
        left: column.left - rect(body).left, right: rect(body).left + body.clientWidth - column.right,
        headerOffset: rect(header).left - column.left, titleOffset: rect(title).left - column.left,
        tabOffset: tabs ? rect(tabs).left - column.left : null,
        toolbarOffset: rect(toolbar).right - column.right,
        iconOffset: rect(icon).left - column.left, iconSize: rect(icon).width,
        gap: rect(text).left - rect(icon).right,
        switches: switches.map(node => rect(node).right - column.right),
        overflow: body.scrollWidth - body.clientWidth,
        titleVisible: rect(title).width + 1 >= title.scrollWidth && rect(title).bottom <= rect(header).bottom + 1,
        actionsVisible: [...toolbar.querySelectorAll('button')].every(button => {
          const box = rect(button);
          return box.width && box.left >= column.left - 1 && box.right <= column.right + 1
            && box.bottom <= rect(header).bottom + 1;
        }),
      };
    });
    if (screenshotPrefix) await page.screenshot({ path: `${screenshotPrefix}-${name}.png` });
    assert.ok(layout.width <= 960 && layout.width > 0, name);
    assert.ok(Math.abs(layout.left - layout.right) <= 1, `${name}: column center`);
    for (const key of ['headerOffset', 'titleOffset', 'toolbarOffset', 'iconOffset']) {
      assert.ok(Math.abs(layout[key]) <= 1, `${name}: ${key} ${layout[key]}`);
    }
    if (layout.tabOffset !== null) assert.ok(Math.abs(layout.tabOffset) <= 1, `${name}: tabs`);
    assert.ok(Math.abs(layout.iconSize - 48) <= 1 && Math.abs(layout.gap - 14) <= 1, name);
    assert.ok(layout.switches.every(offset => Math.abs(offset) <= 2), `${name}: trailing switches`);
    assert.ok(layout.overflow <= 1 && layout.actionsVisible && layout.titleVisible, `${name}: header overflow`);
    const add = bar.getByRole('button', { name: '添加插件', exact: true });
    assert.match(await add.innerText(), /添加插件/);
    await add.click({ trial: true });
    await bar.getByRole('button', { name: '刷新', exact: true }).click({ trial: true });

    checks.push({ name, ...layout });
  }
  try {
    await page.setViewportSize({ width: 1420, height: 892 });
    if (await collapsed.count()) await page.locator('[data-sidebar-opener], [data-sidebar-toggle]').filter({ visible: true }).first().click();
    await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '插件', exact: true }).click();
    await panel.locator('[data-plugin-item="agentkit-star-harness"]').waitFor({ timeout: 30000 });
    await measure('wide', 1420, 892);
    assert.equal(checks[0].width, 960);
    const before = await sidebar.boundingBox();
    await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await page.waitForFunction(() => document.querySelector('[data-plugin-body]').scrollTop > 0);
    assert.deepEqual(await sidebar.boundingBox(), before, 'the plugin list must scroll independently');
    await sidebar.click();
    await collapsed.waitFor();
    await measure('collapsed', 1200, 760);
    await measure('narrow', 820, 720);
    await measure('drawer', 390, 780);
    await bar.getByRole('button', { name: '添加插件', exact: true }).click();
    await page.getByRole('dialog', { name: '添加插件', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    return checks;
  } finally {
    if (viewport) await page.setViewportSize(viewport);
  }
}
