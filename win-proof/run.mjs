import {build} from 'esbuild'
import {mkdirSync,existsSync,copyFileSync,renameSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {execFileSync} from 'node:child_process'
import assert from 'node:assert/strict'
import asar from '@electron/asar'
import {_electron as electron,expect} from '@playwright/test'
import {verifyStudioOnboarding} from '../scripts/verify-studio-onboarding-ui.mjs'
const root='D:/StudioProof', dir=join(root,'resources/app'), archive=dir+'.asar', output=resolve('evidence')
mkdirSync(output,{recursive:true})
const bundle=await build({entryPoints:['win-proof/fixture.mjs'],platform:'browser',bundle:true,write:false,define:{'process.env.NODE_ENV':'"production"'}})
const files=asar.listPackage(archive).map(s=>s.replaceAll('\\','/'))
const clients=files.filter(s=>s.endsWith('/@kingsoftcloud/agentkit-studio/dist/client.js'))
console.log('testing desktop components', clients,files.filter(s=>s.endsWith('/preload-app.cjs')))
assert(clients.length)
asar.extractAll(archive,dir)
for(const file of clients)copyFileSync('dist/client.js',join(dir,file))
assert(existsSync(join(dir,'lib/preload-app.cjs')))
await build({entryPoints:['.artifacts/host/apps/desktop/src/preload-app.ts'],platform:'node',bundle:true,format:'cjs',external:['electron'],outfile:join(dir,'lib/preload-app.cjs')})
renameSync(archive,archive+'.original')
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=> !/(?:KEY|SECRET|TOKEN|PASSWORD|CERTUM|PSMODULEPATH)/i.test(key)))
const app=await electron.launch({executablePath:join(root,'AgentKit Studio.exe'),args:['--user-data-dir=D:/WindowsProofUser','--lang=zh-CN'],env:{...env,DSH_HOME:'D:/WindowsProofDSH',AGENTKIT_HOME:'D:/WindowsProofAgentKit',DSH_TELEMETRY_DISABLED:'1'},timeout:90000})
let page
try{
 page=await app.firstWindow({timeout:90000})
 page.on('pageerror',e=>console.log('renderer:',e.message.slice(0,200)))
 await expect(page.locator('body')).toContainText('AgentKit Studio',{timeout:90000})
 const win=await app.browserWindow(page)
 const handle=await win.evaluate(w=>{w.show();w.focus();w.setSize(1200,800);w.center();w.webContents.focus();return w.getNativeWindowHandle().readUInt32LE(0)})
 const info=await app.evaluate(({app,ipcMain})=>{globalThis.colors=[];ipcMain.on('dsh-desktop:windows-appearance',(_,lang,bg,fg)=>globalThis.colors.push({bg,fg}));return {os:process.platform,version:app.getVersion(),electron:process.versions.electron}})
 console.log('installed:',info)
 assert.equal(info.version,'0.3.0-rc.2.20261223.1')
 await verifyStudioOnboarding(page,resolve('onboarding.png'))
 await page.waitForSelector('html[data-windows-titlebar]')
 await page.evaluate(bundle.outputFiles[0].text)
 const publish=page.locator('[data-studio-agent-workbench]').getByRole('button',{name:'发布至云端',exact:true})
 await publish.waitFor({timeout:12000})
 const shot=async name=>{
   await page.waitForTimeout(650)
   execFileSync('powershell.exe',['-NoProfile','-File',resolve('win-proof/capture.ps1'),'-HandleValue',String(handle),'-File',join(output,name+'.png')])
   console.log(name,await app.evaluate(()=>globalThis.colors.at(-1)))
 }
 const modal=page.getByRole('dialog',{name:'确认发布至云端'})
 const accept=modal.getByRole('button',{name:'确认发布',exact:true})
 const inspect=async name=>{
  await expect(modal.getByRole('checkbox')).toBeVisible()
  await expect(accept).toBeDisabled()
  await expect(modal).not.toContainText('尚未部署')
  await shot(name)
  const state=await modal.evaluate(d=>{const r=document.querySelector('.ak-workbench-back').getBoundingClientRect()
   return {titleMasked:document.elementFromPoint(r.left+6,r.top+8)?.classList.contains('studio-dialog-backdrop'),top:d.getBoundingClientRect().top,overflow:d.scrollWidth-d.clientWidth}})
  console.log(name,state)
  assert(state.titleMasked && state.top>=40 && state.overflow===0)
  await modal.getByRole('checkbox').check()
  await expect(accept).toBeEnabled()
 }
 await shot('initial')
 await publish.click()
 await inspect('light')
 await page.keyboard.press('Escape')
 await expect(modal).toHaveCount(0)
 await shot('restored')
 await publish.click()
 await page.evaluate(()=>{document.body.setAttribute('data-ds-dark-theme','');document.body.style.colorScheme='dark'})
 await inspect('dark')
 await modal.getByRole('button',{name:'关闭',exact:true}).click()
 await expect(modal).toHaveCount(0)
 await shot('dark-restored')
 const colors=await app.evaluate(()=>globalThis.colors)
 assert(colors.length>=4)
 await win.evaluate(w=>w.maximize())
 await expect.poll(()=>win.evaluate(w=>w.isMaximized())).toBe(true)
 await win.evaluate(w=>w.unmaximize())
 await expect.poll(()=>win.evaluate(w=>w.isMaximized())).toBe(false)
 await win.evaluate(w=>w.minimize())
 await expect.poll(()=>win.evaluate(w=>w.isMinimized())).toBe(true)
 await win.evaluate(w=>w.restore())
 await expect.poll(()=>win.evaluate(w=>w.isMinimized())).toBe(false)
 writeFileSync(join(output,'report.json'),JSON.stringify({info,colors,minimizeRestore:true,maximizeRestore:true},null,2))
} catch(e){await page?.screenshot({path:join(output,'failure.png'),timeout:5000}).catch(()=>{});throw e}
finally{await app.close()}
