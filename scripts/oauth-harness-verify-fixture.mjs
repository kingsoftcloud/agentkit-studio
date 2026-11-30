import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RecoveryJournal } from '../src/oauth-harness/recovery.mjs';
import { HarnessBrokerClient } from '../src/oauth-harness/broker-client.mjs';
const runId = process.argv[2];
const journal = new RecoveryJournal('/state/recovery.sqlite');
const wait = JSON.parse(readFileSync('/state/authorization.json'));
const command = journal.notices(wait.wait_id).find(n => n.status === 'credential_ready');
assert.ok(command);
const client = new HarnessBrokerClient({ runId, baseUrl:'http://127.0.0.1:19992/lab',
  privateKey:readFileSync('/lab-keys/workload.pem'), issuer:'harness-lab',audience:'broker-lab' });
for (let i=0;i<3;i++) {
  const result = await client.call('redeliver',{wait_id:wait.wait_id,command});
  assert.equal(result.http_status,200); assert.equal(result.receipt.duplicate,true);
}
const port = runId === 'codex' ? 20001 : 20002;
const denied = await fetch(`http://127.0.0.1:${port}/agent-kernel/extensions/mcp-authorization/v1/resolve`, {
  method:'POST',body:JSON.stringify({command,permit:'not-a-signature'}) });
assert.equal(denied.status,403);
const rows = journal.db.prepare("SELECT id,status FROM calls").all();
assert.ok(rows.some(r=>r.id===runId+':continuation' && r.status==='completed'));
assert.equal(rows.filter(r=>r.id===runId+':call_oauth_read' && r.status==='completed').length,1);
console.log(JSON.stringify({runId,duplicates:3,invalidSignature:403,calls:rows}));
journal.close();
