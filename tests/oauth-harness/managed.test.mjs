import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ManagedOAuth,MCP_AUTHORIZATION} from '../../src/oauth-harness/managed.mjs';

test('DSH recovery returns the saved result for an immediate exact retry without executing it', async()=>{
 const directory=mkdtempSync(join(tmpdir(),'managed-oauth-test-'));
 const runtime={identity:{runtimeName:'dsh-native'},declaration:{resources:{mcp_servers:[{id:'cloud',auth_mode:'oauth'}]}}};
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
