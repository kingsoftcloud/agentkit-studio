/** Exercise the actual installed Studio guide with a local, non-billable model endpoint. */
import {randomUUID} from 'node:crypto';
import {writeFile,unlink} from 'node:fs/promises';
import {basename,isAbsolute,join} from 'node:path';
import {createServer} from 'node:http';
import {expect} from '@playwright/test';

/** Wait for the Host to choose the first-use form before opening its provider details. */
export async function openOnboardingConnection(model) {
  // The first-use Figma card opens on the Kingsoft tab. Callers whose fixture
  // endpoint is local switch this card to the custom-provider tab.
  const customTab = model.getByRole('tab', { name: '自定义', exact: true });
  if (await customTab.count()) {
    await expect(customTab).toBeVisible({ timeout: 90000 });
    await customTab.click();
    await expect(customTab).toHaveAttribute('aria-selected', 'true');
    return;
  }
  // Upgrade qualification still opens an older model-settings form. Wait for
  // its first enabled action, then reveal the custom provider fields.
  const ready = model.getByRole('button', { name: /^(使用其他提供商|保存并继续)$/, disabled: false });
  await expect(ready.first()).toBeVisible({ timeout: 90000 });
  const switchProvider = model.getByRole('button', { name: '使用其他提供商', exact: true });
  if (await switchProvider.isVisible()) await switchProvider.click();
  await model.locator('summary', { hasText: '连接' }).first().click();
}


// Native settings use the runner's language. Studio's own controls retain their labels.
export function desktopModelsButton(page) {
  return page.getByRole('dialog').getByRole('navigation').getByRole('button', { name: /^(模型|Models)$/ });
}

// The installed baseline can predate the new onboarding card. Configure the
// first model in one transaction on either form before starting the upgrade.
export async function configureUpgradeOnboarding(guide, baseUrl) {
  const card = guide.locator('.agentkit-onboarding-card');
  const legacy = guide.locator('[data-onboarding-mode="model"]');
  const fallback = guide.getByRole('button', { name: /^(打开完整设置|前往完整设置|开始设置|去配置模型凭证)$/ });
  await expect(card.or(legacy).or(fallback).first()).toBeVisible({ timeout: 90000 });
  const modern = await card.isVisible();
  if (!modern && !(await legacy.isVisible())) return false;
  const model = modern ? card : legacy;
  await openOnboardingConnection(model);
  if (modern) {
    await model.getByLabel('供应商名称', { exact: true }).fill('Windows Update Qualification');
    await model.getByLabel('API 协议', { exact: true }).selectOption('openai-chat');
  } else {
    await model.getByRole('combobox', { name: '提供商', exact: true }).selectOption('custom');
  }
  await model.getByLabel('API 地址', { exact: true }).fill(baseUrl);
  await model.getByLabel('API Key', { exact: true }).fill('qualification-local-only');
  await model.getByLabel(modern ? '模型 ID' : '模型名称', { exact: true }).fill('upgrade-proof');
  const save = model.getByRole('button', { name: modern ? '保存并检查' : '保存并继续', exact: true });
  await expect(save).toBeEnabled({ timeout: 90000 });
  await save.click();
  await expect(guide).toBeHidden({ timeout: 90000 });
  return true;
}

const legacyPreview = version => /^0\.[0-3]\./.test(version);

// Starting with DSH 0.4 the switch is gone. Exercise the actual code renderer
// in the fresh desktop profile, including its file browser and lazy chunk.
export async function verifyDesktopFilePreview(page, version, screenshotPath) {
  if (legacyPreview(version)) return {};
  const workspace = page.getByRole('treeitem').filter({ hasText: /Default workspace|默认工作区/ }).first();
  await expect(workspace).toBeVisible({ timeout: 30000 });
  const directory = await page.evaluate(async () => {
    for (const url of ['/agentkit', '/api/agentkit']) {
      const method = 'star-harness/status';
      const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method, payload: { includeWorkspaces: true }, rpcId: method }) });
      if (!response.ok) continue;
      const message = await response.json().catch(() => null);
      if (!message?.result?.ok) continue;
      return message.result.value.workspaceChoices.find(row => row.title === 'default-workspace')?.path;
    }
  });
  if (!directory || !isAbsolute(directory) || basename(directory) !== 'default-workspace') {
    throw Error('The disposable desktop profile did not register its default workspace');
  }
  const name = 'studio-preview-' + randomUUID() + '.ts';
  const file = join(directory, name);
  const source = 'export const studioPreview = 43;';
  await writeFile(file, source, { flag: 'wx', mode: 0o600 });
  try {
    const create = workspace.getByRole('button', { name: /New session in Default workspace|在“默认工作区”中新建会话/ });
    await expect.poll(async () => {
      await workspace.hover({ timeout: 5000 });
      return create.isVisible();
    }, { timeout: 15000 }).toBe(true);
    await create.click();
    await page.locator('[data-sidebar-right-expand]:visible').click({ timeout: 30000 });
    await page.locator('[data-sidebar-right-guide-entry="files"]').click({ timeout: 15000 });
    await page.locator('[data-files-entry="file"]').getByRole('button', { name, exact: true }).click({ timeout: 20000 });
    const code = page.locator('[data-textpreview-url] [data-code-viewer] .cm-content');
    await expect(code).toBeVisible({ timeout: 30000 });
    await expect(code).toContainText(source);
    await expect(code).toHaveAttribute('contenteditable', 'false');
    await page.screenshot({ path: screenshotPath });
    return { codePreviewRendered: true, codePreviewReadOnly: true };
  } finally {
    await unlink(file);
  }
}

