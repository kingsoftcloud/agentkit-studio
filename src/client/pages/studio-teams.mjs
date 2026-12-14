function createStudioTeamPages({ ui, hostRemote, actions, document = globalThis.document }) {
  const { React, inputStyle, EmptyState } = ui;
  const { createElement: h, useState, useEffect, useRef } = React;
  function teamMark(team, size) {
    return h(ui.TemplateArtwork, { kind: 'team', size,
      item: { ...(team.templateSource || {}), name: team.name, id: team.id } });
  }

  function Roster({ team }) {
    const roles = [team.lead, ...team.members];
    const avatar = role => h(ui.TemplateArtwork, { kind: 'agent', size: 30,
      item: { id: role.name, name: role.label, portrait: team.templateSource?.portraits?.[role.name] } });
    return h('details', { className: 'sq-roster' },
      h('summary', null,
        h('span', { className: 'sq-faces' }, roles.slice(0, 5).map(role =>
          h('span', { key: role.name }, avatar(role)))),
        h('span', null, roles.length + ' 位成员'), h('span', { className: 'sq-roster-action' }, '查看分工')),
      roles.map((role, i) => h('div', { className: 'sq-assignment', key: role.name },
        avatar(role), h('div', null,
          h('strong', null, role.label || role.name),
          !i && h('small', null, '主理人'),
          role.instructions && h('p', null, role.instructions)))));
  }

  function StudioTeamsPage({ savedTeams, onDiscover, ...library }) {
    const [data, setData] = useState({ items: [], presets: [], agents: [] }), [query, setQuery] = useState(""), [edit, setEdit] = useState(null), [target, setTarget] = useState(null), [task, setTask] = useState(""), [run, setRun] = useState(null), [history, setHistory] = useState([]), [error, setError] = useState(""), [busy, setBusy] = useState(false);
    const historySeq = useRef(0), dialog = useRef(null), requestKey = useRef(null), active = useRef(true), runRef = useRef(null);
    runRef.current = run;
    const load = () => hostRemote.teams("list").then((value) => {
      if (active.current) setData(value);
    });
    useEffect(() => {
      active.current = true;
      if (savedTeams) load().catch((e) => setError(e.message));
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
    function create(preset) {
      setError("");
      const first = data.agents.find((x) => x.selectable)?.metadata.id || "";
      setEdit({ name: preset?.name || "我的专家团", description: preset?.description || "", instructions: "分解任务、分配成员职责，等待全部报告后审查并汇总。", leadAgentId: first, members: (preset?.roles || [["specialist", "专家成员", "独立完成分配的任务，向主理人汇报完整结果。"]]).map(([name, label, instructions]) => ({ name, label, instructions, agentId: first })) });
    }
    const change = (key, value) => setEdit({ ...edit, [key]: value });
    const changeMember = (index, key, value) => change("members", edit.members.map((x, i) => i === index ? { ...x, [key]: value } : x));
    const options = data.agents.map((agent) => h("option", { key: agent.metadata.id, value: agent.metadata.id, disabled: !agent.selectable }, agent.metadata.name, agent.selectable ? "" : `（${agent.metadata.local === false ? "云端" : agent.spec?.runtime?.type || "未知运行时"}暂不支持）`));
    async function save() {
      setBusy(true);
      setError("");
      try {
        await hostRemote.teams("save", edit);
        await load();
        setEdit(null);
      } catch (e) {
        setError(e.message);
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
        setError(e.message);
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
      !savedTeams ? h(ui.LibraryDiscovery, { ...library, onTeamReady: openTask }) : h(React.Fragment, null,
      h('div', { className: 'sq-toolbar', style: { flexWrap: 'wrap', gap: 12 } },
        h('h2', { style: { fontSize: 16, margin: 0, fontWeight: 500 } }, '我的专家团'),
        h('div', { className: 'sq-team-actions' }, h('button', { className: 'sq-btn', onClick: onDiscover }, '浏览团队模板'),
          h('button', { className: 'sq-btn primary', onClick: () => create() }, '新建专家团'))),
      !edit && !target && !run && error ? h("p", { role: "alert", className: "sq-error" }, error) : null,
      h("input", { type: "search", "aria-label": "搜索专家团", placeholder: "搜索专家团", value: query, onChange: (e) => setQuery(e.target.value), style: { ...inputStyle(), maxWidth: 350, margin: "0 0 22px" } }),
      h('div', { className: 'sq-card-grid' }, visibleTeams.map(item =>
        h('article', { className: 'sq-team-card studio-panel', key: item.id },
          h('div', { className: 'sq-team-title' },
            teamMark(item, 44),
            h('strong', null, item.name)),
          h('p', null, item.description || item.instructions),
          h('div', { className: 'sq-muted' }, `${item.members.length + 1} 位成员 · v${item.revision}`),
          h('div', { className: 'sq-team-actions' },
            h('button', { className: 'sq-team-edit', onClick: () => { setError(''); setEdit(structuredClone(item)); } }, '编辑团队'),
            h('button', { className: 'sq-btn', onClick: () => openTask(item) }, '填写任务'))))),
      data.items.length > 0 && !visibleTeams.length && h(EmptyState, { title: '没有匹配的专家团', detail: '试试搜索团队名称或成员分工。' }),
      !data.items.length && !error && h(EmptyState, { title: '还没有专家团', detail: '从模板选择一组成员，或邀请已有智能体加入。' } )),
      edit || target || run ? h(
        "dialog",
        { ref: dialog, className: "sq-modal", "aria-label": edit ? "编辑专家团" : run ? "专家团运行" : "召唤专家团", onCancel: (e) => {
          e.preventDefault();
          close();
        } },
        h("div", { className: "sq-toolbar" }, h("h2", null, target && teamMark(target, 42), edit ? edit.id ? "编辑专家团" : "创建专家团" : run ? run.name : target.name), h("button", { className: "sq-btn", "aria-label": "关闭专家团面板", disabled: busy, onClick: close }, "✕")),
        error ? h("p", { role: "alert", className: "sq-error" }, error) : null,
        edit ? h(
          React.Fragment,
          null,
          h("label", { className: "sq-field" }, "团队名称", h("input", { value: edit.name, onChange: (e) => change("name", e.target.value) })),
          h("label", { className: "sq-field" }, "团队简介", h("input", { value: edit.description, onChange: (e) => change("description", e.target.value) })),
          edit.lead?.source?.kind === "template"
            ? h("p", { className: "sq-muted" }, `主理专家 · ${edit.lead.label || edit.lead.name}（模板角色）`)
            : h("label", { className: "sq-field" }, "主理专家", h("select", { "aria-label": "主理专家", value: edit.leadAgentId || edit.lead?.source?.agentId || "", onChange: (e) => change("leadAgentId", e.target.value) }, h("option", { value: "" }, "选择已有专家"), options)),
          h("label", { className: "sq-field" }, "协作指令", h("textarea", { value: edit.instructions, onChange: (e) => change("instructions", e.target.value) })),
          h("p", { className: "sq-muted" }, "已有智能体沿用自己的指令和资源绑定。修改只影响新任务。"),
          edit.members.map((member, index) => h("fieldset", { className: "sq-member studio-panel", key: index, disabled: busy }, h("legend", null, `成员 ${index + 1}`), h("div", { className: "sq-member-row" }, h("label", { className: "sq-field" }, "成员名称", h("input", { value: member.label, onChange: (e) => changeMember(index, "label", e.target.value) })), h("label", { className: "sq-field" }, "英文标识", h("input", { value: member.name, placeholder: "例如 researcher", onChange: (e) => changeMember(index, "name", e.target.value) }))), member.source?.kind === "template"
              ? h("p", { className: "sq-muted" }, '来自团队模板，保留角色原有能力。')
              : h("label", { className: "sq-field" }, "选择已有专家", h("select", { "aria-label": "选择已有专家", value: member.agentId || member.source?.agentId || "", onChange: (e) => changeMember(index, "agentId", e.target.value) }, h("option", { value: "" }, "选择专家"), options)), h("label", { className: "sq-field" }, "团队中的职责", h("textarea", { value: member.instructions, onChange: (e) => changeMember(index, "instructions", e.target.value) })), h("button", { className: "sq-btn", disabled: edit.members.length === 1, onClick: () => change("members", edit.members.filter((_, i) => i !== index)) }, "移除此成员"))),
          h("button", { className: "sq-btn", disabled: edit.members.length >= 8, onClick: () => change("members", [...edit.members, { name: `member-${edit.members.length + 1}`, label: "新成员", agentId: "", instructions: "" }]) }, "＋ 添加成员"),
          h("div", { className: "sq-sticky" }, h("button", { className: "sq-btn", disabled: busy, onClick: close }, "取消"), h("button", { className: "sq-btn primary", disabled: busy, onClick: save }, busy ? "保存中…" : "保存专家团"))
        ) : null,
        target ? h(React.Fragment, null,
          h(Roster, { team: target }),
          h('label', { className: 'sq-field sq-task' }, '这次需要团队完成什么？',
            h('textarea', { value: task, autoFocus: true, disabled: busy,
              onChange: e => { setTask(e.target.value); requestKey.current = null; },
              placeholder: '写下目标、已有材料和期望的交付形式…' })),
          h('div', { className: 'sq-task-actions' },
            h('span', { className: 'sq-muted' }, '开始后，成员会共享任务和消息并调用模型。'),
            h('button', { className: 'sq-btn primary', disabled: busy || !task.trim(), onClick: start },
              busy ? '正在准备专家与资源…' : '开始团队协作')),
          history.length ? h("div", null, h("h3", null, "最近运行"), history.slice(0, 8).map((item) => h("button", { key: item.id, className: "sq-btn", style: { display: "block", width: "100%", textAlign: "left", marginBottom: 8 }, onClick: async () => {
          setBusy(true);
          try {
            const value = await hostRemote.teams("resume", { runId: item.id });
            setTarget(null);
            setRun(value);
          } catch (e) {
            setError(e.message);
          } finally {
            setBusy(false);
          }
        } }, `${new Date(item.createdAt).toLocaleString()} · v${item.teamRevision} · ${item.task.slice(0, 60)}`))) : null) : null,
        run ? h(React.Fragment, null, h("p", { className: "sq-muted" }, `团队 v${run.teamRevision} · ${status(run.status)} · 运行在本机`), h("p", null, run.task), run.error ? h("p", { className: "sq-error", role: "alert" }, run.error.message) : null, run.members.map((member) => h("div", { className: "sq-run-member", key: member.id }, h("button", { className: "sq-btn", onClick: () => actions.openSession(member.id) }, run.roles.find((x) => x.name === member.name)?.label || member.name), h("span", { className: "sq-muted" }, member.lastError ? `执行失败 · ${member.lastError.code}` : { running: "执行中", inactive: "空闲", provisioning: "准备中", failed: "启动失败" }[member.status] || member.status))), h("h3", { style: { fontSize: 15 } }, "共享任务"), !run.tasks.length ? h("p", { className: "sq-muted" }, "暂无共享任务") : null, run.tasks.map((item) => h("div", { className: "sq-run-task", key: item.id }, item.subject, " · ", { pending: "待处理", in_progress: "进行中", completed: "已完成", deleted: "已删除" }[item.status], item.ownerName ? ` · ${item.ownerName}` : "")), run.output ? h("section", null, h("h3", { style: { fontSize: 15 } }, "主理人的最新回复"), h("div", { className: "sq-result" }, run.output)) : null, h("div", { className: "sq-sticky" }, h("button", { className: "sq-btn", onClick: async () => {
          try {
            setRun(await hostRemote.teams("stop", { runId: run.id }));
          } catch (e) {
            setError(e.message);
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
