/** Exercise the actual installed Studio guide with a local, non-billable model endpoint. */
import {createServer} from 'node:http';
import {expect} from '@playwright/test';

/** Wait for the Host to choose the first-use form before opening its provider details. */
export async function openOnboardingConnection(model) {
  // The placeholder can already contain a connection summary while settings
  // are loading. The first enabled action belongs to the resolved form.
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
  await expect(dialog.getByRole('switch', { name: /^(启用新版文件预览|Enable new file preview)$/ })).toHaveAttribute('aria-checked', 'true');
  const installed = dialog.getByText(/^(当前版本：|Current version: )AgentKit Studio \S+ \(/);
  await expect(installed).toBeVisible({ timeout: 30000 });
  await expect(installed).toContainText(`(${version})`);
  const nav = dialog.getByRole('navigation');
  await expect(nav.getByRole('button', { name: /^(Agent 预设|Agent presets)$/i })).toHaveCount(0);
  await nav.getByRole('button', { name: '关于', exact: true }).click();
  await expect(dialog.locator('.studio-about header').getByText(version, { exact: true })).toBeVisible();
  await expect(dialog.locator('.studio-version-details').getByText('已连接', { exact: true })).toBeVisible();
  return { desktopGeneralSettingsVisible: true, hostConnected: true, builtInKsyunVisible: true,
    desktopPrivacyVisible: true, officialSessionLogUploadDefault: false, newFilePreviewDefault: true };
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
 * First use walks the shipped five-step model form:
 * provider → API address → 1. API Key → 2. choose a model (catalog select or
 * manual name) → save and continue. The form is driven through its accessible
 * names so the check fails when a control loses its label, not only when the
 * visible layout changes.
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
    // The product bundle suppresses the official DeepSeek first-use surface
    // (needsWelcome=false in patch 009). [data-desktop-onboarding] is still
    // shipped by dsh-client-ui-settings-account and wraps both its welcome and
    // credit/recharge steps, so this keeps the publication flags honest.
    await expect(page.locator('[data-desktop-onboarding]')).toHaveCount(0);
    // 首次启动是单步表单：引导直接内嵌「连接模型」，不再有单独的欢迎步骤。
    await expect(guide.getByRole('heading',{name:'连接你的模型',exact:true})).toBeVisible({timeout:60000});
    const model=guide.locator('[data-onboarding-mode=model]');
    await expect(model).toBeVisible();
    await expect(model.getByLabel('API Key',{exact:true})).toBeVisible();
    await expect(model.getByRole('button',{name:'保存并继续',exact:true})).toBeDisabled();
    const switchProvider=model.getByRole('button',{name:'使用其他提供商',exact:true});
    const keyLink=model.getByRole('link',{name:'获取 Key',exact:true});
    await expect(switchProvider).toHaveCSS('appearance','none');
    await expect(keyLink).toHaveAttribute('href','https://starflow.console.ksyun.com/#/apiKey');
    await expect(keyLink).toHaveAttribute('target','_blank');
    const keyInput=model.getByLabel('API Key',{exact:true});
    await expect(switchProvider).toBeEnabled({timeout:30000});
    await expect(keyInput).toBeEnabled();
    await page.bringToFront();
    try {
      await switchProvider.focus();
      await expect(switchProvider).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(keyInput).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(keyLink).toBeFocused();
    } catch (error) {
      const focus=await page.evaluate(()=>({
        windowFocused:document.hasFocus(),
        element:document.activeElement?.tagName,
        label:document.activeElement?.getAttribute('aria-label'),
        text:document.activeElement?.innerText?.trim().slice(0,60),
        type:document.activeElement?.getAttribute('type'),
      }));
      const controls=await model.locator('button, input, a[href]').evaluateAll(nodes=>nodes.map(node=>({
        element:node.tagName, label:node.getAttribute('aria-label') || node.textContent?.trim().slice(0,40),
        tabIndex:node.tabIndex, disabled:node.matches(':disabled'), visible:node.checkVisibility(),
        inert:Boolean(node.closest('[inert]')), width:Math.round(node.getBoundingClientRect().width),
      })));
      console.error('First-use keyboard focus',JSON.stringify({...focus,controls}));
      throw error;
    }
    await expect(keyLink).toHaveCSS('outline-style','solid');
    await openOnboardingConnection(model);
    const save=model.getByRole('button',{name:'保存并继续',exact:true});
    await expect(save).toBeEnabled({timeout:90000});

    // 1. Provider, then 2. the API address it reveals for custom providers.
    const provider=model.getByRole('combobox',{name:'提供商',exact:true});
    await expect(provider).toBeVisible();
    await provider.selectOption('custom');
    await expect(provider).toHaveValue('custom');
    const base=`http://127.0.0.1:${server.address().port}/v1`;
    const endpoint=model.getByLabel('API 地址',{exact:true});
    await endpoint.fill(base.replace('http://','')+'/chat/completions');
    await endpoint.press('Tab');
    await expect(endpoint).toHaveValue(base);

    // 3. Reading the catalog needs the API key; the probe reports the missing
    // key inline instead of submitting the form.
    const manual=model.getByLabel('模型名称',{exact:true});
    await expect(manual).toBeVisible();
    await model.getByRole('button',{name:'读取模型',exact:true}).click();
    await expect(model.getByText('请先填写 API Key',{exact:true})).toBeVisible();
    const key=model.getByLabel('API Key',{exact:true});
    await key.fill('onboarding-local-fixture');
    await expect(key).toHaveAttribute('type','password');
    await model.getByRole('button',{name:'显示 API Key',exact:true}).click();
    await expect(key).toHaveAttribute('type','text');
    await model.getByRole('button',{name:'隐藏 API Key',exact:true}).click();
    await expect(key).toHaveAttribute('type','password');

    // 4. Read the real catalog from the fixture endpoint and choose a model.
    await model.getByRole('button',{name:'读取模型',exact:true}).click();
    await expect(model.getByText('已读取 2 个模型',{exact:true})).toBeVisible({timeout:60000});
    const select=model.getByRole('combobox',{name:'选择模型',exact:true});
    await expect(select).toBeVisible();
    await expect(select.locator('option[value="onboarding-proof"]')).toHaveCount(1);
    // Reading the catalog must not silently replace a model that is absent from
    // it; the manual field keeps its value until a pick is made.
    await expect(select).toHaveValue('__custom__');
    await expect(manual).not.toHaveValue('');

    // Selecting a catalog model writes the value into the model field.
    await select.selectOption('onboarding-proof');
    await expect(select).toHaveValue('onboarding-proof');
    await expect(manual).toHaveCount(0);
    const card=model.locator('[data-model-profile-card]').first();
    await expect(card.locator('strong').first()).toHaveText('onboarding-proof');
    await select.selectOption('onboarding-proof-secondary');
    await expect(select).toHaveValue('onboarding-proof-secondary');
    await expect(card.locator('strong').first()).toHaveText('onboarding-proof-secondary');

    // 5. The manual branch stays available for models outside the catalog.
    await select.selectOption('__custom__');
    await expect(manual).toBeVisible();
    await expect(manual).toHaveValue('');
    await manual.fill('onboarding-proof-manual');
    await expect(manual).toHaveValue('onboarding-proof-manual');
    await expect(select).toHaveValue('__custom__');
    await select.selectOption('onboarding-proof');
    await expect(select).toHaveValue('onboarding-proof');
    await expect(manual).toHaveCount(0);
    await page.screenshot({path:screenshotPath,fullPage:true});

    // A missing model name blocks the step instead of advancing it.
    await select.selectOption('__custom__');
    await expect(manual).toHaveValue('');
    await save.click();
    await expect(model.getByRole('alert')).toHaveText('每个模型配置都需要填写模型名称');
    await expect(guide.locator('[data-onboarding-mode=cloud]')).toHaveCount(0);
    await select.selectOption('onboarding-proof');
    await expect(select).toHaveValue('onboarding-proof');
    await save.click();

    // 保存即完成：单步表单关闭引导，不再有独立的云端步骤。
    await expect(guide).toBeHidden({timeout:90000});
    if(!requests.includes('/v1/models')) throw new Error('Configured endpoint did not reach the actual model directory');
    return {officialWelcomeAbsent:true,officialRechargeAbsent:true,fullscreenModelSetupVerified:true,
      modelProviderSelected:true,endpointCompletionVerified:true,apiKeyRequirementVerified:true,
      apiKeyVisibilityVerified:true,requiredValidationVerified:true,modelCatalogReadVerified:true,
      modelSelectionVerified:true,manualModelNameVerified:true,quickstartGuideClosed:true,
      modelDirectoryReached:true};
  } finally { server.closeAllConnections(); await new Promise(done=>server.close(done)); }
}