export async function verifyDesktopGeneralSettings(page, version) {
  const dialog = page.getByRole('dialog', { name: /^(设置|Settings)$/ });
  await desktopModelsButton(page).click();
  // Qualification can also run against an older signed build with DSH's editor.
  const providers = dialog.getByRole('button', { name: '提供商', exact: true });
  const legacy = dialog.getByRole('button', { name: /^(编辑|Edit) 金山云模型服务/ });
  await expect(providers.or(legacy)).toBeVisible({ timeout: 30000 });
  if (await providers.isVisible()) {
    await providers.click();
    await expect(dialog.getByRole('button', { name: '金山云模型服务', exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: '管理 金山云模型服务', exact: true }).click();
    await expect(page.getByRole('menuitem', { name: '编辑提供商', exact: true })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: '删除提供商', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
  } else {
    await expect(dialog.getByRole('button', { name: /^(删除|Delete) 金山云模型服务/ })).toHaveCount(0);
  }
  await dialog.getByRole('button', { name: /^(通用设置|General)$/ }).click();
  await expect(dialog.getByText('隐私与数据', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'AgentKit Studio', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('switch', { name: '下一句提示', exact: true })).toBeVisible();
  await expect(dialog.getByRole('switch', { name: /上传 Session Log|Upload session log/ })).toHaveAttribute('aria-checked', 'false');
  const preview = dialog.getByRole('switch', { name: /^(启用新版文件预览|Enable new file preview)$/ });
  if (legacyPreview(version)) await expect(preview).toHaveAttribute('aria-checked', 'true');
  else await expect(preview).toHaveCount(0);
  const installed = dialog.getByText(/^(当前版本：|Current version: )AgentKit Studio \S+ \(/);
  await expect(installed).toBeVisible({ timeout: 30000 });
  await expect(installed).toContainText(`(${version})`);
  const nav = dialog.getByRole('navigation');
  await expect(nav.getByRole('button', { name: /^(Agent 预设|Agent presets)$/i })).toHaveCount(0);
  await nav.getByRole('button', { name: '关于', exact: true }).click();
  await expect(dialog.locator('.studio-about header').getByText(version, { exact: true })).toBeVisible();
  await expect(dialog.locator('.studio-version-details').getByText('已连接', { exact: true })).toBeVisible();
  return { desktopGeneralSettingsVisible: true, hostConnected: true, builtInKsyunVisible: true,
    desktopPrivacyVisible: true, officialSessionLogUploadDefault: false, ...(legacyPreview(version) ? { newFilePreviewDefault: true } : { legacyPreviewSwitchAbsent: true }) };
}

/** The release qualification profile has no device registration or relay credentials. */
export async function verifyDesktopRemoteSettings(page, screenshotPath) {
  await page.getByRole('button', { name: '远程连接', exact: true }).click();
  const panel = page.getByRole('region', { name: '手机远控', exact: true });
  const toggle = panel.getByRole('switch', { name: '开启手机远控' });
  await expect(toggle).toBeVisible({ timeout: 15000 });
  await expect(toggle).toBeEnabled();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect(panel.getByRole('button', { name: '生成手机配对二维码' })).toHaveCount(0);
  await panel.screenshot({ path: screenshotPath });
  return { desktopRemoteSettingsVisible: true, mobilePairingOptIn: true };
}

/**
 * First use walks the Figma-based onboarding card: the default Kingsoft tab
 * validates the key inline, the custom tab collects both API fields and model
 * IDs, and saving probes the local fixture endpoint before closing the guide.
 * Controls are driven through their accessible names so label regressions fail.
 */
export async function verifyStudioOnboarding(page, screenshotPath) {
  const requests=[];
  const server=createServer((request,response)=>{
    requests.push(request.url); request.resume();
    response.setHeader('Content-Type','application/json');
    response.end(JSON.stringify({object:'list',data:[
      {id:'onboarding-proof',object:'model',architecture:{input_modalities:['text','image']}},
      {id:'onboarding-proof-secondary',object:'model',architecture:{input_modalities:['text']}},
    ]}));
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  try {
    const guide=page.locator('.agentkit-credential-onboarding-content');
    await expect(guide).toBeVisible({timeout:120000});
    await expect(page.locator('[data-desktop-onboarding]')).toHaveCount(0);
    const card=guide.locator('.agentkit-onboarding-card');
    await expect(card).toBeVisible();
    await expect(page.getByRole('dialog',{name:'连接你的模型'})).toBeVisible();
    await expect(card.getByRole('heading',{name:'连接你的模型',exact:true})).toHaveCount(1);
    const ksyunTab=card.getByRole('tab',{name:'金山云模型服务',exact:true});
    const customTab=card.getByRole('tab',{name:'自定义',exact:true});
    await expect(ksyunTab).toHaveAttribute('aria-selected','true');
    await expect(customTab).toHaveAttribute('aria-selected','false');
    const ksyunKey=card.getByLabel('星流 API-Key',{exact:true});
    await expect(ksyunKey).toBeVisible();
    await expect(ksyunKey).toHaveAttribute('type','password');
    const keyLink=card.getByRole('link',{name:'新建 API-Key',exact:true});
    await expect(keyLink).toHaveAttribute('href','https://starflow.console.ksyun.com/#/apiKey');
    await expect(keyLink).toHaveAttribute('target','_blank');
    await expect(card.getByRole('button',{name:'获取可用模型',exact:true})).toBeEnabled();
    await expect(card.getByRole('combobox',{name:'选择模型',exact:true})).toBeVisible();
    const save=card.getByRole('button',{name:'保存并检查',exact:true});
    await expect(save).toBeEnabled();
    await expect(card.getByRole('button',{name:'前往完整设置',exact:true})).toBeVisible();
    await expect(card.getByRole('button',{name:'稍后设置',exact:true})).toBeVisible();

    // An empty key is reported inside the card and must not advance the flow.
    await save.click();
    await expect(card.locator('[data-error-key="ksyunKey"]').getByRole('alert')).toHaveText('请填写星流 API-Key');
    await expect(ksyunKey).toBeFocused();
    await expect(guide).toBeVisible();
    await expect(page.locator('[data-desktop-onboarding]')).toHaveCount(0);

    // Tabs expose tab semantics and support arrow-key switching.
    await customTab.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(ksyunTab).toBeFocused();
    await expect(ksyunTab).toHaveAttribute('aria-selected','true');
    await ksyunTab.press('ArrowRight');
    await expect(customTab).toBeFocused();
    await expect(customTab).toHaveAttribute('aria-selected','true');

    // Custom tab: invalid fields get red text directly beneath them; the first one is focused.
    await expect(card.getByLabel('供应商名称',{exact:true})).toBeVisible();
    await save.click();
    for (const [key, message] of [['supplier','请填写供应商名称'],['baseUrl','请填写 API 地址'],['apiKey','请填写 API Key'],['models-0','请填写模型 ID']]) {
      await expect(card.locator('[data-error-key="'+key+'"]').getByRole('alert')).toHaveText(message);
    }
    await expect(card.getByLabel('供应商名称',{exact:true})).toBeFocused();
    await card.getByLabel('供应商名称',{exact:true}).fill('Onboarding QA');
    await expect(card.getByLabel('API 协议',{exact:true})).toHaveValue('openai-chat');
    await card.getByLabel('API 协议',{exact:true}).selectOption('openai-chat');
    const base='http://127.0.0.1:'+server.address().port+'/v1';
    await card.getByLabel('API 地址',{exact:true}).fill(base);
    const key=card.getByLabel('API Key',{exact:true});
    await key.fill('onboarding-local-fixture');
    await expect(key).toHaveAttribute('type','password');
    await card.getByRole('button',{name:'显示 API Key',exact:true}).click();
    await expect(key).toHaveAttribute('type','text');
    await card.getByRole('button',{name:'隐藏 API Key',exact:true}).click();
    await expect(key).toHaveAttribute('type','password');
    await card.getByLabel('模型 ID',{exact:true}).fill('onboarding-proof');
    await card.getByRole('button',{name:'+ 添加模型',exact:true}).click();
    await save.click();
    await expect(card.locator('[data-error-key="models-1"]').getByRole('alert')).toHaveText('请填写模型 ID');
    await expect(card.getByLabel('模型 ID 2',{exact:true})).toBeFocused();
    await expect(card.getByLabel('模型 ID 2',{exact:true})).toBeInViewport();
    await card.getByLabel('模型 ID 2',{exact:true}).fill('onboarding-proof-secondary');
    await page.screenshot({path:screenshotPath,fullPage:true});

    // Saving probes the real fixture catalog before persisting the provider.
    await save.click();
    await expect(guide).toBeHidden({timeout:90000});
    if(!requests.some(url=>url==='/v1/models')) throw new Error('Custom provider check did not reach the model directory');
    return {officialWelcomeAbsent:true,officialRechargeAbsent:true,onboardingCardVerified:true,tabsVerified:true,
      kingsoftKeyHelpVerified:true,emptyKeyValidationVerified:true,customFieldsVerified:true,
      apiKeyVisibilityVerified:true,multipleModelIdsVerified:true,quickstartGuideClosed:true,
      modelDirectoryReached:true};
  } finally { server.closeAllConnections(); await new Promise(done=>server.close(done)); }
}
