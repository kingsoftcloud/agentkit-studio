import test from 'node:test';
import assert from 'node:assert/strict';
import {createModelService} from '../src/model-service.mjs';
import {createModelBridge,DSH_MODEL_SETTINGS_NS,DSH_DEFAULT_MODEL_SETTINGS_NS} from '../src/client/dsh/model-bridge.mjs';
const profile={id:'profile',provider:'custom',modelName:'actual',baseUrl:'https://gateway.invalid/v1',input:['text','image']};

test('Studio UI and Native admission share actual normalized capacities rather than different constants',async()=>{
  let reads=0;const namespaces=[{ns:DSH_MODEL_SETTINGS_NS,revision:1,value:{providers:{}}},{ns:DSH_DEFAULT_MODEL_SETTINGS_NS,revision:1,value:{}}];
  const service=createModelService({configuration:{resolve:async()=>({values:{modelProfiles:[profile]}})},credentials:{resolve:async()=>({value:'private'})},
    fetchImpl:async()=>{reads++;return new Response(JSON.stringify({data:[{id:'actual',context_length:'1024k',max_output_tokens:65536,input_modalities:['text']},
      {id:'other',context_window:32000,max_completion_tokens:4096}]}));}});
  const selected=await service.profile('profile'); const [a,b]=await Promise.all([service.capabilities(selected),service.capabilities(selected)]);
  assert.equal(reads,1);assert.deepEqual(a,b);assert.equal(a.advertisedMaxOutputTokens,65536);assert.equal(a.maxOutputTokens,65536);
  const writes=[];
  const bridge=createModelBridge({hostRemote:{modelCatalog:id=>service.catalog(id)}}).createDshModelBridge({remote:{settings:{
    describe:async()=>({ok:true,value:{namespaces}}),mutate:async(ns,ops)=>{writes.push({ns,ops});return {ok:true};}},credentials:{set:()=>assert.fail('No credential write requested')}}});
  await bridge.applyProfiles({profiles:[profile]});
  const models=writes[0].ops.find(op=>op.op==='set').value.models;
  assert.equal(models.length,1,'a route serves exactly its own model, never the whole vendor catalog');
  assert.equal(models[0].contextWindow,a.contextWindow);assert.equal(models[0].maxTokens,a.maxOutputTokens);assert.deepEqual(models[0].input,a.input);
  assert.equal(JSON.stringify(writes).includes('private'),false);
});
test('unavailable model catalogs expose unknown maxima and a bounded operating fallback without copying provider errors',async()=>{
  const service=createModelService({configuration:{resolve:async()=>({values:{modelProfiles:[profile]}})},credentials:{resolve:async()=>({value:'private'})},
    fetchImpl:async()=>{throw Error('private transport details');}});
  const fact=await service.capabilities(await service.profile('profile'));
  assert.equal(fact.catalogState,'unavailable');assert.equal(fact.advertisedMaxOutputTokens,null);assert.equal(fact.maxOutputTokens,8192);
  assert.equal(JSON.stringify(fact).includes('private'),false);
});

test('Anthropic profiles omit OpenAI-only compatibility options when synchronizing the model directory', async () => {
  const namespaces = [{ ns: DSH_MODEL_SETTINGS_NS, value: { providers: {} } }, { ns: DSH_DEFAULT_MODEL_SETTINGS_NS, value: {} }];
  const writes = [];
  const bridge = createModelBridge({ hostRemote: { modelCatalog: async () => ({ items: [] }) } }).createDshModelBridge({
    remote: { settings: {
      describe: async () => ({ ok: true, value: { namespaces } }),
      mutate: async (ns, operations) => { writes.push({ ns, operations }); return { ok: true }; },
    } },
  });
  await bridge.applyProfiles({ profiles: [{ ...profile, protocol: 'anthropic-messages' }] });
  const provider = writes.find(write => write.ns === DSH_MODEL_SETTINGS_NS).operations[0].value;
  assert.equal(provider.api, 'anthropic-messages');
  assert.equal(Object.hasOwn(provider, 'compat'), false);
});

test('an Anthropic route carries the version segment DSH appends /messages to', async () => {
  const namespaces = [{ ns: DSH_MODEL_SETTINGS_NS, value: { providers: {} } }, { ns: DSH_DEFAULT_MODEL_SETTINGS_NS, value: {} }];
  const writes = [];
  const bridge = createModelBridge({ hostRemote: { modelCatalog: async () => ({ items: [] }) } }).createDshModelBridge({
    remote: { settings: {
      describe: async () => ({ ok: true, value: { namespaces } }),
      mutate: async (ns, operations) => { writes.push({ ns, operations }); return { ok: true }; },
    } },
  });
  const routeBaseUrl = async baseUrl => {
    writes.length = 0;
    await bridge.applyProfiles({ profiles: [{ ...profile, baseUrl, protocol: 'anthropic-messages' }] });
    return writes.find(write => write.ns === DSH_MODEL_SETTINGS_NS).operations[0].value.baseURL;
  };
  // The official DeepSeek Anthropic root has no version segment of its own, so
  // DSH would append `/messages` to `/anthropic` and 404 on a summary request.
  assert.equal(await routeBaseUrl('https://api.deepseek.com/anthropic'), 'https://api.deepseek.com/anthropic/v1');
  // A gateway that already names its own version keeps it untouched.
  assert.equal(await routeBaseUrl('https://gateway.invalid/v1'), 'https://gateway.invalid/v1');
});


