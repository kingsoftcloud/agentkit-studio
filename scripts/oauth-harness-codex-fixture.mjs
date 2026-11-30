import { continueCodex } from '../src/oauth-harness/continuation.mjs';
/** Native Codex + real Broker local Docker fixture. */
import { runtimeFixture } from "./oauth-harness-runtime-fixture.mjs";
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';

const phase = process.argv[2];
const mode = process.env.LAB_MODE || 'oauth';
const state = '/state';
const runtime = await runtimeFixture('codex', state);
const model = createServer(async (req, res) => {
  let raw = ''; for await (const part of req) raw += part;
  const body = JSON.parse(raw || '{}');
  if (mode === 'chat' || (body.input || []).some(item => item.type === 'function_call_output' && item.call_id === 'call_oauth_read')) {
    const response = { id: 'resp_final', object: 'response', status: 'completed', output: [{type:'message',id:'msg_final',role:'assistant',status:'completed',content:[{type:'output_text',text:'RECOVERED',annotations:[]}]}], usage: {input_tokens:1,output_tokens:1,total_tokens:2} };
    res.writeHead(200, {'Content-Type':'text/event-stream'});
    for (const event of [
      {type:'response.created',response:{...response,status:'in_progress',output:[]}},
      {type:'response.output_item.added',output_index:0,item:{...response.output[0],content:[]}},
      {type:'response.content_part.added',output_index:0,item_id:'msg_final',content_index:0,part:{type:'output_text',text:'',annotations:[]}},
      {type:'response.output_text.delta',output_index:0,item_id:'msg_final',content_index:0,delta:'RECOVERED'},
      {type:'response.output_item.done',output_index:0,item:response.output[0]},
      {type:'response.completed',response}
    ]) res.write('event: '+event.type+'\ndata: '+JSON.stringify(event)+'\n\n');
    res.end();
    return;
  }
  const done = (body.input || []).some(item => item.type === 'function_call_output');
  const name = done ? 'oauth_read' : 'before';
  const item = { type: 'function_call', id: 'fc_' + name, call_id: 'call_' + name,
    name, arguments: '{}' };
  const response = { id: 'resp_' + name, object: 'response', status: 'completed',
    output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const event of [
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '' } },
    { type: 'response.function_call_arguments.delta', output_index: 0, item_id: item.id, delta: '{}' },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response },
  ]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  res.end();
});
await new Promise(resolve => model.listen(18888, '127.0.0.1', resolve));
const child = spawn('node', ['/opt/agentkit/runtime/node_modules/@openai/codex/bin/codex.js',
  'app-server', '--stdio', '-c', 'model_provider="fixture"', '-c', 'model="fixture-model"',
  '-c', 'model_providers.fixture.name="fixture"',
  '-c', 'model_providers.fixture.base_url="http://127.0.0.1:18888/v1"',
  '-c', 'model_providers.fixture.wire_api="responses"',
  '-c', 'model_providers.fixture.requires_openai_auth=false'],
{ env: { ...process.env, CODEX_HOME: state + '/codex' }, stdio: ['pipe', 'pipe', 'pipe'] });
let serial = 0, buffer = '';
const pending = new Map();
let completedResolve;
const completed = new Promise(resolve => { completedResolve = resolve; });
const send = value => child.stdin.write(JSON.stringify(value) + '\n');
const request = (method, params) => new Promise((resolve, reject) => {
  const id = ++serial; pending.set(id, { resolve, reject }); send({ id, method, params });
});
child.stderr.on('data', value => appendFileSync(state + '/stderr.log', value));
child.stdout.on('data', value => {
  buffer += value;
  let end;
  while ((end = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
    let message; try { message = JSON.parse(line); } catch { continue; }
    appendFileSync(state + '/' + phase + '.jsonl', JSON.stringify(message) + '\n');
    if (message.method === 'turn/completed') {
      writeFileSync(state + '/completed.json', JSON.stringify(message.params));
      console.log('COMPLETE');
      completedResolve(message.params);
    }
    if (message.method === 'item/tool/call') {
      if (message.params.tool === 'before') {
        const invoke = async () => {
          appendFileSync(state + '/executions.jsonl', JSON.stringify({ phase, tool: 'before' }) + '\n');
          return { success: true, contentItems: [{ type: 'inputText', text: 'before done' }] };
        };
        (mode === 'oauth' ? runtime.journal.execute('codex:' + message.params.callId, {name:'before',arguments:message.params.arguments}, invoke) : invoke())
          .then(result => send({id:message.id,result})).catch(error => {console.error(error);process.exit(1);});
      } else if (mode === 'key') {
        fetch('http://127.0.0.1:19991/key-mcp', { method:'POST', headers:{'content-type':'application/json',authorization:'Bearer fixture-static-key'},
          body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'read_snapshot',arguments:{}}}) })
          .then(async response => { if (!response.ok) throw Error('KEY_MCP_FAILED'); return response.json(); })
          .then(result => send({id:message.id,result:{success:true,contentItems:[{type:'inputText',text:JSON.stringify(result.result)}]}}))
          .catch(error => { console.error(error); process.exit(1); });
      } else {
        writeFileSync(state + '/waiting.json', JSON.stringify(message));
        runtime.wait(message.params.callId, { threadId: message.params.threadId, turnId: message.params.turnId }).then(() => console.log('BROKER_WAIT_DURABLE')).catch(error => {console.error(error); process.exit(1);});
        console.log('WAITING', message.params.threadId, message.params.turnId, message.params.callId);
      }
    } else if (pending.has(message.id)) {
      const waiter = pending.get(message.id); pending.delete(message.id);
      message.error ? waiter.reject(new Error(JSON.stringify(message.error))) : waiter.resolve(message.result);
    }
  }
});
await request('initialize', { clientInfo: { name: 'oauth-recovery-probe', version: '1' }, capabilities: { experimentalApi: true } });
send({ method: 'initialized' });
if (phase === 'start') {
  const result = await request('thread/start', { cwd: '/tmp', ephemeral: false, model: 'fixture-model',
    approvalPolicy: 'never', sandbox: 'read-only', dynamicTools: ['before', 'oauth_read'].map(name => ({ name,
      description: name, inputSchema: { type: 'object', properties: {} } })) });
  writeFileSync(state + '/thread.json', JSON.stringify(result.thread));
  console.log('TURN', JSON.stringify(await request('turn/start', { threadId: result.thread.id,
    input: [{ type: 'text', text: 'Call before then oauth_read.', text_elements: [] }] })));
} else {
  const thread = JSON.parse(readFileSync(state + '/thread.json'));
  for (const method of ['thread/read', 'thread/resume']) {
    try { console.log(method, JSON.stringify(await request(method, { threadId: thread.id, includeTurns: true }))); }
    catch (error) { console.log(method, error.message); }
  }
  if (phase === 'continue') {
    const pendingCall = JSON.parse(readFileSync(state + '/waiting.json')).params;
    const wait = JSON.parse(readFileSync(state + '/authorization.json'));
    const result = await runtime.resume(wait.wait_id, pendingCall.callId);
    console.log('BROKER_AUTHORIZED');
    await continueCodex({ journal: runtime.journal, runId: 'codex', waitId: wait.wait_id, call: pendingCall, result, rpc: request, completion: completed });
    await runtime.broker.call('confirm', { wait_id: wait.wait_id, phase: 'resumed' });
    console.log('CONTINUATION_ACKNOWLEDGED');
  }
}
// The orchestrator kills the waiting container. Completed turns write evidence.
setTimeout(() => { console.error('FIXTURE_TIMEOUT'); process.exit(1); }, 300000).unref();
