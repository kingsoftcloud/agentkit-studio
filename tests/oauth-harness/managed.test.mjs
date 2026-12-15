import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ManagedOAuth,MCP_AUTHORIZATION,currentOAuth} from '../../src/oauth-harness/managed.mjs';

for (const profile of ['dsh-native', 'harness', 'ksxc']) test(`${profile} recovery returns the saved result for an immediate exact retry without executing it`, async()=>{
 const directory=mkdtempSync(join(tmpdir(),'managed-oauth-test-'));
 const runtime={identity:{runtimeName:profile},declaration:{resources:{mcp_servers:[{id:'cloud',auth_mode:'oauth'}]}}};
 const oauth=new ManagedOAuth({runtime,env:{},directory,adapters:{},ctx:{get:()=>({resolveAgent:async()=>({})})}});
 const input={runId:'run',sessionId:'session',requestId:'request',[MCP_AUTHORIZATION]:{permit:'test',claims:{}}};
 const result=[{text:'durable result'}];
 oauth.save({input,phase:'waiting',binding:'cloud',call:{callId:'original',args:{operation:'list'}}});
 oauth.executePending=async()=>result;
 oauth.client.call=async()=>assert.fail('A completed operation must not reach Broker again');
 try {
  await oauth.run(input,async()=>{
   assert.equal(oauth.isWaiting('run'),false);
   assert.deepEqual(await oauth.call('cloud',{operation:'list'}),result);
   await assert.rejects(oauth.call('cloud',{operation:'list'}),{code:'MCP_TOOL_CALL_ID_REQUIRED'});
  },()=>{},{});
 } finally {oauth.close();rmSync(directory,{recursive:true,force:true});}
});

for (const profile of ['harness', 'dsh-native', 'ksxc']) test(`${profile} recovery retains the completed receipt across rediscovery`, async()=>{
 const directory=mkdtempSync(join(tmpdir(),'harness-oauth-cold-'));
 const runtime={identity:{runtimeName:profile},declaration:{resources:{mcp_servers:[{id:'cloud',auth_mode:'oauth'}]}}};
 const input={runId:'original-run',sessionId:'session',requestId:'request',platformSession:{sessionId:'session'},
  [MCP_AUTHORIZATION]:{permit:'test',claims:{task_id:'task'}}};
 const session={append() {}};
 const ctx={get:name=>name==='sessions'?{get:()=>session,flush:async()=>true}:{resolveAgent:async()=>({})}};
 let effects=0, listings=0;
 const result={Action:'DescribeVpcs'};
 const args={operation:'call',tool:'GetApiDefinition',arguments:{Action:'DescribeVpcs'}};
 const options={runtime,env:{},directory,ctx,adapters:{callMcpTool:async()=>{effects++;return result;},
  listMcpTools:async()=>{listings++;return [{name:'GetApiDefinition'}];}}};
 let oauth=new ManagedOAuth(options);
 try {
  const saved={input,admission:input[MCP_AUTHORIZATION],phase:'waiting',binding:'cloud',
   broker:{config_id:'cloud',session_id:'session'},wait:{wait_id:'wait',status:'credential_ready',revision:3},
   native:{threadId:'session',callId:'original-call'},call:{callId:'original-call',args}};
  oauth.save(saved);
  await oauth.journal.execute('task:original-call',{binding:'cloud',args},options.adapters.callMcpTool);
  oauth.close();oauth=new ManagedOAuth(options);
  oauth.initializeAuthority=async()=>{};
  let renewed=0;
  oauth.client.call=async(operation,payload)=>{
   if(operation==='RenewKsxcMcpCaller') {
    assert.equal(profile,'ksxc');
    assert.deepEqual(payload,{task_id:'task',task_permit:'test',wait_id:'wait'});
    renewed++;
    return {resource_permit:'fresh'};
   }
   if(operation==='AdmitMcpToolCall')return saved.broker;
   if(operation==='RuntimeMcpOAuthIO')return {status:'ready'};
   if(['GetMcpAuthorizationWait','EnsureMcpAuthorization'].includes(operation))return saved.wait;
   if(operation==='ResolveMcpCredential')return {resource:'https://fixture.example.test/mcp',access_token:'fixture-token'};
   if(operation==='ConfirmMcpAuthorizationWait')return {...saved.wait,status:'resumed'};
   assert.fail('No new authorization should be registered: '+operation);
  };
  await oauth.run(input,async()=>{
   assert.deepEqual(currentOAuth().continuation.result,result);
   await oauth.call('cloud',{operation:'list'},{invocation:{callId:'rediscover'}});
   assert.deepEqual(await oauth.call('cloud',args,{invocation:{callId:'retry-original'}}),result);
   assert.equal(effects,1);
   // The one recovered operation is consumed once, not a permanent args cache.
   await oauth.call('cloud',args,{invocation:{callId:'intentional-new-call'}});
  },()=>{},{},undefined,({headers},invoke)=>{
    assert.equal(headers['x-agentengine-resource-permit'],'fresh');
    return invoke();
  });
  assert.equal(renewed,profile==='ksxc'?1:0);
  assert.equal(effects,2);assert.equal(listings,1);assert.equal(oauth.listPending().length,0);
 } finally {oauth.close();rmSync(directory,{recursive:true,force:true});}
});

test('KSXC cancels a stale waiting journal without renewing the caller or starting a new turn', async () => {
 const directory=mkdtempSync(join(tmpdir(),'ksxc-oauth-cancel-'));
 const runtime={identity:{runtimeName:'ksxc'},declaration:{resources:{mcp_servers:[]}}};
 const oauth=new ManagedOAuth({runtime,env:{},directory,adapters:{},ctx:{}});
 try {
  const saved={input:{runId:'original'},phase:'waiting',wait:{wait_id:'w'}};
  oauth.save(saved);
  oauth.client.call=async operation=>{
   assert.equal(operation,'GetMcpAuthorizationWait');
   return {wait_id:'w',status:'cancelled'};
  };
  await oauth.recoverRequest('invalid', saved);
  assert.equal(oauth.listPending().length,0);
 } finally {oauth.close();rmSync(directory,{recursive:true,force:true});}
});
