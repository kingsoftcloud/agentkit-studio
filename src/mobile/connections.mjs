import { createElement as h, Fragment, useEffect, useRef, useState } from 'react';
import { Devices, Icon } from './visuals.mjs';

const glyph = (name, size) => h(Icon, { name, size });
export const targetKey = target => target.kind + ':' + target.id;
export const kindName = target => target.kind === 'studio' ? '本机 Studio' : '云端 Agent';
export function targetLabel(target) {
  if (typeof target.alias === 'string' && target.alias) return target.alias;
  if (target.name && target.name !== target.id) return target.name;
  // Agent IDs often share a long timestamp prefix. Keep the distinguishing suffix visible.
  return target.kind === 'cloud' && /^ar-\d+-[\da-f]{8}$/i.test(target.id)
    ? 'Agent ' + target.id.slice(-8).toUpperCase() : target.id;
}

export function Sheet({ title, children, onClose, busy = false }) {
  const dialog = useRef(null);
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);
  return h('dialog', { ref: dialog, className: 'remote-sheet', 'aria-label': title,
    onCancel: event => { event.preventDefault(); if (!busy) onClose(); },
    onClick: event => { if (!busy && event.target === event.currentTarget) onClose(); } },
  h('div', { className: 'remote-sheet-content' },
    h('header', null, h('h2', null, title),
      h('button', { className: 'remote-icon-button', type: 'button', 'aria-label': '关闭', disabled: busy, onClick: onClose }, glyph('close'))),
    children));
}

export function TargetList({ targets, active, onSelect }) {
  return h('ul', { className: 'remote-targets' }, targets.map(target => {
    const label = targetLabel(target);
    const selected = active && targetKey(target) === targetKey(active);
    return h('li', { key: targetKey(target) },
      h('button', { type: 'button', 'data-kind': target.kind, 'aria-current': selected || undefined,
        'aria-label': [label, kindName(target), target.id].join(' · '), onClick: () => onSelect(target) },
        h('span', { className: 'remote-symbol', 'data-icon': target.kind }, glyph(target.kind, 23)),
        h('span', { className: 'remote-target-name' },
          h('strong', null, label),
          h('small', null, kindName(target))),
        selected ? glyph('check') : glyph('right', 18)));
  }));
}

export function Guide({ installed }) {
  const [kind, setKind] = useState('studio');
  const steps = kind === 'studio' ? ['在电脑的 Studio 中打开「设置 → 远程连接」。', '开启手机远控并生成二维码。电脑保持在线即可，手机可用移动网络。']
    : ['在电脑上打开云端 Agent 的私有访问页。', '在「配对云端 Agent」中生成手机配对二维码。'];
  return h('div', { className: 'remote-guide' },
    h('div', { className: 'remote-segment', role: 'group', 'aria-label': '选择配对方式' },
      ['studio', 'cloud'].map(key => h('button', { key, type: 'button', 'aria-pressed': kind === key, onClick: () => setKind(key) },
        glyph(key, 18), kindName({ kind: key })))),
    h('ol', null, ...[...steps, '用手机相机扫码，输入电脑上的 6 位确认码。'].map(text => h('li', { key: text }, text))),
    installed ? h('p', { className: 'remote-subtitle' }, '如果主屏幕应用没有显示连接，请回到扫码时使用的浏览器。') : null);
}

function InstallHelp({ prompt, onInstalled }) {
  const android = /android/i.test(navigator.userAgent);
  const apple = /iPad|iPhone|iPod/i.test(navigator.userAgent);
  return h('div', { className: 'remote-install' },
    !android ? h('p', null, 'iPhone · 打开 Safari 分享菜单，选择「添加到主屏幕」。如果有「作为网页 App 打开」，请开启。') : null,
    !apple ? h('p', null, 'Android · 在 Chrome 菜单中选择「安装应用」或「创建快捷方式」。') : null,
    h('p', null, '请用配对时的浏览器操作。如果主屏幕应用没有沿用授权，可重新扫码。'),
    prompt ? h('button', { className: 'remote-primary', type: 'button', onClick: async () => {
      try { await prompt.prompt(); } catch { /* The manual instructions remain available. */ }
      finally { onInstalled(); }
    } }, '安装应用') : null);
}

function RenameTarget({ targets, onRename, close }) {
  const [key, setKey] = useState('');
  const [failed, setFailed] = useState(false);
  const target = targets.find(item => targetKey(item) === key);
  if (!target) return h(TargetList, { targets, onSelect: item => setKey(targetKey(item)) });
  return h('form', { className: 'remote-rename', onSubmit: event => {
    event.preventDefault();
    const name = event.currentTarget.elements.alias.value.trim();
    if (onRename(target, name)) close();
    else setFailed(true);
  } },
  h('p', null, kindName(target), ' · ', target.id),
  h('label', null, '备注名称', h('input', { name: 'alias', autoComplete: 'off', maxLength: 36,
    defaultValue: target.alias || '', placeholder: targetLabel({ ...target, alias: '' }) })),
  h('p', null, '只在此浏览器显示。留空保存可恢复原名。'),
  failed ? h('p', { role: 'alert' }, '浏览器没有允许本地存储，暂时无法保存。') : null,
  h('button', { type: 'submit', className: 'remote-primary' }, '保存'));
}

