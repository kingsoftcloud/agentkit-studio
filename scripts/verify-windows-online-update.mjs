/** Drive an installed baseline through the public feed, native download, installer and automatic restart. */
import { _electron as electron, expect } from '@playwright/test';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { parseArgs, promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import asar from '@electron/asar';
import { selectQualificationChannel } from './installed-update-successor.mjs';
import { openOnboardingConnection } from './verify-studio-onboarding-ui.mjs';
import { DEFAULT_RELEASE_CHANNEL } from '../src/desktop-release-channels.mjs';
import { feedObjectKey, verifyMirroredFeed } from '../src/desktop-release-feed.mjs';
import { nativeDownloadEvidence } from '../src/desktop-update-evidence.mjs';
import { assertCandidateRequested, candidateKey, directUpdaterToCandidate, identifyFeed } from './stable-candidate-feed.mjs';

if (process.platform !== 'win32') throw new Error('Native Windows updater qualification requires Windows');
if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_OS !== 'Windows') throw new Error('Native default-profile update qualification requires a disposable Windows Actions Runner');
const { values } = parseArgs({ options: { ...Object.fromEntries(['baseline', 'version', 'channel', 'output'].map(key=>[key,{type:'string'}])), 'allow-full-fallback':{type:'boolean',default:false}, staged:{type:'boolean'} } });
const executablePath = resolve(values.baseline), targetVersion=values.version;
const channel = values.channel ?? DEFAULT_RELEASE_CHANNEL;
if (!['stable', 'develop'].includes(channel)) throw new Error('Expected a stable or develop channel');
const origin = 'https://agentkit.ks3-cn-beijing.ksyuncs.com';
if (values.staged && (channel !== 'stable' || values['allow-full-fallback'])) throw new Error('Staged updates require a stable differential check');
const key = values.staged ? candidateKey('win-x64', targetVersion) : feedObjectKey({ layout: 'studio', channel, target: 'win-x64' });
const response = await fetch(new URL(key, origin), { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(60000) });
if (!response.ok) throw new Error(`Public ${channel} feed is unavailable: ${response.status}`);
const feedBytes = await response.text();
const feed = values.staged ? identifyFeed(feedBytes, 'win-x64', targetVersion)
  : verifyMirroredFeed(feedBytes, { expectedVersion: targetVersion, storageOrigin: origin });
