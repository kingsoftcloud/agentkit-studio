import { desktopHostPattern, mobileConfirmationPattern } from '../../studio-relay/pairing-contract.mjs';
import { createMobilePairingControls } from '../components/mobile-pairing.mjs';

const statusMessage = {
  STUDIO_MOBILE_CONFIG_INVALID: '手机远控配置无效。',
  STUDIO_MOBILE_HOST_ORIGIN_REQUIRED: '本机 Studio 的远控地址不可用。',
  STUDIO_MOBILE_RELAY_UNAVAILABLE: '暂时无法连接远控服务，请检查网络和中继服务是否已开放。',
};

// DSH advertises its browser picker to every client when a remote authority
// exists. Only the local Electron renderer owns the OS dialog bridge.
function keepDesktopDirectoryPicker(ctx, React, window) {
  const picker = window.__DSH_DIRECTORY_PICKER__;
  const origin = window.__AGENTKIT_STUDIO__?.mobileRemoteHostOrigin;
  if (!picker?.pick || !origin || !desktopHostPattern.test(new URL(origin).hostname.split('.')[0])) return;

  function DesktopDirectoryPicker(props) {
    const current = React.useRef(props);
    current.current = props;
    React.useEffect(() => {
      if (!props.open) return undefined;
      let active = true;
      void picker.pick().then(path => {
        if (!active) return;
        if (path === null) current.current.onCancel();
        else current.current.onPicked(path);
      }, error => {
        if (active) current.current.onError(error.message || '无法打开目录选择器。');
      });
      return () => { active = false; };
    }, [props.open]);
    return null;
  }

  for (const name of ['sidebar.workspaces.directoryFlow', 'conversation.hero.workspace.directoryFlow', 'workspace.picker.directoryFlow']) {
    ctx.slots.inject(name, () => ctx.slots.register({ name, priority: -20 }, DesktopDirectoryPicker));
  }
}

