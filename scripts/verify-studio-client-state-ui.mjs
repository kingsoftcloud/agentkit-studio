import assert from 'node:assert/strict';

/** Exercise the migrated state through DSH's real navigation and composer. */
export async function verifyStudioClientState(page) {
  const card = page.locator('[data-composer-card]:visible');
  const workspace = page.getByRole('button', { name: '选择工作区', exact: true });
  const [workspaceBounds, cardBounds] = await Promise.all([workspace.boundingBox(), card.boundingBox()]);
  assert.ok(workspaceBounds && cardBounds && workspaceBounds.y + workspaceBounds.height <= cardBounds.y,
    'the native workspace picker stays above the welcome composer');
  const mascot = await page.locator('.ak-welcome-mascot:visible').boundingBox();
  const title = await page.locator('.ak-welcome-heading:visible').boundingBox();
  const center = bounds => bounds.x + bounds.width / 2;
  assert.ok(mascot && title && Math.abs(center(mascot) - center(cardBounds)) <= 2
    && Math.abs(center(title) - center(cardBounds)) <= 2, 'the mascot and title center over the composer');
  assert.ok(mascot.y + mascot.height <= title.y + 1 && title.y + title.height <= workspaceBounds.y + 1,
    'the mascot, title and native workspace picker stack vertically');
  await card.getByRole('button', { name: '选择当前会话智能体', exact: true }).click();
  const picker = page.locator('.studio-agent-picker');
  await picker.getByRole('searchbox', { name: '搜索 Agent', exact: true }).fill('NO_MATCH_AGENT_7B422');
  await picker.getByText('没有匹配的 Agent', { exact: true }).waitFor();
  assert.equal(await picker.getByRole('menuitem').count(), 1);
  await picker.getByRole('menuitem', { name: '创建 Agent', exact: true }).click();
  const composer = page.locator('[role="textbox"][contenteditable="true"]');
  await composer.filter({ hasText: '我想通过对话创建一个 Agent' }).waitFor({ state: 'visible', timeout: 20000 });
  const draft = await composer.innerText();
  assert.equal(draft.split('我想通过对话创建一个 Agent').length - 1, 1, 'the native draft must be seeded once');
  assert.match(draft, /我明确确认草稿后再创建/);
  assert.equal(await page.getByRole('button', { name: '取消工作区', exact: true }).isVisible(), false, 'authoring starts without a filesystem Workspace');
  return [{ name: 'scoped-authoring-native-composer-seeded-once', passed: true, sentToModel: false }];
}

/** Run the registered shortcuts through the real slash menu. */
export async function verifyStudioAgentShortcuts(page, seed) {
  let phase = 'open-session';
  try {
    const open = async ({ sessionId }) => {
      await page.locator(`[data-row-key="session:${sessionId}"] > span`).nth(1).click({ timeout: 10000 });
      await page.locator(`[data-conversation-session="${sessionId}"]`).waitFor({ state: 'visible', timeout: 10000 });
    };
    await open(seed.sessions[1]);
    const composer = page.locator('[role="textbox"][contenteditable="true"]:visible');
    const command = async (query, label) => {
      await composer.fill(`/${query}`);
      const row = page.getByRole('option').filter({ has: page.getByText(label, { exact: true }) });
      await row.waitFor({ state: 'visible', timeout: 10000 });
      return row;
    };
    const slash = async (query, label) => (await command(query, label)).click();
    phase = 'resume';
    await slash('恢复会话', '恢复会话');
    // The collapsed sidebar search has the same placeholder as the command popup.
    await page.getByRole('textbox', { name: '筛选选项', exact: true })
      .and(page.getByPlaceholder('搜索会话', { exact: true })).waitFor({ state: 'visible', timeout: 10000 });
    await page.getByRole('listbox', { name: '/resume 匹配项', exact: true })
      .getByRole('option').filter({ has: page.getByText(seed.sessions[0].title, { exact: true }) }).click({ timeout: 10000 });
    const original = page.locator(`[data-conversation-session="${seed.sessions[0].sessionId}"]`);
    await original.waitFor({ state: 'visible', timeout: 10000 });
    phase = 'builtins';
    await command('goal', '目标');
    await command('compact', '压缩');
    phase = 'clone';
    await slash('clone', '复制会话');
    await original.waitFor({ state: 'hidden', timeout: 15000 });
    await page.locator('[data-conversation-session]').getByText(/^Reply SIDEBAR_ALPHA_CONTEXT_OK_/).waitFor({ state: 'visible', timeout: 15000 });
    await open(seed.sessions[0]);
    phase = 'settings';
    await slash('settings', '设置');
    const settings = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: '通用设置', exact: true }) });
    await settings.waitFor({ state: 'visible', timeout: 10000 });
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden', timeout: 10000 });
    phase = 'mcp';
    await slash('mcp', 'MCP');
    await page.getByRole('button', { name: '添加 MCP', exact: true }).waitFor({ state: 'visible', timeout: 10000 });
    await open(seed.sessions[0]);
    phase = 'new';
    await slash('new', '新建会话');
    await page.locator('.studio-agent-trigger').waitFor({ state: 'visible', timeout: 15000 });
    phase = 'model-controls';
    await command('模型', '模型');
    await command('推理', '推理');
    await composer.fill('/');
    return [{ name: 'agent-slash-commands-and-localized-host-builtins', passed: true }];
  } catch (error) {
    throw new Error(`/${phase}: ${error.message}`, { cause: error });
  }
}
