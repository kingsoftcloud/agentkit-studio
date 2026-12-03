import { createHash } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';
import { ENGINE_COMMAND_VERIFIER, ENGINE_VERIFICATION } from './engine-service-client.mjs';

const MAX_EVIDENCE_REFS = 16;
const WORKSPACE_TEST_COMMAND = /^(?:(?:npm|pnpm|yarn|bun) test|node --test|python3? -m pytest)$/;
const STANDALONE_TEST = /^(?:Run[ \t]+|运行[ \t]*)`([^`]{1,40})`[。.]?$/i;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const COMMAND_DECLARATION = /^(?:验收命令|Acceptance command)\s*[:：]\s*/i;

// A standalone, explicit instruction is required. Examples, agent progress,
// model-authored test commands and historical messages cannot set acceptance.
function requestedCommands(goal) {
  const commands = [];
  let malformed = false;
  for (const line of goal.trimEnd().split(/\r?\n/).reverse()) {
    const declaration = line.trim();
    const prefix = COMMAND_DECLARATION.exec(declaration);
    if (!prefix) break;
    const match = /^`([^`\r\n]{1,1024})`[。.]?$/.exec(declaration.slice(prefix[0].length));
    const command = match?.[1].trim();
    if (command) commands.push(command);
    else malformed = true;
  }
  const standalone = !commands.length && !malformed;
  if (standalone) {
    // Recognize direct test instructions in the original objective only.
    // Quoted examples, code fences and arbitrary shell remain opt-in.
    let fence;
    for (const line of goal.split(/\r?\n/)) {
      const marker = FENCE.exec(line);
      if (fence) {
        if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
        continue;
      }
      if (marker) { fence = marker[1]; continue; }
      const test = STANDALONE_TEST.exec(line.trimEnd());
      if (test && WORKSPACE_TEST_COMMAND.test(test[1])) commands.push(test[1]);
    }
  } else commands.reverse();
  return { commands: [...new Set(commands)], malformed, standalone };
}

function currentCommandReceipt(request, command, standalone, workspaceRoot) {
  const receipt = request.evidence.calls.find(item => {
    const args = item.call?.arguments;
    if (item.call?.name !== 'run_command' || typeof args?.command !== 'string'
      || args.hasEnvironmentOverride || args.background) return false;
    const cwd = args.cwd;
    if (cwd && cwd !== '.' && !(standalone && workspaceRoot && typeof cwd === 'string'
      && isAbsolute(cwd) && resolve(cwd) === workspaceRoot)) return false;
    const actual = args.command.trim();
    // A stderr-to-stdout redirect preserves exit status. A pipeline, shell
    // chain, or alternate runner is still not evidence of the declared test.
    return actual === command || standalone && WORKSPACE_TEST_COMMAND.test(command) && actual === command + ' 2>&1';
  });
  if (!receipt) return null;
  const observed = receipt.workspaceChangeObservation;
  const exitCode = receipt.content?.exit_code;
  const commandStatus = receipt.content?.status;
  if (receipt.status === 'uncertain' || receipt.content?.execution_denied === true) return { unavailable: true };
  if (typeof receipt.eventId !== 'string' || !receipt.eventId || !request.workspaceRevision
    || observed?.status !== 'captured' || observed.revision !== request.workspaceRevision
    || receipt.status !== 'ok' || receipt.content?.evidence_incomplete !== false
    || !Number.isSafeInteger(exitCode) || !['completed', 'failed'].includes(commandStatus)
    || commandStatus === 'failed' && exitCode === 0) return null;
  return { exitCode, eventId: receipt.eventId };
}

export function nativeEngineVerification({ objective, runId, workspaceRoot }) {
  const { commands, malformed, standalone } = requestedCommands(objective);
  if (!commands.length && !malformed) return null;
  const version = standalone ? '2' : '1';
  const bindingDigest = 'sha256:' + createHash('sha256').update(JSON.stringify([runId, objective, ENGINE_COMMAND_VERIFIER, version])).digest('hex');
  const definition = { contract: ENGINE_VERIFICATION, verifierRef: ENGINE_COMMAND_VERIFIER, verifierVersion: version, bindingDigest,
    evidenceTools: [], contextSourceId: null };

  return { definition, verify(request) {
    const binding = request?.definition;
    if (request?.contract !== ENGINE_VERIFICATION || request.runId !== runId || request.goal !== objective
      || binding?.verifierRef !== ENGINE_COMMAND_VERIFIER || binding.verifierVersion !== version || binding.bindingDigest !== bindingDigest)
      throw Error('engine_verification_binding_mismatch');
    const reply = { contract: ENGINE_VERIFICATION, operationKey: request.operationKey, inputDigest: request.inputDigest };
    const result = (status, reason, safeSummary, evidenceRefs = []) => ({ ...reply, status, reason, safeSummary, evidenceRefs });
    if (malformed)
      return result('blocked', 'acceptance_command_invalid', '验收命令必须在反引号内写成一条非空的单行命令。');
    if (commands.length > MAX_EVIDENCE_REFS)
      return result('blocked', 'acceptance_command_count_exceeded', '验收命令数超出验证回执上限。请合并相关验收命令后重试。');
    const receipts = commands.map(command => currentCommandReceipt(request, command, standalone, workspaceRoot));
    const label = index => commands.length === 1 ? '验收命令' : `第 ${index + 1} 项验收命令`;
    const unavailable = receipts.findIndex(receipt => receipt?.unavailable);
    if (unavailable !== -1)
      return result('blocked', 'acceptance_command_unavailable', `${label(unavailable)}被阻止或执行结果未知，无法确认验收。`);
    const failed = receipts.findIndex(receipt => receipt && receipt.exitCode !== 0);
    if (failed !== -1) {
      const { exitCode, eventId } = receipts[failed];
      return result('failed', 'acceptance_command_failed', `用户指定的${label(failed)}执行失败，退出码为 ${exitCode}。`, [eventId]);
    }
    const missing = receipts.indexOf(null);
    if (missing !== -1)
      return result('blocked', 'acceptance_command_not_observed', standalone
        ? `请在当前工作区直接运行 \`${commands[missing]}\` 并读取退出码。在最后一次修改后执行，避免使用管道过滤输出。`
        : `未取得与当前工作区版本匹配的${label(missing)}结果。`);
    return result('passed', 'acceptance_command_passed', '用户指定的验收命令已通过。', [...new Set(receipts.map(receipt => receipt.eventId))]);
  } };
}
