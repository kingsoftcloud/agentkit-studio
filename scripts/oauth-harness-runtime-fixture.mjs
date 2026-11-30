import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { RecoveryJournal } from '../src/oauth-harness/recovery.mjs';
import { HarnessBrokerClient } from '../src/oauth-harness/broker-client.mjs';
import { executeFixtureProviderIO } from './oauth-harness-provider-fixture.mjs';

export async function runtimeFixture(runId, directory) {
  const journal = new RecoveryJournal(directory + '/recovery.sqlite');
  const broker = new HarnessBrokerClient({ runId, baseUrl: 'http://127.0.0.1:19992/lab',
    privateKey: readFileSync('/lab-keys/workload.pem'), issuer: 'harness-lab', audience: 'broker-lab',
    executeProviderIO: executeFixtureProviderIO });
  const authority = { publicKey: readFileSync('/lab-keys/broker.pub'), issuer: 'harness-lab', instanceId: runId };
  const listener = createServer(async (request, response) => {
    try {
      if (request.method !== 'POST' || request.url !== '/agent-kernel/extensions/mcp-authorization/v1/resolve') {
        response.writeHead(404); return response.end();
      }
      let raw = ''; for await (const data of request) { raw += data; if (raw.length > 32768) throw Error('TOO_LARGE'); }
      const envelope = JSON.parse(raw);
      const accepted = journal.accept(envelope, authority);
      response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify(accepted));
    } catch { response.writeHead(403); response.end(); }
  });
  await new Promise(resolve => listener.listen(runId === 'codex' ? 20001 : 20002, '127.0.0.1', resolve));
  let configId;
  async function prepare() {
    configId ??= (await broker.call('task')).config_id;
    for (let i = 0; i < 20; i++) {
      if (await broker.providerIO(configId) === 'ready') return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw Error('PREPARATION_TIMEOUT');
  }
  async function wait(callId, reference) {
    await prepare();
    const status = await broker.call('ensure', { config_id: configId, call_id: callId });
    journal.bind(status.wait_id, { run_id: runId, session_id: runId, ...reference });
    const ready = await broker.call('confirm', { wait_id: status.wait_id, runtime_ref: {
      checkpoint_id: callId, thread_id: reference.threadId, interrupt_id: callId } });
    writeFileSync(directory + '/authorization.json', JSON.stringify({ ...ready, config_id: configId }));
    return ready;
  }
  async function resume(waitId, callId) {
    await prepare();
    for (let i = 0; i < 1200; i++) {
      await broker.providerIO(configId, waitId);
      const status = await broker.call('get', { wait_id: waitId });
      if (['cancelled', 'expired', 'failed', 'authorization_failed'].includes(status.status)) throw Error(status.status);
      // A durable signed notification is required, not merely a client-side timer.
      if (['credential_ready', 'resumed'].includes(status.status) && journal.notices(waitId).some(n => n.status === 'credential_ready')) {
        const credential = await broker.call('credential', { wait_id: waitId });
        return journal.execute(runId + ':' + callId, { resource: credential.resource, name: 'read_snapshot', arguments: {} }, async () => {
          const rpc = async (method, params) => {
            const response = await fetch(credential.resource, { method: 'POST', headers: {
              'content-type': 'application/json', authorization: 'Bearer ' + credential.access_token },
              body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
            if (!response.ok) throw Error('MCP_FAILED');
            return (await response.json()).result;
          };
          await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'harness-lab', version: '1' } });
          const tools = await rpc('tools/list', {});
          if (!tools.tools.some(t => t.name === 'read_snapshot')) throw Error('TOOL_NOT_FOUND');
          return rpc('tools/call', { name: 'read_snapshot', arguments: {} });
        });
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw Error('AUTHORIZATION_TIMEOUT');
  }
  return { journal, broker, wait, resume, close() { listener.close(); journal.close(); } };
}
