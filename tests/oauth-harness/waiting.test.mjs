import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ManagedOAuth, MCP_AUTHORIZATION } from '../../src/oauth-harness/managed.mjs';
import { createNativeAutomationRunner } from '../../src/native-automation-runner.mjs';

// Real coordinator/journal/runner, deterministic Session and Broker boundaries.
function fixture(t, { ready = false, timeoutMs = 500, grantDelay = 750, runtimeName = 'harness', beforeAdmit } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'oauth-wait-'));
  let oauth, execution = Promise.resolve(), authorized = ready, state = 'idle', brokerStatus;
  let prompts = 0, continuations = 0, cancellations = 0, effects = 0, grants = 0;
  const session = { id: 'session', append() {} }, events = [];
  const args = { operation: 'call', tool: 'GetApiDefinition', arguments: { Action: 'DescribeVpcs' } };
  const agent = { session,
    cancel() { cancellations++; state = 'cancelled'; },
    whenIdle: () => execution,
    followup(message) {
      continuations++; assert.equal(message.source.kind, 'mcp-oauth');
      assert.match(JSON.stringify(message), /DescribeVpcs/);
      execution = (async () => {
        // A native continuation may retry the interrupted call with a new id.
        await oauth.call('cloud', args, { invocation: { callId: 'retried' } });
        state = 'completed';
        events.push({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'done' }] } } },
          { type: 'turn/end', data: { reason: { kind: 'completed' } } });
      })();
    },
  };
  const services = {
    agents: { withoutInitiator: fn => fn() },
    sessions: { get: () => session, flush: async () => true },
    permissionPresets: { set() {} }, approval: { setPolicy() {} },
    sessionController: { create: async () => {}, projections: async () => ({ asOfSeq: 9 }),
      resolveAgent: async () => ({ agent }),
      prompt: async () => {
        prompts++; state = 'running';
        execution = oauth.call('cloud', args, { invocation: { callId: 'original' } })
          .then(() => {
            if (state !== 'cancelled') {
              state = 'completed';
              events.push({ type: 'turn/end', data: { reason: { kind: 'completed' } } });
            }
          }, () => {});
      },
      events: async () => ({ records: events.map(event => ({ type: 'event', event })) }),
    },
  };
  oauth = new ManagedOAuth({ runtime: { identity: { runtimeName },
    declaration: { resources: { mcp_servers: [{ id: 'cloud', auth_mode: 'oauth' }] } } },
    env: {}, directory, ctx: { get: name => services[name] },
    adapters: { callMcpTool: async () => { effects++; return { Action: 'DescribeVpcs' }; } } });
  oauth.initializeAuthority = async () => {};
  const wait = () => ({ wait_id: 'wait', revision: 1, status: brokerStatus || (authorized ? 'credential_ready' : 'awaiting_authorization') });
  oauth.client.call = async operation => {
    if (operation === 'RuntimeMcpOAuthIO') return { status: 'ready' };
    if (operation === 'AdmitMcpToolCall') { await beforeAdmit?.(); return { config_id: 'cloud', session_id: 'session' }; }
    if (operation === 'ResolveMcpCredential') { assert(authorized); return { resource: 'https://fixture.test', access_token: 'fixture' }; }
    return wait();
  };
  const runner = createNativeAutomationRunner({ getService: name => services[name], timeoutMs, admit: async () => ({ presetId: 'fixture' }) });
  const input = { runId: 'run', requestId: 'request', sessionId: 'session', platformSession: { sessionId: 'session' },
    [MCP_AUTHORIZATION]: { permit: 'fixture', claims: { task_id: 'task' } } };
  const timers = [];
  const run = (signal, cancelRun) => oauth.run(input, () => runner({ sessionId: 'session', occurrenceId: 'run', input: 'query', signal }),
    name => { if (name === 'mcp.authorization.requested') {
      grants++; timers.push(setTimeout(() => { authorized = true; }, grantDelay));
    } }, {}, signal, undefined, cancelRun);
  t.after(async () => { timers.forEach(clearTimeout); authorized = true; await execution; oauth.close(); rmSync(directory, { recursive: true, force: true }); });
  return { run, oauth, setBrokerStatus(value) { brokerStatus = value; }, authorize() { authorized = true; brokerStatus = undefined; }, counts: () => ({ prompts, continuations, cancellations, effects, grants }) };
}

test('human OAuth wait outlives the native execution budget and resumes the same task once', { timeout: 5000 }, async t => {
  const f = fixture(t);
  const result = await f.run();
  assert.equal(result.output, 'done');
  assert.deepEqual(f.counts(), { prompts: 1, continuations: 1, cancellations: 1, effects: 1, grants: 1 });
  assert.equal(f.oauth.listPending().length, 0);
});

