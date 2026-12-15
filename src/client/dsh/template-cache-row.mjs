function size(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 ** 2) return Math.ceil(bytes / 1024) + ' KB';
  return (bytes / 1024 ** 2).toFixed(1) + ' MB';
}

export function createTemplateCacheRow(React, hostRemote) {
  const { createElement: h, useState, useEffect } = React;
  return function TemplateCacheRow() {
    const [stats, setStats] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [refresh, setRefresh] = useState(0);
    useEffect(() => {
      let disposed = false, timer;
      async function read() {
        try {
          const value = await hostRemote.templateCache();
          if (disposed) return;
          setStats(value);
          if (value.activeDownloads) timer = setTimeout(read, 2000);
        } catch {
          if (!disposed) setError('暂时无法读取缓存大小。');
        }
      }
      void read();
      return () => { disposed = true; clearTimeout(timer); };
    }, [refresh]);
    async function clear() {
      if (busy) return;
      if (error) {
        setError('');
        setStats(null);
        setRefresh(n => n + 1);
        return;
      }
      setBusy(true);
      try {
        await hostRemote.clearTemplateCache();
        setStats(null);
        setRefresh(n => n + 1);
      } catch {
        setError('暂时无法清理，请稍后重试。');
      } finally {
        setBusy(false);
      }
    }
    const description = !stats ? '正在计算大小…' : stats.activeDownloads ? '下载或安装进行中，完成后可以清理。'
      : `${size(stats.bytes)} · 清理后保留已安装的技能和未完成的下载。`;
    const disabled = busy || (!error && (!stats?.files || Boolean(stats.activeDownloads)));
    return h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 24, padding: '16px 0' } },
      h('div', { style: { minWidth: 0 } },
        h('div', { style: { fontSize: 14, lineHeight: '20px' } }, '模板下载缓存'),
        h('div', { role: 'status', style: { marginTop: 4, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' } }, error || description)),
      h('button', { type: 'button', disabled, onClick: clear, 'aria-label': error ? '重新读取模板下载缓存' : '清理模板下载缓存',
        style: { flex: 'none', minWidth: 58, height: 36, padding: '0 14px', border: 0, borderRadius: 'var(--dsw-radius-md)',
          background: 'var(--dsw-alias-bg-module-platform)', color: 'var(--dsw-alias-label-primary)', fontSize: 14,
          cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.5 : 1 } }, busy ? '清理中…' : error ? '刷新' : '清理'));
  };
}
