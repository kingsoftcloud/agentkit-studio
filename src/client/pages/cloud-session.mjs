import { createFormKit } from '../components/form-kit.mjs';
import { cloudSessionCanCancel, cloudSessionCanDecideApproval, cloudSessionCanDismiss, cloudSessionCanRetryApproval, cloudSessionHasRetryableApproval,
  cloudSessionCanSend, createCloudSessionState } from '../state/cloud-session.mjs';

const sessionLabels = { running: '运行中', waiting: '等待中', idle: '空闲', unknown: '状态待确认' };
const runLabels = { completed: '已完成', cancelled: '已停止', failed: '失败' };
const MAX_MESSAGE_LENGTH = 32_000;
const sessionDate = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const declaredSessionTitle = session => session.title?.trim() || session.titlePreview;
function sessionTitle(session, previews) {
  return declaredSessionTitle(session) || previews.get(session.sessionId)
    || (session.sessionId ? '会话 ' + session.sessionId.slice(-6).toUpperCase() : '新会话');
}
const sandboxLabels = { 'read-only': '只读', 'workspace-write': '工作区内修改', 'danger-full-access': '完全访问' };
const sandboxStateLabels = { loading: '正在读取…', managed: '由 Agent 管理', unsupported: '等级未提供', error: '暂时无法读取' };
const pendingLabels = {
  sending: '正在发送…',
  accepted: '已提交，正在等待云端状态。',
  unknown: '发送结果待确认。刷新会话可以继续核对这条消息。',
};
const approvalLabels = {
  sending: '正在提交决定…',
  submitted: '决定已提交，正在同步云端状态。',
  unknown: '决定结果待确认。可以核对会话，或重试原决定。',
  stale: '审批已更新，请刷新会话核对。',
  rejected: '云端拒绝了这次审批操作，请刷新会话核对。',
};

