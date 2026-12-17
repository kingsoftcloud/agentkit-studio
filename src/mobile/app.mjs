import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { createCloudSessionPage } from '../client/pages/cloud-session.mjs';
import { mobileConfirmationPattern, mobilePairingCodePattern } from '../studio-relay/pairing-contract.mjs';
import { createMobileApprovalAttempts, createMobilePendingRuns } from './cloud-receipts.mjs';
import { Connections, Sheet, TargetList, targetKey, targetLabel } from './connections.mjs';
import { Icon } from './visuals.mjs';
import { MobileMessage } from './message.mjs';
import { createMobileRemote } from './remote.mjs';

const { createElement: h, useCallback, useEffect, useRef, useState } = React;
const remote = createMobileRemote();
const pendingRuns = createMobilePendingRuns();
const approvalAttempts = createMobileApprovalAttempts();
const storageKey = 'agentkit-mobile-selection';

function readSelection() {
  try { return JSON.parse(localStorage.getItem(storageKey)) || {}; }
  catch { return {}; }
}

function saveSelection(selection) {
  try {
    if (selection) localStorage.setItem(storageKey, JSON.stringify(selection));
    else localStorage.removeItem(storageKey);
    return true;
  } catch { return false; }
}

// Only local labels and navigation hints survive closing the tab. The gateway
// remains the source of authority, including after a native device logout.
function pairedTargets(targets) {
  const saved = readSelection();
  const keys = new Set(targets.map(targetKey));
  const pairedCloud = id => keys.has('cloud:' + id);
  pendingRuns.retainAgents(pairedCloud);
  approvalAttempts.retainAgents(pairedCloud);
  const names = Object.fromEntries(Object.entries(saved.names || {}).filter(([key]) => keys.has(key)));
  const sessions = Object.fromEntries(Object.entries(saved.sessions || {}).filter(([id]) => pairedCloud(id)));
  if (saved.agentId && !pairedCloud(saved.agentId)) delete saved.agentId;
  if (saved.last && !keys.has(saved.last.key)) delete saved.last;
  if (saved.targetId && !keys.has(saved.kind + ':' + saved.targetId)) {
    delete saved.targetId;
    delete saved.kind;
    delete saved.view;
  }
  saveSelection({ ...saved, names, sessions });
  return targets.map(target => ({ ...target, alias: names[targetKey(target)] }));
}

function remember(target, sessionId) {
  const current = readSelection();
  const sessions = { ...current.sessions };
  const selection = { sessions, last: current.last, names: current.names };
  if (target) {
    selection.last = { key: targetKey(target), hasSession: target.kind === 'cloud' && Boolean(sessionId || sessions[target.id]) };
    selection.targetId = target.id;
    selection.kind = target.kind;
    if (target.kind === 'cloud') {
      selection.view = sessionId ? 'conversation' : 'directory';
      if (sessionId) sessions[target.id] = sessionId;
    }
  }
  saveSelection(selection);
}

const CloudSessions = createCloudSessionPage({ ui: { React, Icon, MobileMessage }, hostRemote: remote, pendingRuns, approvalAttempts, actions: {
  confirm: async ({ title, detail }) => window.confirm(`${title}\n\n${detail}`),
} });

function readEntry() {
  const hash = location.hash;
  const params = new URLSearchParams(hash.slice(1));
  if (hash.startsWith('#pair=')) {
    history.replaceState(null, '', location.pathname);
    return { pairingCode: params.get('pair') || '' };
  }
  if (hash.startsWith('#cloud=')) {
    const agentId = params.get('cloud'), sessionId = params.get('session');
    if (agentId && sessionId && agentId.length <= 128 && sessionId.length <= 128) {
      return { sessionLink: { agentId, sessionId, hash } };
    }
  }
  return {};
}

const initialEntry = readEntry();

async function resolveSessionLink(targets, link, signal) {
  const target = targets.find(item => item.kind === 'cloud' && item.id === link.agentId);
  if (!target) return { target: null, message: '此设备没有该云端会话的访问授权。' };
  try {
    const { sessionId } = await remote.cloudSessionSummary({ agentId: target.id, sessionId: link.sessionId },
      AbortSignal.any([signal, AbortSignal.timeout(10000)]));
    return { target, sessionId, message: '' };
  } catch {
    return { target, message: '暂时无法打开这条会话，请从会话列表继续。' };
  }
}

