import { continueDeepSeek } from '../src/oauth-harness/continuation.mjs';
/** Local integration plugin, loaded by the official DSH CLI profile. */
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { createUserMessage, LlmAdapter } from '/opt/agentkit/runtime/node_modules/@deepseek-ai/dsh-llm/lib/index.js';
import { runtimeFixture } from './oauth-harness-runtime-fixture.mjs';

export const name = 'oauth-harness-local-integration';
export const inject = ['llm', 'tools', 'agents', 'sessions'];

export async function apply(ctx) {
  const directory = '/state', recovering = process.env.LAB_PHASE === 'resume';
  const mode = process.env.LAB_MODE || 'oauth';
  const runtime = await runtimeFixture('deepseek', directory);
  ctx.effect(() => () => runtime.close());
  let agent;
  class Model extends LlmAdapter {
    resolveModel(provider, id) { return Promise.resolve({ provider, id, name: id }); }
    async *stream(request) {
      const text = JSON.stringify(request);
      appendFileSync(directory + '/models.jsonl', JSON.stringify({ recovering, hasBefore: text.includes('before done'), hasResult: text.includes('private snapshot') }) + '\n');
      if (mode === 'chat' || text.includes('private snapshot')) {
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'text-delta', index: 0, text: 'RECOVERED private snapshot for alice' };
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'RECOVERED private snapshot for alice' } };
        yield { type: 'finish', reason: { kind: 'stop' } };
        return;
      }
      const name = text.includes('before done') ? 'oauth_read' : 'before';
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id: 'call_' + name, name, argumentsDelta: '{}' };
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'call_' + name, name, arguments: '{}' } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    }
  }
  ctx.llm.registerAdapter(['oauth-lab'], new Model());
  for (const name of ['before', 'oauth_read']) ctx.tools.register({ name, description: name,
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      render: (_, result) => [{ type: 'text', text: result.text }] },
    execute: async () => {
      if (name === 'before') return runtime.journal.execute('deepseek:before', { name }, async () => {
        appendFileSync(directory + '/executions.jsonl', JSON.stringify({ name }) + '\n');
        return { text: 'before done' };
      });
      if (mode === 'key') {
        const response = await fetch('http://127.0.0.1:19991/key-mcp', {method:'POST',headers:{'content-type':'application/json',authorization:'Bearer fixture-static-key'},
          body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'read_snapshot',arguments:{}}})});
        if (!response.ok) throw Error('KEY_MCP_FAILED');
        return {text:JSON.stringify((await response.json()).result)};
      }
      if (await ctx.sessions.flush(agent.session) !== true) throw Error('WAIT_NOT_DURABLE');
      const reference = { threadId: 'deepseek', callId: 'call_oauth_read' };
      writeFileSync(directory + '/waiting.json', JSON.stringify(reference));
      await runtime.wait(reference.callId, reference);
      console.log('BROKER_WAIT_DURABLE');
      return new Promise(() => {}); // Orchestrator destroys this waiting container.
    } });
  const options = { agentOptions: { provider: 'oauth-lab', model: 'fixture' } };
  const handle = recovering
    ? await ctx.agents.resume({ ...options, resumeSessionId: 'deepseek' })
    : await ctx.agents.create({ ...options, sessionId: 'deepseek' });
  agent = handle.agent;
  async function drive() {
    if (recovering) {
      const wait = JSON.parse(readFileSync(directory + '/authorization.json'));
      const result = await runtime.resume(wait.wait_id, 'call_oauth_read');
      // DSH's default engine closes an interrupted native turn on load. This
      // internal continuation retains the platform run and persisted session;
      // it must not be represented as another user request.
      await continueDeepSeek({ journal: runtime.journal, runId: 'deepseek', waitId: wait.wait_id, callId: 'call_oauth_read', result, agent, createMessage: createUserMessage, flush: session => ctx.sessions.flush(session) });
      await runtime.broker.call('confirm', { wait_id: wait.wait_id, phase: 'resumed' });
    } else agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Read my snapshot' }] }));
    await agent.whenIdle();
    await ctx.sessions.flush(agent.session);
    writeFileSync(directory + '/completed.json', JSON.stringify({ platformRun: 'deepseek', events: agent.session.snapshotEvents() }));
    console.log('COMPLETE');
  }
  void drive().catch(error => { console.error(error); process.exit(1); });
}