export function createCloudSessionPage({ ui, hostRemote, actions, pendingRuns = new Map(), approvalAttempts = new Map(), window = globalThis.window }) {
  const { createElement: h, Fragment, useEffect, useLayoutEffect = useEffect, useRef, useState } = ui.React;
  const { Button, Field, Note, Select, TextArea } = createFormKit({ React: { createElement: h } });

  const icon = (name, size = 20) => ui.Icon ? h(ui.Icon, { name, size }) : null;

  function CloudToolApproval({ state, controller, mobile, offline }) {
    const approval = state.pendingApproval;
    const phase = state.approvalAttempt?.phase;
    const canDecide = !offline && cloudSessionCanDecideApproval(state);
    const retryAvailable = cloudSessionHasRetryableApproval(state);
    return h('section', { className: 'studio-cloud-tool-approval', 'aria-label': '工具审批' },
      h('div', { className: 'studio-cloud-session-meta', role: 'status' },
        h('h3', null, mobile ? icon('shield') : null, '工具需要审批'), h('code', null, approval.name)),
      approval.command
        ? h('div', { className: 'studio-cloud-tool-details' },
          h('p', null, '工作区内修改', approval.workdir ? h('span', null, '，目录 ', h('code', null, approval.workdir)) : null),
          h('pre', { 'aria-label': '待审批的命令' }, h('code', null, approval.command)))
        : Note({}, '当前客户端无法核对这项操作的详情。'),
      phase ? Note({ role: 'status' }, phase === 'unknown' && !retryAvailable ? '决定结果待确认，请刷新会话核对。' : approvalLabels[phase]) : null,
      !phase || phase === 'sending' ? h('div', { className: 'studio-cloud-session-actions' },
        approval.command ? Button({ variant: 'primary', disabled: !canDecide,
          onClick: () => void controller.decideApproval(approval, 'allow-once') }, '允许一次') : null,
        Button({ variant: 'outline', disabled: !canDecide, onClick: () => void controller.decideApproval(approval, 'reject') }, '拒绝'))
        : retryAvailable ? Button({ variant: 'outline', disabled: offline || !cloudSessionCanRetryApproval(state),
          onClick: () => void controller.retryApproval(approval) }, '重试原决定') : null);
  }

  function CloudSessionConversation({ agentId, agentName, sessionId, carrier, sandbox, onAuthoredInput }) {
    const [controller, setController] = useState(null);
    const [state, setState] = useState(null);
    const [draft, setDraft] = useState('');
    const [requestToolApproval, setRequestToolApproval] = useState(false);
    const [nativeConnected, setNativeConnected] = useState(false);
    const [permissionMode, setPermissionMode] = useState('');
    const mobile = carrier === 'native-mobile';
    const native = carrier === 'native-dev' || mobile;
    const [offline, setOffline] = useState(mobile && window?.navigator?.onLine === false);
    useEffect(() => {
      if (!mobile) return;
      const update = () => setOffline(window.navigator?.onLine === false);
      window.addEventListener('online', update);
      window.addEventListener('offline', update);
      return () => {
        window.removeEventListener('online', update);
        window.removeEventListener('offline', update);
      };
    }, [mobile]);
    const executionPolicy = sandbox?.policy;
    const history = useRef(null), followTail = useRef(true), readingPosition = useRef(null);
    useEffect(() => {
      const next = createCloudSessionState({ hostRemote, agentId, sessionId, carrier, pendingRuns, approvalAttempts });
      setController(next);
      setState(next.getSnapshot());
      const unsubscribe = next.subscribe(setState);
      const document = history.current?.ownerDocument || window.document;
      let timer, generation = 0;
      let nativeRead, nativeTimer, cursor;
      async function watch() {
        clearTimeout(timer);
        const current = ++generation;
        if (document?.hidden || (mobile && window.navigator?.onLine === false)) return;
        await next.refresh();
        if (generation !== current || document?.hidden) return;
        const { status, pending, hasMore } = next.getSnapshot();
        timer = setTimeout(wake, hasMore ? 700 : pending || status === 'running' || status === 'waiting' ? 2000 : 6000);
      }
      const wake = () => void watch();
      const stopNative = () => {
        nativeRead?.abort();
        clearTimeout(nativeTimer);
      };
      const reattach = () => {
        wake();
        if (!native) return;
        stopNative();
        setNativeConnected(false);
        if (document?.hidden || window.navigator?.onLine === false) return;
        const read = new AbortController();
        nativeRead = read;
        const poll = async () => {
          let delay = 500;
          try {
            const state = await hostRemote.observeCloudNativeDsh({ agentId, sessionId, carrier,
              ...(cursor === undefined ? {} : { after: cursor }) }, read.signal);
            if (read.signal.aborted) return;
            if (state?.available !== true || !Number.isSafeInteger(state.cursor) || state.cursor < -1) throw new TypeError('Invalid native observation');
            setNativeConnected(true);
            if (cursor !== state.cursor) {
              cursor = state.cursor;
              wake();
            }
          } catch (error) {
            if (read.signal.aborted) return;
            // A Runtime without native observation still serves history. Probe less often
            // until a rollout enables it, or visibility/online triggers a fresh attach.
            delay = error?.status === 404 && error.code === 'RUNTIME_ACTION_UNSUPPORTED' ? 60_000 : 2000;
            setNativeConnected(false);
          }
          nativeTimer = setTimeout(() => void poll(), delay);
        };
        void poll();
      };
      const offline = () => {
        if (mobile) {
          generation++;
          clearTimeout(timer);
          next.interruptRefresh();
        }
        stopNative();
        setNativeConnected(false);
      };
      document?.addEventListener('visibilitychange', reattach);
      window.addEventListener('online', reattach);
      if (native) window.addEventListener('offline', offline);
      reattach();
      return () => {
        generation++;
        clearTimeout(timer);
        document?.removeEventListener('visibilitychange', reattach);
        window.removeEventListener('online', reattach);
        if (native) window.removeEventListener('offline', offline);
        stopNative();
        unsubscribe();
        next.dispose();
      };
    }, [agentId, sessionId, carrier]);
    useLayoutEffect(() => {
      const list = history.current;
      if (!list || state?.loadingEarlier) return;
      const anchor = readingPosition.current;
      readingPosition.current = null;
      if (anchor && list.contains(anchor.node)) {
        list.scrollTop += anchor.node.getBoundingClientRect().top - anchor.top;
      } else if (followTail.current) list.scrollTop = list.scrollHeight;
    }, [state?.events, state?.loadingEarlier]);
    function loadEarlier() {
      const node = history.current?.querySelector('.studio-cloud-session-message');
      if (node) {
        readingPosition.current = { node, top: node.getBoundingClientRect().top };
        followTail.current = false;
      }
      void controller.loadEarlier();
    }
    const hasAuthoredInput = Boolean(onAuthoredInput && state?.events.some(event => event.role === 'user'));
    useEffect(() => {
      if (hasAuthoredInput) onAuthoredInput(sessionId);
    }, [onAuthoredInput, sessionId, hasAuthoredInput]);

    if (!state) return Note({ role: 'status' }, '正在读取会话…');
    const requestedMode = executionPolicy?.modes.includes(permissionMode) ? permissionMode : '';
    const selectionUnavailable = Boolean(permissionMode && !requestedMode);
    const canSend = !offline && cloudSessionCanSend(state) && !selectionUnavailable, canCancel = !offline && cloudSessionCanCancel(state);
    const fullAccess = (requestedMode || executionPolicy?.defaultMode) === 'danger-full-access';
    const submit = event => {
      event.preventDefault();
      if (!canSend || !draft.trim()) return;
      const text = draft;
      setDraft('');
      void controller.send(text, { requestToolApproval: requestToolApproval && !fullAccess, permissionMode: requestedMode }).then(outcome => {
        if (outcome === 'blocked' || outcome === 'rejected') setDraft(current => current || text);
      });
    };
    const dismiss = async () => {
      const id = state.pending?.invocationId;
      const confirmed = await actions.confirm({
        title: '结束发送核对',
        detail: '云端仍可能已收到这条消息。结束核对后，可输入新消息。建议先确认历史记录。',
        confirmLabel: '结束核对',
      });
      if (confirmed) await controller.dismissPending(id);
    };
    const approval = state.pendingApproval ? h(CloudToolApproval, { state, controller, mobile, offline }) : null;
    const input = Field({ label: '消息' }, TextArea({ value: draft, rows: mobile ? 1 : 3, maxLength: MAX_MESSAGE_LENGTH,
      placeholder: mobile ? '发消息…' : undefined, 'aria-label': mobile ? '消息' : undefined, onChange: event => setDraft(event.target.value) }));
    const send = Button({ variant: 'primary', type: 'submit', disabled: !canSend || !draft.trim(),
      className: mobile ? 'remote-send-message' : undefined, 'aria-label': mobile ? '发送' : undefined },
    mobile ? icon('up', 22) : '发送');
    const toolPermission = h('label', { className: 'studio-cloud-session-option' },
      h('input', { type: 'checkbox', checked: requestToolApproval && !fullAccess, disabled: fullAccess,
        onChange: event => setRequestToolApproval(event.target.checked) }),
      '工具执行前询问');
    const sandboxControl = mobile ? executionPolicy
      ? Field({ label: '沙箱等级', className: 'remote-sandbox', 'data-mode': requestedMode || executionPolicy.defaultMode },
        Select({ value: permissionMode, 'aria-label': '沙箱等级', onChange: event => setPermissionMode(event.target.value) },
          h('option', { value: '' }, '默认 · ' + sandboxLabels[executionPolicy.defaultMode]),
          selectionUnavailable ? h('option', { value: permissionMode, disabled: true }, '所选等级已不可用') : null,
          executionPolicy.modes.map(mode => h('option', { key: mode, value: mode }, sandboxLabels[mode]))))
      : h('div', { className: 'remote-sandbox remote-sandbox-state', role: 'status' }, h('span', { className: 'af-field-label' }, '沙箱等级'),
        h('strong', null, sandboxStateLabels[sandbox.phase])) : null;
    return h('section', { className: 'studio-cloud-conversation', 'aria-label': '云端会话记录' },
      h('div', { className: mobile ? 'studio-cloud-session-actions remote-run-bar' : 'studio-cloud-session-actions' },
        h('div', { className: 'studio-cloud-session-meta', role: 'status' },
          h('strong', { 'data-status': state.status }, offline ? '网络已断开' : sessionLabels[state.status] || '正在读取会话…'),
          offline ? h('span', { className: 'remote-offline' }, icon('offline', 16), '联网后自动恢复') : null,
          nativeConnected ? h('span', { className: mobile ? 'remote-connected' : undefined }, 'DSH 原生连接') : null,
          !mobile && state.lastRun && state.status === 'idle' ? h('span', null, '最近运行' + runLabels[state.lastRun.status]) : null,
          !mobile && state.invocationId ? h('code', null, state.invocationId) : null),
        Button({ variant: 'outline', size: 'sm', disabled: state.loading || offline, onClick: () => void controller.refresh(),
          'aria-label': mobile ? '刷新会话' : undefined }, mobile ? icon('refresh', 18) : '刷新会话'),
        canCancel || state.canceling || state.cancelRequested
          ? Button({ variant: 'outline', size: 'sm', disabled: !canCancel, onClick: () => void controller.cancel() },
            state.canceling ? '正在停止…' : state.cancelRequested ? '已请求停止' : '停止运行') : null),
      state.readError ? Note({ role: 'alert' }, state.readError) : null,
      state.actionNotice ? Note({ role: 'alert' }, state.actionNotice) : null,
      !mobile ? approval : null,
      h('div', { className: 'studio-cloud-session-history', ref: history, role: 'log', 'aria-label': '会话消息', onScroll: () => {
        const list = history.current;
        const anchor = readingPosition.current;
        if (anchor) anchor.top = anchor.node.getBoundingClientRect().top;
        if (list) followTail.current = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
      } },
        state.earlierCursor ? h('div', { className: 'studio-cloud-earlier' },
          Button({ variant: 'ghost', size: 'sm', disabled: offline || state.loadingEarlier, onClick: loadEarlier },
            state.loadingEarlier ? '正在加载…' : '加载更早消息'),
          state.earlierError ? Note({ role: 'status' }, state.earlierError) : null) : null,
        state.events.length ? state.events.map(event => mobile && ui.MobileMessage
          ? h(ui.MobileMessage, { key: event.id, event, name: agentName })
          : h('article', { key: event.id, className: 'studio-cloud-session-message', 'data-role': event.role },
          h('strong', null, event.role === 'user' ? '你' : agentName || 'Agent'), h('p', null, event.text)))
          : state.status && !state.hasMore && !state.readError ? mobile
            ? h('div', { className: 'remote-no-messages' }, icon('chat', 32), h('h2', null, '新会话'), h('p', null, '发送一条消息，开始对话。'))
            : Note({}, '此会话暂无消息。') : null),
      mobile ? approval : null,
      state.pending ? h('div', { className: 'studio-cloud-session-actions' },
        Note({ role: 'status' }, pendingLabels[state.pending.phase]),
        cloudSessionCanDismiss(state)
          ? Button({ variant: 'ghost', size: 'sm', onClick: () => void dismiss() }, '结束核对') : null) : null,
      mobile && !approval ? h('div', { className: 'remote-policy-bar' },
        h('div', { className: 'remote-policy-selector' },
          icon('shield', 18),
          sandboxControl),
        toolPermission,
        selectionUnavailable ? h('div', { className: 'remote-policy-warning' },
          Note({ role: 'status' }, '所选沙箱等级暂不可用。'),
          Button({ variant: 'ghost', onClick: () => setPermissionMode('') }, '使用 Agent 默认')) : null) : null,
      mobile && approval ? null : h('form', { className: 'studio-cloud-session-send', onSubmit: submit },
        mobile ? h('div', { className: 'remote-composer-row' }, input, send)
          : h(Fragment, null, input,
            h('div', { className: 'studio-cloud-session-send-actions' }, toolPermission, send))));
  }

  function CloudSessionPage({ agent, onBack, onSwitch, onSelectSession, onShowSessionList, resumeConversation = false }) {
    const mobile = agent.carrier === 'native-mobile';
    const [sessions, setSessions] = useState([]);
    const [selected, setSelected] = useState(mobile ? (agent.sessionId || '') : '');
    const [showSessionList, setShowSessionList] = useState(!resumeConversation || !agent.sessionId);
    const [sessionSearch, setSessionSearch] = useState('');
    const [searchingTitles, setSearchingTitles] = useState(false);
    const [page, setPage] = useState(1);
    const [reload, setReload] = useState(0);
    const [creating, setCreating] = useState(false);
    const [creationError, setCreationError] = useState('');
    const [listState, setListState] = useState({ loading: true, error: '', hasMore: false });
    const [previews, setPreviews] = useState(() => new Map());
    const [authoredSession, setAuthoredSession] = useState('');
    const [restoredSession, setRestoredSession] = useState(null);
    const [sandbox, setSandbox] = useState({ phase: hostRemote.cloudExecutionPolicy ? 'loading' : 'managed', policy: null });
    const directory = useRef(null), previewCache = useRef(previews);
    const browse = mobile && (showSessionList || !selected);
    const query = sessionSearch.trim().toLowerCase();
    const searching = browse && Boolean(query);
    const listedSession = sessions.find(session => session.sessionId === selected);
    const recent = listedSession || (restoredSession?.sessionId === selected ? restoredSession : null);
    const needsSummary = mobile && selected && !listState.loading && !listedSession && hostRemote.cloudSessionSummary;

    function rememberPreview(sessionId, text) {
      if (!text || previewCache.current.has(sessionId)) return;
      previewCache.current = new Map(previewCache.current).set(sessionId, text);
      setPreviews(previewCache.current);
    }

    useEffect(() => {
      if (!mobile || !hostRemote.cloudExecutionPolicy) return undefined;
      let read;
      async function readPolicy() {
        read?.abort();
        read = new AbortController();
        const { signal } = read;
        try {
          const policy = await hostRemote.cloudExecutionPolicy({ agentId: agent.id }, signal);
          if (!signal.aborted) setSandbox({ phase: policy ? 'ready' : 'managed', policy });
        } catch (error) {
          if (!signal.aborted) setSandbox({ phase: error?.status === 404 ? 'unsupported' : 'error', policy: null });
        }
      }
      void readPolicy();
      window.addEventListener('online', readPolicy);
      return () => {
        read?.abort();
        window.removeEventListener('online', readPolicy);
      };
    }, [agent.id, mobile, reload]);
    useEffect(() => {
      const load = new AbortController();
      let loaded = false;
      const retryOnReconnect = () => {
        if (loaded || load.signal.aborted) return;
        load.abort();
        setReload(current => current + 1);
      };
      window.addEventListener('online', retryOnReconnect);
      setListState(current => ({ ...current, loading: true, error: '' }));
      (async () => {
        try {
          const result = await hostRemote.managedCloudSessions({ agentId: agent.id, page, ...(agent.carrier ? { carrier: agent.carrier } : {}) }, load.signal);
          if (load.signal.aborted) return;
          if (!Array.isArray(result?.sessions)) throw new TypeError('Invalid cloud session list');
          loaded = true;
          setSessions(current => {
            const byId = new Map((page === 1 ? [] : current).map(session => [session.sessionId, session]));
            for (const session of result.sessions) {
              if (typeof session?.sessionId === 'string' && session.sessionId) byId.set(session.sessionId, session);
            }
            return [...byId.values()];
          });
          if (agent.sessionId && result.sessions.some(session => session?.sessionId === agent.sessionId)) {
            setSelected(current => current || agent.sessionId);
          }
          setListState({ loading: false, error: '', hasMore: result.hasMore === true });
        } catch {
          if (!load.signal.aborted) setListState({ loading: false, error: '云端会话列表读取失败。', hasMore: false });
        }
      })();
      return () => {
        window.removeEventListener('online', retryOnReconnect);
        load.abort();
      };
    }, [agent.id, agent.carrier, agent.sessionId, page, reload]);

    useEffect(() => {
      if (!needsSummary) return;
      const load = new AbortController();
      void hostRemote.cloudSessionSummary({ agentId: agent.id, sessionId: selected }, load.signal).then(summary => {
        if (!load.signal.aborted) setRestoredSession(summary);
      }, () => {
        if (!load.signal.aborted) setRestoredSession(null);
      });
      return () => load.abort();
    }, [agent.id, selected, needsSummary, reload]);

    useEffect(() => {
      if (!mobile || !hostRemote.cloudSessionTitlePreview || listState.loading) return;
      const rows = browse ? (recent && !listedSession ? [recent, ...sessions] : sessions) : [recent || { sessionId: selected }];
      const candidates = new Map();
      for (const row of rows) {
        if (!declaredSessionTitle(row) && !previewCache.current.has(row.sessionId)) candidates.set(row.sessionId, row);
      }
      setSearchingTitles(searching && candidates.size > 0);
      if (!candidates.size) return;
      const load = new AbortController();
      const queue = new Set();
      let active = 0;
      async function read(row) {
        try {
          const text = await hostRemote.cloudSessionTitlePreview({ agentId: agent.id, sessionId: row.sessionId }, load.signal);
          if (!load.signal.aborted) rememberPreview(row.sessionId, text);
        } catch {
          // Keep the session selectable by ID when its preview is temporarily unavailable.
        } finally {
          active--;
          fill();
        }
      }
      function fill() {
        while (!load.signal.aborted && active < 3 && queue.size) {
          const id = queue.values().next().value;
          queue.delete(id);
          const row = candidates.get(id);
          candidates.delete(id);
          active++;
          void read(row);
        }
        if (searching && !load.signal.aborted && active === 0) setSearchingTitles(false);
      }
      const root = directory.current;
      let observer;
      if (searching) {
        for (const id of candidates.keys()) queue.add(id);
        fill();
      } else if (browse && root && window.IntersectionObserver) {
        observer = new window.IntersectionObserver(entries => {
          for (const entry of entries) {
            const id = entry.target.dataset.sessionId;
            if (entry.isIntersecting && candidates.has(id)) queue.add(id);
            else queue.delete(id);
          }
          fill();
        }, { root, rootMargin: '80px 0px' });
        for (const row of root.querySelectorAll('[data-session-id]')) {
          if (candidates.has(row.dataset.sessionId)) observer.observe(row);
        }
      } else {
        for (const id of [...candidates.keys()].slice(0, 8)) queue.add(id);
        fill();
      }
      return () => {
        observer?.disconnect();
        load.abort();
      };
    }, [agent.id, mobile, browse, searching, listState.loading, selected, sessions, recent, listedSession, authoredSession]);

    function select(sessionId) {
      setSelected(sessionId);
      if (mobile) setShowSessionList(false);
      onSelectSession?.(sessionId);
    }

    async function createSession() {
      setCreating(true);
      setCreationError('');
      try {
        const session = await hostRemote.createCloudSession({ agentId: agent.id });
        setSessions(current => [session, ...current.filter(item => item.sessionId !== session.sessionId)]);
        select(session.sessionId);
      } catch {
        setCreationError('新会话尚未确认，请刷新列表核对。');
      } finally {
        setCreating(false);
      }
    }

    if (mobile) {
      const current = recent || { sessionId: selected };
      const directoryRows = recent ? [recent, ...sessions.filter(session => session.sessionId !== recent.sessionId)] : sessions;
      const visibleRows = searching ? directoryRows.filter(session => sessionTitle(session, previews).toLowerCase().includes(query)
        || session.sessionId.toLowerCase().includes(query)) : directoryRows;
      const agentLabel = agent.name || agent.id;
      const refreshList = () => {
        setListState(current => ({ ...current, loading: true, error: '' }));
        setPage(1);
        setReload(value => value + 1);
      };
      return h('section', { className: 'studio-cloud-session', 'data-studio-cloud-agent': agent.id },
        h('header', { className: 'remote-app-bar remote-cloud-bar', 'data-view': browse ? 'directory' : 'conversation' },
          h('button', { type: 'button', className: 'remote-icon-button remote-cloud-back',
            'aria-label': browse ? '我的连接' : '会话列表', onClick: browse ? onBack : () => {
              setShowSessionList(true);
              onShowSessionList?.();
              refreshList();
            } }, icon('back', 23)),
          h('div', { className: 'remote-bar-title' },
            h('h1', null, browse ? '会话列表' : sessionTitle(current, previews)),
            browse ? null : h('span', null, agentLabel)),
          onSwitch ? h('button', { type: 'button', className: 'remote-icon-button', 'aria-label': '切换连接',
            onClick: onSwitch }, icon('switch')) : null,
          browse ? Button({ variant: 'ghost', className: 'remote-list-refresh studio-refresh-control', 'aria-label': '刷新列表',
            disabled: listState.loading, onClick: refreshList }, icon('refresh', 19)) : null),
        browse ? h('div', { className: 'remote-session-directory', ref: directory },
          h('div', { className: 'remote-directory-overview' },
            h('div', { className: 'remote-directory-agent' },
              h('span', { className: 'remote-symbol', 'data-icon': 'cloud' }, icon('cloud', 24)),
              h('div', null, h('strong', null, agentLabel), h('span', null, '云端 Agent'))),
            h('div', { className: 'remote-directory-sandbox', role: 'status', 'data-mode': sandbox.policy?.defaultMode },
              icon('shield', 17),
              h('div', null, h('span', null, '沙箱等级'),
                h('strong', null, sandbox.policy ? sandboxLabels[sandbox.policy.defaultMode] : sandboxStateLabels[sandbox.phase])),
              sandbox.policy ? h('span', { className: 'remote-sandbox-detail' }, 'Agent 默认') : null)),
          h('section', { 'aria-labelledby': 'remote-history-heading' },
            h('div', { className: 'remote-directory-heading' },
              h('div', null, h('h2', { id: 'remote-history-heading', className: 'remote-directory-list-title' }, '历史会话'),
                directoryRows.length ? h('span', { className: 'remote-directory-count' },
                  searching ? (searchingTitles ? '正在查找标题…' : visibleRows.length + ' 条匹配')
                    : directoryRows.length + (listState.hasMore ? '+ 条' : ' 条')) : null),
              Button({ variant: 'primary', className: 'remote-new-session', disabled: creating,
                onClick: () => void createSession() }, icon('plus', 18), creating ? '正在创建…' : '新建会话')),
            creationError ? Note({ role: 'alert' }, creationError) : null,
            listState.error ? h('div', { className: 'remote-session-list-error' }, Note({ role: 'alert' }, listState.error),
              Button({ variant: 'outline', onClick: refreshList }, '重试列表')) : null,
            directoryRows.length ? h('div', { className: 'remote-session-search' },
              icon('search', 18),
              h('input', { type: 'search', value: sessionSearch, 'aria-label': '搜索已载入会话', placeholder: '搜索标题或会话编号',
                onChange: event => setSessionSearch(event.target.value) })) : null,
            listState.loading && !directoryRows.length ? Note({ role: 'status' }, '正在读取会话…') : null,
            visibleRows.length ? h('ul', { className: 'remote-session-list' }, visibleRows.map(session => {
              const updated = Date.parse(session.updatedAt);
              const resume = session === recent;
              return h('li', { key: session.sessionId, 'data-session-id': session.sessionId },
                h('button', { type: 'button', 'aria-current': resume ? 'true' : undefined, onClick: () => select(session.sessionId) },
                  h('span', { className: 'remote-session-icon' }, icon(resume ? 'clock' : 'chat', 19)),
                  h('span', { className: 'remote-session-row-text' }, resume ? h('small', null, '继续上次会话') : null,
                    h('strong', null, sessionTitle(session, previews)),
                    Number.isFinite(updated) ? h('time', { dateTime: session.updatedAt }, sessionDate.format(updated)) : null),
                  icon('right', 17)));
            })) : searching ? h('div', { className: 'remote-empty remote-cloud-empty', role: 'status' },
              h('h3', null, searchingTitles ? '正在查找会话…' : '暂无匹配会话'),
              !searchingTitles && listState.hasMore ? h('p', null, '可以载入更多历史会话。') : null)
              : !listState.loading && !listState.error ? h('div', { className: 'remote-empty remote-cloud-empty' },
              h('div', { className: 'remote-session-icon' }, icon('chat', 26)),
              h('h3', null, '暂无会话'), h('p', null, '点「新建会话」开始对话。')) : null,
            listState.hasMore ? Button({ variant: 'outline', className: 'remote-more-sessions', disabled: listState.loading,
              onClick: () => setPage(current => current + 1) }, '更多会话') : null))
          : h(CloudSessionConversation, { key: selected, agentId: agent.id, agentName: agent.name, sessionId: selected, carrier: agent.carrier, sandbox,
            onAuthoredInput: declaredSessionTitle(current) || previews.has(selected) ? undefined : setAuthoredSession }));
    }

    return h('section', { className: 'studio-cloud-session', 'data-studio-cloud-agent': agent.id },
      h('header', { className: 'studio-cloud-session-actions' },
        Button({ variant: 'ghost', size: 'sm', onClick: onBack }, '返回云端 Agent'),
        h('div', { className: 'studio-cloud-session-meta' },
          h('h2', null, '云端会话'), h('span', null, agent.name || agent.id))),
      h('div', { className: 'studio-cloud-session-picker' },
        Field({ label: '选择会话' }, Select({ value: selected, disabled: sessions.length === 0, onChange: event => select(event.target.value) },
          h('option', { value: '' }, listState.loading && !sessions.length ? '正在读取会话…' : '选择已有会话'),
          selected && !sessions.some(session => session.sessionId === selected)
            ? h('option', { value: selected }, '最近打开的会话') : null,
          sessions.map(session => h('option', { key: session.sessionId, value: session.sessionId }, session.title || session.sessionId)))),
        hostRemote.createCloudSession ? Button({ variant: 'primary', size: 'sm', disabled: creating,
          onClick: () => void createSession() }, creating ? '正在创建…' : '新建会话') : null,
        Button({ variant: 'outline', size: 'sm', disabled: listState.loading,
          onClick: () => setReload(current => current + 1) }, listState.error ? '重试列表' : page > 1 ? '刷新此页' : '刷新列表'),
        listState.hasMore ? Button({ variant: 'ghost', size: 'sm', disabled: listState.loading, onClick: () => setPage(current => current + 1) }, '更多会话') : null),
      creationError ? Note({ role: 'alert' }, creationError) : null,
      listState.error ? Note({ role: 'alert' }, listState.error) : null,
      !sessions.length && !listState.loading && !listState.error ? Note({ role: 'status' }, '此 Agent 暂无已有会话。') : null,
      selected ? h(CloudSessionConversation, { key: selected, agentId: agent.id, sessionId: selected, carrier: agent.carrier }) : null);
  }
  return CloudSessionPage;
}
