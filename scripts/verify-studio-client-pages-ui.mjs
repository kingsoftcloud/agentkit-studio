import { openStudioSettings } from './verify-studio-settings-menu.mjs';
import assert from 'node:assert/strict';

/** Synthetic Agent only, exercised through the actual installed product UI. */
export async function verifyStudioClientPages(page) {
  let phase = 'create';
  const checks = [];
  let createdTask;
  let syntheticTask;
  const rpc = (method, payload) => page.evaluate(async ({ method, payload }) => {
    const response = await fetch('/agentkit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ method, payload, rpcId: 'ui-acceptance' }) });
    const result = (await response.json()).result;
    if (!result?.ok) throw new Error(result?.error?.code || 'RPC_READ_FAILED');
    return result.value;
  }, { method, payload });
  try {
    phase = 'model-catalog-preflight';
    const catalog = await rpc('resources/list', { kind: 'model' });
    assert.ok(catalog.items?.length >= 2, 'the isolated acceptance profile needs two available models before the binding-edit flow');
    phase = 'open-agent-directory';
    const suffix = Date.now().toString(36);
    const name = `UI_REFACTOR_AGENT_${suffix}`;
    await page.getByText('智能体', { exact: true }).first().click();
    const agentTabs = page.getByRole('navigation', { name: '智能体页面', exact: true });
    await agentTabs.getByRole('button', { name: '我的智能体', exact: true }).click();
    phase = 'short-agent-directory-scroll';
    const search = page.getByRole('searchbox', { name: '搜索 Agent', exact: true });
    await search.fill(`NO_AGENT_${suffix}`);
    await page.getByText(/^(没有匹配的 Agent|当前没有可显示的 Agent)$/).waitFor();
    const directory = page.locator('[data-studio-page-frame][data-studio-page="agents"]');
    const emptyAction = directory.locator('.studio-empty button');
    await emptyAction.scrollIntoViewIfNeeded();
    assert.ok(await emptyAction.evaluate(button => {
      const action = button.getBoundingClientRect();
      const frame = button.closest('[data-studio-page-frame]').getBoundingClientRect();
      return action.top >= frame.top && action.bottom <= frame.bottom;
    }), 'the empty-state action must be reachable with cloud status messages present or absent');

    // A signed-out account can show a deployment warning even for local drafts.
    // Check the same content in the default window and in a window tall enough to fit it.
    const viewport = page.viewportSize() || await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    const tallHeight = Math.max(900, viewport.height);
    try {
      for (const windowHeight of new Set([viewport.height, tallHeight])) {
        await page.setViewportSize({ ...viewport, height: windowHeight });
        const height = await directory.evaluate(frame => {
          const main = frame.querySelector('[data-studio-shell-main]');
          const contentEnd = main.lastElementChild.getBoundingClientRect().bottom - frame.getBoundingClientRect().top + frame.scrollTop;
          return {
            used: Math.ceil(contentEnd + parseFloat(getComputedStyle(main).paddingBottom)),
            viewport: frame.clientHeight,
            scrollable: frame.scrollHeight,
          };
        });
        assert.ok(height.scrollable <= Math.max(height.viewport, height.used) + 1, 'scrolling must stop at the actual content');
        if (windowHeight === tallHeight) assert.ok(height.used <= height.viewport, 'the empty directory must fit in the taller window');
      }
    } finally {
      await page.setViewportSize(viewport);
    }
    checks.push({ name: 'short-agent-directory-has-no-vertical-overflow', passed: true });

    phase = 'runtime-catalog-return';
    const targets = directory.getByRole('button', { name: '运行目标', exact: true });
    await targets.click();
    const catalogPage = directory.getByRole('region', { name: '运行目标' });
    const back = catalogPage.getByRole('button', { name: '返回智能体列表' });
    await back.waitFor();
    // A renderer click alone succeeds even when the desktop title bar takes the real click.
    assert.ok(await back.evaluate(button => {
      const rect = button.getBoundingClientRect();
      const strip = document.querySelector('[data-studio-macos-drag-strip], [data-studio-window-drag-strip]');
      return rect.top >= (strip?.getBoundingClientRect().bottom || 0)
        && button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    }), 'the return control must be visible below the desktop drag strip');
    await catalogPage.getByRole('button', { name: '使用 Codex Agent 新建智能体' }).click();
    assert.equal(await page.getByRole('radio', { name: 'Codex Agent' }).getAttribute('aria-checked'), 'true');
    await page.getByRole('button', { name: '返回运行目标' }).click();
    await back.click();
    await targets.waitFor();
    assert.equal(await search.inputValue(), `NO_AGENT_${suffix}`);
    await search.fill('');
    checks.push({ name: 'runtime-selection-returns-to-filtered-directory', passed: true });

    phase = 'open-agent-create-form';
    await page.getByRole('button', { name: '新建', exact: true }).click();
    await page.getByRole('menuitem', { name: '手动新建', exact: true }).click();
    phase = 'fill-agent-create-form';
    await page.getByPlaceholder('请输入名称，最多 128 个字符', { exact: true }).fill(name);
    // The runtime is a radiogroup now; DSH Native is the default authoring
    // runtime, and StarOrigin Harness creation stays paused for new Agents.
    await page.getByRole('radio', { name: 'DSH Native Harness', exact: true }).click();
    await page.getByPlaceholder('描述 Agent 的身份、边界和回答方式', { exact: true }).fill('Synthetic UI refactoring verification.');
    const model = page.getByLabel('默认模型', { exact: true });
    const modelChoices = catalog.items.filter(item => item.resourceId && !item.disabled && item.status !== 'credential-missing').slice(0, 2);
    const modelIds = modelChoices.map(item => item.resourceId);
    assert.ok(modelIds.length >= 2, 'the real catalog must offer two models to verify a binding edit');
    const chooseModel = async item => {
      const source = page.getByLabel('模型来源', { exact: true });
      if (item.contract?.provider === 'ksyun') {
        await source.selectOption('通过星流 API-Key 选择');
        await page.getByLabel('星流 API-Key', { exact: true }).selectOption(item.contract.connectionId);
      } else {
        await source.selectOption(item.contract?.connectionName || item.source || '已配置模型');
      }
      await model.selectOption(item.resourceId);
    };
    await chooseModel(modelChoices[0]);
    const reuse = page.getByRole('checkbox', { name: /使用本机模型连接/ });
    assert.equal(await reuse.isVisible(), false);
    await page.getByText('云端模型凭证（默认自动申请）', { exact: true }).click();
    assert.equal(await reuse.isChecked(), false);
    await reuse.check();
    phase = 'save-local-draft';
    await page.getByRole('button', { name: '保存并发布', exact: true }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: '确定', exact: true }).click();
    const row = page.locator('[data-studio-agent-card]').filter({ hasText: name });
    await row.waitFor({ state: 'visible', timeout: 30000 });
    const local = await page.evaluate(async query => {
      const response = await fetch('/agentkit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ method: 'agents/list', payload: { query, source: 'local', page: 1, limit: 10 }, rpcId: 'ui-list' }) });
      const result = (await response.json()).result;
      return result?.ok ? result.value?.items?.map(item => ({ id: item.metadata?.id, name: item.metadata?.name })) : [];
    }, name);
    assert.equal(local.length, 1); assert.equal(local[0].name, name);
    assert.match(local[0].id, /^ar-local-[0-9a-f]{16}$/);
    checks.push({ name: 'create-agent-via-migrated-form', passed: true });

    phase = 'confirm-delete-contrast';
    await row.click();
    const workbench = page.locator('[data-studio-agent-workbench]');
    await workbench.getByRole('button', { name: '删除', exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: /确定要删除该智能体/ });
    const remove = confirmation.getByRole('button', { name: '删除', exact: true });
    await remove.hover();
    await remove.evaluate(async button => {
      await Promise.all(button.getAnimations().map(animation => animation.finished));
      const { color, backgroundColor } = getComputedStyle(button);
      const luminance = value => {
        const [r, g, b, alpha = 1] = value.match(/[\d.]+/g).map(Number);
        if (alpha !== 1) throw Error('删除确认按钮需要不透明底色和文字');
        const channel = n => n <= 10 ? n / 3294.6 : ((n / 255 + 0.055) / 1.055) ** 2.4;
        return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
      };
      const [dark, light] = [color, backgroundColor].map(luminance).sort((a, b) => a - b);
      if ((light + 0.05) / (dark + 0.05) < 4.5) throw Error('删除确认按钮悬停时文字对比度不足');
    });
    await confirmation.getByRole('button', { name: '取消', exact: true }).click();

    phase = 'edit-bindings';
    await page.getByRole('button', { name: '编辑', exact: true }).click();
    await page.getByPlaceholder('描述 Agent 的身份、边界和回答方式', { exact: true }).fill('Synthetic updated prompt.');
    await page.getByText('云端模型凭证（使用本机连接）', { exact: true }).click();
    assert.equal(await reuse.isChecked(), true);
    await reuse.uncheck();
    await chooseModel(modelChoices[1]);
    await page.getByRole('button', { name: '确定', exact: true }).click();
    await page.locator('[data-studio-agent-workbench]').waitFor({ state: 'visible', timeout: 30000 });
    const saved = await page.evaluate(async agentId => {
      const response = await fetch('/agentkit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ method: 'agents/local-get', payload: { agentId }, rpcId: 'ui-read' }) });
      const result = (await response.json()).result;
      const agent = result?.value;
      return { ok: result?.ok, id: agent?.metadata?.id, revision: agent?.metadata?.revision, reuse: agent?.spec?.studioDeployment?.useLocalModel, prompt: agent?.spec?.instructions?.system, model: agent?.spec?.bindings?.modelProfileId, models: agent?.spec?.bindings?.modelProfileIds };
    }, local[0].id);
    assert.equal(saved.ok, true); assert.equal(saved.id, local[0].id);
    assert.equal(saved.reuse, undefined);
    assert.ok(saved.revision >= 2); assert.equal(saved.prompt, 'Synthetic updated prompt.'); assert.equal(saved.model, modelIds[1]);
    assert.ok(saved.models.includes(modelIds[0]) && saved.models.includes(modelIds[1]), 'editing the primary model must preserve the resource allowlist');
    checks.push({ name: 'edit-prompt-and-model-binding-durable-revision', passed: true });

    phase = 'native-binding';
    await page.getByRole('button', { name: '对话 · 本地 Agent', exact: true }).click();
    await page.locator('.studio-agent-trigger').filter({ hasText: name }).waitFor({ state: 'visible', timeout: 30000 });
    checks.push({ name: 'created-agent-opens-official-native-session', passed: true, sentToModel: false });

    phase = 'native-model-selection';
    const closedModelTrigger = page.getByRole('button', { name: /^选择模型，当前 /, expanded: false })
      .and(page.locator('[aria-busy="false"]'));
    await closedModelTrigger.click();
    await page.getByRole('menuitem').filter({ has: page.getByText('模型', { exact: true }) }).click();
    const alternative = page.getByRole('menuitemradio', { checked: false }).first();
    await alternative.waitFor({ state: 'visible', timeout: 20000 });
    const chosenModel = (await alternative.textContent()).trim();
    await alternative.click();
    phase = 'native-model-selection-confirmed';
    // The label can update before the host acknowledges the selection and closes its menu.
    await closedModelTrigger.filter({ hasText: chosenModel }).click({ timeout: 20000 });
    await page.getByRole('menuitem').filter({ has: page.getByText('模型', { exact: true }) }).click();
    await page.getByRole('menuitemradio', { checked: true }).filter({ hasText: chosenModel }).waitFor({ state: 'visible', timeout: 10000 });
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    checks.push({ name: 'official-native-model-picker-switch-and-reopen', passed: true, sentToModel: false });

    phase = 'resources';
    await page.getByText('资源库', { exact: true }).click();
    await page.getByLabel('搜索资源', { exact: true }).waitFor({ state: 'visible', timeout: 20000 });
    const resourceTabs = page.getByRole('tablist', { name: '资源类型', exact: true });
    assert.deepEqual(await resourceTabs.getByRole('tab').allTextContents(), ['模型', 'MCP', 'Skill', '知识库', '记忆库']);
    await resourceTabs.getByRole('tab', { name: 'MCP', exact: true }).click();
    await page.getByRole('button', { name: '添加 MCP', exact: true }).waitFor({ state: 'visible', timeout: 10000 });
    await resourceTabs.getByRole('tab', { name: 'Skill', exact: true }).click();
    await page.getByRole('group', { name: 'Skill 来源' }).getByRole('button', { name: '本地', exact: true }).click();
    await page.getByLabel('搜索资源', { exact: true }).fill(`NO_RESOURCE_${suffix}`);
    await page.getByText('没有匹配的资源', { exact: true }).waitFor({ state: 'visible', timeout: 10000 });
    checks.push({ name: 'resource-tabs-source-search-and-empty-state', passed: true });

    phase = 'connector-navigation';
    await resourceTabs.getByRole('tab', { name: 'MCP', exact: true }).click();
    await page.getByRole('button', { name: '发现连接器', exact: true }).click();
    await page.getByRole('button', { name: '打开插件页 ↗', exact: true }).click();
    await page.getByRole('navigation', { name: '插件导航' }).getByRole('heading', { name: '连接器', exact: true }).waitFor();
    checks.push({ name: 'mcp-discovery-opens-native-connectors', passed: true });

    phase = 'build-and-deployment-view';
    await page.getByRole('button', { name: '总览', exact: true }).click();
    await page.getByRole('button', { name: '运行工具', exact: true }).click();
    await page.getByLabel('目标 Agent', { exact: true }).selectOption(local[0].id);
    await page.getByRole('button', { name: '构建当前版本', exact: true }).click();
    await page.getByText('构建完成，已选中新版本，可以检查部署。', { exact: true }).waitFor({ state: 'visible', timeout: 60000 });
    const buildId = await page.getByLabel('构建版本', { exact: true }).inputValue();
    const builds = await rpc('builds/list', { agentId: local[0].id });
    const build = builds.items.find(item => item.id === buildId);
    assert.ok(buildId && build); assert.equal(build.revision, saved.revision); assert.equal(build.status, 'SUCCEEDED');
    // The deployment view now renders numbered form sections (构建 / 部署 /
    // 云端实例) instead of role=region landmarks.
    await page.locator('[data-delivery-section="deploy"]').waitFor({ state: 'visible', timeout: 10000 });
    await page.locator('[data-delivery-section="records"]').waitFor({ state: 'visible', timeout: 10000 });
    checks.push({ name: 'create-real-local-build-and-view-deployment', passed: true, revision: build.revision, cloudMutation: false });

    phase = 'native-scheduler-navigation';
    const navigation = page.getByRole('navigation', { name: '全局面板' });
    const schedulerEntry = navigation.getByRole('button', { name: '定时任务', exact: true });
    assert.equal(await schedulerEntry.count(), 1);
    assert.equal(await navigation.getByRole('button', { name: '自动化任务', exact: true }).count(), 0);
    await schedulerEntry.click();
    const scheduler = page.getByTestId('task-manager-page');
    const heading = scheduler.getByRole('heading', { name: '定时任务', exact: true });
    await heading.waitFor({ state: 'visible' });
    assert.equal(await schedulerEntry.getAttribute('aria-current'), 'page');
    const regions = await heading.evaluate(title => {
      const header = title.parentElement;
      return {
        platform: document.documentElement.dataset.platform,
        header: getComputedStyle(header).getPropertyValue('-webkit-app-region'),
        create: getComputedStyle(header.querySelector('button')).getPropertyValue('-webkit-app-region'),
      };
    });
    if (regions.platform === 'darwin') {
      assert.equal(regions.header, 'drag');
      assert.equal(regions.create, 'no-drag');
      const creationMenu = scheduler.getByRole('button', { name: '选择创建方式', exact: true });
      await creationMenu.click();
      assert.equal(await creationMenu.getAttribute('aria-expanded'), 'true');
      await page.keyboard.press('Escape');
    }
    checks.push({ name: 'single-official-native-scheduler-entry', passed: true });

    phase = 'legacy-local-automation';
    const taskName = `UI_REFACTOR_TASK_${suffix}`;
    syntheticTask = { agentId: local[0].id, taskName };
    await rpc('schedules/create', { agentId: local[0].id, scope: 'local', spec: { displayName: taskName,
      prompt: 'Synthetic scheduled prompt; acceptance only.', schedule: { kind: 'interval', everySeconds: 604800 } } });
    const schedules = await rpc('schedules/list', { agentId: local[0].id, scope: 'local' });
    const task = schedules.items.find(item => item.displayName === taskName);
    assert.ok(task); assert.equal(task.target.agentId, local[0].id); assert.equal(task.schedule.everySeconds, 604800);
    createdTask = { taskId: task.taskId, agentId: local[0].id, taskName };
    await navigation.getByRole('button', { name: '总览', exact: true }).click();
    await page.getByRole('button', { name: '管理本地计划', exact: true }).click();
    const taskCard = page.getByText(taskName, { exact: true }).locator('xpath=ancestor::section[1]');
    await taskCard.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await page.getByRole('button', { name: '新建自动化', exact: true }).count(), 0);
    phase = 'automation-edit';
    await taskCard.getByRole('button', { name: '编辑', exact: true }).click();
    const editor = page.getByRole('dialog');
    await editor.getByLabel('到期时发送给 Agent 的提示词').fill('Synthetic updated scheduled prompt.');
    await editor.getByLabel('触发方式').selectOption('once');
    await editor.getByRole('button', { name: '保存修改', exact: true }).click();
    await editor.getByRole('alert').filter({ hasText: '请选择未来的执行时间。' }).waitFor({ state: 'visible', timeout: 10000 });
    await editor.getByLabel('触发方式').selectOption('interval');
    await editor.getByRole('button', { name: '保存修改', exact: true }).click();
    await editor.waitFor({ state: 'hidden', timeout: 10000 });
    assert.equal((await rpc('schedules/get', { taskId: task.taskId })).command.payload.content, 'Synthetic updated scheduled prompt.');
    phase = 'automation-pause-enable';
    // Pause/enable is a single switch now (aria-label 启用自动化 <name>),
    // not a pair of 暂停/启用 buttons.
    const taskSwitch = taskCard.getByRole('switch', { name: `启用自动化 ${taskName}` });
    const scheduleEnabled = async () => (await rpc('schedules/get', { taskId: task.taskId })).enabled;
    await taskSwitch.click();
    for (let attempt = 0; attempt < 50 && (await scheduleEnabled()) !== false; attempt++) await page.waitForTimeout(200);
    assert.equal(await scheduleEnabled(), false, 'the switch must pause the automation');
    await taskSwitch.click();
    for (let attempt = 0; attempt < 50 && (await scheduleEnabled()) !== true; attempt++) await page.waitForTimeout(200);
    assert.equal(await scheduleEnabled(), true, 'the switch must enable the automation again');
    phase = 'automation-delete';
    await taskCard.hover();
    await taskCard.getByRole('button', { name: '删除', exact: true }).click();
    await page.getByRole('dialog').filter({ has: page.getByText('删除自动化', { exact: true }) }).getByRole('button', { name: '删除', exact: true }).click();
    await taskCard.waitFor({ state: 'hidden', timeout: 10000 });
    assert.equal((await rpc('schedules/list', { agentId: local[0].id, scope: 'local' })).items.some(item => item.taskId === task.taskId), false);
    createdTask = undefined;
    syntheticTask = undefined;
    checks.push({ name: 'legacy-local-automation-edit-pause-enable-delete-and-invalid-once', passed: true, executed: false });

    phase = 'settings';
    for (let cycle = 0; cycle < 2; cycle++) {
      await openStudioSettings(page);
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: '通用设置', exact: true }).click();
      assert.equal(await dialog.getByRole('button', { name: 'AgentKit Studio', exact: true }).count(), 0);
      assert.equal(await dialog.getByRole('button', { name: 'Agent 预设', exact: true }).count(), 0);
      await dialog.getByRole('navigation').getByRole('button', { name: '关于', exact: true }).click();
      await dialog.locator('.studio-version-details').getByText('已连接', { exact: true }).waitFor({ state: 'visible', timeout: 10000 });
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden', timeout: 10000 });
    }
    checks.push({ name: 'migrated-settings-reopen-host-ready', passed: true, cycles: 2 });

    phase = 'credential-guide';
    await openStudioSettings(page, /^模型$/);
    const settings = page.getByRole('dialog');
    await settings.getByRole('button', { name: '重新打开配置向导', exact: true }).click();
    const guide = page.getByRole('dialog').filter({ has: page.locator('[data-studio-onboarding-stage]') });
    await guide.getByText('可以开始对话了', { exact: true }).waitFor({ state: 'visible', timeout: 10000 });
    await guide.getByRole('button', { name: '更换模型', exact: true }).click();
    await guide.waitFor({ state: 'hidden', timeout: 10000 });
    await page.getByRole('dialog').getByRole('button', { name: '提供商', exact: true }).waitFor({ state: 'visible', timeout: 10000 });
    await page.keyboard.press('Escape');
    checks.push({ name: 'credential-guide-reopen-configured-native-model-settings', passed: true, credentialsWritten: false });
    return checks;
  } catch (error) {
    const failure = new Error(`${phase}: ${String(error.message).split('\n')[0]}`);
    failure.pageProgress = checks;
    if (phase.startsWith('native-model-selection')) {
      failure.clickTrace = String(error.message).split('\n')
        .filter(line => /waiting for|intercepts pointer|element was detached/.test(line))
        .map(line => line.trim()).slice(-8);
    }
    throw failure;
  } finally {
    if (syntheticTask) {
      // Remove only this run's synthetic task if a later UI assertion failed.
      const tasks = (await rpc('schedules/list', { agentId: syntheticTask.agentId, scope: 'local' })).items;
      for (const task of tasks.filter(item => item.displayName === syntheticTask.taskName)) {
        assert.equal(task.target.agentId, syntheticTask.agentId);
        if (createdTask) assert.equal(task.taskId, createdTask.taskId);
        await rpc('schedules/delete', { taskId: task.taskId });
      }
    }
  }
}
