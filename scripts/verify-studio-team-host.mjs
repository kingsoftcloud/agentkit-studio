/** Current DSH Host acceptance for Studio teams; uses a controlled local model. */
import assert from 'node:assert/strict';
import { DEFAULT_KSYUN_MODEL } from '../src/model-route.mjs';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {readFile,mkdir,mkdtemp,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
assert.ok(process.env.AGENTKIT_DSH_ROOT && process.env.DSH_HOME && process.env.STUDIO_VERIFY_PROFILE, 'Set AGENTKIT_DSH_ROOT, DSH_HOME and STUDIO_VERIFY_PROFILE to an isolated installed profile');
const source=resolve(process.env.AGENTKIT_DSH_ROOT), home=await mkdtemp(join(tmpdir(),'studio-dsh-teams-'));
const profile=process.env.STUDIO_VERIFY_PROFILE;
const installed=join(process.env.DSH_HOME,'profiles',profile,'node_modules/@kingsoftcloud/agentkit-studio');
const {mountStudioHost}=await import(pathToFileURL(join(installed,'src/host/bootstrap.mjs')));
const {syncPortableModelProfiles}=await import(pathToFileURL(join(installed,'src/portable-model-bridge.mjs')));
const require=createRequire(join(source,'apps/cli/package.json'));
const {loadLayeredEnv}=await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-app-boot')));
const {runProfile}=await import(pathToFileURL(join(source,'apps/cli/lib/profile-boot.js')));
const report={evidence:'studio-team-activation-catalog-and-direct-inbox-controlled-model',dshVersion:require('./package.json').version,passed:false,checks:[]};
let modelCalls=0,messageCalls=0,spawnCalls=0,running,fiber,origin,cookie,launchUrl,fallbackSpawn=false;
const server=createServer(async(req,res)=>{
 let raw='';for await(const chunk of req)raw+=chunk;
 const body=JSON.parse(raw);modelCalls++;const all=JSON.stringify(body.messages),system=JSON.stringify(body.messages.filter(x=>x.role==='system'||x.role==='developer'));
 let text='Team validation',tool;
 const tools=(body.tools||[]).map(x=>x.function?.name);
 const user=body.messages.filter(x=>x.role==='user').map(x=>JSON.stringify(x.content)).join('\n');
 if(tools.includes('send_message')&&system.includes('TEAM_PROBE_MEMBER')){
  if(!body.messages.some(x=>x.role==='tool')){tool={name:'send_message',arguments:JSON.stringify({agent:'lead',message:'TEAM_RESULT_42'})};messageCalls++;}
  else text='MEMBER_COMPLETE_42';
 } else if(user.includes('TEAM_TASK')){
  if(user.includes('TEAM_RESULT_42'))text='TEAM_FINAL_42';
  else if(!body.messages.some(x=>x.role==='tool')&&tools.includes('spawn_teammate')){tool={name:'spawn_teammate',arguments:JSON.stringify({name:'checker',prompt:'计算17+25，并向lead发送TEAM_RESULT_42。'})};spawnCalls++;fallbackSpawn=true;}
  else if(!body.messages.some(x=>x.role==='tool')&&tools.includes('send_message'))tool={name:'send_message',arguments:JSON.stringify({agent:'checker',message:'计算17+25，并向lead发送TEAM_RESULT_42。'})};
  else tool={name:'wait_agent',arguments:'{"timeout_ms":10000}'};
 }
 if(modelCalls>35){res.writeHead(429);res.end('{}');return;}
 res.writeHead(200,{'content-type':'text/event-stream'});
 const delta=tool?{tool_calls:[{index:0,id:'call_'+modelCalls,type:'function',function:tool}]}:{content:text};
 res.end('data: '+JSON.stringify({id:'team_'+modelCalls,choices:[{index:0,delta,finish_reason:tool?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
});
server.listen(0,'127.0.0.1');await once(server,'listening');
// Keep the local Team proof on the same default model name as the product
// configuration.  The endpoint is still a loopback fixture, so this exercises
// model selection and routing without depending on a live model credential.
const profiles=[{id:'default',modelName:DEFAULT_KSYUN_MODEL,provider:'openai-compatible',baseUrl:`http://127.0.0.1:${server.address().port}/v1`,credentialName:'TEAM_FIXTURE_KEY',enabled:true,default:true}];
// DSH consults its credential service when listing available models. Supply the
// same loopback fixture key to its launch environment and Studio's local store.
process.env.TEAM_FIXTURE_KEY='synthetic-fixture';
await writeFile(join(home,'config.yaml'),JSON.stringify({modelProfiles:profiles,modelProfileKeys:{TEAM_FIXTURE_KEY:process.env.TEAM_FIXTURE_KEY}}),{mode:0o600});
const overlay=join(home,'overlay.yml');await writeFile(overlay,'- id: agentkit-studio\n  disabled: true\n');
const stdout=process.stdout.write.bind(process.stdout);let launch='';
process.stdout.write=(chunk,...args)=>{launch=(launch+String(chunk)).slice(-8000);launchUrl=launch.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+)/)?.[1]||launchUrl;args.find(x=>typeof x==='function')?.();return true;};
async function rpc(method,payload={}){
 let lastError;
 for(let attempt=0;attempt<4;attempt++){
  const response=await fetch(origin+'/agentkit',{method:'POST',headers:{cookie,origin,'content-type':'application/json'},body:JSON.stringify({method,payload,rpcId:method}),signal:AbortSignal.timeout(method==='teams/start'?30000:15000)});
  const text=await response.text();
  if(response.status===400&&text.trim()===''){lastError=new Error(`RPC ${method} is not ready (HTTP 400)`);await new Promise(resolve=>setTimeout(resolve,250));continue;}
  let result;try{result=JSON.parse(text).result;}catch{throw new Error(`RPC ${method} returned HTTP ${response.status}: ${text.slice(0,500) || '<empty>'}`);}if(!result.ok)throw Object.assign(new Error(result.error.message),{code:result.error.code});return result.value;
 }
 throw lastError;
}
try{
 running=await runProfile({profile,environment:loadLayeredEnv('dsh',source),patchFiles:[overlay],args:['--no-open','--host','127.0.0.1','--port','0']});
 assert.ok(launchUrl);origin=new URL(launchUrl).origin;const login=await fetch(launchUrl,{redirect:'manual'});cookie=login.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ');
 await syncPortableModelProfiles({settings:running.ctx.get('settings'),profiles});await running.ctx.loader.await();
 fiber=await running.ctx.plugin({name:'studio-team-upgrade-proof',inject:['connection','webServer','credentials','loader'],async apply(ctx){
  await mountStudioHost(ctx,{env:{AGENTKIT_HOME:home,CODEX_HOME:join(home,'codex')},configurationHome:home});
 }});
 assert.equal(fiber.state,2);
 const agents=[];
 for(const role of ['LEAD','MEMBER'])agents.push(await rpc('agents/create-local',{name:'PROBE '+role,runtimeType:'dsh-native',spec:{instructions:{system:'TEAM_PROBE_'+role},bindings:{modelProfileId:profiles[0].id}}}));
 const team=await rpc('teams/save',{name:'Team activation catalog validation',leadAgentId:agents[0].metadata.id,members:[{name:'checker',label:'验算员',agentId:agents[1].metadata.id,instructions:'计算并向lead发送报告'}]});
 const run=await rpc('teams/start',{id:team.id,revision:team.revision,task:'TEAM_TASK: 使用指定成员计算17+25，收到成员报告后完成汇总。',requestId:randomUUID()});
 let last;const deadline=Date.now()+90000;
 while(Date.now()<deadline){last=await rpc('teams/status',{runId:run.id});if(last.output.includes('TEAM_FINAL_42')&&last.status!=='running')break;await new Promise(r=>setTimeout(r,250));}
 assert.ok(last.output.includes('TEAM_FINAL_42'),JSON.stringify({status:last.status,output:last.output,members:last.members}));
 assert.equal(spawnCalls,fallbackSpawn?1:0);assert.equal(messageCalls,1);assert.equal(last.members.length,2);assert.ok(last.members.every(x=>!x.lastError));
 const child=last.members.find(x=>x.role==='teammate');assert.ok(child);
 assert.equal(run.roles.find(role=>role.name==='checker')?.nativeMemberId,child.id);
 const lead=running.ctx.get('agents').get(run.id),member=running.ctx.get('agents').get(child.id);
 const events=lead.session.snapshotEvents();assert.ok(events.some(event=>event.type==='agent/inbox/spliced'&&JSON.stringify(event.data).includes('TEAM_RESULT_42')));
 report.checks=['local-agent-create','team-definition-save','role-preset-admission','preassigned-subagent-activation','catalog-roster','direct-lead-inbox-delivery','lead-summary'].map(name=>({name,passed:true}));report.passed=true;report.members=last.members.map(x=>({role:x.role,status:x.status}));report.modelCalls=modelCalls;report.messageCalls=messageCalls;report.spawnCalls=spawnCalls;report.fallbackSpawn=fallbackSpawn;
 }catch(error){report.modelCalls=modelCalls;report.messageCalls=messageCalls;report.spawnCalls=spawnCalls;report.failure={code:error.code||error.name,message:String(error.message).slice(0,500),stack:String(error.stack||'').slice(0,2000)};process.exitCode=1;}
finally {
  process.stdout.write = stdout;
  try {
    // The CLI shutdown controller exits the process, so commit evidence first.
    const evidence = JSON.stringify(report, null, 2) + '\n';
    await writeFile(resolve(process.argv[2] || '.artifacts/studio-team-host.json'), evidence);
    stdout(evidence);
    await fiber?.dispose();
    await new Promise(resolve => server.close(resolve));
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    await running?.shutdown.shutdown(process.exitCode || 0);
  }
}
