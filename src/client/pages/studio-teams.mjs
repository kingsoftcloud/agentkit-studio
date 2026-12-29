import { reportFailure } from '../components/action-error.mjs';
import { expertPortrait } from '../components/template-symbols.mjs';

function createStudioTeamPages({ ui, hostRemote, actions, document = globalThis.document }) {
  const { React } = ui;
  const canRunTeam = !ui.agentPresetsUnavailable;
  const { createElement: h, useState, useEffect, useRef } = React;
  function teamMark(team, size) {
    return h(ui.TemplateArtwork, { kind: 'team', size,
      item: { ...(team.templateSource || {}), name: team.name, id: team.id } });
  }

  function roleAvatar(role, team, agents, size) {
    const id = role.agentId || role.source?.agentId;
    const agent = id && agents.find(agent => agent.metadata.id === id);
    return agent ? expertPortrait(h, agent, size) : h(ui.TemplateArtwork, { kind: 'agent', size,
      item: { id: role.source?.id || role.name, name: role.label, portrait: team.templateSource?.portraits?.[role.name] } });
  }
  function Faces({ team, agents }) {
    return h('span', { className: 'sq-faces' }, [team.lead, ...team.members].slice(0, 5).map(role =>
      h('span', { key: role.name }, roleAvatar(role, team, agents, 26))));
  }
  function Roster({ team, agents }) {
    const roles = [team.lead, ...team.members];
    return h('details', { className: 'sq-roster' },
      h('summary', null,
        h(Faces, { team, agents }),
        h('span', null, roles.length + ' 位成员'), h('span', { className: 'sq-roster-action' }, '查看分工')),
      roles.map((role, i) => h('div', { className: 'sq-assignment', key: role.name },
        roleAvatar(role, team, agents, 30), h('div', null,
          h('strong', null, !i && role.source?.kind === 'agent'
            ? agents.find(a => a.metadata.id === role.source.agentId)?.metadata.name || role.label : role.label || role.name),
          !i && h('small', null, '主理人'),
          role.instructions && h('p', null, role.instructions)))));
  }

  function StudioTeamsPage({ savedTeams, onDiscover, onCreateExpert, ...library }) {
    const [loading, setLoading] = useState(!!savedTeams);
    const [removeError, setRemoveError] = useState('');
    const [data, setData] = useState({ items: [], presets: [], agents: [] }), [query, setQuery] = useState(""), [edit, setEdit] = useState(null), [target, setTarget] = useState(null), [task, setTask] = useState(""), [run, setRun] = useState(null), [history, setHistory] = useState([]), [error, setError] = useState(""), [busy, setBusy] = useState(false);
    const historySeq = useRef(0), dialog = useRef(null), requestKey = useRef(null), active = useRef(true), runRef = useRef(null);
    runRef.current = run;
    async function load() {
      setLoading(true);
      try {
        const value = await hostRemote.teams('list');
        if (active.current) setData(value);
      } finally { if (active.current) setLoading(false); }
    }
    const reload = () => {
      setError('');
      setRemoveError('');
      load().catch(e => { if (active.current) setError(e.message); });
    };
    async function removeTeam({ id, revision }) {
      const result = await hostRemote.teams('remove', { id, revision });
      if (!result?.removed) throw Error('删除尚未确认，请刷新后重试。');
      setData(previous => ({ ...previous, items: previous.items.filter(item => item.id !== id) }));
    }
    useEffect(() => {
      active.current = true;
      if (savedTeams) reload();
      return () => {
        active.current = false;
      };
    }, [savedTeams]);
    useEffect(() => {
      const node = dialog.current;
      if ((edit || target || run) && node && !node.open) node.showModal();
      return () => {
        if (node?.open) node.close();
      };
    }, [!!edit, !!target, !!run]);
    useEffect(() => {
      if (!run) return;
      let current = true, pending = false;
      const poll = async () => {
        if (pending) return;
        pending = true;
        try {
          const value = await hostRemote.teams("status", { runId: run.id });
          if (current) setRun(value);
        } catch (e) {
          if (current) setError(e.message);
        } finally {
          pending = false;
        }
      };
      void poll();
      const timer = setInterval(() => { if (!document.hidden) void poll(); }, 2e3);
      return () => {
        current = false;
        clearInterval(timer);
      };
    }, [run?.id]);
    const close = () => {
      if (busy) return;
      historySeq.current++;
      setEdit(null);
      setTarget(null);
      setRun(null);
      setError("");
    };
    const choices = data.agents.filter(agent => agent.selectable);
    const available = id => choices.some(agent => agent.metadata.id === id);
    const missingMember = team => savedTeams && team && [team.lead, ...team.members].some(role =>
      role?.source?.kind === 'agent' && !available(role.source.agentId));
    const editTeam = team => {
      historySeq.current++;
      setTarget(null);
      setError('');
      const draft = structuredClone(team);
      for (const member of draft.members) member.agentId ??= member.source?.agentId;
      setEdit(draft);
    };
    function create() {
      setError('');
      if (!choices.length) { setEdit({ unavailable: true }); return; }
      setEdit({ name: '', description: '', instructions: '分解任务、分配成员职责，等待全部报告后审查并汇总。',
        leadAgentId: choices[0].metadata.id,
        members: [{ name: 'member-1', label: '协作专家', instructions: '独立完成分配的任务，向主理人汇报完整结果。',
          agentId: (choices[1] || choices[0]).metadata.id }] });
    }
    function addMember() {
      let n = 1;
      while (edit.members.some(m => m.name === 'member-' + n)) n++;
      change('members', [...edit.members, { name: 'member-' + n, label: '', agentId: '', instructions: '' }]);
    }
    const leadId = edit?.leadAgentId ?? edit?.lead?.source?.agentId ?? '';
    const valid = edit?.name?.trim() && (edit.lead?.source?.kind === 'template' || available(leadId))
      && edit.members.every(m => m.label.trim() && m.instructions.trim()
        && (m.source?.kind === 'template' || available(m.agentId ?? m.source?.agentId)));
    const change = (key, value) => setEdit({ ...edit, [key]: value });
    const changeMember = (index, key, value) => change("members", edit.members.map((x, i) => i === index ? { ...x, [key]: value } : x));
    const options = data.agents.map((agent) => h("option", { key: agent.metadata.id, value: agent.metadata.id, disabled: !agent.selectable }, agent.metadata.name, agent.selectable ? "" : `（${agent.metadata.local === false ? "云端" : agent.spec?.runtime?.type || "未知运行时"}暂不支持）`));
    async function save() {
      setBusy(true);
      setError("");
      try {
        await hostRemote.teams("save", edit);
        setQuery('');
        setEdit(null);
        await load();
      } catch (e) {
        reportFailure(ui.showError, setError, e.message);
      } finally {
        setBusy(false);
      }
    }
    async function start() {
      if (busy) return;
      setBusy(true);
      setError("");
      requestKey.current ||= crypto.randomUUID();
      try {
        const value = await hostRemote.teams("start", { id: target.id, revision: target.revision, task, requestId: requestKey.current });
        setTarget(null);
        setRun(value);
      } catch (e) {
        reportFailure(ui.showError, setError, e.message);
      } finally {
        setBusy(false);
      }
    }
    async function openTask(item, example = '') {
      const seq = ++historySeq.current;
      setError("");
      setTarget(item);
      setTask(example);
      requestKey.current = null;
      setHistory([]);
      try {
        const value = await hostRemote.teams("history", { id: item.id });
        if (seq === historySeq.current) setHistory(value.items);
      } catch (e) {
        if (seq === historySeq.current) setError(e.message);
      }
    }
    const visibleTeams = data.items.filter(item =>
      [item.name, item.description, ...item.members.map(row => row.label)].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
    const status = (value) => ({ running: "运行中", inactive: "空闲", stopped: "已停止", failed: "运行失败" })[value] || value;
    return h(
      "section",
      { className: savedTeams ? 'sq-team-page' : 'ak-discovery', 'aria-label': savedTeams ? '本地专家团' : '发现资源' },
      !savedTeams ? h(ui.LibraryDiscovery, { ...library, onDiscover, onTeamReady: openTask }) :
        h(ui.PersonalDirectory, { team: true, query, onSearch: setQuery, onNew: create, onDiscover,
          total: loading && !data.items.length ? undefined : visibleTeams.length, loading, error: !edit && !target && !run && error, onRetry: reload,
          recommendations: h(ui.LibraryDiscovery, { ...library, initialKind: 'team', recommendations: true,
            onDiscover, onTeamReady: (team, draft) => { reload(); return openTask(team, draft); } }) },
          removeError && h('p', { role: 'alert', className: 'sq-error' }, removeError, ' ',
            h('button', { className: 'sq-btn', onClick: reload }, '刷新')),
          !loading && !error && h('div', { className: 'ak-people-cards' }, visibleTeams.map(item =>
            h('article', { className: 'ak-person-card', key: item.id },
              h('button', { className: 'ak-person-info', 'aria-label': '查看' + item.name + '详情', onClick: () => openTask(item) },
                teamMark(item, 48),
                h('span', null, h('strong', null, item.name), h('small', null, item.members.length + 1, ' 位成员',
                  missingMember(item) && ' · 有专家需要替换'))),
              h('p', null, item.description || item.instructions),
              h('div', { className: 'ak-person-actions' },
                h(Faces, { team: item, agents: data.agents }),
                h(ui.PersonalMenu, { team: true, name: item.name, onEdit: () => editTeam(item),
                  onRemove: () => removeTeam(item), onError: message => reportFailure(ui.showError, setRemoveError, message) }),
                missingMember(item) ? h('button', { onClick: () => editTeam(item) }, '更换专家')
                  : h('button', { onClick: () => openTask(item) }, canRunTeam ? '填写任务' : '查看详情')))))),
      edit || target || run ? h(
        "dialog",
        { ref: dialog, className: "sq-modal", "aria-label": edit ? edit.id ? "编辑专家团" : "新建专家团" : run ? "专家团运行" : canRunTeam ? "召唤专家团" : "专家团详情", onCancel: (e) => {
          e.preventDefault();
          close();
        } },
        h("div", { className: "sq-toolbar" }, h("h2", null, target && teamMark(target, 42), edit ? edit.id ? "编辑专家团" : "新建专家团" : run ? run.name : target.name), h("button", { className: "sq-btn", "aria-label": "关闭专家团面板", disabled: busy, onClick: close }, "✕")),
        error ? h("p", { role: "alert", className: "sq-error" }, error) : null,
        edit?.unavailable ? h('div', { className: 'ak-team-empty' },
          h('p', null, '还没有可组队的本地专家'),
          h('p', { className: 'sq-muted' }, canRunTeam ? '可以先创建使用 DSH Native 或 Harness 的专家，也可以从模板直接组建一支团队。' : '先创建本地专家，再选择团队成员。'),
          h('div', { className: 'sq-sticky' },
            h('button', { className: 'sq-btn', onClick: () => { close(); onCreateExpert(); } }, '前往我的专家'),
            h('button', { className: 'sq-btn primary', onClick: () => { close(); onDiscover(); } }, canRunTeam ? '从模板组建' : '浏览模板')))
          : edit && h(React.Fragment, null,
          h('label', { className: 'sq-field' }, '团队名称', h('input', { value: edit.name, autoFocus: true,
            placeholder: '例如，产品评审小组', onChange: e => change('name', e.target.value) })),
          h('label', { className: 'sq-field' }, '团队简介（选填）', h('input', { value: edit.description,
            placeholder: '这支团队适合完成哪些任务？', onChange: e => change('description', e.target.value) })),
          edit.lead?.source?.kind === 'template'
            ? h('p', { className: 'sq-muted' }, '主理专家 · ' + (edit.lead.label || edit.lead.name) + '（模板角色）')
            : h('label', { className: 'sq-field' }, '主理专家', h('select', { 'aria-label': '主理专家',
              value: available(leadId) ? leadId : '', onChange: e => change('leadAgentId', e.target.value) },
            h('option', { value: '' }, leadId && !available(leadId) ? '原专家不可用，请重新选择' : '选择已有专家'), options)),
          h('label', { className: 'sq-field' }, '协作指令', h('textarea', { value: edit.instructions,
            onChange: e => change('instructions', e.target.value) })),
          h('p', { className: 'sq-muted' }, '同一位专家可以担任不同角色。分工只影响新任务，原专家的配置保持不变。'),
          edit.members.map((member, index) => h('fieldset', { className: 'sq-member studio-panel', key: member.name, disabled: busy },
            h('legend', null, '成员 ' + (index + 1)),
            h('div', { className: 'sq-member-row' },
              h('label', { className: 'sq-field' }, '角色名称', h('input', { value: member.label, placeholder: '例如，用户研究员',
                onChange: e => changeMember(index, 'label', e.target.value) })),
              member.source?.kind === 'template' ? h('p', { className: 'sq-muted' }, '来自团队模板，保留原有能力。')
                : h('label', { className: 'sq-field' }, '选择已有专家', h('select', { 'aria-label': '选择已有专家',
                  value: available(member.agentId) ? member.agentId : '', onChange: e => changeMember(index, 'agentId', e.target.value) },
                  h('option', { value: '' }, member.agentId && !available(member.agentId) ? '原专家不可用，请重新选择' : '选择专家'), options))),
            h('label', { className: 'sq-field' }, '团队中的职责', h('textarea', { value: member.instructions,
              placeholder: '写下这位成员的任务和交付物', onChange: e => changeMember(index, 'instructions', e.target.value) })),
            h('button', { className: 'sq-btn', disabled: edit.members.length === 1,
              onClick: () => change('members', edit.members.filter((_, i) => i !== index)) }, '移除此成员'))),
          choices.length > 0 && h('button', { className: 'sq-btn', disabled: busy || edit.members.length >= 8, onClick: addMember }, '＋ 添加成员'),
          h('div', { className: 'sq-sticky' }, h('button', { className: 'sq-btn', disabled: busy, onClick: close }, '取消'),
            h('button', { className: 'sq-btn primary', disabled: busy || !valid, onClick: save }, busy ? '保存中…' : '保存专家团'))),
        target ? h(React.Fragment, null,
          h(Roster, { team: target, agents: data.agents }),
          missingMember(target) ? h('div', { className: 'sq-task-actions' },
            h('span', { className: 'sq-muted' }, '有专家不可用，请更换后再开始新任务。已有运行记录不受影响。'),
            h('button', { className: 'sq-btn primary', onClick: () => editTeam(target) }, '更换专家'))
            : canRunTeam && h('label', { className: 'sq-field sq-task' }, '这次需要团队完成什么？',
            h('textarea', { value: task, autoFocus: true, disabled: busy,
              onChange: e => { setTask(e.target.value); requestKey.current = null; },
              placeholder: '写下目标、已有材料和期望的交付形式…' })),
          !missingMember(target) && h('div', { className: 'sq-task-actions' },
            h('span', { className: 'sq-muted' }, canRunTeam ? '开始后，成员会共享任务和消息并调用模型。' : '可以查看分工和运行记录。发起或继续协作请打开 AgentKit Studio 桌面端。'),
            canRunTeam && h('button', { className: 'sq-btn primary', disabled: busy || !task.trim(), onClick: start },
              busy ? '正在准备专家与资源…' : '开始团队协作')),
          history.length ? h('div', null, h('h3', null, '最近运行'), history.slice(0, 8).map(item => {
            const label = `${new Date(item.createdAt).toLocaleString()} · v${item.teamRevision} · ${item.task.slice(0, 60)}`;
            if (!canRunTeam) return h('p', { key: item.id, className: 'sq-muted' }, label);
            return h('button', { key: item.id, className: 'sq-btn', style: { display: 'block', width: '100%', textAlign: 'left', marginBottom: 8 }, onClick: async () => {
              setBusy(true);
              try {
                const value = await hostRemote.teams('resume', { runId: item.id });
                setTarget(null);
                setRun(value);
              } catch (e) {
                reportFailure(ui.showError, setError, e.message);
              } finally {
                setBusy(false);
              }
            } }, label);
          })) : null) : null,
        run ? h(React.Fragment, null, h("p", { className: "sq-muted" }, `团队 v${run.teamRevision} · ${status(run.status)} · 运行在本机`), h("p", null, run.task), run.error ? h("p", { className: "sq-error", role: "alert" }, run.error.message) : null, run.members.map((member) => h("div", { className: "sq-run-member", key: member.id }, h("button", { className: "sq-btn", onClick: () => actions.openSession(member.id) }, run.roles.find((x) => x.name === member.name)?.label || member.name), h("span", { className: "sq-muted" }, member.lastError ? `执行失败 · ${member.lastError.code}` : { running: "执行中", inactive: "空闲", provisioning: "准备中", failed: "启动失败" }[member.status] || member.status))), h("h3", { style: { fontSize: 15 } }, "共享任务"), !run.tasks.length ? h("p", { className: "sq-muted" }, "暂无共享任务") : null, run.tasks.map((item) => h("div", { className: "sq-run-task", key: item.id }, item.subject, " · ", { pending: "待处理", in_progress: "进行中", completed: "已完成", deleted: "已删除" }[item.status], item.ownerName ? ` · ${item.ownerName}` : "")), run.output ? h("section", null, h("h3", { style: { fontSize: 15 } }, "主理人的最新回复"), h("div", { className: "sq-result" }, run.output)) : null, h("div", { className: "sq-sticky" }, h("button", { className: "sq-btn", onClick: async () => {
          try {
            setRun(await hostRemote.teams("stop", { runId: run.id }));
          } catch (e) {
            reportFailure(ui.showError, setError, e.message);
          }
        } }, "停止运行"), h("button", { className: "sq-btn primary", onClick: () => actions.openSession(run.sessionId) }, "进入团队会话"))) : null
      ) : null
    );
  }
  return { StudioTeamsPage };
}
export {
  createStudioTeamPages
};
