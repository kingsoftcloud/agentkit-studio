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

test('KSXC rebinds an unconfirmed checkpoint before renewal, then exposes the original wait', async t => {
  const directory = mkdtempSync(join(tmpdir(),'ksxc-rebind-'));
  const runtime = {identity:{runtimeName:'ksxc'},declaration:{resources:{mcp_servers:[]}}};
  const oauth = new ManagedOAuth({runtime,env:{},directory,adapters:{},ctx:{}});
  t.after(() => { oauth.close(); rmSync(directory,{recursive:true,force:true}); });
  const job = {input:{runId:'run',requestId:'inv'},admission:{claims:{task_id:'task'},permit:'permit'},
    native:{threadId:'thread'},call:{callId:'call'},phase:'waiting',wait:{wait_id:'w',requires_resume:false}};
  oauth.save(job);
  const operations = [];
  const ready = {wait_id:'w',requires_resume:true,status:'awaiting_authorization'};
  oauth.client.call = async (op,payload) => {
    operations.push(op);
    if (op === 'GetMcpAuthorizationWait') return {...job.wait,status:'preparing'};
    if (op === 'ConfirmMcpAuthorizationWait') {
      assert.deepEqual(payload,{wait_id:'w',task_id:'task',runtime_ref:{
        checkpoint_id:'run',thread_id:'thread',interrupt_id:'call',managed_run_id:'inv'}});
      return ready;
    }
    throw Object.assign(Error('temporary'),{status:503});
  };
  await assert.rejects(oauth.recoverRequest('unused',job),{status:503});
  assert.deepEqual(operations,['GetMcpAuthorizationWait','ConfirmMcpAuthorizationWait','RenewKsxcMcpCaller']);
  assert.equal(oauth.listPending().length,1);
  oauth.publish = async (context,name) => {
    assert.equal(name,'mcp.authorization.requested');
    assert.equal(context.wait,ready);
    throw Error('card published');
  };
  await assert.rejects(oauth.executePending(job,true),/card published/);
});

test('KSXC lost resume acknowledgement replays only the matching receipt and never resolves another token', async t => {
  const directory = mkdtempSync(join(tmpdir(),'ksxc-resumed-'));
  const runtime = {identity:{runtimeName:'ksxc'},declaration:{resources:{mcp_servers:[]}}};
  const oauth = new ManagedOAuth({runtime,env:{},directory,adapters:{},ctx:{}});
  t.after(() => { oauth.close(); rmSync(directory,{recursive:true,force:true}); });
  const job = {input:{runId:'run'},admission:{claims:{task_id:'task'},permit:'permit'},broker:{config_id:'cloud'},
    binding:'cloud',call:{callId:'c',args:{operation:'call',tool:'get_vpc'}},
    phase:'waiting',wait:{wait_id:'w',requires_resume:true,status:'credential_ready'}};
  const result = {ok:true};
  let effects=0, receipt;
  oauth.adapters.callMcpTool = async () => { effects++;return result; };
  oauth.io = async () => {};
  oauth.publish = async () => {};
  oauth.client.call = async (op,payload) => {
    if (op==='GetMcpAuthorizationWait') return {...job.wait,status:receipt?'resumed':'credential_ready'};
    if (op==='ResolveMcpCredential' && !receipt) return {resource:'https://example.test'};
    if (op==='ConfirmMcpAuthorizationWait' && !receipt) {
      receipt=payload.receipt_digest;
      assert.match(receipt,/^[a-f0-9]{64}$/);
      throw Error('lost response');
    }
    if (op==='RenewKsxcMcpCaller') {
      assert.equal(payload.receipt_digest,receipt);
      return {resource_permit:'renewed'};
    }
    assert.fail('unnecessary operation '+op);
  };
  await assert.rejects(oauth.executePending(job),/lost response/);
  assert.deepEqual(await oauth.executePending(job,true),result);
  assert.equal(effects,1);
  job.call.args.tool='another_tool';
  oauth.save(job);
  await assert.rejects(oauth.recoverRequest('unused',job),{code:'TOOL_OUTCOME_UNKNOWN'});
  assert.equal(oauth.listPending().length,0);
  assert.equal(effects,1);
});

