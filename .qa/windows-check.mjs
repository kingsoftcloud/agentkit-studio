import assert from 'node:assert/strict';

import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const root=await mkdtemp(join(tmpdir(),'studio-qa-'));
const marker='codex-check-'+randomUUID();
const model='studio-loopback';
let requests=0;
const fixture=createServer(async(req,res)=>{
  const chunks=[];
  for await(const chunk of req) chunks.push(chunk);
  if(req.method==='GET'){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({data:[{id:model,object:'model'}]}));return}
  requests++;
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  const frame={id:'resp-qa',object:'response',created_at:1,model,status:'in_progress',output:[]};
  let sequence_number=0;
  const event=(type,data)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,sequence_number:sequence_number++,...data})+'\n\n');
  const part={type:'output_text',text:marker,annotations:[]};
  const item={id:'msg-qa',type:'message',role:'assistant',status:'completed',content:[part]};
  event('response.created',{response:frame});
  event('response.output_item.added',{output_index:0,item:{...item,status:'in_progress',content:[]}});
  event('response.content_part.added',{output_index:0,item_id:item.id,content_index:0,part:{...part,text:''}});
  event('response.output_text.delta',{output_index:0,item_id:item.id,content_index:0,delta:marker});
  event('response.output_text.done',{output_index:0,item_id:item.id,content_index:0,text:marker});
  event('response.content_part.done',{output_index:0,item_id:item.id,content_index:0,part});
  event('response.output_item.done',{output_index:0,item});
  event('response.completed',{response:{...frame,status:'completed',output:[item],usage:{input_tokens:32,output_tokens:8,total_tokens:40}}});
  res.end();
});
await new Promise(done=>fixture.listen(0,'127.0.0.1',done));
let app;
const diagnostics=async(_app,{root,baseUrl,model,marker,mode})=>{
    const path=process.getBuiltinModule('node:path');
    const fs=process.getBuiltinModule('node:fs');
    const {spawn}=process.getBuiltinModule('node:child_process');
    const req=process.getBuiltinModule('node:module').createRequire(path.join(process.resourcesPath||process.cwd(),'app.asar','dsh','package.json'));
    const plugin=mode==='installed'?path.join(process.resourcesPath,'app.asar','dsh','node_modules','@kingsoftcloud','agentkit-studio'):process.cwd();
    const {resolveCodexCommand}=req(path.join(plugin,'src','providers','codex-command.mjs'));
    const cmd=resolveCodexCommand();
    const native=cmd.executable.toLowerCase().endsWith('codex.exe') && !cmd.executable.includes('app.asar\\') && fs.existsSync(cmd.executable);
    if(!native)throw Error('Installed Codex binary is not executable outside the ASAR');
    const {createCodexRuntime}=req(path.join(plugin,'src','providers','codex-runtime.mjs'));
    const logs=[];
    const spawnImpl=(exe,args,opts)=>{
      const child=spawn(exe,args,opts);
      child.stderr.on('data',x=>logs.push(String(x).slice(0,650)));
      child.on('exit',(code,signal)=>logs.push('exit '+code+' '+signal));
      return child;
    };
    const runtime=createCodexRuntime({spawnImpl,cwd:root,env:{CODEX_HOME:path.join(root,'codex')},sandbox:'read-only',timeoutMs:90000,startupTimeoutMs:35000});
    let text='';
    try{
      for await (const event of runtime.stream({model,input:'Reply with the verification marker.',systemPrompt:'Respond with one sentence.',modelProvider:{api:'responses',baseUrl,apiKey:'isolated-fixture-key'}}))if(event.type==='text')text+=event.text;
    }catch(error){
      await new Promise(resolve=>setTimeout(resolve,200));
      return {error:error.code,logs:logs.join('').slice(-1300).replaceAll(/(api_key|token|secret|authorization|password)[^,\r\n]*/ig,'[redacted]')};
    }
    return {native,reply:text.includes(marker)};
};
try{
  const mode=process.env.STUDIO_INSTALLED_APP?'installed':'quick';
  if(mode==='installed'){
  const { _electron:electron }=await import('@playwright/test');
  app=await electron.launch({executablePath:process.env.STUDIO_INSTALLED_APP,args:['--user-data-dir='+join(root,'electron')],env:{...process.env,DSH_HOME:join(root,'dsh'),AGENTKIT_HOME:join(root,'agentkit'),DSH_TELEMETRY_DISABLED:'1',AGENTKIT_TELEMETRY_DISABLED:'1'},timeout:120000});
  const page=await app.firstWindow({timeout:120000});
  await page.getByText('AgentKit Studio',{exact:false}).first().waitFor({timeout:90000});
  console.log('installed Electron started');
  }
  const params={root,marker,model,mode,baseUrl:'http://127.0.0.1:'+fixture.address().port+'/v1'};
  let result=app?await app.evaluate(diagnostics,params):await diagnostics(null,params);
  console.log('Test result',result,requests);
  if(result.error){
    await mkdir(join(root,'codex'),{recursive:true});
    result=app?await app.evaluate(diagnostics,params):await diagnostics(null,params);
    console.log('With initialized profile',result,requests);
  }
  assert.ok(result.native&&result.reply&&requests>0);
  console.log(JSON.stringify({installedWindows:mode==='installed',actualCodex:true,loopbackModel:true,requests,...result}));
}finally{await app?.close();fixture.closeAllConnections();fixture.close()}
