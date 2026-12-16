import { actionLabel, labels, reference, requiresAgentPreset } from './library-action.mjs';
import { templateSymbol } from './template-symbols.mjs';

const paths = {
  add: 'M12 5v14M5 12h14', close: 'M6 6l12 12M6 18 18 6', check: 'm4 12 5 5L20 6',
  next: 'm9 5 7 7-7 7', arrow: 'M5 12h14m-6-6 6 6-6 6',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0m-2 5 6 6',
  chat: 'M21 11.5c0 4.6-4 8.2-9 8.2a11 11 0 0 1-4-.8L3 21l1.4-4.8A7.8 7.8 0 0 1 3 11.5c0-4.7 4-8.5 9-8.5s9 3.8 9 8.5Z',
  back: 'M19 12H5m6 6-6-6 6-6',
  edit: 'M15 5l4 4m-2-6 4 4L8 20l-5 1 1-5Z',
  team: 'M15 21v-2a5 5 0 0 0-5-5H8a5 5 0 0 0-5 5v2m10-14a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm4-3a4 4 0 0 1 0 7m1 4a5 5 0 0 1 3 5',
  panels: 'M3 4h7v7H3zM14 4h7v7h-7zM3 15h7v6H3zM14 15h7v6h-7z',
};

export const glyph = (h, name, size = 16) => h('svg', {
  width: size, height: size, viewBox: '0 0 24 24', role: 'presentation', 'aria-hidden': true, fill: 'none',
  stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round',
}, h('path', { d: paths[name] }));

const source = item => item.publisher || (item.origin?.type === 'original' ? 'AgentKit Studio' : '社区');
const https = url => typeof url === 'string' && /^https:\/\/[^\s]+$/i.test(url);

