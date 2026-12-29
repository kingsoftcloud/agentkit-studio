import { reportFailure } from './action-error.mjs';
import { needsTemplateInput } from '../../../packages/expert-catalog/src/client.mjs';

export const labels = { team: '专家团', agent: '专家', mcp: '连接器', skill: '技能' };
export const reference = item => ({
  id: item.id, digest: item.digest, version: item.version, ...(item.catalogId && { catalogId: item.catalogId }),
});

// Installation and configuration work on stock DSH. Starting a conversation
// from an installed resource also needs its companion agent's preset.
export function requiresAgentPreset(item) {
  return item.kind === 'agent' || item.kind === 'team' ||
    Boolean(item.starter && item.installed && item.installedStatus === 'ready');
}

export function actionLabel(item) {
  if (item.kind === 'agent') return item.instantiated ? '打开对话' : '使用专家';
  if (item.kind === 'team') return '使用专家团';
  if (item.installed && item.installedStatus === 'ready') return item.starter ? '打开对话' : '前往管理';
  if (item.kind === 'skill') return '安装技能';
  return item.installed || item.requiresConfiguration ? '配置连接' : '连接';
}

// Cards, detail buttons and example prompts all go through the same Host workflows.
// A prompt only becomes an editable draft. Sending it stays with the user.
export function createLibraryAction({ ui, hostRemote, actions }) {
  const { createElement: h, useRef, useEffect, useState } = ui.React;
  function useLibraryAction({ onTeamReady, onManage, onCustomize, mark }) {
    const [detail, setDetail] = useState(null);
    const [setup, setSetup] = useState(null);
    const [bindings, setBindings] = useState({});
    const [progress, setProgress] = useState(null);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [connection, setConnection] = useState(null);
    const active = useRef(true);
    const lock = useRef(false);
    const attempt = useRef({});
    useEffect(() => {
      active.current = true;
      return () => { active.current = false; };
    }, []);
    useEffect(() => {
      if (!notice) return;
      const timer = setTimeout(() => setNotice(''), 4000);
      return () => clearTimeout(timer);
    }, [notice]);

    function open(item) {
      if (lock.current) return;
      setDetail(item);
      setSetup(null);
      setBindings({});
      setError('');
      setNotice('');
    }
    function update(item, attributes) {
      mark(item, attributes);
      setDetail(prev => prev?.id === item.id ? { ...prev, ...attributes } : prev);
    }
    async function workflow(item, payload) {
      const fingerprint = JSON.stringify(payload);
      if (attempt.current.fingerprint !== fingerprint) attempt.current = { fingerprint, requestId: crypto.randomUUID() };
      const result = await hostRemote.runTemplateWorkflow({ ...payload, requestId: attempt.current.requestId },
        status => { if (active.current) setProgress({ ...status, id: item.id }); });
      attempt.current = {};
      return result;
    }
    async function connect(item, draft) {
      const preset = await hostRemote.prepareTemplateResource(reference(item));
      if (!active.current) return false;
      const { server, displayName, description, catalogRef } = preset;
      // Only a new, credential-free HTTPS endpoint can take the short path.
      if (preset.resourceId || item.requiresConfiguration || item.authType !== 'none' ||
          preset.authorizationRequired || preset.requiredCredentials?.length || preset.setupReasons?.length ||
          server?.transport === 'stdio' || !/^https:\/\//i.test(server?.endpointUrl) || Object.keys(server.envRefs || {}).length) {
        setDetail(null);
        setConnection({ item, preset, draft });
        return false;
      }
      const saved = await hostRemote.createMcpResource({ displayName, description, catalogRef, server, logo: preset.logo });
      update(item, { installed: true, installedStatus: saved.status || 'pending' });
      try { await hostRemote.probeMcpResource(saved.resourceId); }
      catch (reason) {
        setDetail(null);
        setConnection({ item, preset: { ...preset, ...saved }, draft, failure: reason.message });
        return false;
      }
      update(item, { installed: true, installedStatus: 'ready' });
      return true;
    }
    async function use(item, draft = '', choices = {}, mode = 'start') {
      if (lock.current) return;
      lock.current = true;
      setError('');
      setNotice('');
      setProgress({ id: item.id, label: '正在准备' + item.name });
      try {
        const isResource = item.kind === 'mcp' || item.kind === 'skill';
        const ready = item.installed && item.installedStatus === 'ready';
        if (isResource && !ready) {
          if (item.kind === 'mcp') {
            if (!await connect(item, draft)) return;
          } else {
            // An existing companion can outlive an uninstall. Reinstall the
            // requested Skill before opening that conversation again.
            await workflow(item, { kind: 'install-skill', ref: reference(item) });
            update(item, { installed: true, installedStatus: 'ready' });
            item = { ...item, installed: true, installedStatus: 'ready' };
          }
          if (!draft || !item.starter) {
            setNotice(item.name + (item.kind === 'skill' ? ' 已安装' : ' 已连接'));
            return;
          }
        }
        if (!active.current) return;
        if (isResource && !item.starter) { onManage(item.kind); return; }
        const ref = reference(isResource ? { ...item.starter, catalogId: item.catalogId } : item);
        if (mode === 'customize') {
          const seed = await workflow(item, { kind: 'prepare', ref });
          if (active.current) { setDetail(null); onCustomize(seed); }
          return;
        }
        if (mode === 'configure') {
          const plan = await hostRemote.planTemplateSummon({ ref, configure: true, bindings: choices });
          setBindings({ ...choices, modelId: plan.modelId });
          setSetup({ plan, draft });
          return;
        }
        const team = item.kind === 'team';
        const result = await workflow(item, { ref, bindings: choices, ...(team && { kind: 'summon-team' }) });
        if (!active.current) return;
        if (result.status === 'needs-input') {
          setDetail(item);
          setSetup({ plan: result.plan, role: result.role, draft });
          setBindings({ ...choices, modelId: result.plan.modelId });
          return;
        }
        if (team) {
          setDetail(null);
          await onTeamReady(result.team, draft);
          return;
        }
        if (item.kind === 'agent') update(item, { instantiated: { agentId: result.agent.metadata.id } });
        if (item.kind === 'skill') update(item, { installed: true, installedStatus: 'ready' });
        setProgress({ id: item.id, label: '正在打开对话' });
        await actions.bindAgent({ agentId: result.agent.metadata.id, prompt: draft, throwOnError: true });
        setDetail(null);
      } catch (reason) {
        if (active.current) {
          setDetail(old => old || item);
          setError(reason.code === 'TEMPLATE_CANCELLED' ? '已取消，可重新尝试。' : reason.message || '暂时无法使用，请重试。');
        }
      } finally {
        lock.current = false;
        if (active.current) setProgress(null);
      }
    }

    async function cancel() {
      try { await hostRemote.cancelTemplateWorkflow(progress.requestId); }
      catch (reason) { reportFailure(ui.showError, setError, reason.message); }
    }
    const editor = connection && h(ui.McpResourceDialog, {
      resource: connection.preset, initialError: connection.failure, onClose: () => setConnection(null),
      onCreated: saved => update(connection.item, { installed: true, installedStatus: saved.status }),
      onProbed() {
        const { item, draft } = connection;
        const status = { installed: true, installedStatus: 'ready' };
        update(item, status);
        if (draft && item.starter) void use({ ...item, ...status }, draft);
        else setNotice(item.name + ' 已连接');
      },
    });
    return {
      detail, open, use, error, notice, progress, cancel, editor, setup, bindings, setBindings,
      setPlan(change) { setSetup(prev => prev && { ...prev, plan: change(prev.plan) }); },
      pending: needsTemplateInput(setup?.plan, bindings),
    };
  }
  return useLibraryAction;
}
