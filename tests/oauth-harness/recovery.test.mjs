import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createHash, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { RecoveryJournal, canonical } from '../../src/oauth-harness/recovery.mjs';

test('signed completion is durable and duplicate delivery cannot re-dispatch completed tools', async () => {
  const dir = mkdtempSync(tmpdir() + '/oauth-notice-');
  const keys = generateKeyPairSync('ed25519');
  const authority = { publicKey: keys.publicKey.export({ type:'spki', format:'pem' }), issuer:'broker', instanceId:'instance' };
  const command = { schema:'mcp.authorization/v1', operation:'resolve_external_authorization',
    wait_id:'wait', run_id:'run', session_id:'session', instance_id:'instance', revision:2, status:'credential_ready' };
  const token = (cmd, patch={}) => {
    const now = Math.floor(Date.now()/1000);
    const encode = value => Buffer.from(canonical(value)).toString('base64url');
    const input = encode({alg:'EdDSA',typ:'JWT'}) + '.' + encode({iss:'broker',aud:'mcp-authorization-runtime',
      sub:'instance',iat:now,exp:now+120,body_digest:createHash('sha256').update(canonical(cmd)).digest('hex'),...patch});
    return input + '.' + sign(null,Buffer.from(input),keys.privateKey).toString('base64url');
  };
  let journal = new RecoveryJournal(dir+'/journal.sqlite');
  try {
    assert.throws(()=>journal.accept({command,permit:token(command)},authority), /WAIT_NOT_DURABLE/);
    journal.bind('wait',{run_id:'run',session_id:'session'});
    assert.equal(journal.accept({command,permit:token(command)},authority).duplicate,false);
    journal.close(); journal = new RecoveryJournal(dir+'/journal.sqlite');
    assert.equal(journal.accept({command,permit:token(command)},authority).duplicate,true);
    const other = {...command,session_id:'other'};
    assert.throws(()=>journal.accept({command:other,permit:token(other)},authority),/TASK_BINDING/);
    for (const patch of [{aud:'wrong'},{exp:1},{sub:'other'}])
      assert.throws(()=>journal.accept({command,permit:token(command,patch)},authority),/INVALID_SERVICE/);
    assert.throws(()=>journal.accept({command:{...command,status:'cancelled'},permit:token(command)},authority),/INVALID_SERVICE/);
    let calls=0;
    assert.deepEqual(await journal.execute('tool',{name:'read'},async()=>({value:++calls})),{value:1});
    journal.close(); journal = new RecoveryJournal(dir+'/journal.sqlite');
    assert.deepEqual(await journal.execute('tool',{name:'read'},async()=>({value:++calls})),{value:1});
    assert.equal(calls,1);
    await assert.rejects(journal.execute('unknown',{name:'write'},async()=>{throw Error('connection lost');}),/connection lost/);
    await assert.rejects(journal.execute('unknown',{name:'write'},async()=>{calls++;}),/TOOL_OUTCOME_UNKNOWN/);
    assert.equal(calls,1);
    await assert.rejects(journal.execute('tool',{name:'different'},async()=>{}),/BINDING_MISMATCH/);
  } finally { journal.close(); rmSync(dir,{recursive:true,force:true}); }
});
