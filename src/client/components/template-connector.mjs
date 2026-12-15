// Keep the requesting dialog and its draft alive while the user connects a service.
export function createTemplateConnector({ ui, hostRemote }) {
  const { createElement: h, useState, useRef, useEffect } = ui.React;
  return function TemplateConnector({ dependency, plan, setPlan, bindings }) {
    const [resource, setResource] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const ready = dependency.connected;
    const dialog = useRef(null);
    useEffect(() => {
      const node = dialog.current;
      if (node && !node.open) node.showModal();
      return () => node?.close();
    }, [resource]);
    async function configure() {
      setBusy(true);
      setError('');
      try {
        setResource(await hostRemote.prepareTemplateResource({ ...plan.ref, dependencyKey: dependency.key }));
      } catch (reason) {
        setError(reason.message);
      } finally {
        setBusy(false);
      }
    }
    async function verify() {
      setBusy(true);
      try {
        const updated = await hostRemote.planTemplateSummon({ ref: plan.ref, runtimeType: plan.runtimeType, bindings });
        if (updated.missing.some(row => row.kind === 'mcp' && row.key === dependency.key)) {
          setError('服务已保存，地址或启动配置与模板要求不一致。');
        } else {
          setPlan(current => current && {
            ...current, missing: current.missing.map(row => row === dependency ? { ...row, connected: true } : row),
          });
        }
      } catch (reason) {
        setError(reason.message);
      } finally {
        setBusy(false);
      }
    }
    const label = dependency.label || dependency.key;
    return h('div', { style: { display: 'grid', gap: 8, justifyItems: 'start', overflowWrap: 'anywhere' } },
      h('span', { role: 'status' }, ready ? label + ' 已连接' : '需要连接 ' + label),
      !ready && h('button', { type: 'button', className: 'sq-btn ec-button', disabled: busy, onClick: configure },
        busy ? '检查中…' : '配置此连接器'),
      error && h('span', { role: 'alert' }, error),
      resource && h('dialog', { ref: dialog, 'aria-label': '连接 ' + label, style: { border: 0, padding: 0, background: 'transparent' },
        onCancel: event => { event.preventDefault(); event.stopPropagation(); setResource(null); } },
        h(ui.McpResourceDialog, { resource, onProbed: verify, onClose: () => setResource(null) })));
  };
}
