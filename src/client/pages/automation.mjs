import { reportFailure } from '../components/action-error.mjs';
import { cloudAutomationEmpty, cloudAutomationIssue } from '../state/cloud-automation-status.mjs';
import { cloudScheduleGuidance } from '../../cloud-schedule-guidance.mjs';
import { createStatusText } from '../components/status-text.mjs';
import { scheduleCard, scheduleIcon, scheduleTime, scheduleToolbar } from '../components/cloud-automation.mjs';
import { createScheduleSession } from '../components/schedule-session.mjs';
import { refreshIcon } from '../components/refresh-icon.mjs';
import { localDateTimeValue, scheduleLabel, scheduleNeedsRefresh } from '../state/automation-data.mjs';
import { BRAND as DEFAULT_BRAND } from '../theme.mjs';

const agentId = item => item?.metadata?.id || item?.id || '';
const agentName = item => item?.metadata?.name || item?.name || agentId(item);
const executionStates = {
  skipped: '已跳过',
  claimed: '已领取', accepted: '已接纳', admitting: '等待接纳', running: '执行中',
  succeeded: '执行成功', completed: '执行成功', failed: '执行失败', error: '执行失败', cancelled: '已取消', rejected: '已拒绝',
};
const succeeded = state => ['succeeded', 'completed'].includes(String(state).toLowerCase());
const templates = [
  { id: 'daily', label: '每日简报', time: '工作日 10:00', description: '汇总工作区当日进展', fields: { displayName: '每日工作摘要', prompt: '整理今天工作区中的变更并给出摘要', kind: 'cron', expression: '0 10 * * 1-5' } },
  { id: 'interval', label: '定期巡检', time: '每 30 分钟', description: '按固定周期执行巡检任务', fields: { displayName: '定期服务巡检', prompt: '检查服务状态，发现异常时给出原因和处理建议', kind: 'interval', everySeconds: '1800' } },
  { id: 'weekly', label: '每周总结', time: '周五 17:00', description: '汇总一周进展和待办', fields: { displayName: '每周总结', prompt: '总结本周工作区中的重要进展、风险和待办', kind: 'cron', expression: '0 17 * * 5' } },
];

