import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { Icon } from './visuals.mjs';
import qrcode from 'qrcode-generator';
import { createMobilePairingControls } from '../client/components/mobile-pairing.mjs';
import { readMobilePairingRecords, readMobilePairingReply } from '../studio-relay/pairing-contract.mjs';

const { createElement: h, useEffect, useRef, useState } = React;
const { PairingCode, MobilePairingRecords } = createMobilePairingControls(React);

async function cloudPairingAction(operation, body = {}, signal) {
  if (location.protocol !== 'https:') throw new Error('请通过 HTTPS 打开云 Agent 的私有访问链接。');
  const deadline = AbortSignal.timeout(15000);
  const response = await fetch(`/agentengine/native-dsh/v1/${operation}`, {
    method: 'POST', redirect: 'error', credentials: 'same-origin', cache: 'no-store',
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  if (response.status === 401 || response.status === 403) throw new Error('请先从这个云 Agent 的私有访问链接打开此页。');
  if (response.status === 404) throw new Error('此配对记录已失效或当前入口不可用。');
  if (!response.ok) throw new Error('手机配对暂不可用，请重试。');
  return response.status === 204 ? null : response.json();
}

function CloudPairingPage() {
  const [pairing, setPairing] = useState(null);
  const [records, setRecords] = useState(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef(null);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!pairing) return undefined;
    const timer = window.setTimeout(() => {
      setPairing(null);
      setRecords(current => current?.pending?.id === pairing.pairingId ? { ...current, pending: null } : current);
      setMessage('二维码已到期，请重新生成。');
    }, pairing.expiresIn * 1000);
    return () => window.clearTimeout(timer);
  }, [pairing]);

  async function run(action) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setMessage('');
    try { await action(controller.signal); }
    catch (error) {
      if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : '手机配对暂不可用，请重试。');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function issue() {
    void run(async signal => {
      setPairing(null);
      const result = readMobilePairingReply(await cloudPairingAction('IssueMobilePairing', {}, signal));
      const qr = qrcode(0, 'M');
      qr.addData(result.url);
      qr.make();
      setPairing({ ...result, image: qr.createDataURL(5, 20) });
      setRecords(current => current && ({ ...current, pending: result.pairingId
        ? { id: result.pairingId, expiresAt: Math.floor(Date.now() / 1000) + result.expiresIn }
        : null }));
    });
  }

  function manage(action, record) {
    if (action === 'revoke' && !window.confirm('撤销此手机对当前云 Agent 的访问？')) return;
    void run(async signal => {
      const payload = record ? { action, id: record.id } : { action };
      const result = await cloudPairingAction('ManageMobileDevices', payload, signal);
      if (action === 'list') {
        const next = readMobilePairingRecords(result);
        setRecords(next);
        setPairing(current => current?.pairingId && current.pairingId !== next.pending?.id ? null : current);
      } else if (action === 'revoke') {
        setRecords(current => current && ({ ...current, devices: current.devices.filter(device => device.id !== record.id) }));
        setMessage('已撤销设备授权。');
      } else {
        setPairing(null);
        setRecords(current => current && ({ ...current, pending: null }));
        setMessage('已取消二维码。');
      }
    });
  }

  return h(React.Fragment, null,
    h('header', { className: 'remote-owner-heading' },
      h('div', { className: 'remote-symbol', 'data-icon': 'cloud' }, h(Icon, { name: 'cloud', size: 24 })),
      h('div', null, h('h1', null, '配对云端 Agent'),
        h('p', null, '将这个 Agent 添加到手机远控。'))),
    h('button', { className: 'af-btn', 'data-variant': 'primary', type: 'button', onClick: issue, disabled: busy }, '生成手机配对二维码'),
    pairing ? h(PairingCode, { pairing, busy, onCancel: record => manage('cancel', record) }) : null,
    h(MobilePairingRecords, { records, busy, openPairingId: pairing?.pairingId,
      onList: () => manage('list'), onRevoke: record => manage('revoke', record), onCancel: record => manage('cancel', record) }),
    message ? h('p', { role: 'status' }, message) : null);
}

createRoot(document.getElementById('root')).render(h(CloudPairingPage));
