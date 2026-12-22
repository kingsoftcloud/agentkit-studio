import { externalLink } from '../components/external-link.mjs';
import { createFormKit } from '../components/form-kit.mjs';
import { agentIcon } from '../components/agent-table.mjs';
import { platformBinding } from '../../platform-resource-bindings.mjs';

const resourceKinds = [
  { kind: 'knowledge-base', label: '知识库', description: '绑定云端知识库，Agent 通过只读检索使用。', consolePath: '/knowBase/create' },
  { kind: 'memory-instance', label: '记忆库', description: '绑定长期记忆实例，用于跨会话召回与写入。', consolePath: '/memory/create' },
  { kind: 'skill-space', label: 'Skill Center', description: '选择云端 Skill Space；与本地 Skill 分开管理。',
    consolePath: '/skillsSpace', compactLabel: '云端技能空间', createLabel: '新建技能空间' },
];
const connectionErrors = new Set(['CLOUD_CREDENTIALS_MISSING', 'CLOUD_CONFIGURATION_REQUIRED']);
const bindingResource = binding => binding?.config?.binding?.resource;

export function createPlatformResourcePicker({
  ui: { React },
  window = globalThis.window, hostRemote
}) {
  const { createElement: h, useState, useEffect, useRef } = React;
  const { Section, Row, Select, Button, Note, HelpTip } = createFormKit({ React });

  function PlatformResourcePicker({ value, onChange, onMemory, compact = false }) {
    const [directories, setDirectories] = useState({});
    const active = useRef(new Map());

    async function load(kind) {
      active.current.get(kind)?.abort();
      const controller = new AbortController();
      active.current.set(kind, controller);
      const update = result => {
        if (!controller.signal.aborted) setDirectories(current => ({ ...current, [kind]: result }));
      };
      update({ status: 'loading' });
      try {
        const catalog = await hostRemote.platformResources(kind, controller.signal);
        update(catalog?.connectionRef ? { status: 'ready', catalog } : { status: 'unconfigured' });
      } catch (error) {
        update(connectionErrors.has(error?.code) ? { status: 'unconfigured' }
          : { status: 'error', message: error?.message });
      } finally {
        if (active.current.get(kind) === controller) active.current.delete(kind);
      }
    }
    const refresh = () => { for (const { kind } of resourceKinds) void load(kind); };
    useEffect(() => {
      refresh();
      window.addEventListener('agentkit-studio:local-agent-changed', refresh);
      return () => {
        window.removeEventListener('agentkit-studio:local-agent-changed', refresh);
        for (const controller of active.current.values()) controller.abort();
        active.current.clear();
      };
    }, []);

    function select(kind, resourceId, catalog) {
      const retained = value.filter(binding => bindingResource(binding)?.kind !== kind);
      if (resourceId && !catalog.items?.some(item => item.id === resourceId && !item.disabled)) return;
      onChange(resourceId ? [...retained, platformBinding(kind, resourceId, catalog)] : retained);
      if (kind === 'memory-instance') onMemory?.(Boolean(resourceId));
    }

    const unconfigured = Object.values(directories).some(item => item.status === 'unconfigured');
    const loading = resourceKinds.some(({ kind }) => !directories[kind] || directories[kind].status === 'loading');
    const entries = (compact ? [resourceKinds[2], resourceKinds[0], resourceKinds[1]] : resourceKinds)
      .map(({ kind, label, description, consolePath, compactLabel = label, createLabel = '新建' + label }) => {
        const { status = 'loading', catalog, message } = directories[kind] || {};
        const ready = status === 'ready', items = catalog?.items || [];
        const selected = bindingResource(value.find(binding => bindingResource(binding)?.kind === kind));
        const saved = selected?.id && !items.some(item => item.id === selected.id) ? selected : null;
        const failed = status === 'error';
        const note = failed ? `${label}暂时无法读取` : ready && saved ? '当前目录中找不到已绑定的资源。' : '';
        const statusNote = note ? h('div', { className: 'ak-platform-resource-status' },
          Note({ role: 'status', tone: 'warn', title: failed ? message : undefined }, note),
          failed && !compact ? Button({ size: 'sm', variant: 'ghost', 'aria-label': `重试读取${label}`, onClick: () => void load(kind) }, '重试') : null) : null;
        const picker = Select({ 'aria-label': compact ? compactLabel : label, value: selected?.id || '', disabled: !ready,
          onChange: ready ? event => select(kind, event.target.value, catalog) : undefined },
        h('option', { value: '' }, ready ? `不绑定${compact ? compactLabel : label}` : failed ? '目录暂不可用' : status === 'unconfigured' ? '请先连接云端' : '正在读取…'),
        saved ? h('option', { value: saved.id, disabled: true }, `${saved.name || saved.id}（已绑定）`) : null,
        items.map(item => h('option', { key: item.id, value: item.id, disabled: item.disabled },
          [item.name || item.id, item.disabled ? '不可绑定' : item.region].filter(Boolean).join(' · '))));
        if (!compact) return Row({ key: kind, title: label, desc: description, footer: statusNote }, picker);
        return h('div', { key: kind, className: 'af-field ak-agent-resource-entry' },
          h('div', { className: 'ak-agent-field-head' },
            h('span', { className: 'af-field-label' }, compactLabel, HelpTip(description)),
            h('div', { className: 'ak-agent-field-actions' },
              Button({ size: 'sm', variant: 'ghost', className: 'studio-refresh-control', 'aria-label': `刷新${compactLabel}`, title: `刷新${compactLabel}`, disabled: status === 'loading',
                onClick: () => void load(kind) }, agentIcon(h, 'refresh')),
              externalLink(h, 'https://agentkit.console.ksyun.com/#' + consolePath, createLabel))),
          picker, statusNote);
      });
    return Section({ title: compact ? '云端资源与能力' : '平台资源', className: 'ak-platform-resource-picker',
      action: h('div', { className: 'studio-page-actions' },
        unconfigured ? Button({ size: 'sm', onClick: () => window.dispatchEvent(new CustomEvent('agentkit-studio:open-settings', { detail: 'agentkit-cloud-credentials' })) }, '配置云端连接') : null,
        Button({ size: 'sm', onClick: refresh, disabled: loading }, compact ? '刷新云端资源' : '刷新资源')) },
    compact ? Note({ className: 'ak-agent-directory-info' }, '云端资源变更随下次构建或发布生效。') : null,
    compact ? h('div', { className: 'af-grid-2' }, entries) : entries);
  }
  return PlatformResourcePicker;
}
