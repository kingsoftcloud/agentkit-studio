import { needsTemplateInput } from '../../../packages/expert-catalog/src/client.mjs';

function createStudioTeamPages({ ui, hostRemote, actions, window = globalThis.window, document = globalThis.document, CustomEvent = globalThis.CustomEvent }) {
  const { React, BRAND, inputStyle, buttonStyle, pagerButtonStyle, Pill, StudioSubnav, AgentCreatePage, AgentWorkspace, McpResourceDialog, EmptyState } = ui;
  const { createElement: h, useState, useEffect, useRef } = React;
  function StudioTeamTemplateGallery({ onCreated, collection, onCollections, query }) {
    const [result, setResult] = useState({ items: [], total: 0 }), [cursor, setCursor] = useState(null), [pages, setPages] = useState([]), [loading, setLoading] = useState(true);
    const [selected, setSelected] = useState(null), [busy, setBusy] = useState(false), [progress, setProgress] = useState(null), [error, setError] = useState(""), [plan, setPlan] = useState(null), [bindings, setBindings] = useState({});
    const [attempt, setAttempt] = useState(0);
    const dialog = useRef(null), request = useRef(null);
    useEffect(() => {
      let active = true;
      setError("");
      setLoading(true);
      const timer = setTimeout(() => hostRemote.teamTemplates("list", { query, cursor, limit: 60, collection }).then((value) => {
        if (active) {
          setResult(value);
          onCollections?.(!!value.hasCollections);
        }
      }).catch((e) => {
        if (active) setError(e.message);
      }).finally(() => {
        if (active) setLoading(false);
      }), query ? 160 : 0);
      return () => {
        active = false;
        clearTimeout(timer);
      };
    }, [query, cursor, collection, attempt, onCollections]);
    useEffect(() => {
      const node = dialog.current;
      if (selected && node && !node.open) node.showModal();
      return () => {
        if (node?.open) node.close();
      };
    }, [!!selected]);
    const open = (item) => {
      request.current = crypto.randomUUID();
      setSelected(item);
      setBindings({});
      setPlan(null);
      setProgress(null);
      setError("");
    };
    async function summon(item = selected, selectedBindings = bindings) {
      if (busy) return;
      setBusy(true);
      setError("");
      setSelected(item);
      request.current ||= crypto.randomUUID();
      try {
        const value = await hostRemote.runTemplateWorkflow({ kind: "summon-team", ref: { id: item.id, digest: item.digest, catalogId: result.catalogId }, bindings: selectedBindings, requestId: request.current }, setProgress);
        if (value.status === "needs-input") {
          setPlan(value.plan);
          request.current = crypto.randomUUID();
          return;
        }
        setSelected(null);
        onCreated(value.team, item.check ? item.examples[0] : "");
      } catch (e) {
        setError(e.message);
      } finally {
        setBusy(false);
        setProgress(null);
      }
    }
    return h(
      "section",
      { "aria-label": "\u4E13\u5BB6\u56E2\u6A21\u677F" },
      h('div', { className: 'sq-toolbar', style: { marginBottom: 18 } },
        h('h2', { style: { fontSize: 16, fontWeight: 500, margin: 0 } }, loading || error ? '专家团' : result.collection === 'studio' ? '精选专家团' : '社区专家团'),
        !loading && h('span', { className: 'sq-muted' }, `${result.total} 个模板`)),
      !loading && !error && !result.items.length && h(EmptyState, { title: '没有匹配的专家团' }),
      !selected && !loading && (error || result.notice) && h('div', { role: error ? 'alert' : 'status', className: error ? 'sq-error' : 'sq-muted' },
        error || result.notice, ' ', h('button', { className: 'sq-btn', onClick: () => setAttempt(value => value + 1) }, '重新加载')),
      loading ? h("p", { role: "status", className: "sq-muted" }, "\u6B63\u5728\u8BFB\u53D6\u4E13\u5BB6\u56E2\u6A21\u677F\u2026") : null,
      !loading && !error && h('div', { className: 'sq-card-grid' }, result.items.map(item => h('article', { key: item.id, className: 'sq-team-card studio-panel' },
        h('button', { className: 'sq-review', 'aria-label': `查看${item.name}模板`, onClick: () => open(item) },
          h('span', { className: 'sq-team-title' }, h(ui.TemplateArtwork, { item, kind: 'team', size: 40 }),
            h('strong', null, item.name)),
          h('span', { className: 'sq-muted', style: { lineHeight: 1.6, fontSize: 13 } }, item.description)),
        h('div', { className: 'sq-muted', style: { overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' } },
          item.roles?.slice(0, 4).map(role => role.label).join(' · ')),
        h('div', { className: 'sq-team-actions' },
          h('span', { className: 'sq-muted' }, `${item.roles?.length || 0} 人团队`),
          h('button', { className: 'sq-btn', onClick: () => open(item) }, '查看分工'))))),
      (pages.length > 0 || result.nextCursor) && h("div", { className: "sq-toolbar", style: { marginTop: 18 } }, h("button", { className: "sq-btn", disabled: !pages.length || loading, onClick: () => {
        setCursor(pages.at(-1));
        setPages(pages.slice(0, -1));
      } }, "\u4E0A\u4E00\u9875"), h("button", { className: "sq-btn", disabled: !result.nextCursor || loading, onClick: () => {
        setPages([...pages, cursor]);
        setCursor(result.nextCursor);
      } }, "\u4E0B\u4E00\u9875")),
      selected ? h(
        "dialog",
        { ref: dialog, className: "sq-modal", "aria-label": "\u4E13\u5BB6\u56E2\u6A21\u677F\u8BE6\u60C5", onCancel: (e) => {
          e.preventDefault();
          if (!busy) setSelected(null);
        } },
        h("div", { className: "sq-toolbar" }, h("div", { style: { display: "flex", alignItems: "center", gap: 18 } }, h(ui.TemplateArtwork, { item: selected, kind: "team", size: 60, detail: true }), h("h2", null, selected.name)), h("button", { className: "sq-btn", disabled: busy, onClick: () => setSelected(null), "aria-label": "\u5173\u95ED\u56E2\u961F\u6A21\u677F\u8BE6\u60C5" }, "\u2715")),
        h("p", { style: { fontSize: 14, lineHeight: 1.9 } }, selected.description),
        selected.examples?.length ? h('div', null, h('h3', { style: { fontSize: 15 } }, '示例任务'),
          selected.examples.slice(0, 3).map((text, index) => h('p', { className: 'sq-run-task', key: index }, text))) : null,
        selected.check && h('details', { className: 'sq-muted' }, h('summary', { style: { cursor: 'pointer' } }, '核对示例结果'), h('p', null, selected.check)),
        h('h3', { style: { fontSize: 15, marginBottom: 0 } }, '团队分工'),
        selected.roles?.map(role => h('div', { className: 'sq-team-role', key: role.name },
          h('strong', null, role.label, role.name === 'lead' && h('small', null, '主理人')),
          h('span', { className: 'sq-muted' }, selected.check ? role.instructions : role.name === 'lead' ? '组织与汇总' : '独立执行与汇报'))),
        h('p', { className: 'sq-muted' }, '使用模板后，团队保存在“我的专家团”。确认任务并开始协作后才会调用模型。'),
        error ? h("p", { role: "alert", className: "sq-error" }, error) : null,
        plan ? h(
          "div",
          { className: 'sq-team-setup' },
          plan.missing.some(x => x.kind === 'model') && !plan.models.some(model => !model.disabled)
            ? h('div', { role: 'status' }, '还没有可用模型。', h('button', { className: 'sq-btn', onClick: () => {
              setSelected(null);
              window.dispatchEvent(new CustomEvent('agentkit-studio:credential-onboarding'));
            } }, '配置模型'))
            : plan.missing.some((x) => x.kind === "model") ? h("label", { className: "studio-srow" }, "\u56E2\u961F\u4F7F\u7528\u7684\u6A21\u578B", h("select", { "aria-label": "\u56E2\u961F\u4F7F\u7528\u7684\u6A21\u578B", value: bindings.modelId || "", onChange: (e) => setBindings({ ...bindings, modelId: e.target.value }) }, h("option", { value: "" }, "\u9009\u62E9\u6A21\u578B"), plan.models.map((model) => h("option", { key: model.id, value: model.id, disabled: model.disabled }, model.name)))) : null,
          plan.missing.filter(x => x.kind === 'mcp').map(x => h(ui.TemplateConnector, { key: x.key, dependency: x, plan, setPlan, bindings })),
          ["knowledge-base", "memory-instance"].filter((kind) => plan.catalogs?.[kind]).map((kind) => h("label", { key: kind }, kind === "knowledge-base" ? "\u77E5\u8BC6\u5E93" : "\u8BB0\u5FC6\u5E93", h("select", { value: bindings[kind] || "", onChange: (e) => setBindings({ ...bindings, [kind]: e.target.value }) }, h("option", { value: "" }, "\u8BF7\u9009\u62E9"), plan.catalogs[kind].items.map((x) => h("option", { key: x.id, value: x.id, disabled: x.disabled }, x.name)))))
        ) : null,
        progress ? h("div", { role: "status", className: "sq-run-task" }, h("span", null, progress.label || "\u6B63\u5728\u51C6\u5907\u4E13\u5BB6\u56E2\u2026"), progress.total ? h("progress", { "aria-label": "\u56E2\u961F\u8D44\u6E90\u4E0B\u8F7D\u8FDB\u5EA6", max: progress.total, value: progress.received || 0, style: { display: "block", width: "100%", marginTop: 12 } }) : null) : null,
        h('div', { className: 'sq-sticky' }, h('button', { className: 'sq-btn primary', disabled: busy || needsTemplateInput(plan, bindings), onClick: () => summon() },
          busy ? '正在准备团队…' : '使用模板'))
      ) : null
    );
  }
  function StudioTeamsPage({ savedTeams, collection, onCollections, search, onDiscover }) {
    const [data, setData] = useState({ items: [], presets: [], agents: [] }), [query, setQuery] = useState(""), [edit, setEdit] = useState(null), [target, setTarget] = useState(null), [task, setTask] = useState(""), [run, setRun] = useState(null), [history, setHistory] = useState([]), [error, setError] = useState(""), [busy, setBusy] = useState(false);
    const dialog = useRef(null), requestKey = useRef(null), active = useRef(true), runRef = useRef(null);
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
    }, []);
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
      setEdit(null);
      setTarget(null);
      setRun(null);
      setError("");
    };
    function create(preset) {
      setError("");
      const first = data.agents.find((x) => x.selectable)?.metadata.id || "";
      setEdit({ name: preset?.name || "\u6211\u7684\u4E13\u5BB6\u56E2", description: preset?.description || "", instructions: "\u5206\u89E3\u4EFB\u52A1\u3001\u5206\u914D\u6210\u5458\u804C\u8D23\uFF0C\u7B49\u5F85\u5168\u90E8\u62A5\u544A\u540E\u5BA1\u67E5\u5E76\u6C47\u603B\u3002", leadAgentId: first, members: (preset?.roles || [["specialist", "\u4E13\u5BB6\u6210\u5458", "\u72EC\u7ACB\u5B8C\u6210\u5206\u914D\u7684\u4EFB\u52A1\uFF0C\u5411\u4E3B\u7406\u4EBA\u6C47\u62A5\u5B8C\u6574\u7ED3\u679C\u3002"]]).map(([name, label, instructions]) => ({ name, label, instructions, agentId: first })) });
    }
    const change = (key, value) => setEdit({ ...edit, [key]: value });
    const changeMember = (index, key, value) => change("members", edit.members.map((x, i) => i === index ? { ...x, [key]: value } : x));
    const options = data.agents.map((agent) => h("option", { key: agent.metadata.id, value: agent.metadata.id, disabled: !agent.selectable }, agent.metadata.name, agent.selectable ? "" : `\uFF08${agent.metadata.local === false ? "\u4E91\u7AEF" : agent.spec?.runtime?.type || "\u672A\u77E5\u8FD0\u884C\u65F6"}\u6682\u4E0D\u652F\u6301\uFF09`));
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
      setError("");
      setTarget(item);
      setTask(example);
      requestKey.current = null;
      setHistory([]);
      try {
        const value = await hostRemote.teams("history", { id: item.id });
        setHistory(value.items);
      } catch (e) {
        setError(e.message);
      }
    }
    const status = (value) => ({ running: "运行中", inactive: "空闲", stopped: "已停止", failed: "运行失败" })[value] || value;
    return h(
      "section",
      { className: "sq-team-page", "aria-label": "\u672C\u5730\u4E13\u5BB6\u56E2" },
      !savedTeams ? h(StudioTeamTemplateGallery, { key: collection + search, collection, onCollections, query: search,
        onCreated: (item, example) => void openTask(item, example) }) : h(React.Fragment, null,
      h('div', { className: 'sq-toolbar', style: { flexWrap: 'wrap', gap: 12 } },
        h('h2', { style: { fontSize: 16, margin: 0, fontWeight: 500 } }, '我的专家团'),
        h('div', { className: 'sq-team-actions' }, h('button', { className: 'sq-btn', onClick: onDiscover }, '浏览团队模板'),
          h('button', { className: 'sq-btn primary', onClick: () => create() }, '新建专家团'))),
      !edit && !target && !run && error ? h("p", { role: "alert", className: "sq-error" }, error) : null,
      h("input", { type: "search", "aria-label": "\u641C\u7D22\u4E13\u5BB6\u56E2", placeholder: "\u641C\u7D22\u4E13\u5BB6\u56E2", value: query, onChange: (e) => setQuery(e.target.value), style: { ...inputStyle(), maxWidth: 350, margin: "0 0 22px" } }),
      h('div', { className: 'sq-card-grid' }, data.items.filter(item => `${item.name} ${item.description}`.includes(query)).map(item =>
        h('article', { className: 'sq-team-card studio-panel', key: item.id },
          h('div', { className: 'sq-team-title' },
            h(ui.TemplateArtwork, { item: { id: item.templateSource?.id || item.id, name: item.name, artwork: item.templateSource?.artwork }, kind: 'team', size: 40 }),
            h('strong', null, item.name)),
          h('p', null, item.description || item.instructions),
          h('div', { className: 'sq-muted' }, `${item.members.length + 1} 位成员 · v${item.revision}`),
          h('div', { className: 'sq-team-actions' },
            h('button', { className: 'sq-team-edit', onClick: () => { setError(''); setEdit(structuredClone(item)); } }, '编辑团队'),
            h('button', { className: 'sq-btn', onClick: () => openTask(item) }, '填写任务'))))),
      !data.items.length && !error && h(EmptyState, { title: '还没有专家团', detail: '从模板选择一组成员，或邀请已有智能体加入。' } )),
      edit || target || run ? h(
        "dialog",
        { ref: dialog, className: "sq-modal", "aria-label": edit ? "\u7F16\u8F91\u4E13\u5BB6\u56E2" : run ? "\u4E13\u5BB6\u56E2\u8FD0\u884C" : "\u53EC\u5524\u4E13\u5BB6\u56E2", onCancel: (e) => {
          e.preventDefault();
          close();
        } },
        h("div", { className: "sq-toolbar" }, h("h2", null, edit ? edit.id ? "\u7F16\u8F91\u4E13\u5BB6\u56E2" : "\u521B\u5EFA\u4E13\u5BB6\u56E2" : run ? run.name : target.name), h("button", { className: "sq-btn", "aria-label": "\u5173\u95ED\u4E13\u5BB6\u56E2\u9762\u677F", disabled: busy, onClick: close }, "\u2715")),
        error ? h("p", { role: "alert", className: "sq-error" }, error) : null,
        edit ? h(
          React.Fragment,
          null,
          h("label", { className: "studio-srow" }, "\u56E2\u961F\u540D\u79F0", h("input", { value: edit.name, onChange: (e) => change("name", e.target.value) })),
          h("label", { className: "studio-srow" }, "\u56E2\u961F\u7B80\u4ECB", h("input", { value: edit.description, onChange: (e) => change("description", e.target.value) })),
          edit.lead?.source?.kind === "template"
            ? h("p", { className: "sq-muted" }, `\u4E3B\u7406\u4E13\u5BB6\uFF1A\u6A21\u677F\u89D2\u8272 \xB7 ${edit.lead.source.id}\uFF08\u5DF2\u9501定\u7248本\uFF09`)
            : h("label", { className: "studio-srow" }, "\u4E3B\u7406\u4E13\u5BB6", h("select", { "aria-label": "\u4E3B\u7406\u4E13\u5BB6", value: edit.leadAgentId || edit.lead?.source?.agentId || "", onChange: (e) => change("leadAgentId", e.target.value) }, h("option", { value: "" }, "\u9009\u62E9\u5DF2\u6709\u4E13\u5BB6"), options)),
          h("label", { className: "studio-srow" }, "\u534F\u4F5C\u6307\u4EE4", h("textarea", { value: edit.instructions, onChange: (e) => change("instructions", e.target.value) })),
          h("p", { className: "sq-muted" }, "\u6BCF\u4F4D\u6210\u5458\u4FDD\u7559\u6240\u9009\u4E13\u5BB6\u7684\u5B8C\u6574\u63D0\u793A\u8BCD\u3001Skill\u3001MCP\u3001\u77E5\u8BC6\u5E93\u4E0E\u8BB0\u5FC6\u5E93\u7ED1\u5B9A\u3002\u4E13\u5BB6\u80FD\u529B\u53EF\u5728\u201C\u6211\u7684\u667A\u80FD\u4F53\u201D\u7684\u539F\u7F16\u8F91\u5668\u4E2D\u4FEE\u6539\uFF1B\u8FD0\u884C\u5F00\u59CB\u65F6\u51BB\u7ED3\u7248\u672C\u3002"),
          edit.members.map((member, index) => h("fieldset", { className: "sq-member studio-panel", key: index, disabled: busy }, h("legend", null, `\u6210\u5458 ${index + 1}`), h("div", { className: "sq-member-row" }, h("label", { className: "studio-srow" }, "\u6210\u5458\u540D\u79F0", h("input", { value: member.label, onChange: (e) => changeMember(index, "label", e.target.value) })), h("label", { className: "studio-srow" }, "\u82F1\u6587\u6807\u8BC6", h("input", { value: member.name, placeholder: "\u4F8B\u5982 researcher", onChange: (e) => changeMember(index, "name", e.target.value) }))), member.source?.kind === "template"
              ? h("p", { className: "sq-muted" }, `\u89D2\u8272\u6765源\uFF1A\u6A21板角\u8272 \xB7 ${member.source.id}\uFF08\u5DF2\u9501定\u7248本\uFF09`)
              : h("label", { className: "studio-srow" }, "\u9009\u62E9\u5DF2\u6709\u4E13\u5BB6", h("select", { "aria-label": "\u9009\u62E9\u5DF2\u6709\u4E13\u5BB6", value: member.agentId || member.source?.agentId || "", onChange: (e) => changeMember(index, "agentId", e.target.value) }, h("option", { value: "" }, "\u9009\u62E9\u4E13\u5BB6"), options)), h("label", { className: "studio-srow" }, "\u56E2\u961F\u4E2D\u7684\u804C\u8D23", h("textarea", { value: member.instructions, onChange: (e) => changeMember(index, "instructions", e.target.value) })), h("button", { className: "sq-btn", disabled: edit.members.length === 1, onClick: () => change("members", edit.members.filter((_, i) => i !== index)) }, "\u79FB\u9664\u6B64\u6210\u5458"))),
          h("button", { className: "sq-btn", disabled: edit.members.length >= 8, onClick: () => change("members", [...edit.members, { name: `member-${edit.members.length + 1}`, label: "\u65B0\u6210\u5458", agentId: "", instructions: "" }]) }, "\uFF0B \u6DFB\u52A0\u6210\u5458"),
          h("div", { className: "sq-sticky" }, h("button", { className: "sq-btn", disabled: busy, onClick: close }, "\u53D6\u6D88"), h("button", { className: "sq-btn primary", disabled: busy, onClick: save }, busy ? "\u4FDD\u5B58\u4E2D\u2026" : "\u4FDD\u5B58\u4E13\u5BB6\u56E2"))
        ) : null,
        target ? h(React.Fragment, null, h("p", { className: "sq-muted" }, `主理人将和 ${target.members.length} 位成员协作，共享任务和消息。`), h("label", { className: "studio-srow" }, "\u8FD9\u6B21\u9700\u8981\u56E2\u961F\u5B8C\u6210\u4EC0\u4E48\uFF1F", h("textarea", { value: task, onChange: (e) => {
          setTask(e.target.value);
          requestKey.current = null;
        }, placeholder: "\u63CF\u8FF0\u4EFB\u52A1\u3001\u4EA4\u4ED8\u7269\u548C\u9A8C\u6536\u8981\u6C42", style: { minHeight: 140 } })), h("div", { className: "sq-sticky" }, h("button", { className: "sq-btn primary", disabled: busy || !task.trim(), onClick: start }, busy ? "\u6B63\u5728\u51C6\u5907\u4E13\u5BB6\u4E0E\u8D44\u6E90\u2026" : "\u5F00\u59CB\u56E2\u961F\u534F\u4F5C")), history.length ? h("div", null, h("h3", null, "\u6700\u8FD1\u8FD0\u884C"), history.slice(0, 8).map((item) => h("button", { key: item.id, className: "sq-btn", style: { display: "block", width: "100%", textAlign: "left", marginBottom: 8 }, onClick: async () => {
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
        } }, `${new Date(item.createdAt).toLocaleString()} \xB7 v${item.teamRevision} \xB7 ${item.task.slice(0, 60)}`))) : null) : null,
        run ? h(React.Fragment, null, h("p", { className: "sq-muted" }, `\u56E2\u961F v${run.teamRevision} \xB7 ${status(run.status)} \xB7 \u8FD0\u884C\u5728\u672C\u673A`), h("p", null, run.task), run.error ? h("p", { className: "sq-error", role: "alert" }, run.error.message) : null, run.members.map((member) => h("div", { className: "sq-run-member", key: member.id }, h("button", { className: "sq-btn", onClick: () => actions.openSession(member.id) }, run.roles.find((x) => x.name === member.name)?.label || member.name), h("span", { className: "sq-muted" }, member.lastError ? `\u6267\u884C\u5931\u8D25 \xB7 ${member.lastError.code}` : { running: "\u6267\u884C\u4E2D", inactive: "\u7A7A\u95F2", provisioning: "\u51C6\u5907\u4E2D", failed: "\u542F\u52A8\u5931\u8D25" }[member.status] || member.status))), h("h3", { style: { fontSize: 15 } }, "\u5171\u4EAB\u4EFB\u52A1"), !run.tasks.length ? h("p", { className: "sq-muted" }, "暂无共享任务") : null, run.tasks.map((item) => h("div", { className: "sq-run-task", key: item.id }, item.subject, " \xB7 ", { pending: "\u5F85\u5904\u7406", in_progress: "\u8FDB\u884C\u4E2D", completed: "\u5DF2\u5B8C\u6210", deleted: "\u5DF2\u5220\u9664" }[item.status], item.ownerName ? ` \xB7 ${item.ownerName}` : "")), run.output ? h("section", null, h("h3", { style: { fontSize: 15 } }, "\u4E3B\u7406\u4EBA\u7684\u6700\u65B0\u56DE\u590D"), h("div", { className: "sq-result" }, run.output)) : null, h("div", { className: "sq-sticky" }, h("button", { className: "sq-btn", onClick: async () => {
          try {
            setRun(await hostRemote.teams("stop", { runId: run.id }));
          } catch (e) {
            setError(e.message);
          }
        } }, "\u505C\u6B62\u8FD0\u884C"), h("button", { className: "sq-btn primary", onClick: () => actions.openSession(run.sessionId) }, "\u8FDB\u5165\u56E2\u961F\u4F1A\u8BDD"))) : null
      ) : null
    );
  }
  return { StudioTeamTemplateGallery, StudioTeamsPage };
}
export {
  createStudioTeamPages
};