export function createAutomationPage({
  ui: { showError, React: { useEffect, useState, createElement: h, useRef, Fragment }, Menu, MenuItemButton, EmptyState, OperationalPageHeading, OperationalPager, ResourceDialog, StudioPageTabs, buttonStyle, inputStyle, BRAND = DEFAULT_BRAND },
  hostRemote, actions, window = globalThis.window, document = globalThis.document
}) {
  const Pill = createStatusText(h);
  const ScheduleSession = createScheduleSession({ createElement: h, useState, useEffect }, hostRemote);
  function useAutomationOccurrences(task, refreshKey, scope) {
    const key = task ? `${scope || ''}/${task.target?.agentId}/${task.taskId}` : '';
    const [result, setResult] = useState({ key: '', status: 'idle', items: [], error: '' });
    useEffect(() => {
      if (!key) return undefined;
      let active = true;
      setResult({ key, status: 'loading', items: [], error: '' });
      hostRemote.scheduleOccurrences(task.taskId, task.target?.agentId, scope).then(value => {
        if (active) setResult({ key, status: 'ready', items: Array.isArray(value?.items) ? value.items : [], error: '' });
      }).catch(reason => {
        if (active) setResult({ key, status: 'error', items: [], error: reason?.message || '请求未完成' });
      });
      return () => { active = false; };
    }, [key, refreshKey]);
    return result.key === key ? result : { key, status: key ? 'loading' : 'idle', items: [], error: '' };
  }

  function AutomationPage({ scheduleRemote, embedded = false, agent, onBack, onNewChat, chatBusy, legacyLocalOnly = false }) {
    const [selectedScope, setScope] = useState('local');
    const scope = embedded ? 'cloud' : legacyLocalOnly ? 'local' : selectedScope;
    const cloudScope = scope === 'cloud' ? scope : undefined;
    const embeddedAgentId = embedded ? agentId(agent) : '';
    const scopeKey = embedded ? `cloud:${embeddedAgentId}` : legacyLocalOnly ? 'local:existing' : scope;
    const activeScope = useRef({ key: scopeKey });
    if (activeScope.current.key !== scopeKey) activeScope.current = { key: scopeKey };
    const requestScope = activeScope.current;
    const scopeIsCurrent = () => activeScope.current === requestScope && requestScope.active !== false;
    const loadVersion = useRef(0);
    const refreshing = useRef(0);
    const [read, setRead] = useState({ scope: requestScope, status: 'loading' });
    const status = read.scope === requestScope ? read.status : 'loading';
    const setStatus = state => setRead({ scope: requestScope, status: state });
    const [tasks, setTasks] = useState([]);
    const [nativeTasks, setNativeTasks] = useState([]);
    const [agents, setAgents] = useState([]);
    const [error, setError] = useState('');
    const [readError, setReadError] = useState('');
    const [message, setMessage] = useState('');
    const [editorOpen, setEditorOpen] = useState(false);
    const [saving, setSaving] = useState(false);
    const [busyTask, setBusyTask] = useState('');
    const [openMenu, setOpenMenu] = useState('');
    const [historyTask, setHistoryTask] = useState('');
    const [editingTask, setEditingTask] = useState(null);
    const [detailTask, setDetailTask] = useState(null);
    const [latestOccurrences, setLatestOccurrences] = useState({});
    const [occurrenceErrors, setOccurrenceErrors] = useState({});
    const [availability, setAvailability] = useState(null);
    const [section, setSection] = useState('tasks');
    const [viewMode, setViewMode] = useState('list');
    const [query, setQuery] = useState('');
    const [agentFilter, setAgentFilter] = useState('');
    const [historyRows, setHistoryRows] = useState([]);
    const [historyStatus, setHistoryStatus] = useState('idle');
    const [historyFailures, setHistoryFailures] = useState(0);
    const [taskPage, setTaskPage] = useState(0);
    const [form, setForm] = useState({ agentId: '', displayName: '', prompt: '', kind: 'interval', everySeconds: '3600', expression: '0 9 * * 1-5', at: '' });
    const taskPageSize = 12;
    const historyView = useAutomationOccurrences(read.scope === requestScope && tasks.find(task => task.taskId === historyTask), tasks, cloudScope);
    const detailView = useAutomationOccurrences(read.scope === requestScope && detailTask, tasks, cloudScope);
    const history = historyView.items, detailOccurrences = detailView.items;

    const createAgents = scope === 'cloud' ? agents.filter(item => availability?.readyAgentIds?.includes(agentId(item))) : agents;
    const catalogUnavailable = scope === 'cloud' && availability?.catalogReadable === false;
    const load = async ({ quiet = false } = {}) => {
      if (!scopeIsCurrent() || (quiet && refreshing.current)) return;
      if (embedded && !embeddedAgentId) {
        setStatus('error'); setReadError('当前没有可读取的云端 Agent。'); return;
      }
      const version = ++loadVersion.current;
      refreshing.current = version;
      if (!quiet) { setStatus('loading'); setError(''); setReadError(''); }
      const isCurrent = () => scopeIsCurrent() && version === loadVersion.current;
      try {
        const [scheduleResult, agentResult] = await Promise.all([
          hostRemote.schedules(embeddedAgentId || undefined, scope),
          embedded ? { items: [agent] } : hostRemote.agents({ source: scope, pageSize: 100 }),
        ]);
        if (!isCurrent()) return;
        if (embedded && (!Array.isArray(scheduleResult?.items) || typeof scheduleResult?.availability?.catalogReadable !== 'boolean')) {
          throw new Error('云端任务目录未返回读取状态');
        }
        const nextAgents = Array.isArray(agentResult?.items) ? agentResult.items : [];
        setAgents(nextAgents);
        const nextTasks = (Array.isArray(scheduleResult?.items) ? scheduleResult.items : [])
          .filter(task => !embedded || task?.target?.agentId === embeddedAgentId);
        setTasks(nextTasks);
        setDetailTask(current => current ? nextTasks.find(item => item.taskId === current.taskId) || null : null);
        // The operations board groups tasks by the latest occurrence. The
        // Host schedule list stays light, so hydrate a bounded index for the
        // board and detail view without making one failed row fail the page.
        const refreshTasks = nextTasks.slice(0, 100).filter(task => {
          const previous = tasks.find(item => item.taskId === task.taskId);
          return !quiet || !previous || occurrenceErrors[task.taskId] || previous.updatedAt !== task.updatedAt
            || previous.nextRunAt !== task.nextRunAt || scheduleNeedsRefresh(previous, latestOccurrences[task.taskId]);
        });
        const occurrencePairs = await Promise.all(refreshTasks.map(async task => {
          try {
            const result = await hostRemote.scheduleOccurrences(task.taskId, task?.target?.agentId, cloudScope);
            const items = Array.isArray(result?.items) ? result.items : [];
            const latest = items.slice().sort((a, b) => new Date(b?.completedAt || b?.startedAt || b?.scheduledFor || 0) - new Date(a?.completedAt || a?.startedAt || a?.scheduledFor || 0))[0];
            return [task.taskId, latest || null, false];
          } catch { return [task.taskId, null, true]; }
        }));
        if (!isCurrent()) return;
        setLatestOccurrences(previous => Object.fromEntries(nextTasks.map(task => {
          const read = occurrencePairs.find(([id]) => id === task.taskId);
          return [task.taskId, read && !read[2] ? read[1] : previous[task.taskId]];
        })));
        setOccurrenceErrors(previous => Object.fromEntries(nextTasks.map(task => {
          const read = occurrencePairs.find(([id]) => id === task.taskId);
          return [task.taskId, read ? read[2] : previous[task.taskId]];
        })));
        if (scope === 'local' && !legacyLocalOnly) {
          try {
            const records = Array.isArray(scheduleResult?.nativeItems) ? scheduleResult.nativeItems : scheduleRemote?.catalog ? await scheduleRemote.catalog() : [];
            if (isCurrent()) setNativeTasks(Array.isArray(records) ? records : []);
          } catch {
            if (isCurrent()) setNativeTasks([]);
          }
        }
        if (!isCurrent()) return;
        setReadError(embedded ? '' : (scheduleResult?.warnings || []).join('；'));
        setAvailability(scheduleResult?.availability || null);
        setStatus('ready');
        const readyAgents = scope === 'cloud' ? nextAgents.filter(item => scheduleResult?.availability?.readyAgentIds?.includes(agentId(item))) : nextAgents;
        if (!quiet) setForm(previous => ({ ...previous, agentId: readyAgents.some(item => agentId(item) === previous.agentId) ? previous.agentId : agentId(readyAgents[0]) }));
      } catch (reason) {
        if (!isCurrent()) return;
        if (!quiet || embedded) setStatus('error');
        setReadError(quiet ? '自动化刷新失败，当前显示上次读取的状态。请刷新重试。' : reason?.message || '自动化目录读取失败');
      } finally {
        if (refreshing.current === version) refreshing.current = 0;
      }
    };
    useEffect(() => {
      requestScope.active = true;
      setTasks([]); setNativeTasks([]); setAgents([]); setEditorOpen(false); setEditingTask(null); setDetailTask(null); setHistoryTask(''); setOpenMenu('');
      setHistoryRows([]); setHistoryStatus('idle'); setHistoryFailures(0); setOccurrenceErrors({}); setLatestOccurrences({}); setAgentFilter('');
      setAvailability(null); setMessage(''); setSaving(false); setBusyTask('');
      setForm(previous => ({ ...previous, agentId: '', ...(embedded ? { displayName: '', prompt: '' } : {}) }));
      void load();
      return () => { requestScope.active = false; loadVersion.current++; };
    }, [requestScope]);
    useEffect(() => { setTaskPage(0); }, [query, agentFilter, viewMode]);
    useEffect(() => {
      if (section !== 'history' || status !== 'ready') return undefined;
      let cancelled = false;
      setHistoryStatus('loading');
      setHistoryFailures(0);
      Promise.all(tasks.slice(0, 50).map(async task => {
        try {
          const result = await hostRemote.scheduleOccurrences(task.taskId, task?.target?.agentId, cloudScope);
          return { items: (Array.isArray(result?.items) ? result.items : []).map(item => ({ ...item, taskName: task.displayName || task.taskId, taskId: task.taskId })), failed: false };
        } catch { return { items: [], failed: true }; }
      })).then(rows => {
        if (cancelled) return;
        setHistoryRows(rows.flatMap(row => row.items).sort((a, b) => new Date(b.completedAt || b.scheduledFor || 0) - new Date(a.completedAt || a.scheduledFor || 0)));
        setHistoryFailures(rows.filter(row => row.failed).length);
        setHistoryStatus(rows.length && rows.every(row => row.failed) ? 'error' : 'ready');
      }).catch(() => { if (!cancelled) setHistoryStatus('error'); });
      return () => { cancelled = true; };
    }, [section, status, tasks]);

    const taskAgentId = task => {
      const target = task?.target?.agentId;
      return task?.taskId && (!embedded || target === embeddedAgentId) ? target : '';
    };
    const save = async () => {
      if (!scopeIsCurrent() || (legacyLocalOnly && !editingTask)) return;
      if (!form.agentId || !form.displayName.trim() || !form.prompt.trim()) {
        setError('请选择 Agent，并填写任务名称和提示词。'); return;
      }
      if (editingTask ? taskAgentId(editingTask) !== form.agentId : !createAgents.some(item => agentId(item) === form.agentId)) {
        setError('请选择当前可用的 Agent。'); return;
      }
      const schedule = { kind: form.kind, timezone: 'Asia/Shanghai' };
      if (form.kind === 'interval') schedule.everySeconds = Math.max(60, Number(form.everySeconds) || 3600);
      if (form.kind === 'cron') schedule.expression = form.expression.trim();
      if (form.kind === 'once') {
        const at = new Date(form.at);
        if (!form.at || !Number.isFinite(at.getTime()) || at.getTime() <= Date.now()) { setError('请选择未来的执行时间。'); return; }
        schedule.at = at.toISOString();
      }
      setSaving(true); setError(''); setMessage('');
      try {
        const payload = { displayName: form.displayName.trim(), prompt: form.prompt.trim(), schedule, enabled: editingTask ? editingTask.enabled !== false : true, continuity: editingTask?.continuity || 'new_session', ...(editingTask ? { expectedRevision: editingTask.revision } : {}) };
        if (scope === 'cloud' && editingTask) {
          payload.baseTask = editingTask;
          delete payload.enabled;
          // Editing the prompt should keep the current calendar and its anchor.
          const timing = editingTask.schedule;
          if (timing?.kind === schedule.kind
            && (schedule.kind === 'interval' ? (timing.everySeconds ?? timing.every_seconds) === schedule.everySeconds
              : schedule.kind === 'cron' ? timing.expression === schedule.expression
                : new Date(timing.at).getTime() === new Date(schedule.at).getTime())) delete payload.schedule;
        }
        if (editingTask) {
          await hostRemote.updateSchedule(form.agentId, editingTask.taskId, payload, cloudScope);
          if (!scopeIsCurrent()) return;
          setMessage('自动化已更新。');
        } else {
          await hostRemote.createSchedule(form.agentId, payload, cloudScope);
          if (!scopeIsCurrent()) return;
          setMessage(scope === 'cloud' ? '云端自动化已创建，关闭应用后仍按计划执行。' : '本地自动化已创建，请保持应用运行。');
        }
        setEditorOpen(false);
        setEditingTask(null);
        setForm(previous => ({ ...previous, displayName: '', prompt: '' }));
        await load();
      } catch (reason) { if (scopeIsCurrent()) reportFailure(showError, setError, reason?.message || '自动化保存失败'); }
      finally { if (scopeIsCurrent()) setSaving(false); }
    };
    const startEdit = task => {
      if (!scopeIsCurrent() || !taskAgentId(task)) return;
      const schedule = task?.schedule || {};
      const kind = schedule.kind === 'cron' || schedule.kind === 'once' ? schedule.kind : 'interval';
      setEditingTask(task);
      setForm({
        agentId: task?.target?.agentId || '',
        displayName: task?.displayName || '',
        prompt: task?.command?.payload?.content || '',
        kind,
        everySeconds: String(schedule.everySeconds || schedule.every_seconds || 3600),
        expression: String(schedule.expression || '0 9 * * 1-5'),
        at: schedule.at ? localDateTimeValue(schedule.at) : '',
      });
      setEditorOpen(true); setError(''); setMessage('');
    };
    const toggle = async task => {
      const targetAgent = taskAgentId(task);
      if (!scopeIsCurrent() || !targetAgent) return;
      if (cloudScope && task.enabled === false && ['execution_result_unknown', 'ksxc_connection_required'].includes(task.disabledReason)) {
        const unknown = task.disabledReason === 'execution_result_unknown';
        const confirmed = await actions.confirm({
          title: unknown ? '已核对上次执行结果？' : '使用当前 KSXC 连接重新启用？',
          detail: unknown ? '上次执行结果尚未确认。请先核对云端会话。启用后任务将继续按计划运行。'
            : '原连接已不可用或已发生变化。启用后，任务将使用当前 Agent 的企业凭据或你自己的 KSXC 连接。',
          confirmLabel: '确认启用',
        });
        if (!confirmed || !scopeIsCurrent()) return;
      }
      setBusyTask(task.taskId); setError(''); setMessage('');
      try {
        const enabled = task.enabled === false;
        const patch = cloudScope ? { enabled, expectedRevision: task.revision, baseTask: task } : {
          displayName: task.displayName || task.taskId,
          prompt: task?.command?.payload?.content || '',
          schedule: task.schedule,
          enabled, expectedRevision: task.revision,
          continuity: task.continuity || 'new_session',
        };
        await hostRemote.updateSchedule(targetAgent, task.taskId, patch, cloudScope);
        if (!scopeIsCurrent()) return;
        setMessage(task.enabled === false ? '自动化已启用。' : '自动化已暂停。');
        await load();
      } catch (reason) { if (scopeIsCurrent()) reportFailure(showError, setError, reason?.message || '更新自动化状态失败'); }
      finally { if (scopeIsCurrent()) setBusyTask(''); }
    };
    const runNow = async task => {
      const targetAgent = taskAgentId(task);
      if (!scopeIsCurrent() || !targetAgent) return;
      setBusyTask(task.taskId); setError(''); setMessage('');
      try {
        await hostRemote.runSchedule(targetAgent, task.taskId, cloudScope);
        if (!scopeIsCurrent()) return;
        setMessage(`已提交立即运行：${task.displayName || task.taskId}`);
        await load();
      } catch (reason) { if (scopeIsCurrent()) reportFailure(showError, setError, reason?.message || '立即运行失败'); }
      finally { if (scopeIsCurrent()) setBusyTask(''); }
    };
    const remove = async task => {
      const targetAgent = taskAgentId(task);
      if (!scopeIsCurrent() || !targetAgent) return;
      if (typeof window !== 'undefined' && !(await (actions.confirm({ title: '删除自动化', detail: `删除自动化“${task.displayName || task.taskId}”？此操作不可撤销。${scope === 'cloud' ? '只停止后续触发，已触发的执行和结果投递会继续。' : ''}`, confirmLabel: '删除', danger: true })))) return;
      if (!scopeIsCurrent()) return;
      setBusyTask(task.taskId); setError('');
      try {
        await hostRemote.deleteSchedule(targetAgent, task.taskId, cloudScope);
        if (!scopeIsCurrent()) return;
        setMessage('自动化已删除。');
        if (detailTask?.taskId === task.taskId) setDetailTask(null);
        await load();
      } catch (reason) { if (scopeIsCurrent()) reportFailure(showError, setError, reason?.message || '自动化删除失败'); }
      finally { if (scopeIsCurrent()) setBusyTask(''); }
    };
    const showHistory = task => {
      setHistoryTask(current => current === task.taskId ? '' : task.taskId);
    };
    const openDetail = task => {
      setDetailTask(task);
    };
    const visibleTasks = tasks.filter(task => {
      const name = String(task?.displayName || task?.taskId || '').toLowerCase();
      const prompt = String(task?.command?.payload?.content || '').toLowerCase();
      const agent = String(task?.target?.agentId || '').toLowerCase();
      const needle = query.trim().toLowerCase();
      return (!needle || name.includes(needle) || prompt.includes(needle) || agent.includes(needle))
        && (!agentFilter || agent === agentFilter.toLowerCase());
    });
    const latestOccurrence = task => latestOccurrences[task.taskId] || task?.latestOccurrence || task?.lastOccurrence || null;
    const completedOnce = (task, latest = latestOccurrence(task)) => task.schedule?.kind === 'once' && succeeded(latest?.state ?? latest?.status);
    const taskStatus = task => {
      if (occurrenceErrors[task.taskId]) return 'attention';
      const latest = latestOccurrence(task);
      const state = String(latest?.state || latest?.status || '').toLowerCase();
      if (['claimed', 'accepted', 'running', 'admitting'].includes(state)) return 'running';
      if (['failed', 'error', 'cancelled', 'rejected'].includes(state)) return 'attention';
      if (task.enabled === false || completedOnce(task, latest)) return 'paused';
      return 'scheduled';
    };
    const taskStateLabel = task => {
      if (occurrenceErrors[task.taskId]) return '状态待确认';
      const status = taskStatus(task);
      if (status === 'running') return '执行中';
      if (status === 'attention') return '需关注';
      if (completedOnce(task)) return '已完成';
      return task.enabled === false ? '已暂停' : '已启用';
    };
    useEffect(() => {
      if (status !== 'ready' || !tasks.length) return undefined;
      const timer = window.setInterval(() => {
        if (!document.hidden && tasks.some(task => occurrenceErrors[task.taskId] || scheduleNeedsRefresh(task, latestOccurrence(task)))) void load({ quiet: true });
      }, 5000);
      return () => window.clearInterval(timer);
    }, [status, tasks, latestOccurrences, occurrenceErrors]);
    const occurrencePlaceholder = view => view.status === 'error'
      ? h('div', { role: 'alert', style: { color: BRAND.danger, fontSize: '12px', marginTop: '8px' } },
        `执行记录读取失败：${view.error}。请刷新重试。`)
      : h('span', { style: { display: 'block', color: BRAND.inkMuted, fontSize: '11px', marginTop: '8px' } }, view.status === 'loading' ? '正在读取执行记录…' : '暂无执行记录。');
    const taskGroups = [
      { id: 'scheduled', label: '待执行' },
      { id: 'running', label: '执行中' },
      { id: 'attention', label: '需关注' },
      { id: 'paused', label: '已暂停 / 已结束' },
    ];
    const openTemplate = kind => {
      if (legacyLocalOnly || !scopeIsCurrent() || !createAgents.length) return;
      setEditingTask(null);
      setForm(previous => ({ ...previous,
        ...templates.find(item => item.id === kind)?.fields,
        ...(cloudScope && kind === 'interval' && { prompt: '只读检查当前环境中可见的服务状态，汇总异常、原因和处理建议。若无法确定检查范围或需要审批，请列出缺失的信息并结束，不向用户提问。' }),
        agentId: createAgents.some(item => agentId(item) === previous.agentId) ? previous.agentId : agentId(createAgents[0]) }));
      setEditorOpen(true); setError(''); setMessage('');
    };
    const taskNotice = task => {
      const reason = cloudScope && !task.enabled && cloudScheduleGuidance(task.disabledReason);
      return reason ? h('div', { className: 'af-note', 'data-tone': 'warn' }, reason.title, '。', reason.detail) : null;
    };
    const occurrenceTable = items => {
      const rows = items.map(item => {
        const state = String(item.state || '').toLowerCase();
        const guidance = cloudScope && cloudScheduleGuidance(item.errorCode);
        const task = cloudScope && tasks.find(row => row.taskId === item.taskId && (!item.agentId || item.agentId === row.target?.agentId));
        const targetId = task && taskAgentId(task);
        const trigger = item.trigger === 'schedule' ? '定时触发' : item.trigger === 'manual' ? '手动触发' : '';
        const source = [['执行 ID', item.occurrenceId], ['触发方式', trigger], ['计划时间', item.scheduledFor ? new Date(item.scheduledFor).toLocaleString() : ''],
          ['运行版本', item.agentVersionId], ['会话 ID', item.sessionId], ['运行 ID', item.runId], ['调用 ID', item.commandId]]
          .filter(([, value]) => typeof value === 'string' && value);
        const timestamp = item.completedAt || item.startedAt || item.scheduledFor;
        const statusLabel = executionStates[state] || '状态未知';
        const props = { key: item.occurrenceId || `${item.taskId || ''}-${item.scheduledFor}`,
          'data-schedule-occurrence': item.occurrenceId, 'data-schedule-execution-state': state };
        const notice = guidance ? h('div', { className: 'ak-schedule-guidance' }, guidance.title, '。', guidance.detail)
          : item.detail || item.errorCode ? h('div', { className: 'ak-schedule-guidance' }, item.detail || item.errorCode) : null;
        const session = targetId && h(ScheduleSession, {
          key: JSON.stringify([targetId, item.taskId, item.occurrenceId, item.sessionId, item.commandId]),
          item, agentId: targetId, taskPrompt: task.command?.payload?.content,
          showResult: succeeded(state) && !item.resultText,
          onNewChat: targetId === embeddedAgentId ? onNewChat : undefined, busy: chatBusy,
          onEdit: () => { setDetailTask(null); startEdit(task); },
        });
        const info = source.length ? h('details', { className: embedded ? 'af-note ak-execution-info' : 'af-note' },
          h('summary', null, '执行信息', embedded && scheduleIcon(h, 'down', 14)),
          h('dl', { className: 'ak-workbench-facts' }, source.map(([label, value]) => h('div', { key: label },
            h('dt', null, label), h('dd', { style: { overflowWrap: 'anywhere' } }, value))))) : null;
        const text = item.resultText ? h('details', { className: 'af-note' }, h('summary', null, '查看执行结果'),
          h('div', { style: { color: BRAND.ink, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '260px', overflow: 'auto', padding: '8px 0', lineHeight: 1.6 } }, item.resultText)) : null;
        if (embedded) {
          const tone = succeeded(state) ? 'succeeded' : ['failed', 'error', 'rejected'].includes(state) ? 'failed' : 'clock';
          return h('li', { ...props, className: 'ak-execution' },
            item.taskName && h('strong', { className: 'ak-execution-task' }, item.taskName),
            h('div', { className: 'ak-execution-meta' },
              h('span', { className: 'ak-execution-state', 'data-state': tone },
                scheduleIcon(h, tone, 14), statusLabel),
              timestamp && h('time', { dateTime: timestamp, title: new Date(timestamp).toLocaleString() }, scheduleTime(timestamp)),
              trigger && h('span', null, trigger)),
            notice, session, text, info);
        }
        return h('tr', props,
          h('td', null, item.taskName && h('strong', null, item.taskName), h('div', null, item.occurrenceId || '— —'), notice, session, info, text),
          h('td', null, h(Pill, { tone: succeeded(state) ? 'accent' : ['failed', 'error', 'cancelled', 'rejected'].includes(state) ? 'signal' : 'neutral' }, statusLabel)),
          h('td', null, timestamp ? new Date(timestamp).toLocaleString() : '— —'));
      });
      return embedded ? h('ul', { className: 'ak-executions', 'aria-label': '执行记录' }, rows)
        : h('div', { className: 'studio-table-scroll' }, h('table', { className: 'studio-tbl' },
          h('thead', null, h('tr', null, ['执行记录', '状态', '时间'].map(label => h('th', { key: label }, label)))), h('tbody', null, rows)));
    };
    const taskCard = task => {
      const target = agents.find(item => agentId(item) === task?.target?.agentId);
      const active = historyTask === task.taskId;
      const latest = latestOccurrence(task);
      if (embedded) return scheduleCard({
        h, Menu, MenuItemButton, task, latest, active, notice: taskNotice(task), frequency: scheduleLabel(task),
        status: taskStatus(task), label: taskStateLabel(task), busy: busyTask === task.taskId,
        menuOpen: openMenu === task.taskId, setMenuOpen: open => setOpenMenu(open ? task.taskId : ''),
        onDetail: () => openDetail(task), onHistory: () => showHistory(task), onRun: () => void runNow(task),
        onEdit: () => startEdit(task), onDelete: () => void remove(task), toggle: () => void toggle(task),
        history: active && (history.length ? occurrenceTable(history.slice(0, 8)) : occurrencePlaceholder(historyView)),
      });
      return h('section', { key: task.taskId, className: 'studio-task-row studio-row' },
        h('span', { className: 'studio-tile', 'aria-hidden': 'true' }, '◷'),
        h('div', { className: 'studio-row-main' },
          h('strong', { className: 'studio-row-title' }, task.displayName || task.taskId),
          taskNotice(task),
          h('div', { className: 'studio-row-meta' }, embedded ? scheduleLabel(task) : `${target ? agentName(target) : task?.target?.agentId || '目标 Agent'} · ${scheduleLabel(task)}`),
          h('div', { className: 'studio-row-meta', title: task?.command?.payload?.content }, task?.command?.payload?.content || '— —'),
          h('small', { className: 'studio-row-meta' }, task.enabled && task.nextRunAt ? `下次执行：${new Date(task.nextRunAt).toLocaleString()}` : latest ? `最近执行：${new Date(latest.completedAt || latest.startedAt || latest.scheduledFor || Date.now()).toLocaleString()}` : '未安排下一次执行')),
        h(Pill, { tone: taskStatus(task) === 'attention' ? 'signal' : completedOnce(task) || task.enabled ? 'accent' : 'neutral' }, taskStateLabel(task)),
        h('div', { className: 'studio-row-actions' },
          h('button', { type: 'button', className: 'af-btn', 'data-size': 'sm', 'data-variant': 'ghost', onClick: () => void openDetail(task) }, '详情'),
          h('button', { type: 'button', className: 'af-btn', 'data-size': 'sm', 'data-variant': 'ghost', onClick: () => void showHistory(task) }, active ? '收起记录' : '执行记录'),
          h('button', { type: 'button', className: 'af-btn studio-hover-action', 'data-size': 'sm', 'data-variant': 'ghost', onClick: () => startEdit(task) }, '编辑'),
          h('button', { type: 'button', className: 'af-btn studio-hover-action', 'data-size': 'sm', 'data-variant': 'ghost', onClick: () => void runNow(task), disabled: busyTask === task.taskId || task.enabled === false }, busyTask === task.taskId ? '提交中…' : '执行一次'),
          h('button', { type: 'button', className: 'af-btn studio-hover-action', 'data-size': 'sm', 'data-variant': 'ghost', onClick: () => void remove(task), disabled: busyTask === task.taskId }, '删除'),
          h('button', { type: 'button', role: 'switch', 'aria-checked': task.enabled !== false, 'aria-label': `启用自动化 ${task.displayName || task.taskId}`, className: 'studio-task-switch', onClick: () => void toggle(task), disabled: busyTask === task.taskId }, h('span', { className: 'studio-sr-only' }, task.enabled === false ? '启用' : '暂停'))),
        active ? h('div', { className: 'studio-task-history' }, history.length ? occurrenceTable(history.slice(0, 8)) : occurrencePlaceholder(historyView)) : null);
    };
    const pagedTasks = visibleTasks.slice(taskPage * taskPageSize, (taskPage + 1) * taskPageSize);
    const visibleHistory = historyRows.filter(item => visibleTasks.some(task => task.taskId === item.taskId));
    const detailTarget = detailTask ? agents.find(item => agentId(item) === detailTask?.target?.agentId) : null;
    const detailPanel = detailTask ? h(ResourceDialog, { title: detailTask.displayName || detailTask.taskId, detail: `${detailTarget ? agentName(detailTarget) : detailTask?.target?.agentId || '目标 Agent'} · ${scheduleLabel(detailTask)}`, wide: true, manageFocus: embedded, onClose: () => setDetailTask(null) },
      h('div', { style: { display: 'flex', justifyContent: 'flex-end', alignItems: 'center', marginBottom: '12px' } },
        h('div', { style: { color: BRAND.accentStrong, fontSize: '10px', fontWeight: 800, letterSpacing: '0.1em', textTransform: 'uppercase', marginRight: 'auto' } }, 'Automation detail'),
        h(Pill, { tone: taskStatus(detailTask) === 'attention' ? 'signal' : taskStatus(detailTask) === 'running' || completedOnce(detailTask) ? 'accent' : 'neutral' }, taskStateLabel(detailTask))),
      taskNotice(detailTask),
      occurrenceErrors[detailTask.taskId] ? h('div', { role: 'alert', style: { color: BRAND.danger, fontSize: '12px', marginTop: '8px' } }, '最近执行状态读取失败，请刷新重试。') : null,
      h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px', marginTop: '14px' } },
        [['任务 ID', detailTask.taskId], ['执行计划', scheduleLabel(detailTask)], ['会话方式', detailTask.continuity === 'continue_session' ? '继续已有会话' : '每次新建会话'], ['下次执行', detailTask.enabled && detailTask.nextRunAt ? new Date(detailTask.nextRunAt).toLocaleString() : '— —']].map(([label, value]) => h('div', { key: label, style: { padding: '10px 11px', borderRadius: '10px', background: BRAND.canvas } }, h('div', { style: { color: BRAND.inkMuted, fontSize: '10px' } }, label), h('div', { style: { color: BRAND.ink, fontSize: '12px', marginTop: '4px', wordBreak: 'break-word' } }, value || '— —')))),
      h('div', { style: { marginTop: '12px', color: BRAND.ink, fontSize: '12px', lineHeight: 1.6, whiteSpace: 'pre-wrap' } }, detailTask?.command?.payload?.content || '— —'),
      h('div', { style: { display: 'flex', gap: '7px', flexWrap: 'wrap', marginTop: '13px' } }, h('button', { type: 'button', onClick: () => startEdit(detailTask), style: buttonStyle() }, '编辑'), h('button', { type: 'button', onClick: () => void toggle(detailTask), disabled: busyTask === detailTask.taskId, style: buttonStyle() }, detailTask.enabled === false ? '启用' : '暂停'), h('button', { type: 'button', onClick: () => void runNow(detailTask), disabled: busyTask === detailTask.taskId || detailTask.enabled === false, style: { ...buttonStyle(), color: BRAND.primaryText, background: BRAND.primaryFill, borderColor: 'transparent' } }, busyTask === detailTask.taskId ? '提交中…' : '立即运行'), h('button', { type: 'button', onClick: () => void remove(detailTask), disabled: busyTask === detailTask.taskId, style: buttonStyle() }, '删除')),
      h('div', { style: { marginTop: '14px', paddingTop: '12px', borderTop: '1px solid ' + BRAND.border } }, h('strong', { style: { color: BRAND.ink, fontSize: '12px' } }, '最近执行'), detailOccurrences.length ? occurrenceTable(detailOccurrences.slice(0, 10)) : occurrencePlaceholder(detailView))) : null;

    const description = scope === 'cloud'
      ? availability?.triggerActive ? '云端按计划执行，关闭应用后仍然有效。每次执行使用触发时部署的版本。' : '任务调度和执行记录由 AgentEngine Server 管理。'
      : '本地按计划执行，需要保持此设备和应用运行。';
    const openEditor = () => {
      if (legacyLocalOnly || status !== 'ready' || !scopeIsCurrent() || !createAgents.length) return;
      setEditingTask(null);
      setForm(previous => ({ ...previous,
        agentId: createAgents.some(item => agentId(item) === previous.agentId) ? previous.agentId : agentId(createAgents[0]) }));
      setEditorOpen(true); setError(''); setMessage('');
    };
    const controls = embedded ? h('div', { className: 'ak-schedule-top' },
      h('div', { className: 'ak-schedule-status' },
        status === 'ready' && createAgents.length > 0 && h(Pill, { tone: availability?.triggerActive ? 'accent' : 'neutral' }, availability?.triggerActive ? '调度运行中' : '调度待就绪'),
        h('span', null, description)),
      h('button', { type: 'button', className: 'ak-schedule-refresh studio-refresh-control', title: '刷新自动化', 'aria-label': '刷新自动化', onClick: () => void load() }, refreshIcon(h)),
      createAgents.length > 0 && h('button', { type: 'button', className: 'ak-schedule-create', onClick: openEditor,
        disabled: status !== 'ready' }, scheduleIcon(h, 'add'), '新建自动化')) : h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
      status === 'ready' ? h(Pill, { tone: availability?.triggerActive ? 'accent' : 'neutral' }, availability?.triggerActive ? '调度运行中' : '调度待就绪') : null,
      !legacyLocalOnly ? h('button', { type: 'button', onClick: openEditor, disabled: status !== 'ready' || !createAgents.length,
        style: { ...buttonStyle(), background: BRAND.primaryFill, color: BRAND.primaryText, borderColor: 'transparent' } }, '新建自动化') : null,
      h('button', { type: 'button', className: 'studio-refresh-control', onClick: () => void load(), 'aria-label': '刷新', title: '刷新' }, refreshIcon(h)));

    const actionButton = (label, click) => h('button', { type: 'button', className: 'af-btn', onClick: click }, label);
    const retryButton = actionButton('重新加载', () => void load());
    const scopeTabs = !embedded && !legacyLocalOnly ? h(StudioPageTabs, { value: scope, onChange: setScope, items: [{ id: 'local', label: '本地' }, { id: 'cloud', label: '云端部署' }], ariaLabel: '自动化执行位置' }) : null;
    if (scope === 'cloud' && (status === 'error' || (status === 'ready' && catalogUnavailable))) {
      return h('section', { 'data-cloud-agent-automation': embedded ? embeddedAgentId : undefined }, scopeTabs, h(EmptyState, { ...cloudAutomationIssue(status === 'error' ? 'load' : availability?.readIssue), action: retryButton }));
    }
    const emptyCloud = cloudAutomationEmpty({ query, history: section === 'history', ready: createAgents.length > 0,
      schedulerEnabled: availability?.schedulerEnabled, unavailableReason: availability?.unavailableReason, runtime: agent?.spec?.runtime?.type });
    const clearSearch = query.trim() ? actionButton('清除搜索', () => setQuery('')) : null;
    if (embedded && status === 'ready' && !tasks.length && !createAgents.length && !query.trim()) {
      const action = onBack && section === 'tasks' && availability?.schedulerEnabled
        ? h('div', { className: 'ak-workbench-row', style: { justifyContent: 'center', gap: '8px' } },
          actionButton('选择其他智能体', onBack), retryButton)
        : retryButton;
      return h('section', { 'data-cloud-agent-automation': embeddedAgentId }, h(EmptyState, { ...emptyCloud, action }));
    }
    return h('div', { className: 'studio-operational-surface studio-automation-surface', 'data-cloud-agent-automation': embedded ? embeddedAgentId : undefined },
      embedded ? controls : h(OperationalPageHeading, { title: '自动化', detail: description, action: controls }),
      scopeTabs,
      status === 'ready' && readError ? h('div', { role: 'alert', className: 'af-note', 'data-tone': 'warn' }, readError) : null,
      status === 'loading' ? h(EmptyState, { icon: '·', title: '正在读取自动化', detail: '读取计划、可用 Agent 和调度器状态。' }) : null,
      status === 'error' ? h(EmptyState, { icon: '!', title: '自动化不可用', detail: readError, action: h('button', { type: 'button', onClick: () => void load(), style: buttonStyle() }, '重新读取') }) : null,
      status === 'ready' ? h(Fragment, null,
        editorOpen ? h(ResourceDialog, { title: editingTask ? '编辑自动化' : '新建自动化', detail: embedded ? '为当前云端 Agent 设置触发规则。' : scope === 'cloud' ? '选择已部署的 Agent 和触发规则，由云端调度执行。' : legacyLocalOnly ? '修改当前本地 Agent 任务的触发规则。' : '选择本地 Agent 和触发规则。', manageFocus: embedded, onClose: () => { if (!saving) setEditorOpen(false); } }, h('form', { onSubmit: event => { event.preventDefault(); void save(); }, style: { display: 'grid', gap: '14px' } },
          embedded && !editingTask && h('div', { className: 'ak-schedule-templates' },
            h('span', null, '常用模板'), templates.map(template => h('button', { key: template.id, type: 'button',
              title: template.description + ' · ' + template.time, 'aria-label': '使用模板 ' + template.label,
              onClick: () => openTemplate(template.id) }, template.label))),
          h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: '12px' } },
            embedded ? h('div', { style: { color: BRAND.inkMuted, fontSize: '11px', fontWeight: 500 } }, '绑定 Agent', h('p', { style: { color: BRAND.ink, fontSize: '13px' } }, agentName(agent)))
              : h('label', { style: { color: BRAND.inkMuted, fontSize: '11px', fontWeight: 500 } }, '绑定 Agent', h('select', { value: form.agentId, disabled: Boolean(editingTask), onChange: event => setForm(previous => ({ ...previous, agentId: event.target.value })), style: inputStyle() }, (editingTask ? agents : createAgents).map(item => h('option', { key: agentId(item), value: agentId(item) }, `${agentName(item)} · ${agentId(item)}`)))),
            h('label', { style: { color: BRAND.inkMuted, fontSize: '11px', fontWeight: 500 } }, '任务名称', h('input', { value: form.displayName, onChange: event => setForm(previous => ({ ...previous, displayName: event.target.value })), placeholder: '例如：每日工作摘要', style: inputStyle() }))),
          h('label', { style: { display: 'block', marginTop: '12px', color: BRAND.inkMuted, fontSize: '11px', fontWeight: 500 } }, '到期时发送给 Agent 的提示词', h('textarea', { value: form.prompt, onChange: event => setForm(previous => ({ ...previous, prompt: event.target.value })), rows: 3, placeholder: '例如：整理今天工作区中的变更并给出摘要', style: { ...inputStyle(), resize: 'vertical' } })),
          cloudScope && availability?.readOnlyAgentIds?.includes(form.agentId)
            ? h('div', { className: 'af-note' }, '云端任务以只读方式执行。遇到审批或提问时，本次执行会结束。请写明检查范围和信息不足时的处理方式，按需暂停后续触发。') : null,
          h('div', { style: { display: 'grid', gridTemplateColumns: '180px minmax(0, 1fr)', gap: '12px', marginTop: '12px', alignItems: 'end' } },
            h('label', { style: { color: BRAND.inkMuted, fontSize: '11px', fontWeight: 500 } }, '触发方式', h('select', { value: form.kind, onChange: event => setForm(previous => ({ ...previous, kind: event.target.value })), style: inputStyle() }, h('option', { value: 'interval' }, '固定间隔'), h('option', { value: 'cron' }, 'Cron'), h('option', { value: 'once' }, '执行一次'))),
            form.kind === 'interval' ? h('label', { style: { color: BRAND.inkMuted, fontSize: '11px', fontWeight: 500 } }, '间隔秒数（最少 60）', h('input', { type: 'number', min: 60, value: form.everySeconds, onChange: event => setForm(previous => ({ ...previous, everySeconds: event.target.value })), style: inputStyle() })) : null,
            form.kind === 'cron' ? h('label', { style: { color: BRAND.inkMuted, fontSize: '11px', fontWeight: 500 } }, '五段 Cron（Asia/Shanghai）', h('input', { value: form.expression, onChange: event => setForm(previous => ({ ...previous, expression: event.target.value })), style: inputStyle() })) : null,
            form.kind === 'once' ? h('label', { style: { color: BRAND.inkMuted, fontSize: '11px', fontWeight: 500 } }, '执行时间', h('input', { type: 'datetime-local', value: form.at, onChange: event => setForm(previous => ({ ...previous, at: event.target.value })), style: inputStyle() })) : null),
          error ? h('div', { role: 'alert', style: { color: BRAND.danger, fontSize: '12px' } }, error) : null,
          h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '2px' } }, h('button', { type: 'button', onClick: () => setEditorOpen(false), disabled: saving, style: { ...buttonStyle(), background: BRAND.surface } }, '取消'), h('button', { type: 'submit', disabled: saving || !agents.length, style: { ...buttonStyle(), color: saving || !agents.length ? BRAND.inkMuted : BRAND.primaryText, background: saving || !agents.length ? BRAND.accentSoft : BRAND.primaryFill, borderColor: saving || !agents.length ? BRAND.border : 'transparent' } }, saving ? '保存中…' : editingTask ? '保存修改' : '创建'))),
        ) : null,
        embedded ? scheduleToolbar(h, { section, setSection, count: tasks.length, query, setQuery, viewMode, setViewMode })
          : h('section', { style: { display: 'grid', gap: '12px', marginBottom: '14px', border: '.5px solid ' + BRAND.border, borderRadius: '14px', padding: '14px 16px', background: BRAND.surface } },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' } },
            h('div', { style: { display: 'flex', gap: '6px' } }, h('button', { type: 'button', onClick: () => setSection('tasks'), style: { ...buttonStyle(), background: section === 'tasks' ? BRAND.accentSoft : BRAND.surface } }, `全部任务 ${tasks.length}`), h('button', { type: 'button', onClick: () => setSection('history'), style: { ...buttonStyle(), background: section === 'history' ? BRAND.accentSoft : BRAND.surface } }, '执行记录')),
            h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
              h('input', { value: query, onChange: event => setQuery(event.target.value), placeholder: '搜索任务或提示词', 'aria-label': '搜索自动化', style: { ...inputStyle(), width: '180px' } }),
              !embedded ? h('select', { value: agentFilter, onChange: event => setAgentFilter(event.target.value), 'aria-label': '按 Agent 筛选', style: { ...inputStyle(), width: '170px' } }, h('option', { value: '' }, '全部 Agent'), agents.map(item => h('option', { key: agentId(item), value: agentId(item) }, agentName(item)))) : null,
              section === 'tasks' ? h('button', { type: 'button', onClick: () => setViewMode(viewMode === 'board' ? 'list' : 'board'), style: { ...buttonStyle(), background: BRAND.surface } }, viewMode === 'board' ? '列表视图' : '看板视图') : null)),
          section === 'tasks' && !legacyLocalOnly ? h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', color: BRAND.inkMuted, fontSize: '11px' } },
              h('span', null, '从常用任务开始：'), templates.map(template => h('button', { key: template.id, type: 'button',
                onClick: () => openTemplate(template.id), disabled: !createAgents.length, style: { ...buttonStyle(), background: BRAND.surface } }, `${template.label} · ${template.time}`))) : null),

        scope === 'local' && !legacyLocalOnly ? h('details', { style: { display: 'grid', gap: '10px', marginBottom: '14px', border: '.5px solid ' + BRAND.border, borderRadius: '12px', background: BRAND.surface } },
          h('summary', { style: { cursor: 'pointer', padding: '11px 14px', color: BRAND.ink, fontWeight: 500, fontSize: '12px' } }, `DSH 原生会话自动化 ${nativeTasks.length} · 展开查看`),
          h('div', { style: { display: 'grid', gap: '10px', padding: '0 14px 14px' } },
            h('span', { style: { color: BRAND.inkMuted, fontSize: '11px' } }, '由对话中的 schedule_create 创建；与 Host Agent 自动化分开存储。'),
            nativeTasks.length ? nativeTasks.map(task => h('div', { key: `${task.sessionId}-${task.id}`, style: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 150px 120px', gap: '12px', alignItems: 'center', border: '.5px solid ' + BRAND.border, borderRadius: '10px', padding: '10px 12px' } },
              h('div', null, h('strong', { style: { color: BRAND.ink, fontSize: '12px' } }, task.title || '未命名任务'), h('div', { style: { color: BRAND.inkMuted, fontSize: '11px', marginTop: '3px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, task.prompt || '— —')),
              h('span', { style: { color: BRAND.inkMuted, fontSize: '11px' } }, scheduleLabel({ schedule: task })),
              h(Pill, { tone: task.status === 'active' ? 'accent' : 'neutral' }, task.status === 'active' ? '已启用' : '已结束'))) :
              h('div', { style: { border: '.5px solid ' + BRAND.border, borderRadius: '10px', padding: '13px 14px', color: BRAND.inkMuted, fontSize: '12px', lineHeight: 1.6 } },
                h('strong', { style: { display: 'block', color: BRAND.ink, fontSize: '12px', marginBottom: '4px' } }, '当前会话还没有 DSH 原生自动化'),
                h('span', null, '在新会话中直接说“每天 9 点提醒我整理工作摘要”，DSH 会调用 schedule_create；创建后刷新本页即可看到任务。')))) : null,
        detailPanel,
        section === 'history' && historyStatus === 'ready' && historyFailures ? h('div', { role: 'alert', style: { color: BRAND.danger, fontSize: '12px', marginBottom: '12px' } }, `${historyFailures} 个任务的执行记录读取失败，当前记录可能不完整。请刷新重试。`) : null,
        section === 'history' ? (historyStatus === 'error' ? h(EmptyState, { icon: '!', illustration: embedded ? 'load' : undefined, title: '执行记录暂时无法读取', detail: '请检查云端连接后重试。', action: retryButton }) : historyStatus === 'loading' ? h(EmptyState, { icon: '·', title: '正在读取执行记录', detail: '读取当前执行位置的任务历史。' }) : !visibleHistory.length ? h(EmptyState, embedded ? { ...emptyCloud, action: clearSearch } : { icon: '◷', title: '暂无执行记录', detail: visibleTasks.length ? '任务尚未执行，或调整筛选条件。' : '调整搜索或 Agent 筛选条件。' }) : occurrenceTable(visibleHistory.slice(0, 100))) : (!visibleTasks.length ? h(EmptyState, embedded ? { ...emptyCloud, action: clearSearch } : { icon: '◷', title: tasks.length ? '没有匹配的自动化' : '还没有自动化', detail: tasks.length ? (embedded ? '调整搜索条件。' : '调整搜索或 Agent 筛选条件。') : legacyLocalOnly ? '暂无本地 Agent 已有的自动化任务。' : agents.length ? scope === 'cloud' ? '计划使用触发时的云端部署版本；调度就绪后可创建。' : '可以在这里创建计划。计划绑定到 Agent，执行时使用其当前 Revision；也可以先用上面的常用任务模板。' : scope === 'cloud' ? '先将本地 Agent 部署到云端，再创建云端计划。' : '先创建一个 Agent，自动化才有可执行目标。' }) : viewMode === 'list' ? h('div', { className: 'studio-rows', style: { display: 'grid', gap: '10px' } }, pagedTasks.map(taskCard)) : h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '12px' } }, taskGroups.map(group => {
          const items = visibleTasks.filter(task => taskStatus(task) === group.id);
          const pageItems = pagedTasks.filter(task => taskStatus(task) === group.id);
          return h('section', { key: group.id, style: { display: 'grid', alignContent: 'start', gap: '10px', minWidth: 0 } }, h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0 2px', color: BRAND.inkMuted, fontSize: '12px', fontWeight: 500 } }, h('span', null, group.label), h('span', null, String(items.length))), pageItems.length ? pageItems.map(taskCard) : h('div', { style: { border: '.5px solid ' + BRAND.border, borderRadius: '12px', padding: '18px', color: BRAND.inkMuted, fontSize: '12px', textAlign: 'center' } }, group.id === 'scheduled' && !legacyLocalOnly ? '新建任务，安排下一次执行' : '暂无任务'));
        }))),
        section === 'tasks' && visibleTasks.length > (embedded ? taskPageSize : 0) ? h(OperationalPager, { page: taskPage, pageSize: taskPageSize, total: visibleTasks.length, onChange: setTaskPage }) : null,
        message ? h('div', { role: 'status', style: { marginTop: '12px', color: BRAND.accentStrong, fontSize: '12px' } }, message) : null,
        error ? h('div', { role: 'alert', style: { marginTop: '12px', color: BRAND.danger, fontSize: '12px' } }, error) : null,
      ) : null);
  }
  return { useAutomationOccurrences, AutomationPage };
}