function PairDevice({ code, onBack, onPaired }) {
  const [confirmation, setConfirmation] = useState('');
  const [state, setState] = useState({ busy: false, expired: !mobilePairingCodePattern.test(code), message: '' });
  const pending = useRef(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function submit(event) {
    event.preventDefault();
    if (pending.current || state.expired || !mobileConfirmationPattern.test(confirmation)) return;
    const request = new AbortController();
    pending.current = request;
    setState({ busy: true, expired: false, message: '' });
    try {
      await remote.claim(code, confirmation, request.signal);
      if (!request.signal.aborted) onPaired();
    } catch (error) {
      if (request.signal.aborted) return;
      const expired = error.status === 400 || error.status === 404;
      const message = expired ? '请在电脑上生成新的二维码，再扫一次。'
        : error.status === 403 ? '确认码不正确，请核对电脑上的数字。'
          : error.status === 409 ? '当前设备已配对到其他账号。解除配对后再试。'
            : '配对暂未完成，请检查网络后重试。';
      setState({ busy: false, expired, message });
    } finally {
      pending.current = null;
    }
  }

  return h('section', { className: 'remote-pair', 'aria-labelledby': 'remote-pair-title' },
    h('div', { className: 'remote-symbol', 'data-icon': 'lock' }, h(Icon, { name: state.expired ? 'qr' : 'shield', size: 30 })),
    h('h1', { id: 'remote-pair-title' }, state.expired ? '需要重新扫码' : '确认配对'),
    h('p', { className: 'remote-subtitle' }, state.expired ? state.message || '请在电脑上重新生成二维码。'
      : '请确认二维码来自自己的电脑，再输入配对卡上的 6 位确认码。'),
    state.expired ? null : h('form', { className: 'remote-pair-form', onSubmit: submit },
      h('label', { htmlFor: 'remote-confirmation' }, '电脑确认码'),
      h('div', { className: 'remote-pin' },
        h('div', { className: 'remote-pin-digits', 'aria-hidden': true },
          Array.from({ length: 6 }, (_, index) => h('span', {
            key: index, 'data-active': index === confirmation.length ? '' : undefined,
          }, confirmation[index] || '·'))),
        h('input', { id: 'remote-confirmation', type: 'text', inputMode: 'numeric', autoComplete: 'off', maxLength: 6,
          className: 'remote-confirmation', value: confirmation, disabled: state.busy, required: true, pattern: '[0-9]{6}',
          'aria-invalid': state.message ? true : undefined, 'aria-describedby': state.message ? 'remote-pair-error' : undefined,
          onChange: event => {
            setConfirmation(event.target.value.replace(/[^0-9]/g, '').slice(0, 6));
            if (state.message) setState(current => ({ ...current, message: '' }));
          } })),
      state.message ? h('p', { role: 'alert', id: 'remote-pair-error', className: 'remote-error' }, state.message) : null,
      h('button', { type: 'submit', className: 'remote-primary', disabled: state.busy || !mobileConfirmationPattern.test(confirmation) },
        state.busy ? '正在配对…' : '配对这台手机')),
    h('button', { className: 'remote-text-button', type: 'button', onClick: onBack, disabled: state.busy }, '返回远控首页'));
}

function StudioFrame({ target, onBack, onSwitch }) {
  const [attempt, setAttempt] = useState(0);
  const [frame, setFrame] = useState({ url: '', unavailable: false });
  const studio = useRef(null);
  useEffect(() => {
    const lifecycle = new AbortController();
    const onUnavailable = event => {
      if (event.data === 'agentkit-studio:unavailable' && event.origin === target.origin
        && studio.current && event.source === studio.current.contentWindow) {
        setFrame({ url: '', unavailable: true });
      }
    };
    window.addEventListener('message', onUnavailable);
    setFrame({ url: '', unavailable: false });
    remote.launchStudio(target.id, lifecycle.signal).then(url => {
      if (!lifecycle.signal.aborted) setFrame({ url, unavailable: false });
    }, () => {
      if (!lifecycle.signal.aborted) setFrame({ url: '', unavailable: true });
    });
    return () => {
      lifecycle.abort();
      window.removeEventListener('message', onUnavailable);
    };
  }, [target.id, target.origin, attempt]);

  const reconnect = () => setAttempt(current => current + 1);
  return h('main', { className: 'remote-workspace remote-studio', 'aria-label': target.name || '本机 Studio' },
    h('header', { className: 'remote-app-bar' },
      h('button', { className: 'remote-icon-button', type: 'button', 'aria-label': '返回目标列表', onClick: onBack },
        h(Icon, { name: 'back', size: 23 })),
      h('div', { className: 'remote-bar-title' },
        h('h1', null, targetLabel(target)), h('span', null, '本机 Studio')),
      onSwitch ? h('button', { className: 'remote-icon-button', type: 'button', 'aria-label': '切换连接', onClick: onSwitch },
        h(Icon, { name: 'switch' })) : null,
      h('button', { className: 'remote-icon-button', type: 'button', 'aria-label': '重新连接', onClick: reconnect },
        h(Icon, { name: 'refresh', size: 19 }))),
    frame.url ? h('iframe', { ref: studio, className: 'remote-studio-frame', src: frame.url, title: target.name || '本机 Studio',
      sandbox: 'allow-scripts allow-same-origin allow-forms allow-downloads', referrerPolicy: 'no-referrer' }) :
      h('section', { className: 'remote-empty remote-studio-status' },
        h('div', { className: 'remote-symbol', 'data-icon': 'studio' }, h(Icon, { name: frame.unavailable ? 'offline' : 'studio', size: 28 })),
        h('h2', { role: 'status' }, frame.unavailable ? '暂时连不上 Studio' : '正在连接 Studio…'),
        frame.unavailable ? h(React.Fragment, null,
          h('p', null, '请确认电脑已联网，Studio 已打开并开启远控。'),
          h('button', { className: 'remote-primary', type: 'button', onClick: reconnect }, '再试一次'),
          onSwitch ? h('button', { className: 'remote-text-button', type: 'button', onClick: onSwitch }, '选择其他连接') : null) : null));
}

function MobileRemoteApp() {
  const [state, setState] = useState({ loading: true, targets: [], message: '' });
  const [selected, setSelected] = useState(null);
  const [restoreConversation, setRestoreConversation] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [pairing, setPairing] = useState(initialEntry.pairingCode || '');
  const targetRequest = useRef(null);
  const requestedSession = useRef(initialEntry.sessionLink);
  const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

  const loadTargets = useCallback(async (restore = false, activeTarget = '') => {
    targetRequest.current?.abort();
    const request = new AbortController();
    targetRequest.current = request;
    try {
      const available = await remote.targets(request.signal);
      if (request.signal.aborted) return;
      const targets = pairedTargets(available);
      const link = requestedSession.current;
      if (link) {
        const { target, sessionId, message } = await resolveSessionLink(targets, link, request.signal);
        if (request.signal.aborted) return;
        requestedSession.current = null;
        if (location.hash === link.hash) history.replaceState(null, '', location.pathname);
        remember(target, sessionId);
        setRestoreConversation(Boolean(sessionId));
        setSelected(sessionId ? { ...target, linkedSessionId: sessionId } : target);
        setState({ loading: false, targets, message });
        return;
      }
      if (restore) {
        const saved = readSelection();
        setRestoreConversation(saved.view !== 'directory');
        setSelected(targets.find(target => target.id === (saved.targetId || saved.agentId)
          && target.kind === (saved.kind || 'cloud')) || null);
      } else {
        setSelected(current => current && targets.find(target => target.id === current.id && target.kind === current.kind) || null);
        if (targets.length < 2) setSwitching(false);
      }
      const ended = activeTarget && !targets.some(target => targetKey(target) === activeTarget);
      if (ended) setSwitching(false);
      const message = activeTarget.startsWith('cloud:')
        ? '此云端 Agent 的授权已失效。要重新连接，请再次扫码。'
        : '电脑已结束这次远控。要重新连接，请再次扫码。';
      setState({ loading: false, targets, message: ended ? message : '' });
    } catch (error) {
      if (request.signal.aborted) return;
      if (error.status === 401) {
        setSwitching(false);
        saveSelection(null);
        pendingRuns.clear();
        approvalAttempts.clear();
        setSelected(null);
        setState({ loading: false, targets: [], message: requestedSession.current ? '请用已配对的浏览器打开这条会话。'
          : activeTarget ? '远控授权已失效，请再次扫码。' : '' });
      } else {
        setState(current => ({ ...current, loading: false, message: '连接暂不可用，请检查网络后重试。' }));
      }
    } finally {
      if (targetRequest.current === request) targetRequest.current = null;
    }
  }, []);

  // A missing cloud session and a revoked grant can both return 404.
  // Reconcile the open view against the gateway's grants, including Studio frames.
  const activeTarget = !pairing && selected ? targetKey(selected) : '';
  useEffect(() => {
    if (!activeTarget) return;
    const timer = setInterval(() => {
      if (!document.hidden && navigator.onLine !== false && !targetRequest.current) void loadTargets(false, activeTarget);
    }, 15000);
    return () => clearInterval(timer);
  }, [activeTarget, loadTargets]);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return undefined;
    const root = document.documentElement;
    const resize = () => {
      if (viewport.scale === 1 && viewport.height > 0) root.style.setProperty('--remote-viewport', Math.round(viewport.height) + 'px');
      else root.style.removeProperty('--remote-viewport');
    };
    resize();
    viewport.addEventListener('resize', resize);
    return () => {
      viewport.removeEventListener('resize', resize);
      root.style.removeProperty('--remote-viewport');
    };
  }, []);

  useEffect(() => {
    const openFromLocation = () => {
      const { pairingCode, sessionLink } = readEntry();
      if (pairingCode) {
        requestedSession.current = null;
        targetRequest.current?.abort();
        setPairing(pairingCode);
      } else if (sessionLink) {
        requestedSession.current = sessionLink;
        setPairing('');
        setSelected(null);
        setState(current => ({ ...current, loading: true, message: '' }));
        void loadTargets();
      }
    };
    const resume = () => { if (!document.hidden) void loadTargets(); };
    void loadTargets(true);
    window.addEventListener('hashchange', openFromLocation);
    window.addEventListener('online', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      targetRequest.current?.abort();
      window.removeEventListener('hashchange', openFromLocation);
      window.removeEventListener('online', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [loadTargets]);

  async function revoke() {
    setSigningOut(true);
    try {
      await remote.signOut();
      targetRequest.current?.abort();
      pendingRuns.clear();
      approvalAttempts.clear();
      saveSelection(null);
      setSelected(null);
      setState({ loading: false, targets: [], message: '已解除这台设备的配对。' });
    } catch {
      setState(current => ({ ...current, message: '暂时无法解除配对，请检查网络后重试。' }));
    } finally { setSigningOut(false); }
  }

  function choose(target, resume = false) {
    setSwitching(false);
    if (selected && targetKey(selected) === targetKey(target)) return;
    const sessionId = resume && target.kind === 'cloud' ? readSelection().sessions?.[target.id] : '';
    remember(target, sessionId);
    setRestoreConversation(Boolean(sessionId));
    setSelected(target);
  }

  function showConnections() {
    setSwitching(false);
    remember(null);
    setSelected(null);
    void loadTargets();
  }

  function rename(target, name) {
    const saved = readSelection();
    const names = { ...saved.names };
    const key = targetKey(target);
    if (name) names[key] = name;
    else delete names[key];
    if (!saveSelection({ ...saved, names })) return false;
    setState(current => ({ ...current, targets: current.targets.map(item =>
      targetKey(item) === key ? { ...item, alias: name } : item) }));
    return true;
  }

  const switchTarget = state.targets.length > 1 ? () => { setSwitching(true); void loadTargets(); } : undefined;
  const picker = switching && selected ? h(Sheet, { title: '切换连接', onClose: () => setSwitching(false) },
    h(TargetList, { targets: state.targets, active: selected, onSelect: choose })) : null;

  if (!pairing && selected?.kind === 'studio') {
    return h(React.Fragment, null, h(StudioFrame, { key: selected.id, target: selected,
      onBack: showConnections, onSwitch: switchTarget }), picker);
  }

  const notice = state.message ? h('div', { className: 'remote-notice' },
    h('p', { role: 'status' }, state.message),
    h('button', { type: 'button', className: 'remote-text-button', onClick: () => void loadTargets() }, '刷新')) : null;

  if (!pairing && selected?.kind === 'cloud') {
    return h('main', { className: 'remote-workspace remote-cloud' },
      notice,
      h(CloudSessions, {
        key: selected.id,
        agent: { id: selected.id, name: targetLabel(selected), carrier: 'native-mobile',
          sessionId: selected.linkedSessionId || readSelection().sessions?.[selected.id] },
        resumeConversation: restoreConversation,
        onBack: showConnections, onSwitch: switchTarget,
        onShowSessionList: () => remember(selected),
        onSelectSession: sessionId => remember(selected, sessionId),
      }), picker);
  }

  if (!pairing) return h(Connections, { installed, state, last: readSelection().last, onSelect: choose,
    onRefresh: () => void loadTargets(), onRename: rename, onRevoke: revoke, signingOut, notice });

  return h(React.Fragment, null,
    h('header', { className: 'remote-header' },
      h('div', { className: 'remote-brand' },
        h('img', { src: '/app-icon.png', alt: '', width: 36, height: 36 }),
        h('span', null, 'AgentKit 远控'))),
    h('main', { className: 'remote-page' }, h(PairDevice, { key: pairing, code: pairing,
      onBack: () => setPairing(''), onPaired: () => {
        setPairing('');
        setSelected(null);
        remember(null);
        setSwitching(false);
        setState(current => ({ ...current, loading: true, message: '' }));
        void loadTargets();
      } })));
}

createRoot(document.getElementById('root')).render(h(MobileRemoteApp));
