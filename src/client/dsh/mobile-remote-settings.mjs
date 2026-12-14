import { mobileConfirmationPattern } from '../../studio-relay/pairing-contract.mjs';
import { createMobilePairingControls } from '../components/mobile-pairing.mjs';

const statusMessage = {
  STUDIO_MOBILE_CONFIG_INVALID: '手机远控配置无效。',
  STUDIO_MOBILE_HOST_ORIGIN_REQUIRED: '请先为 Studio 配置已登记的 HTTPS 地址。',
  STUDIO_MOBILE_RELAY_UNAVAILABLE: '暂时无法连接远控服务。',
};

export function installMobileRemoteSettings(ctx, { React, hostRemote, window }) {
  const { createElement: h, useEffect, useRef, useState } = React;
  const { PairingCode, MobilePairingRecords } = createMobilePairingControls(React);
  const desktop = Boolean(window.dshDesktop);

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
              // The Host reads the device registration only at startup.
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
      const timer = window.setTimeout(() => {
        setPairing(null);
        setMessage('二维码已到期，请重新生成。');
      }, pairing.expiresIn * 1000);
      return () => window.clearTimeout(timer);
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
        : '这台电脑尚未登记手机远控。请先配置本机的中继服务和设备证书，然后重启 Studio。')
      : h(React.Fragment, null,
      h('label', null,
        h('input', { type: 'checkbox', checked: status.enabled, disabled: busy || status.error === 'STUDIO_MOBILE_CONFIG_INVALID',
          onChange: event => {
            const enabled = event.currentTarget.checked;
            void run(signal => hostRemote.setMobileRemoteEnabled(enabled, signal), setStatus);
          } }),
        '开启手机远控'),
      status.enabled ? h('div', null,
        h('button', { className: 'af-btn', 'data-variant': 'outline', type: 'button', disabled: busy || !status.connected,
          onClick: pair }, '生成手机配对二维码'),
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