const prefix = `${origin}/studio/${encodeURIComponent(targetVersion)}/`;
const paths = channel === 'develop' ? ['', 'develop/'] : [''];
if (!paths.some(path => feed.binaryUrl === prefix + path + 'AgentKit-Studio-win-x64.exe')) throw new Error('Unexpected public installer path');
const publicInstaller = await fetch(feed.binaryUrl, { method: 'HEAD', signal: AbortSignal.timeout(60000) });
const fullBytes=Number(publicInstaller.headers.get('content-length'));
if (!publicInstaller.ok || fullBytes !== feed.size) throw new Error('Public target installer size is unavailable');
// NSIS can relaunch through Explorer, which does not inherit test overrides.
// Exercise the real user directories in this disposable Runner.
const evidence = resolve(values.output), home=join(homedir(),'.dsh'), journals=join(evidence,'journals');
await mkdir(home,{recursive:true}); await mkdir(journals,{recursive:true});
const environment=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/(KEY|SECRET|TOKEN|PASSWORD|CERTUM|PSMODULEPATH)/i.test(name)));
delete environment.DSH_HOME; delete environment.AGENTKIT_HOME;
Object.assign(environment,{DSH_TELEMETRY_DISABLED:'1',DSH_DESKTOP_UPDATE_JOURNAL_DIR:journals});
const reply='Windows upgrade marker saved.';
const server=createServer((request,response)=>{
 request.resume();
 const path=new URL(request.url,'http://127.0.0.1').pathname;
 if(path==='/v1/models') {response.setHeader('Content-Type','application/json');response.end(JSON.stringify({object:'list',data:[{id:'upgrade-proof',object:'model'}]}));return;}
 response.setHeader('Content-Type','text/event-stream');
 if (path==='/v1/responses') {
  let sequence=0;
  const send=(type,fields)=>response.write(`event: ${type}\ndata: ${JSON.stringify({type,sequence_number:sequence++,...fields})}\n\n`);
  const frame={id:'resp-proof',object:'response',created_at:1,model:'upgrade-proof',status:'in_progress',output:[]};
  const part={type:'output_text',text:reply,annotations:[]};
  const item={id:'msg-proof',type:'message',role:'assistant',status:'completed',content:[part]};
  const contentIndex={output_index:0,item_id:item.id,content_index:0};
  send('response.created',{response:frame});
  send('response.output_item.added',{output_index:0,item:{...item,status:'in_progress',content:[]}});
  send('response.content_part.added',{...contentIndex,part:{...part,text:''}});
  send('response.output_text.delta',{...contentIndex,delta:reply});
  send('response.output_text.done',{...contentIndex,text:reply});
  send('response.content_part.done',{...contentIndex,part});
  send('response.output_item.done',{output_index:0,item});
  send('response.completed',{response:{...frame,status:'completed',output:[item],usage:{input_tokens:17,output_tokens:5,total_tokens:22}}});
  response.end();
  return;
 }
 for(const payload of [{id:'upgrade-proof',object:'chat.completion.chunk',model:'upgrade-proof',created:1,choices:[{index:0,delta:{role:'assistant',content:reply},finish_reason:null}]},{id:'upgrade-proof',object:'chat.completion.chunk',model:'upgrade-proof',created:1,choices:[{index:0,delta:{},finish_reason:'stop'}]}]) response.write('data: '+JSON.stringify(payload)+'\n\n');
 response.end('data: [DONE]\n\n');
});
await new Promise(done=>server.listen(0,'127.0.0.1',done));
await writeFile(join(home,'upgrade-retention-marker.txt'),'retained across native Windows update\n');
const app=await electron.launch({executablePath,cwd:dirname(executablePath),env:environment,timeout:120000});
// Windows may relaunch from the packaging/runtime bootstrap. Journal receipts
// belong to the actual Electron main process, rather than the launcher handle.
const launcherPid=app.process().pid;
const baselinePid=await app.evaluate(()=>process.pid);
environment.STUDIO_UPDATE_BASELINE_PID=String(baselinePid);
let updaterLog='';
for(const stream of [app.process().stdout,app.process().stderr]) stream?.on('data',bytes=>{updaterLog=(updaterLog+bytes.toString()).slice(-1024*1024);});
let confirming=false, successor=false, page;
try {
 if (values.staged) await directUpdaterToCandidate(app, 'win-x64', targetVersion, evidence);
 page=await app.firstWindow({timeout:120000});
 page.on('pageerror',error=>console.log('Isolated baseline renderer error: '+error.message));
 await expect(page.locator('body')).toContainText('AgentKit Studio',{timeout:120000});
 await expect(page.getByRole('button',{name:/^(智能体|Agents)$/})).toBeVisible({timeout:30000});
 const before=await app.evaluate(({app})=>app.getVersion());
 if(before===targetVersion) throw new Error('Updater baseline is already the target version');
 const guide=page.locator('.agentkit-credential-onboarding-content');
 await expect(guide).toBeVisible({timeout:120000});
 await expect(page.locator('[data-desktop-onboarding]')).toHaveCount(0);
 const baseUrl=`http://127.0.0.1:${server.address().port}/v1`;
 const quickstart=guide.locator('.agentkit-onboarding-card');
 if (await quickstart.isVisible()) {
  // The Figma onboarding card can register a custom provider and save its first
  // model in one transaction. The custom tab now exposes API 地址 and API Key as
  // separate fields, plus the supplier name and API protocol.
  await openOnboardingConnection(quickstart);
  await quickstart.getByLabel('供应商名称',{exact:true}).fill('Windows Update Qualification');
  await quickstart.getByLabel('API 协议',{exact:true}).selectOption('openai-chat');
  await quickstart.getByLabel('API 地址',{exact:true}).fill(baseUrl);
  await quickstart.getByLabel('API Key',{exact:true}).fill('qualification-local-only');
  await quickstart.getByLabel('模型 ID',{exact:true}).fill('upgrade-proof');
  const save=quickstart.getByRole('button',{name:'保存并检查',exact:true});
  await expect(save).toBeEnabled({timeout:90000});
  await save.click();
  await expect(guide).toBeHidden({timeout:90000});
 } else {
  // Older baselines use full model settings to register the native DSH provider.
  await guide.getByRole('button',{name:/^(打开完整设置|前往完整设置|开始设置|去配置模型凭证)$/}).click();
  await expect(guide).toBeHidden({timeout:30000});
  // Configure through the installed product's settings. A Studio config file
  // alone does not register the native DSH provider/model preference namespace.
  const models=page.locator('[data-studio-model-settings]');
  await expect(models.getByRole('button',{name:'保存配置',exact:true})).toBeEnabled({timeout:90000});
  const addProvider=models.getByRole('button',{name:/添加提供商/});
  if (await addProvider.isVisible()) {
   const providerName='Windows Update Qualification';
   await addProvider.click();
   const editor=models.locator('[data-model-provider-editor]');
   await editor.getByLabel('提供商类型',{exact:true}).selectOption('custom');
   await editor.getByLabel('提供商名称',{exact:true}).fill(providerName);
   await editor.getByLabel('API 地址',{exact:true}).fill(baseUrl);
   await editor.getByLabel('API Key',{exact:true}).fill('qualification-local-only');
   await editor.getByLabel('手动填写模型 ID',{exact:true}).fill('upgrade-proof');
   await editor.getByRole('button',{name:'添加',exact:true}).click();
   await models.getByRole('button',{name:'保存提供商和 1 个模型',exact:true}).click();
   await expect(editor).toBeHidden({timeout:90000});
   const model=models.locator('[data-model-row]').filter({hasText:'upgrade-proof'});
   if (!(await model.isVisible())) await models.getByRole('button',{name:new RegExp(providerName)}).click();
   await model.click();
   const setDefault=models.getByRole('button',{name:'设为默认',exact:true});
   if (await setDefault.isVisible()) {
    await setDefault.click();
    await models.getByRole('button',{name:'保存配置',exact:true}).click();
    await expect(models).toContainText(/模型配置已保存|已保存多个模型配置/,{timeout:90000});
   }
  } else {
   await models.getByRole('combobox',{name:/^提供商/}).first().selectOption('custom');
   await models.getByLabel('模型名称',{exact:true}).first().fill('upgrade-proof');
   await models.getByLabel('API 地址',{exact:true}).first().fill(baseUrl);
   await models.getByLabel(/^API Key/).first().fill('qualification-local-only');
   await models.getByRole('button',{name:'保存配置',exact:true}).click();
   await expect(models).toContainText(/模型配置已保存|已保存多个模型配置/,{timeout:90000});
  }
  await page.keyboard.press('Escape');
  await expect(models).toBeHidden({timeout:30000});
 }
 // The global New session action opens an inert workspace picker. Create a
 // retained Session using the default workspace's own new-session action.
 await page.getByRole('treeitem').filter({hasText:/Default workspace|默认工作区/}).first().hover();
 await page.getByRole('button',{name:/New session in|中新建会话/}).first().click();
 const composer=page.locator('[contenteditable="true"]').first();
 await expect(composer).toBeVisible({timeout:30000});
 await composer.fill('Windows upgrade marker: retain this conversation after restarting.');
 await composer.press('Enter');
 await expect(page.locator('body')).toContainText('Windows upgrade marker saved.',{timeout:120000});
 await page.screenshot({path:join(evidence,'windows-before-update.png'),fullPage:true});
 await page.evaluate(selectQualificationChannel, channel);
 await page.evaluate(()=>{window.__studioUpdatePromptSettled=false;void window.dshDesktop.updates.open().finally(()=>{window.__studioUpdatePromptSettled=true;});});
 let readyOpened=false;
 const deadline=Date.now()+900000;
 while(Date.now()<deadline) {
  for(const dialog of app.windows()) {
   if(dialog.url()!=='dsh-app://shell/update-dialog.html') continue;
   const view=await dialog.evaluate(()=>window.dshUpdateDialog.status()).catch(()=>null);
   if(!view) continue;
   const download=view.buttons.findIndex(name=>/Download update|下载更新/.test(name));
   if(download>=0) {await dialog.screenshot({path:join(evidence,'windows-update-available.png')});await dialog.evaluate(index=>window.dshUpdateDialog.status().then(view=>window.dshUpdateDialog.respond(view.revision,index)),download);continue;}
   if(view.message.includes(targetVersion) && /ready to install|准备就绪/.test(view.message)) {
    if(values.staged) await assertCandidateRequested(app,'win-x64',targetVersion);
    confirming=true; await dialog.screenshot({path:join(evidence,'windows-update-ready.png')});
    await dialog.evaluate(()=>window.dshUpdateDialog.status().then(view=>window.dshUpdateDialog.respond(view.revision,0))).catch(()=>{});
    break;
   }
   if(/Could not|失败|Cannot find channel|404/.test(view.message)) throw new Error('Native updater displayed a failure');
  }
  if(confirming) break;
  // Download completion updates the button to Ready; the native UI requires
  // another open action to display installation confirmation.
  const native=await page.evaluate(async()=>({state:await window.dshDesktop.updates.status(),settled:window.__studioUpdatePromptSettled}));
  if(native.state.phase==='ready' && native.settled && !readyOpened) {
   readyOpened=true; await page.evaluate(()=>{void window.dshDesktop.updates.open();});
  }
  await new Promise(done=>setTimeout(done,500));
 }
 if(!confirming) throw new Error('Native signed update was not downloaded and confirmed');
 // Observe a new native window without launching it or requiring an inherited
 // diagnostic environment variable. The helper also verifies rendered data.
 await promisify(execFile)('powershell.exe',['-NoProfile','-File',fileURLToPath(new URL('./verify-windows-updated-app.ps1',import.meta.url)),'-AppPath',executablePath,'-Evidence',evidence,'-RetainedText','Windows upgrade'],{env:environment,timeout:240000});
 successor=true;
 const installed=JSON.parse(asar.extractFile(join(dirname(executablePath),'resources','app.asar'),'package.json'));
 if(installed.version!==targetVersion) throw new Error('Installed bytes are not the feed target');
 if(await readFile(join(home,'upgrade-retention-marker.txt'),'utf8')!=='retained across native Windows update\n') throw new Error('Shared DSH data was not retained');
 const states=(await Promise.all((await readdir(journals)).filter(name=>name.endsWith('.jsonl')).map(async name=>(await readFile(join(journals,name),'utf8')).trim().split('\n').filter(Boolean).map(line=>JSON.parse(line))))).flat().filter(state=>state.pid===baselinePid);
 const downloadEvidence=nativeDownloadEvidence({log:updaterLog,states,fullBytes});
 await writeFile(join(evidence,'windows-online-update.json'),JSON.stringify({downloadEvidence,channel,baselineVersion:before,targetVersion,baselinePid,launcherPid,realPublicFeed:!values.staged,stagedFeed:values.staged?feed:undefined,nativeDownload:true,nativeInstallConfirmed:true,automaticRestart:true,sharedDataRetained:true,conversationVisibleAfterRestart:true,updatedIdentity:installed.name},null,2));
 if(!values['allow-full-fallback'] && downloadEvidence.kind!=='native-differential') throw new Error('Real differential qualification failed: '+downloadEvidence.kind);
} catch(error) {
 await page?.screenshot({path:join(evidence,'windows-update-failure.png'),fullPage:true}).catch(()=>{});
 // This clean Runner uses only the local fixture credential. Preserve startup
 // diagnostics without retaining its configuration file or request headers.
 const diagnostics=updaterLog.split('\n').filter(line=>/error|warn|plugin|agentkit|profile/i.test(line)).slice(-60).map(line=>line.replaceAll('qualification-local-only','[fixture credential]'));
 await writeFile(join(evidence,'windows-update-failure.json'),JSON.stringify({message:error.message,diagnostics},null,2));
 throw error;
} finally {
 if(!confirming) await app.close().catch(()=>{});
 server.closeAllConnections(); await new Promise(done=>server.close(done));
}