test('KSXC cold recovery exposes only the owned approval in session history and settles it once', async t => {
  const {createManagedApprovalRegistry} = await import('../../src/managed-runtime-approval.mjs');
  const {readManagedSessionEvents} = await import('../../src/managed-session-history.mjs');
  const directory = mkdtempSync(join(tmpdir(), 'ksxc-approval-'));
  const runtime = {identity:{runtimeName:'ksxc'},declaration:{resources:{mcp_servers:[]}}};
  const events = [];
  const native = {append(type, data) { events.push({type, data, time:Date.now(), seq:events.length}); }};
  const sessions = {get: id => id === 'native' ? native : undefined};
  const oauth = new ManagedOAuth({runtime, env:{}, directory, adapters:{}, ctx:{get:() => sessions}});
  const approval = createManagedApprovalRegistry();
  t.after(() => { approval.dispose(); oauth.close(); rmSync(directory, {recursive:true,force:true}); });
  const input = {runId:'run_original', sessionId:'native', requestId:'invocation',
    platformSession:{sessionId:'public'}, [MCP_AUTHORIZATION]:{permit:'private-permit'}};
  assert.equal(oauth.recoveryApprovals(input), undefined);
  oauth.recovering = new Set([input.runId]);
  const observer = oauth.recoveryApprovals(input);
  runtime.identity.runtimeName = 'codex';
  assert.equal(oauth.recoveryApprovals(input), undefined);
  runtime.identity.runtimeName = 'ksxc';
  const scope = {runId:input.runId, sessionId:'public', nativeSessionId:'native'};
  const seat = approval.begin({...scope,mode:'risk',publish:observer.requested,publishDone:observer.settled});
  native.append('turn/start', {});
  native.append('user/message', {source:{kind:'mcp-oauth',rpcId:input.requestId}});
  const decision = approval.request({...scope, toolName:'cloud', callId:'call_1', reason:'GetApiDefinition',
    arguments:{token:'private-argument'}});
  const read = () => readManagedSessionEvents({handle:{read:async (offset,n)=>({events:events.slice(offset,offset+n)})},
    session:{sessionId:'public', nativeSessionId:'native',epoch:'e'},latestSeq:events.length,request:{Limit:50},
    invocationId:async (_,id)=>id,signal:new AbortController().signal});
  const first = (await read()).Events.at(-1);
  assert.equal(first.InvocationId,input.requestId);
  assert.equal(first.EventType,'interaction.requested');
  const ask = first.Content.session_event.payload;
  assert.equal(ask.run_id,input.runId);
  assert.equal(ask.interaction_id,approval.pendingForRun(scope)[0].id);
  assert.equal(ask.call_id,'call_1');
  assert.equal(ask.revision,1);
  assert.doesNotMatch(JSON.stringify(events),/private-argument|private-permit/);
  const submit = {...scope, interactionId:ask.interaction_id,expectedRevision:ask.revision,action:'approve',idempotencyKey:'same'};
  assert.throws(()=>approval.resolve({...submit,sessionId:'other'}));
  const receipt = approval.resolve(submit);
  assert.equal(receipt.status, "accepted");
  assert.deepEqual(approval.resolve(submit),{...receipt,status:"duplicate",duplicate:true});
  assert.equal(await decision,'allowed-once');
  seat.close();
  const items = (await read()).Events.filter(row=>row.EventType.startsWith('interaction.'));
  assert.deepEqual(items.map(x=>x.EventType),['interaction.requested','interaction.resolved']);
  assert.equal(items[1].Content.session_event.payload.outcome,'approved');
  assert.equal(items[1].Content.session_event.payload.revision,2);
});

test('a KSXC OAuth directory pause is pending until its exact tool receipt arrives', async t => {
  const {readManagedSessionEvents, readManagedSessionMessages} = await import('../../src/managed-session-history.mjs');
  const directory = mkdtempSync(join(tmpdir(), 'ksxc-directory-'));
  const events = [];
  const native = {append(type, data) { events.push({type, data, time:Date.now(), seq:events.length}); }};
  const sessions = {get: () => native, flush:async () => true};
  const runtime = {identity:{runtimeName:'ksxc'},declaration:{resources:{mcp_servers:[]}}};
  const oauth = new ManagedOAuth({runtime, env:{}, directory, adapters:{},ctx:{get:() => sessions}});
  t.after(() => { oauth.close(); rmSync(directory,{recursive:true,force:true}); });
  const input = {sessionId:'native',requestId:'invocation',platformSession:{sessionId:'public'}};
  const options = () => ({handle:{read:async (offset,n)=>({events:events.slice(offset,offset+n)})},
    session:{sessionId:'public',nativeSessionId:'native',epoch:'e'},latestSeq:events.length,request:{Limit:100,IncludeToolEvents:true},
    invocationId:async (_,id)=>id,signal:new AbortController().signal});
  const tool = {callId:'recorder:call_1',name:'cloud',arguments:'{"operation":"list"}'};
  const job = {input,call:{callId:'call_1',args:{operation:'list'}},wait:{wait_id:'w',status:'awaiting_authorization'}};
  native.append('turn/start',{});
  native.append('user/message',{source:{rpcId:input.requestId}});
  native.append('agentkit/codex-tool',{...tool,phase:'started'});
  await oauth.publish(job,'mcp.authorization.requested');
  native.append('assistant/message',{message:{content:[]}});
  native.append('turn/end',{reason:{kind:'aborted'}});
  const interrupted = {...tool,phase:'failed',error:{code:'KSXC_TOOL_OUTCOME_UNKNOWN'}};
  native.append('agentkit/codex-tool',interrupted);
  native.append('agentkit/codex-tool',{...interrupted,callId:'recorder:call_2'});
  const read = async () => (await readManagedSessionEvents(options())).Events.filter(x=>x.EventType==='tool_result');
  const tools = async () => (await readManagedSessionMessages(options())).Messages.at(-1).ToolEvents;
  assert.deepEqual((await read()).map(e=>e.Metadata.call_id),['recorder:call_2']);
  assert.deepEqual((await tools()).map(e=>e.Status),['running','failed']);
  const cursor=events.length;
  job.wait={...job.wait,status:'resumed'};
  await oauth.publish(job,'mcp.authorization.updated');
  const forward=await readManagedSessionEvents({...options(),request:{AfterSeqId:cursor,EventOrder:'session_seq',HistoryEpoch:'e',SnapshotSeqId:events.length}});
  assert.deepEqual(forward.Events.map(e=>e.EventType),['mcp.authorization.updated','tool_result']);
  assert.deepEqual((await tools()).map(e=>e.Status),['completed','failed']);
  const done=await read();
  assert.deepEqual(done.map(e=>e.Metadata.is_error),[true,false]);
  assert.equal(done[1].Metadata.call_id,tool.callId);
  assert.equal(interrupted.phase,'failed');
});
