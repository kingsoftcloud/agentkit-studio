function createTemplateResourcePages({ ui, hostRemote, DshConnectorLinks }) {
  const { React, BRAND, inputStyle, buttonStyle, pagerButtonStyle, Pill, StudioSubnav, AgentCreatePage, AgentWorkspace, McpResourceDialog, EmptyState } = ui;
  const { createElement: h, useState, useEffect, useRef } = React;
  function TemplateResourceLibrary({ kind, onConfigureMcp, refreshKey, initialQuery = "" }) {
    const [query, setQuery] = useState(() => {
      try {
        const value = localStorage.getItem("agentkit-studio:resource-query") || "";
        localStorage.removeItem("agentkit-studio:resource-query");
        return initialQuery || value;
      } catch {
        return initialQuery;
      }
    });
    const [collection, setCollection] = useState(initialQuery ? 'community' : 'studio');
    const [showUnavailable, setShowUnavailable] = useState(false);
    const [result, setResult] = useState({ items: [], total: 0 }), [cursor, setCursor] = useState(null), [history, setHistory] = useState([]);
    const [loading, setLoading] = useState(true), [busy, setBusy] = useState(""), [error, setError] = useState(""), [message, setMessage] = useState(""), [revision, setRevision] = useState(0);
    const [transfer, setTransfer] = useState(null);
    const [detail, setDetail] = useState(null), detailRef = useRef(null);
    useEffect(() => {
      if (detail && detailRef.current && !detailRef.current.open) detailRef.current.showModal();
    }, [detail]);
    useEffect(() => {
      let current = true;
      setLoading(true);
      setError("");
      const timer = setTimeout(() => hostRemote.templateResources({ kind, query, cursor, limit: 60, collection,
        configurableOnly: kind === 'mcp' && !showUnavailable }).then((value) => {
        if (current) setResult(value);
      }).catch((reason) => {
        if (current) setError(reason.message);
      }).finally(() => {
        if (current) setLoading(false);
      }), query ? 160 : 0);
      return () => {
        current = false;
        clearTimeout(timer);
      };
    }, [kind, query, cursor, showUnavailable, revision, refreshKey, collection]);
    async function install(item) {
      if (busy) return;
      setBusy(item.id);
      setError("");
      setMessage("");
      try {
        const ref = { id: item.id, digest: item.digest, catalogId: result.catalogId };
        if (kind === "mcp") onConfigureMcp(await hostRemote.prepareTemplateResource(ref));
        else {
          const value = await hostRemote.runTemplateWorkflow({ kind: "install-skill", ref, requestId: crypto.randomUUID() }, setTransfer);
          setMessage(`已安装「${item.name}」，可在智能体编辑页绑定。`);
          setRevision((value2) => value2 + 1);
        }
      } catch (reason) {
        setError(reason.message);
      } finally {
        setBusy("");
        setTransfer(null);
      }
    }
    const label = kind === 'mcp' ? '连接器' : '技能';
    const stateOf = item => {
      if (item.installed) return kind === 'skill' ? '已安装' : item.installedStatus === 'ready' ? '已探测' : '待探测';
      if (kind === 'skill') return `${item.fileCount || 1} 个文件`;
      if (item.authType === 'oauth') return '暂不支持 OAuth';
      if (!item.installable) return '缺少服务配置';
      if (item.requiresConfiguration) return '需配置凭证或环境';
      return item.authType === 'none' ? '免登录' : '需检查服务要求';
    };
    function action(item) {
      if (kind === 'mcp' && !item.installable) return null;
      if (kind === 'skill' && item.installed) return null;
      return h('button', { type: 'button', disabled: Boolean(busy), style: { ...buttonStyle(), fontSize: 12 },
        onClick: () => { setDetail(null); void install(item); } },
      busy === item.id ? '准备中…' : kind === 'skill' ? '安装技能' : item.installed ? '查看配置' : '配置连接器');
    }
    return h(
      "section",
      { className: "rl-page", "aria-label": `${label}\u6A21\u677F\u76EE\u5F55` },
      h('style', null, `
        .rl-page { margin-top: 14px; color: var(--dsw-alias-label-primary); }
        .rl-tools,.rl-footer,.rl-heading,.rl-hint { display:flex; gap:12px; align-items:center; flex-wrap:wrap; }
        .rl-tools,.rl-footer { justify-content:space-between; }
        .rl-tools .af-input { flex: 1 1 200px; width:auto; max-width: 360px; }
        .rl-tools .af-select { width:auto; }
        .rl-hint { font-size:13px; line-height:1.6; color:var(--dsw-alias-label-secondary); margin: 8px 0 20px; }
        .rl-hint button { border:0; color:var(--dsw-alias-label-primary); background:transparent; font:inherit; padding:0; cursor:pointer; }
        .rl-hint button:hover { text-decoration: underline; }
        .rl-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(250px,100%),1fr)); gap:14px; margin:16px 0; }
        .rl-card { display:flex; flex-direction:column; min-width:0; padding:16px; gap:14px; border:1px solid var(--dsw-alias-border-l2); border-radius:var(--dsw-radius-lg,14px); }
        .rl-card:hover { border-color:var(--dsw-alias-border-l1); }
        .rl-card-main { background:none; border:0; padding:0; cursor:pointer; color:inherit; display:grid; gap:12px; text-align:left; }
        .rl-heading { font-size:15px; line-height:1.4; flex-wrap:nowrap; overflow-wrap:anywhere; }
        .rl-heading strong { font-weight:550; }
        .rl-description { font-size:13px; line-height:1.65; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
        .rl-card-main .rl-description { display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden; }
        .rl-footer { margin-top:auto; color:var(--dsw-alias-label-secondary); font-size:12px; }
        .rl-detail { box-sizing:border-box; width:min(540px,calc(100vw - 32px)); max-height:calc(100dvh - 46px); border:1px solid var(--dsw-alias-border-l2);
          border-radius:var(--dsw-radius-lg,14px); padding:24px; color:inherit; background:var(--dsw-alias-bg-base); line-height:1.65; overflow-wrap:anywhere; }
        .rl-detail::backdrop { background:rgb(0 0 0 / 36%); }
        .rl-detail .rl-footer { margin-top:22px; }
        .rl-detail code { font-size:12px; }
      `),
      kind === 'mcp' && DshConnectorLinks && h(DshConnectorLinks),
      h('div', { className: 'rl-tools' }, h('input', { className: 'af-input', type: 'search', value: query,
        'aria-label': `搜索${label}模板`, placeholder: `搜索${label}模板`, onChange: event => {
        setQuery(event.target.value);
        setCursor(null);
        setHistory([]);
      } }), h('span', { className: 'rl-footer', style: { margin: 0 } }, !loading && `${result.total} 个模板`,
        result.hasCollections && h('select', { className: 'af-select studio-pick-quiet', 'aria-label': '模板来源', value: collection,
          onChange: event => { setCollection(event.target.value); setShowUnavailable(false); setCursor(null); setHistory([]); setMessage(''); } },
          h('option', { value: 'studio' }, 'Studio 精选'), h('option', { value: 'community' }, '社区模板')))),
      result.collection === 'community' && h('div', { className: 'rl-tools rl-hint' },
        kind === 'mcp' ? '社区模板可能依赖第三方登录或本地应用。连接前请核对服务地址和权限。' : '安装前请核对技能来源和文件内容。',
        kind === 'mcp' && h('label', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
          h('input', { type: 'checkbox', checked: showUnavailable, onChange: event => {
            setShowUnavailable(event.target.checked);
            setCursor(null);
            setHistory([]);
          } }), '显示暂不支持的连接器')),
      !loading && (error || result.notice) && h('div', { role: error ? 'alert' : 'status', style: { color: error ? BRAND.danger : undefined } },
        error || result.notice, ' ', h('button', { style: buttonStyle(), onClick: () => setRevision(value => value + 1) }, '重新加载')),
      message ? h("p", { role: "status", style: { color: BRAND.accentStrong } }, message) : null,
      transfer ? h("div", { role: "status", style: { display: "flex", alignItems: "center", gap: 12, fontSize: 12 } }, h("span", null, transfer.label || { "downloading": "\u6B63\u5728\u4E0B\u8F7D\u5B8C\u6574\u6280\u80FD\u8D44\u6E90", "cache-hit": "\u4F7F\u7528\u672C\u673A\u7F13\u5B58", "verifying": "\u6B63\u5728\u6821\u9A8C\u8D44\u6E90", "installing": "\u6B63\u5728\u5B89\u88C5\u6280\u80FD\u6587\u4EF6" }[transfer.phase] || "\u6B63\u5728\u51C6\u5907\u6280\u80FD"), transfer.phase === "downloading" && transfer.total ? h("progress", { "aria-label": "\u6280\u80FD\u4E0B\u8F7D\u8FDB\u5EA6", max: transfer.total, value: transfer.received }) : null, transfer.phase === "downloading" && transfer.total ? h("span", null, `${(transfer.received / 1024 / 1024).toFixed(1)} / ${(transfer.total / 1024 / 1024).toFixed(1)} MB`) : null, transfer.cancellable ? h("button", { style: buttonStyle(), onClick: () => hostRemote.cancelTemplateWorkflow(transfer.requestId) }, "\u53D6\u6D88\u5B89\u88C5") : null) : null,
      loading ? h("p", { role: "status" }, "\u6B63\u5728\u8BFB\u53D6\u76EE\u5F55\u2026") : null,
      !loading && !error && !result.items.length && h(EmptyState, { title: '未找到匹配的模板' }),
      !loading && !error && h('div', { className: 'rl-grid' }, result.items.map(item =>
        h('article', { className: 'rl-card', key: item.id },
          h('button', { type: 'button', className: 'rl-card-main', 'aria-label': `查看${item.name}`, onClick: () => setDetail(item) },
            h('span', { className: 'rl-heading' }, h(ui.TemplateArtwork, { item, kind, size: 40 }), h('strong', null, item.name)),
            h('span', { className: 'rl-description' }, item.description)),
          h('div', { className: 'rl-footer' }, h('span', null, stateOf(item)), action(item))))),
      detail && h('dialog', { ref: detailRef, className: 'rl-detail', 'aria-label': `${label}详情`, onCancel: () => setDetail(null) },
        h('div', { className: 'rl-heading' }, h(ui.TemplateArtwork, { item: detail, kind, detail: true }), h('strong', null, detail.name)),
        h('p', { className: 'rl-description' }, detail.description),
        detail.endpointUrl && h('p', null, h('code', null, detail.endpointUrl)),
        detail.collection === 'studio' && /^https:\/\/[^/@\s]+(?:\/|$)/i.test(detail.docs) && h('a', { href: detail.docs, target: '_blank', rel: 'noreferrer' }, '服务商文档 ↗'),
        detail.setupReasons?.map((reason, i) => h('p', { key: i, className: 'rl-description' }, reason)),
        detail.examples?.[0] && h('div', null, h('h4', null, '示例任务'), h('p', { className: 'rl-description' }, detail.examples[0])),
        detail.check && h('details', null, h('summary', null, '核对示例结果'), h('p', { className: 'rl-description' }, detail.check)),
        h('div', { className: 'rl-footer' }, h('span', null, stateOf(detail)),
          h('span', { className: 'rl-tools' }, h('button', { style: buttonStyle(), onClick: () => setDetail(null) }, '关闭'), action(detail)))),

      (history.length > 0 || result.nextCursor) && h("div", { className: "rl-tools" }, h("button", { disabled: !history.length || loading, style: buttonStyle(), onClick: () => {
        setCursor(history.at(-1));
        setHistory(history.slice(0, -1));
      } }, "\u4E0A\u4E00\u9875"), h("button", { disabled: !result.nextCursor || loading, style: buttonStyle(), onClick: () => {
        setHistory([...history, cursor]);
        setCursor(result.nextCursor);
      } }, "\u4E0B\u4E00\u9875"))
    );
  }
  return { TemplateResourceLibrary };
}
export {
  createTemplateResourcePages
};