export function Connections({ installed, state, last, onSelect, onRefresh, onRename, onRevoke, signingOut, notice }) {
  const [sheet, setSheet] = useState('');
  const [filter, setFilter] = useState('all');
  const [install, setInstall] = useState(null);
  const [appInstalled, setAppInstalled] = useState(installed);
  useEffect(() => {
    if (appInstalled) return;
    const ready = event => { event.preventDefault(); setInstall(event); };
    const done = () => { setInstall(null); setAppInstalled(true); };
    window.addEventListener('beforeinstallprompt', ready);
    window.addEventListener('appinstalled', done);
    return () => {
      window.removeEventListener('beforeinstallprompt', ready);
      window.removeEventListener('appinstalled', done);
    };
  }, [appInstalled]);
  const targets = state.targets;
  const both = targets.some(t => t.kind === 'studio') && targets.some(t => t.kind === 'cloud');
  const activeFilter = both ? filter : 'all';
  const visible = activeFilter === 'all' ? targets : targets.filter(t => t.kind === activeFilter);
  const resume = targets.find(target => targetKey(target) === last?.key);
  const close = () => setSheet('');
  const add = () => setSheet('添加连接');
  const settings = () => setSheet('远控设置');
  const help = () => setSheet('添加到主屏幕');
  const action = (icon, text, click) => h('button', { type: 'button', className: 'remote-option', onClick: click },
    glyph(icon), h('span', null, text), glyph('right', 17));
  const header = h('header', { className: 'remote-header' },
    h('div', { className: 'remote-brand' }, h('img', { src: '/app-icon.png', alt: '', width: 34, height: 34 }), 'AgentKit 远控'),
    targets.length ? h('div', { className: 'remote-header-actions' },
      h('button', { className: 'remote-icon-button', type: 'button', 'aria-label': '添加连接', onClick: add }, glyph('plus', 23)),
      h('button', { className: 'remote-icon-button', type: 'button', 'aria-label': '远控设置', onClick: settings }, glyph('settings', 21))) : null);
  if (state.loading || !targets.length) return h(Fragment, null, header, h('main', { className: 'remote-page remote-first' }, notice,
    state.loading ? h('p', { role: 'status', className: 'remote-loading' }, '正在读取设备授权…')
      : h('section', { className: 'remote-welcome' }, h(Devices),
        h('h1', null, '配对设备'), h('p', { className: 'remote-subtitle' }, '从手机继续电脑或云端的会话。'),
        h(Guide, { installed }), h('p', { className: 'remote-privacy' }, glyph('shield', 16), '只有配对后才能访问会话'))));
  return h(Fragment, null, header,
    h('main', { className: 'remote-page' }, notice,
      h('section', { className: 'remote-resume', 'aria-label': resume ? '最近使用' : '添加新连接' },
        h('div', null,
          h('span', { className: 'remote-kicker' }, glyph(resume ? 'clock' : 'link', 15), resume ? '最近使用' : '跨设备协作'),
          h('h2', null, resume ? targetLabel(resume) : '连接你的工作区'),
          h('button', { type: 'button', className: 'remote-resume-action', onClick: resume ? () => onSelect(resume, true) : add },
            resume ? last.hasSession ? '继续上次会话' : resume.kind === 'studio' ? '打开 Studio' : '查看会话' : '添加连接', glyph('next', 16))),
        h(Devices, { compact: true })),
      h('section', { 'aria-labelledby': 'targets-title' },
        h('div', { className: 'remote-section-title' }, h('h1', { id: 'targets-title' }, '我的连接'),
          h('span', null, targets.length),
          h('button', { type: 'button', className: 'remote-icon-button', 'aria-label': '刷新连接', onClick: onRefresh }, glyph('refresh', 18))),
        both ? h('div', { className: 'remote-filters', role: 'group', 'aria-label': '筛选连接' },
          Object.entries({ all: '全部', studio: '电脑', cloud: '云端' }).map(([key, text]) =>
            h('button', { type: 'button', key, 'aria-pressed': key === activeFilter, onClick: () => setFilter(key) }, text))) : null,
        h(TargetList, { targets: visible, onSelect })),
      !appInstalled ? h('footer', { className: 'remote-device-actions' }, action('share', '添加到主屏幕', help)) : null),
    sheet ? h(Sheet, { title: sheet, onClose: close, busy: signingOut },
      sheet === '添加连接' ? h(Guide, { installed }) : sheet === '添加到主屏幕'
        ? h(InstallHelp, { prompt: install, onInstalled: () => setInstall(null) })
        : sheet === '修改连接名称' ? h(RenameTarget, { targets, onRename, close })
        : sheet === '远控设置' ? h(Fragment, null,
          action('qr', '添加连接', add),
          action('edit', '修改连接名称', () => setSheet('修改连接名称')),
          !appInstalled ? action('share', '添加到主屏幕', help) : null,
          action('exit', '解除配对', () => setSheet('解除这台设备的配对？')))
          : h(Fragment, null, h('p', null, '本浏览器将失去对所有已配对电脑和云端 Agent 的访问权限。再次使用时需要重新扫码。'),
            h('button', { type: 'button', className: 'remote-primary remote-danger', disabled: signingOut,
              onClick: async () => { await onRevoke(); close(); } }, signingOut ? '正在解除…' : '确认解除配对'))) : null);
}