export function installMobileRemoteSettings(ctx, { React, Switch, hostRemote, window }) {
  const { createElement: h, useEffect, useRef, useState } = React;
  const { PairingCode, MobilePairingRecords } = createMobilePairingControls(React);
  const desktop = Boolean(window.dshDesktop);
  if (desktop) keepDesktopDirectoryPicker(ctx, React, window);

  function MobileRemoteSettings() {
    const [status, setStatus] = useState(null);
    const [pairing, setPairing] = useState(null);
    const [records, setRecords] = useState(null);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');
    const pending = useRef(false);
    const revision = useRef(0);
    const lifecycle = useRef(null);
    useEffect(() => {
      const controller = new AbortController();
      lifecycle.current = controller;
      let timer;
      async function refresh() {
        const current = revision.current;
        if (!pending.current) {
          try {
            const next = await hostRemote.mobileRemoteStatus(controller.signal);
            if (!controller.signal.aborted && current === revision.current) {
              setStatus(next);
              if (!next?.enabled) setPairing(null);
              if (next?.configured === false) return;
            }
          } catch {
            if (!controller.signal.aborted && current === revision.current) setStatus({ unavailable: true });
          }
        }
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, 1500);
      }
      void refresh();
      return () => {
        lifecycle.current = null;
        controller.abort();
        window.clearTimeout(timer);
      };
    }, []);
    useEffect(() => {
      if (!pairing) return undefined;
      const controller = new AbortController();
      let poll;
      async function checkPairing() {
        const current = revision.current;
        try {
          const result = await hostRemote.manageMobileRemote('list', undefined, controller.signal);
          if (!controller.signal.aborted && !pending.current && current === revision.current
            && result.pending?.id !== pairing.pairingId) {
            setRecords(result);
            setPairing(null);
            setMessage(result.devices.length ? '请核对已配对设备，发现陌生设备请立即撤销授权。' : '配对未完成，请重新生成二维码。');
            return;
          }
        } catch { /* The original expiration deadline still applies while offline. */ }
        if (!controller.signal.aborted) poll = window.setTimeout(checkPairing, 2500);
      }
      if (pairing.pairingId) poll = window.setTimeout(checkPairing, 2500);
      const timer = window.setTimeout(() => {
        setPairing(null);
        setMessage('二维码已到期，请重新生成。');
      }, pairing.expiresIn * 1000);
      return () => {
        controller.abort();
        window.clearTimeout(poll);
        window.clearTimeout(timer);
      };
    }, [pairing]);

    async function run(action, onSuccess) {
      const signal = lifecycle.current?.signal;
      if (!signal || signal.aborted || pending.current) return;
      pending.current = true;
      revision.current += 1;
      setBusy(true);
      setMessage('');
      try {
        const result = await action(signal);
        if (!signal.aborted) onSuccess(result);
      } catch (error) {
        if (!signal.aborted) setMessage(statusMessage[error?.code] || error?.message || '手机远控暂不可用。');
      } finally {
        if (!signal.aborted) {
          pending.current = false;
          setBusy(false);
        }
      }
    }

    function pair() {
      setPairing(null);
      void run(signal => hostRemote.createMobileRemotePairing(signal), result => {
        if (typeof result.image !== 'string' || !/^data:image\/gif;base64,[A-Za-z0-9+/=]+$/.test(result.image)
          || typeof result.confirmationCode !== 'string' || !mobileConfirmationPattern.test(result.confirmationCode)
          || !Number.isInteger(result.expiresIn) || result.expiresIn < 1 || result.expiresIn > 120) {
          setMessage('配对二维码生成失败，请重试。');
          return;
        }
        setPairing(result);
        setRecords(current => current && ({ ...current, pending: result.pairingId
          ? { id: result.pairingId, expiresAt: Math.floor(Date.now() / 1000) + result.expiresIn }
          : null }));
      });
    }

    function manage(action, record) {
      if (action === 'revoke' && !window.confirm('撤销此手机对本机 Studio 的访问？')) return;
      void run(signal => hostRemote.manageMobileRemote(action, record?.id, signal), result => {
        if (action === 'list') {
          setRecords(result);
          setPairing(current => current?.pairingId && current.pairingId !== result.pending?.id ? null : current);
        } else if (action === 'revoke') {
          setRecords(current => current && ({ ...current, devices: current.devices.filter(device => device.id !== record.id) }));
          setMessage('已撤销设备授权。');
        } else {
          setRecords(current => current && ({ ...current, pending: null }));
          setPairing(null);
          setMessage('已取消二维码。');
        }
      });
    }

    if (!status?.configured && !desktop) return null;
    const notice = message || statusMessage[status?.error]
      || (status?.enabled && !status.connected ? '正在连接远控服务…' : '');
    const controls = !status?.configured ? h('p', { role: 'status' },
      !status ? '正在检查本机的远控设置…' : status.unavailable ? '暂时无法读取远控设置，正在重试…'
        : '当前启动环境不支持手机远控，请检查本机的远控设置。')
      : h(React.Fragment, null,
      h('div', { className: 'studio-mobile-toggle' },
        h('div', null, h('span', null, '开启手机远控'),
          h('p', null, '配对后，手机可通过互联网使用本机 Studio。请保持电脑在线。')),
        h(Switch, { label: '开启手机远控', checked: status.enabled,
          disabled: busy || status.error === 'STUDIO_MOBILE_CONFIG_INVALID',
          onChange: enabled => void run(signal => hostRemote.setMobileRemoteEnabled(enabled, signal), next => {
            setStatus(next);
            if (!next.enabled) setPairing(null);
          }) })),
      status.enabled ? h('div', null,
        h('button', { className: 'af-btn', 'data-variant': 'primary', type: 'button', disabled: busy || !status.connected,
          onClick: pair }, pairing ? '重新生成二维码' : '生成手机配对二维码'),
        pairing && status.connected ? h(PairingCode, { pairing, busy, onCancel: record => manage('cancel', record) }) : null) : null,
      status.error !== 'STUDIO_MOBILE_CONFIG_INVALID' ? h(MobilePairingRecords, { records, busy, openPairingId: status.connected ? pairing?.pairingId : null,
        onList: () => manage('list'), onRevoke: record => manage('revoke', record), onCancel: record => manage('cancel', record) }) : null,
      notice ? h('p', { role: 'status' }, notice) : null);
    return h('section', { 'aria-label': '手机远控', className: 'studio-mobile-remote', 'data-studio-settings': true },
      h('h3', null, '手机远控'),
      h('div', { className: 'studio-settings-panel studio-panel' }, controls));
  }

  // DSH mounts the browser-login section only on Web. Desktop keeps its
  // own authentication provider and exposes just the Studio pairing card.
  const slot = desktop ? { name: 'settings.section', order: 196, label: '远程连接' }
    : { name: 'settings.remoteConnection.extensions', order: 20 };
  ctx.slots.inject(slot.name, () => ctx.slots.register({
    ...slot, id: 'agentkit-studio-mobile-remote',
  }, MobileRemoteSettings));
}
