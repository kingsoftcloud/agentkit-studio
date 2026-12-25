import { strict as assert } from 'node:assert';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { build } from 'esbuild';
import { chromium, _electron as electron } from '@playwright/test';
const evidence=resolve('.artifacts/studio-captions');
await mkdir(evidence,{recursive:true});
const root=await mkdtemp(join(tmpdir(),'studio-dom-'));
const bundle=await build({entryPoints:['.qa/fixtures.mjs'],bundle:true,write:false,format:'iife',define:{'process.env.NODE_ENV':'"production"'}});
const local=process.platform!=='win32';
const app=local?await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true}):await electron.launch({
  executablePath:process.env.STUDIO_INSTALLED_APP,args:['--user-data-dir='+join(root,'electron')],
  env:{...process.env,DSH_HOME:join(root,'dsh'),AGENTKIT_HOME:join(root,'agentkit'),DSH_TELEMETRY_DISABLED:'1',AGENTKIT_TELEMETRY_DISABLED:'1'},timeout:120000});
let page;
try{
  page=local?await app.newPage({viewport:{width:1280,height:800}}):await app.firstWindow({timeout:120000});
  let win;
  page.on('pageerror',err=>console.log('page error',err.message.slice(0,100)));
  if(local){
    await page.route('http://127.0.0.1:8181/', route=>route.fulfill({contentType:'text/html',body:'<html></html>'}));
    await page.goto('http://127.0.0.1:8181/');
    await page.setContent('<html data-windows-titlebar><head><style>body{--dsw-specific-sidebar-fill:#eee;color-scheme:light;}</style></head><body></body></html>');
  }else{
    await page.getByText('AgentKit Studio',{exact:false}).first().waitFor({timeout:120000});
    const onboarding=page.getByRole('dialog',{name:'连接你的模型'});
    await onboarding.getByRole('button',{name:'稍后设置',exact:true}).click({timeout:60000});
    await onboarding.waitFor({state:'hidden'});
    win=await app.browserWindow(page);
    await win.evaluate(w=>{w.unmaximize();w.setSize(1180,760);w.center();w.show();w.focus();w.webContents.focus()});
    await page.waitForFunction(()=>document.documentElement.hasAttribute('data-windows-titlebar')&&navigator.windowControlsOverlay?.visible);
    console.log('Windows Electron',await app.evaluate(({app})=>app.getVersion()));
  }
  page.setDefaultTimeout(10000);
  const initial=await page.evaluate(()=>document.body.style.getPropertyValue('--studio-window-controls-fill'));
  await page.evaluate(bundle.outputFiles[0].text);
  const mount=mode=>page.evaluate(mode=>window.qaMount(mode),mode);
  const fixture=page.locator('main[data-studio-page="agents"]');
  const button=name=>fixture.getByRole('button',{name,exact:true});
  const dialog=fixture.getByRole('dialog');
  const check=async(name,type)=>{
    await page.waitForFunction(([type,initial])=>{
      const fill=document.body.style.getPropertyValue('--studio-window-controls-fill');
      return type==='base'?fill===initial:type==='drawer'?fill==='var(--studio-agent-panel)':fill.includes('--studio-agent-dim');
    },[type,initial]);
    const status=await page.evaluate(()=>{
      const probe=document.body.appendChild(document.createElement('i'));
      probe.style.backgroundColor='var(--studio-window-controls-fill,var(--dsw-specific-sidebar-fill))';
      const context=document.createElement('canvas').getContext('2d');
      const rgb=color=>{context.fillStyle=color;context.fillRect(0,0,1,1);return Array.from(context.getImageData(0,0,1,1).data.slice(0,3)).join(',')};
      const fill=rgb(getComputedStyle(probe).backgroundColor);
      probe.remove();
      const rect=navigator.windowControlsOverlay?.getTitlebarAreaRect();
      const drawer=document.querySelector('[data-studio-dialog-placement="right"]');
      const close=drawer?.querySelector('button')?.getBoundingClientRect();
      return {fill,drawer:drawer&&rgb(getComputedStyle(drawer).backgroundColor),close:close?.top,bar:rect?.height,controls:rect&&innerWidth-rect.right};
    });
    console.log(name,status);
    if(type==='drawer'){
      assert.equal(status.fill,status.drawer);
      assert.ok(status.close>=(status.bar||30));
    }
    if(!local){
      const {x,y,width,height}=await win.evaluate(w=>w.getBounds());
      const zoom=await page.evaluate(()=>devicePixelRatio);
      assert.ok(status.controls>0&&status.bar>0);
      await page.waitForTimeout(600);
      const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-File','.qa/screen.ps1',String(Math.round(x*zoom)),String(Math.round(y*zoom)),String(Math.round(width*zoom)),String(Math.round(height*zoom)),String(Math.round(status.controls*zoom)),String(Math.round(status.bar*zoom)),join(evidence,name+'.png')]);
      const actual=JSON.parse(stdout);
      const expected=status.fill.match(/\d+/g).slice(0,3).map(Number);
      console.log('native controls RGB',actual,'expected',expected);
      assert.ok(actual.every((channel,i)=>Math.abs(channel-expected[i])<=8),name+' native titlebar mismatch');
    }
  };
  await check('original','base');
  await mount('create');
  await dialog.getByText('实例资源').waitFor();
  assert.doesNotMatch(await dialog.innerText(),/runtime-qa|example-model|运行时版本|执行权限/);
  assert.match(await dialog.innerText(),/预发环境.*cn-beijing-6/);
  assert.ok(await button('确认发布').isDisabled());
  await dialog.getByRole('checkbox').check();
  assert.ok(await button('确认发布').isEnabled());
  await check('first','modal');
  await button('取消').click();
  await mount('update');
  await dialog.getByText('原地全量更新').waitFor();
  assert.match(await dialog.innerText(),/example-model/);
  await dialog.getByRole('checkbox').check();
  await button('确认发布').click();
  await page.getByText('正在发布 · 核对生效').waitFor();
  await page.evaluate(()=>window.state='unknown');
  await button('核对部署结果').click();
  await page.locator('.ak-publication-header').getByText('发布成功').waitFor();
  assert.deepEqual(await page.evaluate(()=>[window.writes,window.checks]),[1,1]);
  await button('查看日志').first().click();
  await check('log','drawer');
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  await check('closed','base');
  await mount('trace');
  await button('trace-1').click();
  await check('trace','drawer');
  await page.keyboard.press('Escape');
  await check('trace-closed','base');
  await mount('turn');
  await button('查看异常 Turn').click();
  await button('读取并查看').click();
  await dialog.getByText('云端 Turn 详情').waitFor();
  await check('turn','drawer');
  await button('关闭').click();
  await mount('span');
  await button('root').click();
  await dialog.waitFor();
  await check('span','modal');
  await page.keyboard.press('Escape');
  await check('restored','base');
  await mount('create');
  if(local)await page.setViewportSize({width:540,height:460});
  else await win.evaluate(w=>{w.setSize(680,560);w.center()});
  await dialog.getByText('实例资源').waitFor();
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await dialog.getByRole('checkbox').check();
  await button('取消').click();
  await check('narrow-closed','base');
  console.log('PASS publication, recovery, log, Trace, Turn, Span and narrow window');
}catch(err){
  if(page)await page.screenshot({path:join(evidence,'failure.png')}).catch(()=>{});
  throw err;
}finally{await app.close()}
