import { createFormKit } from '../components/form-kit.mjs';
import { readAgentMemoryConfig } from '../state/agent-memory-config.mjs';

const writeModes = { off: '关闭', explicit_only: '仅显式写入', candidate: '候选记忆' };
const rollouts = { off: '关闭', shadow: '影子模式', enabled: '已开启' };
const scopeLabels = { workspace: '工作区', agent: 'Agent', user: '用户' };
const count = value => Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString() : '— —';

export function createAgentWorkbenchContext({ ui, hostRemote }) {
  const { React: { createElement: h, useEffect, useState } } = ui;
  const { Button, Note, Section, Summary } = createFormKit(ui);

  return function AgentWorkbenchContext({ agent, onEdit }) {
    const agentId = agent?.metadata?.id;
    const localId = /^ar-local-[a-f0-9]{16}$/.test(agentId || '') ? agentId : null;
    const [snapshot, setSnapshot] = useState(null);
    const [retry, setRetry] = useState(0);
    useEffect(() => {
      if (!localId || typeof hostRemote.tracesOverview !== 'function') return;
      let active = true;
      const query = new URLSearchParams({ range: '7d', agentId: localId, executionLocation: 'local' });
      Promise.resolve().then(() => hostRemote.tracesOverview(query.toString())).then(overview => {
        if (!active) return;
        const total = overview?.totalRuns ?? overview?.total;
        setSnapshot({ localId, retry, overview: Number.isSafeInteger(total) && total >= 0 ? overview : null });
      }, () => { if (active) setSnapshot({ localId, retry, overview: null }); });
      return () => { active = false; };
    }, [localId, retry]);

    const memory = readAgentMemoryConfig({ spec: agent?.spec, runtime: agent?.spec?.runtime?.type, editing: true });
    const memoryRows = [['跨会话记忆', memory.enabled ? '已开启' : '未开启']];
    if (memory.enabled) {
      memoryRows.push(
        ['记忆来源', memory.source === 'cloud' ? '云端记忆库' : '本地记忆'],
        ['记忆范围', memory.scopes.map(scope => scopeLabels[scope] || scope).join('、') || '— —'],
        ['记忆召回', memory.recallEnabled ? '已开启' : '未开启'],
        ['写入策略', writeModes[memory.writeMode] || '— —'],
      );
      if (memory.source === 'local') memoryRows.push(['写入开关', rollouts[memory.rollout] || '— —']);
    }

    const current = snapshot?.localId === localId && snapshot?.retry === retry ? snapshot : null;
    const overview = current?.overview;
    const supported = localId && typeof hostRemote.tracesOverview === 'function';
    const waiting = supported && !current;
    const average = overview?.avgDurationMs;
    return h('div', { className: 'ak-workbench-context' },
      Section({ title: '本机上下文观测', className: 'ak-workbench-card ak-workbench-context-metrics', meta: '近 7 天 · 本机留存的 Trace',
        action: supported && current && !overview ? Button({ size: 'sm', onClick: () => setRetry(value => value + 1) }, '重试') : null },
      waiting ? Note({ role: 'status' }, '正在读取本机观测') : overview
        ? Summary({ rows: [
            ['留存运行数', count(overview.totalRuns ?? overview.total)],
            ['已记录 Token', count(overview.totalTokens)],
            ['平均耗时', typeof average === 'number' && Number.isFinite(average) && average >= 0 ? Math.round(average).toLocaleString() + ' ms' : '— —'],
          ] })
        : Note({ role: 'status' }, '本机观测暂不可用')),
      Section({ title: '上下文配置', className: 'ak-workbench-card', action: localId && onEdit
        ? Button({ variant: 'outline', onClick: () => onEdit(localId) }, '编辑草稿') : null },
      Summary({ rows: memoryRows })));
  };
}