export function createLibraryDetail({ ui, hostRemote }) {
  const { createElement: h, useState, useEffect, useRef } = ui.React;

  function Setup({ action, configureModel }) {
    const { setup: { plan, role }, bindings, setBindings, setPlan } = action;
    function select(kind, label, rows) {
      return h('label', { key: kind }, label,
        h('select', { value: bindings[kind] || '', onChange: e => setBindings({ ...bindings, [kind]: e.target.value }) },
          h('option', { value: '' }, '请选择' + label),
          rows.map(row => h('option', { key: row.id, disabled: row.disabled, value: row.id }, row.name || row.label || row.id))));
    }
    return h('section', { className: 'ak-setup', 'aria-label': '使用设置' },
      h('h3', null, role ? '为「' + role + '」选择可用资源' : '使用设置'),
      plan.models.some(row => !row.disabled) ? select('modelId', '模型', plan.models)
        : h('button', { className: 'ak-accent', 'data-variant': 'primary', onClick: configureModel }, '添加可用模型'),
      ['knowledge-base', 'memory-instance'].filter(kind => plan.catalogs[kind]).map(kind =>
        select(kind, kind === 'knowledge-base' ? '知识库' : '记忆库', plan.catalogs[kind].items)),
      plan.missing.filter(value => value.kind === 'mcp').map(value =>
        h(ui.TemplateConnector, { key: value.key, dependency: value, plan, setPlan, bindings })));
  }

  return function LibraryDetail({ item, action, onManage, dshModel }) {
    const dialog = useRef(null);
    const scroll = useRef(null);
    const [addingModel, setAddingModel] = useState(false);
    const [definition, setDefinition] = useState(null);
    const [reason, setReason] = useState('');
    const busy = !!action.progress;
    const { kind, name } = item;
    const prompts = (item.examples || []).filter(x => typeof x === 'string' && x.trim());
    const members = item.roles || [];
    const ready = item.installed && item.installedStatus === 'ready';
    const people = kind === 'agent' || kind === 'team';
    const requiresStudio = ui.agentPresetsUnavailable && requiresAgentPreset(item);
    const doc = item.docs || item.origin?.url;
    const tags = (item.tags || []).filter(tag => tag !== item.topic).slice(0, 2);
    useEffect(() => {
      const node = dialog.current;
      if (node && !node.open) node.showModal();
      return () => { if (node?.open) node.close(); };
    }, []);
    useEffect(() => {
      if (action.setup && scroll.current) scroll.current.scrollTop = 0;
    }, [action.setup]);

    async function readInstructions() {
      try {
        setReason('');
        const ref = reference(item);
        const info = kind === 'agent' ? await hostRemote.templateDefinition(ref) : await hostRemote.teamTemplates('detail', ref);
        setDefinition(info.spec?.instructions?.system || info.instructions || '此模板没有额外说明。');
      } catch (error) { setReason(error.message); }
    }
    const close = () => addingModel ? setAddingModel(false) : action.open(null);
    const submit = () => action.use(item, action.setup?.draft, action.bindings);
    const label = action.setup ? '继续使用' : actionLabel(item);
    return h('dialog', { className: 'ak-detail', ref: dialog, 'aria-label': name + '详情',
      onCancel: e => { e.preventDefault(); close(); },
      onClick: e => { if (e.target === dialog.current) close(); } },
      addingModel ? h('div', { className: 'ak-detail-layout' },
        h('div', { className: 'ak-detail-top' },
          h('button', { className: 'ak-quiet', onClick: close }, '‹ 返回' + name),
          h('span', null, '连接模型')),
        h('div', { className: 'ak-detail-model' },
          h(ui.ModelSettingsSection, { mode: 'model', simple: true, dshModel, onSaved: () => {
            setAddingModel(false);
            void action.use(item, action.setup?.draft, { ...action.bindings, modelId: '' });
          } }))) :
      h('div', { className: 'ak-detail-layout' },
        h('div', { className: 'ak-detail-top' },
          h('span', null, labels[kind], item.topic && '  /  ' + item.topic),
          h('button', { className: 'ak-round', onClick: close, disabled: busy, 'aria-label': '关闭详情' }, glyph(h, 'close', 18))),
        h('div', { className: 'ak-detail-scroll', ref: scroll },
          h('div', { className: 'ak-intro' },
            templateSymbol(h, item, kind, 68),
            h('div', null, h('h2', null, name),
              h('div', { className: 'ak-caption' }, [!people && source(item), ...tags, 'v' + item.version].filter(Boolean).join(' · ')))),
          h('p', { className: 'ak-about' }, item.description),
          action.setup && h(Setup, { action, configureModel: () => setAddingModel(true) }),
          item.deliverable && h('section', null, h('h3', null, '你会得到'), h('p', null, item.deliverable)),
          members.length > 0 && h('section', null,
            h('h3', null, '团队成员', h('span', { className: 'ak-caption' }, '  ' + members.length + ' 人')),
            h('div', { className: 'ak-roles' }, members.map((member, i) =>
              h('div', { className: 'ak-role', key: member.name }, templateSymbol(h, member, 'agent', 40),
                h('div', null, h('strong', null, member.label, i === 0 && h('span', { className: 'ak-lead' }, '主理人')),
                  h('p', null, member.instructions)))))),
          kind === 'mcp' && h('section', null, h('h3', null, '连接方式'),
            h('p', null, ready ? '已连接' : item.requiresConfiguration ? '需要配置凭证或服务参数' :
              item.authType === 'none' ? '公开服务，无需凭证' : '请先确认服务配置'),
            item.endpointUrl && h('code', null, item.endpointUrl),
            item.setupReasons?.map(message => h('p', { key: message }, message)),
            item.tools?.length > 0 && h('details', null, h('summary', null, '可用工具（' + item.tools.length + '）'),
              h('p', null, item.tools.join('、')))),
          item.steps?.length > 0 && h('section', null, h('h3', null, '工作步骤'),
            h('ol', null, item.steps.map((step, i) => h('li', { key: i }, step)))),
          prompts.length > 0 && h('section', null, h('h3', null, '试试这样问'),
            h('div', { className: 'ak-prompts' }, prompts.map((prompt, i) =>
              !ui.agentPresetsUnavailable && (people || item.starter)
                ? h('button', { key: i, disabled: busy || action.pending,
                  onClick: () => action.use(item, prompt, action.bindings) }, prompt, glyph(h, 'arrow', 17))
                : h('p', { key: i }, prompt)))),
          item.check && h('section', null, h('h3', null, '检查结果'), h('p', null, item.check)),
          (kind === 'agent' || kind === 'team') && h('details', {
            onToggle: e => { if (e.currentTarget.open && !definition) void readInstructions(); } },
            h('summary', null, kind === 'team' ? '协作说明' : '专家指令'),
            h('p', { className: 'ak-instructions' }, reason || definition || '正在读取…')),
          !people && h('div', { className: 'ak-attribution' },
            https(doc) && h('a', { href: doc, rel: 'noopener noreferrer', target: '_blank' }, kind === 'mcp' ? '服务文档 ↗' : '查看来源 ↗'),
            item.license && h('span', null, item.license))),
        h('div', { className: 'ak-detail-bottom' },
          action.error && h('div', { className: 'ak-error', role: 'alert' }, action.error),
          action.notice && h('div', { role: 'status' }, action.notice),
          h('div', { className: 'ak-detail-actions' },
            h('span', { className: 'ak-caption' }, busy ? action.progress.label : requiresStudio ? '使用此模板发起任务，请打开 AgentKit Studio 桌面端'
              : action.setup?.draft ? '保留所选示例，发送前可编辑'
              : kind === 'team' ? '填写任务后再开始协作'
                : kind === 'agent' || ready && item.starter ? '打开新对话，发送前可编辑'
                  : kind === 'skill' ? '安装到本机，可绑定到智能体' : ready ? '可在资源库中管理' : '连接后会检查可用工具'),
            busy && action.progress.cancellable && h('button', { className: 'ak-quiet', onClick: action.cancel }, '取消'),
            !busy && !action.setup && kind === 'agent' && h('button', { className: 'ak-quiet', onClick: () => action.use(item, '', {}, 'customize') }, '自定义创建'),
            !busy && !action.setup && !requiresStudio && kind === 'agent' && h('button', { className: 'ak-quiet', onClick: () => action.use(item, '', {}, 'configure') }, '使用设置'),
            !busy && ready && item.starter && h('button', { className: 'ak-quiet', onClick: () => onManage(kind) }, '管理'),
            !requiresStudio && h('button', { className: 'ak-accent', 'data-variant': 'primary', onClick: submit, disabled: busy || action.pending }, busy ? '准备中…' : label)))));
  };
}
