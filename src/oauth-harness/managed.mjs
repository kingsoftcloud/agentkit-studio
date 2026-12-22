import { isOAuthReplayRuntimeType } from '../runtime-types.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { managedIdentityHeaders } from '../managed-runtime-identity.mjs';
import { createHash, createPublicKey } from 'node:crypto';
import { RecoveryJournal, canonical } from './recovery.mjs';
import { ManagedOAuthClient } from './managed-client.mjs';
import { executeProviderIO } from './provider-io.mjs';

export const MCP_AUTHORIZATION = Symbol('managed OAuth admission');
export const MCP_AUTHORIZATION_SUSPENDED = Symbol('managed OAuth native wait');
const active = new AsyncLocalStorage();
const nativeCalls = new AsyncLocalStorage();
const sessionContexts = new Map();
export const currentOAuth = sessionId => active.getStore() || sessionContexts.get(sessionId);
export const withNativeOAuthCall = (call, invoke) => nativeCalls.run(call, invoke);
const fail = code => { throw Object.assign(new Error(code), {code}); };
const receiptDigest = (job, result) => createHash('sha256')
  .update(canonical([job.wait.wait_id, job.binding, job.call, result])).digest('hex');
export const OAUTH_CAPABILITY = {schema:'mcp.authorization/v1',digest:'b9bc3b0c286a3b21b8a5dfee00ad83eaa28aa72e418140502c58fc2e0eced938'};

export function readManagedAdmission(permit, runtime, input) {
  if (!permit) return undefined;
  try {
    if (typeof permit !== 'string' || permit.length > 8192 || !/^mop1\.[A-Za-z0-9_-]+\.[a-f0-9]{64}$/.test(permit)) throw Error();
    const claims = JSON.parse(Buffer.from(permit.split('.')[1], 'base64url'));
    if (claims.format !== 'agentengine.managed-mcp-task/v1' || claims.agent_id !== runtime.identity.agentId
      || claims.version_id !== runtime.identity.versionId || claims.manifest_sha256 !== runtime.identity.manifestSha256
      || claims.session_id !== input.session_id || claims.invocation_id !== input.request_id) throw Error();
    // Broker verifies the signature; Host cannot mint this authority.
    return {permit,claims};
  } catch { fail('MCP_TASK_PERMIT_INVALID'); }
}

export function oauthTool(binding) {
  return {name:'mcp_' + binding.resourceId.replace(/[^A-Za-z0-9_]/g,'_'),
    description: binding.description + '\nUse operation=list to discover this MCP\'s tools, then operation=call with the exact tool name and its arguments. Authorization is requested only when you use this connection.',
    inputSchema:{type:'object',properties:{operation:{type:'string',enum:['list','call']},tool:{type:'string'},arguments:{type:'object'}},required:['operation']}};
}