test('already authorized OAuth calls stay in the current native turn', async t => {
  const f = fixture(t, { ready: true });
  await f.run();
  assert.deepEqual(f.counts(), { prompts: 1, continuations: 0, cancellations: 0, effects: 1, grants: 0 });
});

test('cancel during the human wait cannot execute a tool after a late grant', { timeout: 5000 }, async t => {
  const f = fixture(t, { timeoutMs: 1000, grantDelay: 150 });
  const abort = new AbortController(), pending = f.run(abort.signal);
  while (!f.counts().grants) await delay(5);
  const reason = new Error('user cancelled'); abort.abort(reason);
  await assert.rejects(pending, error => error === reason);
  await delay(200);
  assert.equal(f.counts().effects, 0); assert.equal(f.counts().continuations, 0);
  assert.equal(f.oauth.listPending().length, 0);
});

test('cancel during admission cannot leave a late recoverable wait', { timeout: 5000 }, async t => {
  let entered, release;
  const admitting = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const f = fixture(t, { beforeAdmit: () => { entered(); return gate; } });
  const abort = new AbortController(), pending = f.run(abort.signal);
  await admitting;
  const reason = new Error('cancel during admission'); abort.abort(reason);
  await assert.rejects(pending, error => error === reason);
  release(); await delay(50);
  assert.equal(f.oauth.listPending().length, 0);
  assert.equal(f.counts().effects, 0); assert.equal(f.counts().grants, 0);
});

for (const status of ['cancelled', 'expired', 'failed']) test(`Broker ${status} removes the persisted run from cold recovery`, { timeout: 5000 }, async t => {
  const f = fixture(t, { grantDelay: 100000 });
  const pending = f.run();
  while (!f.counts().grants) await delay(5);
  f.setBrokerStatus(status);
  await assert.rejects(pending, { code: 'MCP_AUTHORIZATION_FAILED' });
  assert.equal(f.oauth.listPending().length, 0);
  assert.equal(f.counts().effects, 0);
});

test('retryable authorization failure keeps the original wait until authorization succeeds', { timeout: 5000 }, async t => {
  const f = fixture(t, { grantDelay: 100000 });
  let settled = false;
  const pending = f.run().finally(() => { settled = true; });
  void pending.catch(() => {});
  while (!f.counts().grants) await delay(5);
  f.setBrokerStatus('authorization_failed');
  await delay(800);
  assert.equal(settled, false);
  assert.equal(f.oauth.listPending().length, 1);
  f.authorize();
  assert.equal((await pending).output, 'done');
  assert.equal(f.counts().effects, 1);
  assert.equal(f.counts().prompts, 1);
  assert.equal(f.oauth.listPending().length, 0);
});

test('409 INSUFFICIENT_SCOPE from RuntimeMcpOAuthIO during wait keeps original wait alive for retry', { timeout: 5000 }, async t => {
  const f = fixture(t, { grantDelay: 100000 });
  const origCall = f.oauth.client.call.bind(f.oauth.client);
  let failIoOnce = true;
  f.oauth.client.call = async (operation, body) => {
    if (operation === 'RuntimeMcpOAuthIO' && body?.wait_id && failIoOnce) {
      failIoOnce = false;
      f.setBrokerStatus('authorization_failed');
      throw Object.assign(new Error('INSUFFICIENT_SCOPE'), { code: 'INSUFFICIENT_SCOPE', status: 409 });
    }
    return origCall(operation, body);
  };
  let settled = false;
  const pending = f.run().finally(() => { settled = true; });
  void pending.catch(() => {});
  while (!f.counts().grants) await delay(5);
  await delay(800);
  assert.equal(settled, false);
  assert.equal(f.oauth.listPending().length, 1);
  f.authorize();
  assert.equal((await pending).output, 'done');
  assert.equal(f.counts().effects, 1);
  assert.equal(f.oauth.listPending().length, 0);
});

for (const runtimeName of ['codex', 'dsh-native']) test(runtimeName + ' cancels the live native turn when the user cancels OAuth', { timeout: 5000 }, async t => {
  const f = fixture(t, { runtimeName, timeoutMs: 2500, grantDelay: 100000 });
  const abort = new AbortController();
  const pending = f.run(abort.signal, () => abort.abort(Object.assign(new Error('cancelled'), { code: 'RUNTIME_CANCELLED' })));
  while (!f.counts().grants) await delay(5);
  f.setBrokerStatus('cancelled');
  await assert.rejects(pending, { code: 'RUNTIME_CANCELLED' });
  assert.equal(f.counts().cancellations, 1);
  assert.equal(f.counts().effects, 0);
  assert.equal(f.oauth.listPending().length, 0);
});
