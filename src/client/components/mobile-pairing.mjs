const platformName = { ios: 'iPhone 或 iPad', android: 'Android', browser: '浏览器' };
const formatDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });

export function createMobilePairingControls(React) {
  const h = React.createElement;
  const button = (label, onClick, disabled, variant = 'outline') => h('button', {
    className: 'af-btn', 'data-variant': variant, type: 'button', disabled, onClick,
  }, label);

  function PairingCode({ pairing, busy, onCancel }) {
    const validity = pairing.expiresIn % 60 === 0 ? `${pairing.expiresIn / 60} 分钟` : `${pairing.expiresIn} 秒`;
    return h('div', { className: 'remote-pairing-invitation' },
      h('div', { className: 'remote-pairing-credentials' },
        h('img', { src: pairing.image, alt: '手机远控配对二维码', width: 192, height: 192 }),
        h('div', { className: 'remote-pairing-instructions' },
          h('strong', null, '电脑确认码'),
          h('output', { 'aria-label': '电脑确认码', className: 'remote-pairing-confirmation' }, pairing.confirmationCode),
          h('p', null, `用手机扫码后输入这 6 位数字，${validity}内有效。`),
          h('p', null, '请勿分享配对卡截图。'))),
      pairing.pairingId && onCancel ? button('取消二维码', () => onCancel({ id: pairing.pairingId }), busy, 'ghost') : null);
  }

  function MobilePairingRecords({ records, busy, openPairingId, onList, onRevoke, onCancel }) {
    return h('section', { className: 'remote-pairing-records', 'aria-label': '手机配对记录' },
      h('h3', null, '手机配对记录'),
      button(records ? '刷新记录' : '查看配对记录', onList, busy, 'ghost'),
      records ? h(React.Fragment, null,
        records.pending && records.pending.id !== openPairingId ? h('div', { className: 'remote-pairing-record' },
          h('p', null, `有一张二维码等待配对，${formatDate.format(records.pending.expiresAt * 1000)}到期。`),
          button('取消二维码', () => onCancel(records.pending), busy, 'ghost')) : null,
        records.devices.length ? h('ul', null, records.devices.map(device => h('li', {
          className: 'remote-pairing-record', key: device.id,
        }, h('div', null,
          h('strong', null, `${platformName[device.platform]} · ${device.id.slice(-8).toUpperCase()}`),
          h('p', null, device.pairedAt ? `配对于 ${formatDate.format(device.pairedAt * 1000)}` : `有效至 ${formatDate.format(device.expiresAt * 1000)}`)),
        button('撤销设备授权', () => onRevoke(device), busy, 'ghost')))) : h('p', null, '当前没有已配对设备。')) : null);
  }

  return { PairingCode, MobilePairingRecords };
}