test('DSH keeps each declared protocol on its own connection', async () => {
  const namespaces = [{ ns: DSH_MODEL_SETTINGS_NS, value: { providers: {} } }, { ns: DSH_DEFAULT_MODEL_SETTINGS_NS, value: {} }];
  const writes = [];
  const bridge = createModelBridge({ hostRemote: { modelCatalog: async () => ({ items: [] }) } }).createDshModelBridge({
    remote: { settings: {
      describe: async () => ({ ok: true, value: { namespaces } }),
      mutate: async (ns, operations) => { writes.push({ ns, operations }); return { ok: true }; },
    } },
  });
  const chat = { ...profile, connectionId: 'chat-gateway' };
  const responses = { ...profile, id: 'second', modelName: 'second', protocol: 'openai-responses', connectionId: 'responses-gateway' };
  await assert.rejects(bridge.applyProfiles({ profiles: [chat, { ...responses, connectionId: chat.connectionId }] }),
    { code: 'MODEL_CONNECTION_PROTOCOL_CONFLICT' });
  assert.deepEqual(writes, []);
  await bridge.applyProfiles({ profiles: [chat, responses] });
  const operations = writes.find(write => write.ns === DSH_MODEL_SETTINGS_NS).operations;
  assert.deepEqual(operations.map(op => [op.value.api, op.value.models[0].id]),
    [['openai-completions', 'actual'], ['openai-responses', 'second']]);
});

test('DSH preserves validated connection headers and rejects conflicting headers on one route', async () => {
  const namespaces = [{ ns: DSH_MODEL_SETTINGS_NS, value: { providers: {} } }, { ns: DSH_DEFAULT_MODEL_SETTINGS_NS, value: {} }];
  const writes = [];
  const bridge = createModelBridge({ hostRemote: { modelCatalog: async () => ({ items: [] }) } }).createDshModelBridge({
    remote: { settings: {
      describe: async () => ({ ok: true, value: { namespaces } }),
      mutate: async (ns, operations) => { writes.push({ ns, operations }); return { ok: true }; },
    } },
  });
  const first = { ...profile, connectionId: 'fixture', headers: { 'X-Client-Type': ' fixture ' } };
  const second = { ...profile, id: 'second', modelName: 'second', connectionId: first.connectionId,
    headers: { 'x-client-type': 'fixture' } };
  await bridge.applyProfiles({ profiles: [first, second] });
  const provider = writes.find(write => write.ns === DSH_MODEL_SETTINGS_NS).operations[0].value;
  assert.deepEqual(provider.headers, { 'X-Client-Type': 'fixture' });
  assert.equal(provider.models.length, 2);
  writes.length = 0;
  await assert.rejects(bridge.applyProfiles({ profiles: [first, { ...second, headers: { 'x-client-type': 'other' } }] }),
    /同一模型连接的请求头必须一致/);
  assert.deepEqual(writes, []);
});

test('a failed settings save restores the durable Responses gateway at the revision it wrote', async () => {
  const route = 'agentkit-studio-shared';
  const inherited = 'agentkit-studio-inherited';
  const upstream = 'https://kspmas.ksyun.com/v1';
  const active = { baseURL: 'http://127.0.0.1:43210/agentkit/models/https/v1', apiKeyEnv: 'MODEL_KEY' };
  const namespaces = [{
    ns: DSH_MODEL_SETTINGS_NS, revision: 4, value: { providers: { [route]: active, [inherited]: active } },
    base: { providers: { [route]: { baseURL: 'https://previous.example/v1' }, [inherited]: { baseURL: upstream } } },
    user: { providers: { [route]: { baseURL: upstream } } },
  }, { ns: DSH_DEFAULT_MODEL_SETTINGS_NS, revision: 7, value: {} }];
  const writes = [];
  const bridge = createModelBridge({ hostRemote: { modelCatalog: async () => ({ items: [] }) } }).createDshModelBridge({
    remote: { settings: {
      describe: async () => ({ ok: true, value: { namespaces } }),
      mutate: async (ns, operations, revision) => {
        writes.push({ ns, operations, revision });
        if (ns === DSH_DEFAULT_MODEL_SETTINGS_NS) return { ok: false, error: { message: 'default failed' } };
        return { ok: true, value: { revision: revision + 1 } };
      },
    } },
  });
  await assert.rejects(bridge.applyProfiles({ profiles: [{ ...profile, connectionId: 'shared', protocol: 'openai-responses' }] }), /default failed/);
  const restore = writes.filter(write => write.ns === DSH_MODEL_SETTINGS_NS)[1];
  assert.equal(restore.revision, 5);
  assert.deepEqual(restore.operations, [route, inherited].map(key => ({
    op: 'set', path: ['providers', key], value: { baseURL: upstream, apiKeyEnv: 'MODEL_KEY' },
  })));
});