/** One coordinator per Host. Only OAuth-declared MCP tools enter this path. */
export class ManagedOAuth {
  constructor({runtime, env, ctx, directory, adapters}) {
    Object.assign(this,{runtime,env,ctx,adapters});
    mkdirSync(directory,{recursive:true,mode:0o700});
    this.journal = new RecoveryJournal(join(directory,'mcp-oauth.sqlite'));
    chmodSync(join(directory,'mcp-oauth.sqlite'),0o600);
    this.journal.db.exec('CREATE TABLE IF NOT EXISTS managed_oauth_runs (id TEXT PRIMARY KEY, value TEXT NOT NULL)');
    this.client = new ManagedOAuthClient({runtime,env});
    this.bindings = new Map(runtime.declaration.resources.mcp_servers.filter(x=>x.auth_mode==='oauth').map(x=>[x.id,x]));
  }
  save(context) {
    this.journal.db.prepare('INSERT INTO managed_oauth_runs VALUES (?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value')
      .run(context.input.runId,canonical(JSON.parse(JSON.stringify({input:context.input,admission:context.admission,wait:context.wait,
        native:context.native,binding:context.binding,call:context.call,phase:context.phase,broker:context.broker,headers:context.headers}))));
  }
  listPending() { return this.journal.db.prepare('SELECT value FROM managed_oauth_runs').all().map(x=>JSON.parse(x.value)).filter(x=>x.phase==='waiting'); }
  pendingRequestIds() { return this.listPending().map(job => job.input.requestId); }
  isWaiting(runId) {
    return [...sessionContexts.values()].some(context => context.service === this && context.input.runId === runId && context.phase === 'waiting');
  }
  // A cold continuation consumes its own Responses stream. Mirror only the
  // public approval facts into the original session. The live registry still
  // owns the decision, caller checks, revision, timeout and idempotency.
  recoveryApprovals(input) {
    if (this.runtime.identity.runtimeName !== 'ksxc' || !input[MCP_AUTHORIZATION]
      || !this.recovering?.has(input.runId)) return;
    const sessionId = input.platformSession.sessionId;
    const pending = new Set();
    const append = (eventType, id, revision, fields) => {
      const session = this.ctx.get('sessions').get(input.sessionId);
      session.append('ksxc.oauth.interaction', {
        schema:'ksadk.session-event/v1', family:'interaction', event_type:eventType,
        session_id:sessionId, run_id:input.requestId,
        payload:{kind:'approval', interaction_id:id, run_id:input.runId, revision, ...fields},
      }, {ignorable:true});
    };
    return {
      requested(item) {
        if (item.type !== 'mcp_approval_request' || item.session_id !== sessionId || item.run_id !== input.runId) return;
        pending.add(item.id);
        append('interaction.requested', item.id, 1, {title:item.name, message:item.reason, call_id:item.call_id});
      },
      settled(id, decision, revision) {
        if (!pending.delete(id)) return;
        append(decision === 'cancelled' ? 'interaction.cancelled' : 'interaction.resolved', id, revision, {outcome:decision});
      },
    };
  }
  async ksxcHeaders(job) {
    if (this.runtime.identity.runtimeName !== 'ksxc') return {};
    const receipt = job.wait.status === 'resumed' ? this.completedResult(job) : undefined;
    const { resource_permit } = await this.client.call('RenewKsxcMcpCaller', {
      task_id: job.admission.claims.task_id, task_permit: job.admission.permit, wait_id: job.wait.wait_id,
      ...(receipt !== undefined ? {receipt_digest: receiptDigest(job, receipt)} : {}),
    });
    return { 'x-agentengine-resource-permit': resource_permit };
  }
  completedResult(job) {
    return this.journal.completed(job.admission.claims.task_id + ':' + job.call.callId,
      {binding:job.binding,args:job.call.args});
  }
  confirmBinding(job) {
    return this.client.call('ConfirmMcpAuthorizationWait', {wait_id:job.wait.wait_id,
      ...(this.runtime.identity.runtimeName === 'ksxc' ? {task_id:job.admission.claims.task_id} : {}), runtime_ref:{
      checkpoint_id:job.input.runId,thread_id:job.native.threadId,interrupt_id:job.call.callId,
      managed_run_id:job.input.requestId}});
  }
  async run(input, invoke, publish, headers, signal, withResourceContext, cancelRun) {
    const admission = input[MCP_AUTHORIZATION];
    if (!admission) return invoke();
    const stored=this.journal.db.prepare('SELECT value FROM managed_oauth_runs WHERE id=?').get(input.runId);
    const previous=stored && JSON.parse(stored.value);
    if(previous?.phase==='continuing') fail('NATIVE_CONTINUATION_OUTCOME_UNKNOWN');
    const context = {...previous,service:this,input,admission,publish,signal,cancelRun,phase:previous?.phase || 'running',
      headers:Object.fromEntries(Object.values(managedIdentityHeaders).map(key=>[key,headers[key]]))};
    this.running ||= new Set(); this.running.add(input.runId);
    sessionContexts.set(input.sessionId,context);
    try { return await active.run(context,async () => {
      if(previous?.phase==='waiting') {
        const resolved=await this.ctx.get('sessionController').resolveAgent(input.sessionId);
        if(resolved.error) throw resolved.error;
        await this.continuePending(context);
      }
      while(true) {
        signal?.throwIfAborted();
        try {
          const result = context.resumeHeaders
            ? await withResourceContext({ headers: context.resumeHeaders, signal,
              subjectDigest: input.permitSubjectDigest ?? input.principalDigest,
              storageSubjectDigest: input.principalDigest, agentKeyCaller: input.agentKeyCaller }, invoke)
            : await invoke();
          context.phase='completed';
          if(context.wait) this.save(context);
          return result;
        } catch(error) {
          if(error!==MCP_AUTHORIZATION_SUSPENDED || context.phase!=='waiting') throw error;
          // Native execution has stopped and flushed. Human waiting takes place
          // outside its tool/run budgets, using the same durable recovery path.
          await this.continuePending(context);
        }
      }
    }); }
    catch(error) {
      if(signal?.aborted && context.wait) {context.phase='cancelled'; this.save(context);}
      throw error;
    }
    finally { this.running.delete(input.runId); if (sessionContexts.get(input.sessionId)===context) sessionContexts.delete(input.sessionId); }
  }
  async continuePending(context) {
    const result=await this.executePending(context, true);
    context.continuation={native:context.native,result,callId:context.call.callId};
    // Retain the interrupted operation's receipt across directory discovery.
    // Consume it only when the continuation retries that exact operation.
    if (isOAuthReplayRuntimeType(this.runtime.identity.runtimeName))
      context.recoveredCall = {binding:context.binding,args:context.call.args,result};
    context.phase='continuing'; this.save(context);
  }
  async io(taskId, configId, waitId, { allowFailure = false } = {}) {
    const body = {task_id:taskId,io_action:'claim',...(waitId?{wait_id:waitId}:{config_id:configId})};
    const operation = await this.client.call('RuntimeMcpOAuthIO',body);
    if (operation.status!=='execute') return operation.status;
    let result,error;
    try { result=await executeProviderIO(operation); } catch(e) { error=e.code || 'OAUTH_DISCOVERY_FAILED'; }
    const completion={task_id:taskId,io_action:'complete',operation_id:operation.operation_id,claim:operation.claim,...(error?{error}:{result})};
    // Retry only the result acknowledgement, never the token exchange.
    for(let n=0;n<3;n++) {
      try {
        const ack = await this.client.call('RuntimeMcpOAuthIO',completion);
        if(error) {
          if (allowFailure) return 'failed';
          fail(error);
        }
        return ack?.status || 'completed';
      }
      catch(e) { if(error || n===2 || (e.status && e.status<500)) throw e; }
    }
  }
  async initializeAuthority() {
    if(this.authority) return;
    const capability=await this.client.call('GetMcpAuthorizationCapabilities');
    if(capability.digest!==OAUTH_CAPABILITY.digest) fail('MCP_OAUTH_CONTRACT_MISMATCH');
    const key=capability.verification_key;
    this.authority={issuer:capability.issuer,publicKey:key.pem || createPublicKey({key,format:'jwk'}).export({format:'pem',type:'spki'})};
  }
  async accept(envelope) {
    await this.initializeAuthority();
    const binding=this.journal.db.prepare('SELECT binding FROM waits WHERE id=?').get(envelope?.command?.wait_id);
    const stored=binding && this.journal.db.prepare('SELECT value FROM managed_oauth_runs WHERE id=?').get(JSON.parse(binding.binding).host_run_id);
    if(!stored) fail('WAIT_NOT_DURABLE');
    const job=JSON.parse(stored.value);
    return this.journal.accept(envelope,{...this.authority,instanceId:job.broker.instance_id});
  }
  async call(binding,args,options={}) {
    const context=currentOAuth(options.invocation?.sessionId);
    if(!context || context.service!==this) fail('MCP_TASK_PERMIT_REQUIRED');
    // One persisted native wait per run; parallel model calls must not overwrite it.
    const native = nativeCalls.getStore(), nativeSignal = context.nativeSignal;
    const execution = (context.toolTail || Promise.resolve()).then(() =>
      withNativeOAuthCall(native, () => this.callSerial(context,binding,args,options,nativeSignal)));
    context.toolTail = execution.catch(() => {});
    return execution;
  }
  async callSerial(context,binding,args,options,nativeSignal) {
    const assertActive=()=>{context.signal?.throwIfAborted(); nativeSignal?.throwIfAborted();};
    assertActive();
    const id=typeof binding==='string'?binding:binding.resourceId;
    if(!this.bindings.has(id) || !['list','call'].includes(args.operation)
      || (args.operation==='call' && typeof args.tool!=='string')) fail('MCP_TOOL_CALL_INVALID');
    const recovered = context.recoveredCall;
    if (recovered && recovered.binding === id && canonical(recovered.args) === canonical(args)) {
      delete context.recoveredCall;
      return recovered.result;
    }
    const callId=nativeCalls.getStore()?.callId || options.invocation?.callId;
    if(!callId) fail('MCP_TOOL_CALL_ID_REQUIRED');
    const native=nativeCalls.getStore() || {threadId:context.input.sessionId,callId};
    const taskId=context.admission.claims.task_id;
    const broker=await this.client.call('AdmitMcpToolCall',{task_id:taskId,config_id:id,task_permit:context.admission.permit});
    await this.initializeAuthority();
    for(let n=0;n<100;n++) {
      assertActive();
      if(await this.io(taskId,broker.config_id)==='ready') break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    assertActive();
    const ksxc = this.runtime.identity.runtimeName === 'ksxc';
    let wait=await this.client.call('EnsureMcpAuthorization',{task_id:taskId,config_id:broker.config_id,request_key:callId,
      ...(ksxc ? {task_permit:context.admission.permit} : {})});
    assertActive();
    Object.assign(context,{broker,wait,native,binding:id,call:{callId,args},phase:'waiting'});
    if (!ksxc) this.save(context);
    const session=this.ctx.get('sessions')?.get(context.input.sessionId);
    if(!session || await this.ctx.get('sessions').flush(session)!==true) fail('WAIT_NOT_DURABLE');
    assertActive();
    this.journal.bind(wait.wait_id,{run_id:taskId,session_id:broker.session_id,host_run_id:context.input.runId});
    // Recovery may re-confirm only after the session and its binding are durable.
    if (ksxc) this.save(context);
    try {
      wait=await this.confirmBinding(context);
    } catch (error) {
      // A lost confirmation is not a tool failure. Keep the same call ID.
      if (ksxc && (!error.status || error.status >= 500)) context.suspendForAuthorization?.();
      throw error;
    }
    assertActive();
    context.wait=wait;
    if (!ksxc || wait.status === 'credential_ready') this.save(context);
    if(wait.status!=='credential_ready') {
      await this.publish(context,'mcp.authorization.requested');
      if (ksxc) this.save(context);
      assertActive();
      context.suspendForAuthorization?.();
    }
    const result=await this.executePending(context);
    assertActive();
    context.phase='running'; this.save(context);
    return result;
  }
  async publish(context,name) {
    const frame={schema:'ksadk.session-event/v1',event_type:name,family:'control',
      session_id:context.input.platformSession.sessionId,run_id:context.input.requestId,
      seq:context.wait.revision,payload:this.publicWait(context)};
    const session=this.ctx.get('sessions').get(context.input.sessionId);
    if(session) {
      session.append(name,frame,{ignorable:true});
      // Keep the native call ID out of the public OAuth contract. Only a
      // suspended directory lookup needs to reconcile the CLI's abort marker.
      if (this.runtime.identity.runtimeName === 'ksxc' && context.call?.args.operation === 'list'
          && (name === 'mcp.authorization.requested' || ['resumed','cancelled','expired','failed'].includes(context.wait.status))) {
        session.append('ksxc.oauth.discovery', {callId:context.call.callId, waitId:context.wait.wait_id,
          status:context.wait.status}, {ignorable:true});
      }
      if(await this.ctx.get('sessions').flush(session)!==true) fail('WAIT_NOT_DURABLE');
    }
    context.publish?.(name,frame);
  }
  publicWait(context) { return {...context.wait,run_id:context.input.requestId}; }
  async executePending(context, continuing = false) {
    const taskId=context.admission.claims.task_id;
    const ksxc = this.runtime.identity.runtimeName === 'ksxc';
    if (ksxc && continuing && context.wait.requires_resume === false) {
      context.wait = await this.confirmBinding(context);
      if (context.wait.status === 'awaiting_authorization')
        await this.publish(context,'mcp.authorization.requested');
      this.save(context);
    }
    while(true) {
      context.signal?.throwIfAborted();
      let ioError = null;
      if (!ksxc || context.wait.status !== 'resumed') {
        try {
          await this.io(taskId,context.broker.config_id,context.wait.wait_id,{allowFailure:true});
        } catch (error) {
          ioError = error;
        }
      }
      const wait=await this.client.call('GetMcpAuthorizationWait',{wait_id:context.wait.wait_id});
      const previousWait = context.wait;
      context.wait=wait;
      if(['cancelled','expired','failed'].includes(wait.status)) {
        context.phase=wait.status; this.save(context);
        try {
          await this.publish(context,'mcp.authorization.updated');
        } finally {
          // A live native tool error can prompt the model to call it again.
          // End this invocation before returning cancellation to the adapter.
          if (wait.status === 'cancelled' && !continuing) context.cancelRun?.();
        }
        fail(wait.error || 'MCP_AUTHORIZATION_FAILED');
      }
      if(wait.status==='authorization_failed' &&
          (previousWait?.status!==wait.status || previousWait?.revision!==wait.revision)) {
        // The Broker permits retry on this same wait. Keep the suspended run
        // alive instead of failing and launching it again during cold recovery.
        this.save(context);
        await this.publish(context,'mcp.authorization.updated');
      } else if(wait.status==='awaiting_authorization' &&
          previousWait?.status==='authorization_failed' &&
          previousWait?.revision!==wait.revision) {
        this.save(context);
        await this.publish(context,'mcp.authorization.updated');
      }
      if (ioError && wait.status !== 'authorization_failed') {
        throw ioError;
      }
      if(['credential_ready','resumed'].includes(wait.status)) {
        if (continuing && ksxc) {
          context.resumeHeaders = await this.ksxcHeaders(context);
        }
        if (ksxc && wait.status === 'resumed') {
          const result = this.completedResult(context);
          await this.publish(context,'mcp.authorization.updated');
          return result;
        }
        const credential=await this.client.call('ResolveMcpCredential',{wait_id:wait.wait_id});
        context.signal?.throwIfAborted();
        const binding={resourceId:'oauth:'+taskId+':'+context.binding,endpointUrl:credential.resource,transport:'http',
          headers:{Authorization:'Bearer '+credential.access_token}};
        const {args,callId}=context.call;
        const result=await this.journal.execute(taskId+':'+callId,{binding:context.binding,args},()=>args.operation==='list'
          ? this.adapters.listMcpTools(binding)
          : this.adapters.callMcpTool(binding,args.tool,args.arguments || {}));
        await this.client.call('ConfirmMcpAuthorizationWait',{wait_id:wait.wait_id,phase:'resumed',
          ...(ksxc ? {receipt_digest:receiptDigest(context,result)} : {})});
        context.wait={...wait,status:'resumed'};
        await this.publish(context,'mcp.authorization.updated');
        return result;
      }
      await new Promise(resolve=>setTimeout(resolve,500));
    }
  }
  async recoverRequest(origin, job) {
    const {input} = job;
    let extra = {};
    if (this.runtime.identity.runtimeName === 'ksxc') {
      try {
        // Cancellation and expiration can happen while there is no Host.
        let wait = await this.client.call('GetMcpAuthorizationWait', {wait_id: job.wait.wait_id});
        if (!wait.requires_resume && ['preparing', 'credential_ready'].includes(wait.status)) {
          wait = await this.confirmBinding(job);
        }
        if (['cancelled', 'failed', 'expired'].includes(wait.status)) {
          this.save({...job, wait, phase:wait.status});
          return;
        }
        extra = await this.ksxcHeaders({...job,wait});
      } catch (error) {
        if (error.status === 403 || error.code === 'TOOL_OUTCOME_UNKNOWN')
          this.save({...job,phase:'failed'});
        throw error;
      }
    }
    const response = await fetch(origin+'/agentengine/api/v1/RunAgent', {
      method:'POST', headers:{...job.headers, ...extra,
        authorization:'Bearer '+this.env.AGENTKIT_RUNTIME_TOKEN, 'content-type':'application/json',
        'x-agentengine-target-version-id':this.runtime.identity.versionId,
        'x-agentengine-manifest-sha256':this.runtime.identity.manifestSha256},
      body:JSON.stringify({
        AgentId:this.runtime.identity.agentId, SessionId:input.platformSession.sessionId, InvocationId:input.requestId,
        ResponsesInput:input.input, Stream:true, ApiFormat:'responses', Model:input.model,
        ...(input.metadata?{Metadata:Object.fromEntries(Object.entries(input.metadata).filter(([key])=>key!=='agentkit'))}:{}),
        McpAuthorizationPermit:job.admission.permit,
      }),
    });
    if (!response.ok) throw Object.assign(new Error('MCP_RECOVERY_REQUEST_FAILED'), {status:response.status});
    for await (const _ of response.body) {}
  }
  startRecovery(origin) {
    const launch=async () => {
      for(const job of this.listPending()) {
        if(this.running?.has(job.input.runId) || this.recovering?.has(job.input.runId)) continue;
        this.recovering ||= new Set(); this.recovering.add(job.input.runId);
        const input=job.input;
        void this.recoverRequest(origin, job).catch(error=>console.warn('[agentkit-studio] OAuth recovery request failed',
            JSON.stringify({runId:input.runId,status:error.status || null}))).finally(()=>this.recovering.delete(input.runId));
      }
    };
    this.timer=setInterval(()=>void launch(),5000);this.timer.unref();
  }
  close() { clearInterval(this.timer); this.journal.close(); }
}
