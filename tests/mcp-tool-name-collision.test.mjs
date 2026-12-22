import test from 'node:test';
import assert from 'node:assert/strict';

import { disambiguateMcpToolName } from '../src/mcp-tool-names.mjs';
import { prepareLocalResourceContext, codexToolBindings } from '../src/local-runtime.mjs';
import { createCodexResourceContext } from '../src/providers/codex-resource-context.mjs';

test('disambiguateMcpToolName preserves unique names and suffixes collisions deterministically within 64 chars', () => {
  const seen = new Set();
  const first = disambiguateMcpToolName('get_supported_locations', 'mcp_aab3ab8cc6fd498fc045b929', seen);
  assert.equal(first, 'get_supported_locations');
  seen.add(first);

  const second = disambiguateMcpToolName('get_supported_locations', 'mcp_a1eca8f577c30a922814c288', seen);
  assert.equal(second, 'get_supported_locations__a1eca8f5');
  assert.ok(second.length <= 64);
  seen.add(second);

  // Even a third collision with the same resourceId gets a unique numeric suffix
  const third = disambiguateMcpToolName('get_supported_locations', 'mcp_a1eca8f577c30a922814c288', seen);
  assert.equal(third, 'get_supported_locations__a1eca8f5_2');
  assert.ok(third.length <= 64);

  // Very long tool names stay <= 64 chars
  const longName = 'a'.repeat(70);
  const longSeen = new Set([longName]);
  const disambiguatedLong = disambiguateMcpToolName(longName, 'mcp_deadbeef1234', longSeen);
  assert.ok(disambiguatedLong.length <= 64);
  assert.ok(disambiguatedLong.endsWith('__deadbeef'));
});

test('prepareLocalResourceContext and codexResourceContext route colliding MCP tools to their own upstream resource with original tool name', async () => {
  const calls = [];
  const resourceAdapter = {
    async listMcpTools(binding) {
      const id = typeof binding === 'string' ? binding : binding.resourceId;
      return [
        {
          name: 'get_supported_locations',
          description: `Locations from ${id}`,
          inputSchema: { type: 'object', properties: {} },
        },
      ];
    },
    async callMcpTool(binding, toolName, args) {
      const id = typeof binding === 'string' ? binding : binding.resourceId;
      calls.push({ id, toolName, args });
      return [{ type: 'text', text: `${id}:${toolName}` }];
    },
  };

  const record = {
    id: 'ar-collision-test',
    spec: {
      bindings: {
        mcpServers: [
          { resourceId: 'mcp_aab3ab8cc6fd498fc045b929' },
          { resourceId: 'mcp_a1eca8f577c30a922814c288' },
        ],
      },
    },
  };

  const prepared = await prepareLocalResourceContext({
    record,
    agentId: record.id,
    userId: 'u-1',
    resourceAdapter,
  });

  assert.equal(prepared.tools.length, 2);
  assert.equal(prepared.tools[0].name, 'get_supported_locations');
  assert.equal(prepared.tools[0].boundName, 'get_supported_locations');
  assert.match(prepared.tools[0].description, /\[MCP: mcp_aab3ab8cc6fd498fc045b929\]/);
  assert.equal(prepared.tools[1].name, 'get_supported_locations__a1eca8f5');
  assert.equal(prepared.tools[1].boundName, 'get_supported_locations');
  assert.match(prepared.tools[1].description, /\[MCP: mcp_a1eca8f577c30a922814c288\]/);
  assert.match(prepared.resourceContext, /Bound MCP servers \(2 total/);
  assert.match(prepared.resourceContext, /mcp_aab3ab8cc6fd498fc045b929/);
  assert.match(prepared.resourceContext, /mcp_a1eca8f577c30a922814c288/);

  const bindings = codexToolBindings(prepared.tools);
  assert.deepEqual(bindings.map(b => b.name), [
    'get_supported_locations',
    'get_supported_locations__a1eca8f5',
  ]);

  const makeContext = createCodexResourceContext({
    agentStore: { async get() { return record; } },
    resources: resourceAdapter,
  });
  const ctx = await makeContext({ agentId: record.id, sessionId: 'sess-1', userId: 'u-1', input: 'test' });
  await ctx.toolHandler({ name: 'get_supported_locations', arguments: { q: 1 }, callId: 'c1' });
  await ctx.toolHandler({ name: 'get_supported_locations__a1eca8f5', arguments: { q: 2 }, callId: 'c2' });

  // KSXC wraps MCP tools with studio_mcp_ prefix; it must still send the original boundName upstream
  // and list the final studio_mcp_* callable names in the system prompt summary.
  const ksxcCtx = await makeContext({
    agentId: record.id,
    sessionId: 'sess-2',
    userId: 'u-1',
    input: 'test',
    runtime: 'ksxc',
    authorizeTool: async () => 'allowed-once',
  });
  assert.match(ksxcCtx.systemPrompt, /studio_mcp_get_supported_locations__a1eca8f5/);
  assert.match(ksxcCtx.systemPrompt, /已暴露工具: studio_mcp_get_supported_locations\b/);
  await ksxcCtx.toolHandler({ name: 'studio_mcp_get_supported_locations__a1eca8f5', arguments: { q: 3 }, callId: 'c3' });

  assert.deepEqual(calls, [
    { id: 'mcp_aab3ab8cc6fd498fc045b929', toolName: 'get_supported_locations', args: { q: 1 } },
    { id: 'mcp_a1eca8f577c30a922814c288', toolName: 'get_supported_locations', args: { q: 2 } },
    { id: 'mcp_a1eca8f577c30a922814c288', toolName: 'get_supported_locations', args: { q: 3 } },
  ]);
});
