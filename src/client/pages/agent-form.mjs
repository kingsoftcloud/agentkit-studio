import { reportFailure } from '../components/action-error.mjs';
import { boundModelIds, isNativeModelProfileId } from '../../model-route.mjs';
import { authoringResources } from './agent-authoring-resources.mjs';
import { externalLink, KSYUN_API_KEY_URL } from '../components/external-link.mjs';
import { KSXC_CHANGED } from './ksxc-settings.mjs';
import { ksxcAuthoringAccess, ksxcGatewayReachable } from '../dsh/ksxc-visibility.mjs';
import { STAR_HARNESS_CHANGED } from './star-harness.mjs';
import { memorySourceContext, readAgentMemoryConfig, writeAgentMemoryConfig, validateAgentMemoryConfig, memoryRequiresCloudBinding, clampInt, clampFloat, MEMORY_WRITE_MODES, MEMORY_ROLLOUTS, MEMORY_PROVIDER_CLOUD } from '../state/agent-memory-config.mjs';
import { createNativeRoleFields, readNativeRoleDrafts, validateNativeRoleDrafts } from './native-role-fields.mjs';
import { nativeDefaultToolsFromCatalog } from '../../native-capability-defaults.mjs';
import { draftIdError, STUDIO_DEFAULT_AUTHORING_RUNTIME } from '../../authoring-defaults.mjs';
import { NATIVE_AGENT_POLICY_CONTRACT, normalizeNativeAgentPolicy } from '../../native-agent-policy.mjs';
import { NATIVE_CAPABILITY_PRESETS, nativeCapabilitySummary } from '../state/native-capabilities.mjs';
import { createFormKit } from '../components/form-kit.mjs';
import { agentIcon } from '../components/agent-table.mjs';
import { DEPLOYMENT_SPEC_GROUPS, DEPLOYMENT_STORAGE } from './delivery.mjs';
import { createKsxcCloudAuthForm, emptyKsxcCredentials, ksxcCredentialFields } from '../components/ksxc-credentials.mjs';
import { KSXC_CLOUD_WPS_AUTH, KSXC_ENV_AUTH } from '../../ksxc-auth-env.mjs';
import { RUNTIME_DESCRIPTIONS } from '../theme.mjs';

const STARFLOW_SOURCE = '通过星流 API-Key 选择';
const runtimeSetupHint = type => type === 'ksxc' ? '在 Studio 设置中安装并启用 KSXC' : '在插件页安装并启用 StarOrigin Harness';
const NATIVE_TOOL_HELP = 'Native 自动配备可用的文件、命令和网页工具，Agent 按需调用；写入与命令仍遵循会话审批，企业资源按授权使用。';
const POLICY_HELP = '工作区模式下，已确认在工作区内的普通写入随会话授权。严格和自定义规则可要求额外审批，宿主仍可拒绝操作。';
const RECALL_HELP = '本地按词项覆盖率检索，置信度非语义相关度；关闭后不再自动召回已有事实。';
const FLUSH_HELP = '压缩前刷新在上下文压缩前提取记忆候选；轮次后刷新在本轮完成后提取当前用户消息中的候选。实际写入由写入方式与开关决定。';
const EXTRACTION_HELP = '按累计的新对话提炼长期事实与偏好，会产生额外模型用量，每个任务最多调用 5 次。需选择候选写入、轮次后刷新和评估或实际写入；运行与子任务面板可查看状态和额外用量。';
const ROLLOUT_DESC = { shadow: '仅评估候选策略，不写入记忆库。', enabled: '实际写入本地记忆库，请确认后再开启。', off: '不写入记忆库，已写入事实仍可召回。' };

// Labels are presentation only. Never identify or bind a model by its name.
function distinguishModels(models) {
  const counts = values => {
    const result = new Map();
    for (const value of values) result.set(value, (result.get(value) || 0) + 1);
    return result;
  };
  const names = models.map(item => item.displayName || item.name || item.resourceId);
  const namesCount = counts(names);
  const labels = models.map((item, index) => {
    const name = names[index];
    const source = item.contract?.connectionName || item.source;
    return namesCount.get(name) > 1 && source ? name + ' · ' + source : name;
  });
  const labelsCount = counts(labels);
  return models.map((item, index) => ({
    ...item, displayName: labelsCount.get(labels[index]) > 1 ? labels[index] + ' · ' + item.resourceId : labels[index],
  }));
}

export function createAgentForm({
  ui: { showError, React, BRAND, ALLOWED_RUNTIME_TYPES, RUNTIME_LABELS, buttonStyle, inputStyle, SectionHeading, PlatformResourcePicker },
  hostRemote, actions, window
}) {
  const { createElement: h, useState, useEffect, Fragment } = React;
  const kit = createFormKit({ React });
  const { Section: FormSection, Row: FormRow, Field, Input, TextArea, Select, Switch, Choice, CheckCard, Button, Note: FormNote, Collapsible, Summary, HelpTip } = kit;
  const Section = (props, ...children) => FormSection(props, h('div', { className: 'studio-panel af-config-panel' }, ...children));
  const Row = ({ help, title, ...props }, ...children) => FormRow({ ...props, title: help ? h('span', { title: help }, title) : title, className: 'af-row studio-srow' }, ...children);
  const Note = (props, ...children) => FormNote({ title: children.every(child => typeof child === 'string') ? children.join('') : undefined, ...props }, ...children);
  const nativeRoleFields = createNativeRoleFields({ React, kit });
  const KsxcCloudAuthForm = createKsxcCloudAuthForm({ React, showError, hostRemote });
  function AgentCreatePage({ initialAgent = null, creationSeed = null, presetRuntime, layout, onBack, onCreated, onSavedForDelivery, onReload,
    allowHarnessRuntime = false, oneClickPublication = false, quickExpert = false, personalExpert = false, dshModel, ModelSettingsSection }) {
    const editing = Boolean(initialAgent);
    const cloudEditing = editing && ['agentengine-server', 'agentengine-managed-runtime'].includes(initialAgent?.source);
    const workbenchForm = layout === 'workbench';
    const canSaveForDelivery = !cloudEditing && (initialAgent?.metadata?.local === true || (!editing && oneClickPublication))
      && typeof onSavedForDelivery === 'function';
    const originalSpec = initialAgent?.spec || creationSeed?.spec || {};
    const requirements = creationSeed?.requirements || [];
    const templateSource = creationSeed?.templateSource || initialAgent?.metadata?.templateSource;
    const templateName = creationSeed?.name || (templateSource ? '专家模板' : undefined);
    const originalBindings = originalSpec.bindings || {};
    const bindingId = item => typeof item === 'string' ? item : item?.resourceId || item?.id;
    const idsOf = items => [...new Set((items || []).map(bindingId).filter(Boolean))];
    const [step, setStep] = useState(0);
    const [advancedOpen, setAdvancedOpen] = useState(false);
    const [useLocalModel, setUseLocalModel] = useState(() => editing && originalSpec.studioDeployment?.useLocalModel === true);
    const [deploymentSpec, setDeploymentSpec] = useState(() => {
      const current = originalSpec.studioDeployment;
      const key = current?.cpu ? `${current.cpu}:${current.memoryGiB / current.cpu}` : '';
      return DEPLOYMENT_SPEC_GROUPS.some(([, options]) => options.some(([id]) => id === key)) ? key : '2:2';
    });
    const [saving, setSaving] = useState(false);
    const [formError, setError] = useState('');
    const [catalogError, setCatalogError] = useState('');
    const error = formError || catalogError;
    const [conflict, setConflict] = useState(false);
    const [catalogStatus, setCatalogStatus] = useState('loading');
    const [catalog, setCatalog] = useState({ model: [], tool: [], mcp: [], skill: [] });
    const [selectedModels, setSelectedModels] = useState(() => boundModelIds(originalBindings));
    const [selectedModel, setSelectedModel] = useState(selectedModels[0] || '');
    const [selectedTools, setSelectedTools] = useState(idsOf(originalBindings.tools));
    const [mcpKeys, setMcpKeys] = useState({});
    const [selectedMcp, setSelectedMcp] = useState(idsOf(originalBindings.mcpServers));
    const [selectedSkills, setSelectedSkills] = useState(idsOf(originalBindings.skills));
    const [platformBindings, setPlatformBindings] = useState(originalBindings.plugins || []);
    const initialRuntime = originalSpec.runtime?.type || (editing ? 'dsh-native' : presetRuntime || STUDIO_DEFAULT_AUTHORING_RUNTIME);
    const [memoryConfig, setMemoryConfig] = useState(() => readAgentMemoryConfig({ spec: originalSpec, runtime: initialRuntime, cloudEditing, creationSeed, editing }));
    const updateMemory = patch => setMemoryConfig(previous => ({ ...previous, ...patch }));
    const memoryEnabled = memoryConfig.enabled;
    const [taskPrompt, setTaskPrompt] = useState(originalSpec.instructions?.task || '');
    const [nativeRoles, setNativeRoles] = useState(() => initialRuntime === 'harness' && !cloudEditing ? readNativeRoleDrafts(originalSpec) : []);
    const [policy, setPolicy] = useState(originalBindings.nativeAgentPolicy?.mode || originalBindings.policyTemplate || 'loose');
    const [policyRules, setPolicyRules] = useState(() => JSON.stringify(originalBindings.nativeAgentPolicy?.rules || originalBindings.policyRules || {}, null, 2));
    const [form, setForm] = useState({
      id: initialAgent?.metadata?.slug || initialAgent?.metadata?.id || '', name: initialAgent?.metadata?.name || creationSeed?.name || (workbenchForm ? '' : '我的第一个 Agent'), runtime: initialRuntime,
      description: originalSpec.description || creationSeed?.description || '', prompt: originalSpec.instructions?.system || '', template: 'blank',
    });
    const [starHarnessReady, setStarHarnessReady] = useState(false);
    useEffect(() => {
      if (editing || allowHarnessRuntime || !hostRemote.starHarnessStatus) return;
      let controller;
      const load = () => {
        controller?.abort();
        const request = controller = new AbortController();
        hostRemote.starHarnessStatus({ includeWorkspaces: false }, request.signal).then(status => {
          if (!request.signal.aborted) setStarHarnessReady(status?.canCreate === true);
        }, () => { if (!request.signal.aborted) setStarHarnessReady(false); });
      };
      load();
      window?.addEventListener(STAR_HARNESS_CHANGED, load);
      return () => {
        controller?.abort();
        window?.removeEventListener(STAR_HARNESS_CHANGED, load);
      };
    }, [editing, allowHarnessRuntime]);
    const [ksxcReady, setKsxcReady] = useState(false);
    const [ksxcGateway, setKsxcGateway] = useState({ checked: false, reachable: false });
    const [ksxcRevision, refreshKsxc] = useState(0);
    const { canConfigureKsxcEnvironment, serverEnvironment } = ksxcAuthoringAccess(hostRemote, window);
    const [ksxcAuthMode, setKsxcAuthMode] = useState(() => {
      if (originalSpec.runtime?.type === 'ksxc' && originalSpec.runtime.authMode) return originalSpec.runtime.authMode;
      return presetRuntime === 'ksxc' && serverEnvironment ? KSXC_ENV_AUTH : 'wps';
    });
    const [ksxcCredentials, setKsxcCredentials] = useState(emptyKsxcCredentials);
    // Only persisted fields count. Opening a section or loading catalogue
    // defaults must not turn an untouched form into an unsaved edit.
    const fields = { form, deploymentSpec, useLocalModel, selectedMcp, selectedSkills, platformBindings, memoryConfig,
      taskPrompt, nativeRoles, policy, policyRules, ksxcAuthMode };
    const [initialFields] = useState(fields);
    const choices = { selectedModel, selectedModels, selectedTools };
    const [initialChoices, setInitialChoices] = useState(null);
    const rememberChoices = () => setInitialChoices(previous => previous || choices);
    const changeTools = update => { rememberChoices(); setSelectedTools(update); };
    const leave = async (reload = false) => {
      if (saving) return;
      const dirty = Object.values(ksxcCredentials).some(Boolean)
        || JSON.stringify(fields) !== JSON.stringify(initialFields)
        || (initialChoices && JSON.stringify(choices) !== JSON.stringify(initialChoices));
      if (dirty && !(await actions.confirm({
        title: '放弃未保存的改动？', danger: true, cancelLabel: '继续编辑',
        detail: reload ? '读取最新版本后，当前改动将丢失。' : '离开后，当前改动将丢失。',
        confirmLabel: reload ? '放弃并重新读取' : '放弃改动',
      }))) return;
      if (reload) onReload();
      else onBack();
    };
    const [ksxcModelRequest, setKsxcModelRequest] = useState(() => editing && !cloudEditing && originalSpec.runtime?.authMode === KSXC_ENV_AUTH
      ? { agentId: initialAgent.metadata.id } : null);
    const [simple, setSimple] = useState(quickExpert);
    const [addingModel, setAddingModel] = useState(false);
    const selectedKsxcAuth = ksxcAuthMode;
    const localKsxc = !cloudEditing && form.runtime === 'ksxc';
    const useKsxcEnvironment = localKsxc && selectedKsxcAuth === KSXC_ENV_AUTH;
    const useCloudWps = localKsxc && selectedKsxcAuth === KSXC_CLOUD_WPS_AUTH;
    const useCloudKsxc = useKsxcEnvironment || useCloudWps;
    const cloudAuthUnavailable = useCloudKsxc && (!canConfigureKsxcEnvironment || (useCloudWps && !hostRemote.ksxcCloudWpsModels));
    const loadKsxcEnvironment = () => setKsxcModelRequest({
      ...(editing ? { agentId: initialAgent.metadata.id } : {}),
      ...(ksxcCredentials.token ? { credentials: ksxcCredentials } : {}),
    });
    const refreshModels = useKsxcEnvironment ? loadKsxcEnvironment : () => refreshKsxc(value => value + 1);
    const clearKsxcModels = () => {
      setKsxcModelRequest(null);
      setCatalog(current => ({ ...current, model: [] }));
      setSelectedModel('');
      setSelectedModels([]);
      setCatalogError('');
    };
    const localKsxcEditing = editing && localKsxc;
    useEffect(() => {
      const changed = () => refreshKsxc(value => value + 1);
      window?.addEventListener(KSXC_CHANGED, changed);
      window?.addEventListener('agentkit-studio:model-credential-changed', changed);
      return () => {
        window?.removeEventListener(KSXC_CHANGED, changed);
        window?.removeEventListener('agentkit-studio:model-credential-changed', changed);
      };
    }, []);
    useEffect(() => {
      if (!editing || localKsxcEditing) {
        if (!hostRemote.ksxcStatus) return;
        const controller = new AbortController();
        hostRemote.ksxcStatus(controller.signal).then(value => {
          if (controller.signal.aborted) return;
          setKsxcReady(value.release?.ready === true);
          setKsxcGateway({ checked: true, reachable: ksxcGatewayReachable(value, window) });
        }, () => {
          if (!controller.signal.aborted) {
            setKsxcReady(false);
            setKsxcGateway({ checked: true, reachable: false });
          }
        });
        return () => controller.abort();
      }
    }, [editing, localKsxcEditing, ksxcRevision]);
    const creatableRuntime = type => type === 'ksxc' ? editing || useCloudKsxc || (ksxcReady && ksxcGateway.reachable) : type !== 'harness' || editing || allowHarnessRuntime || starHarnessReady;
    const selectableRuntime = type => creatableRuntime(type) || type === 'ksxc' && canConfigureKsxcEnvironment;
    const runtimeOptions = [
      ...ALLOWED_RUNTIME_TYPES.filter(type => (type !== 'ksxc' || editing || serverEnvironment || ksxcGateway.reachable)
        && (!selectableRuntime(type) || !creationSeed?.runtimes || creationSeed.runtimes.includes(type))).map(runtimeType => ({ runtimeType, displayName: RUNTIME_LABELS[runtimeType] })),
      // A cloud Agent's server-owned framework is not a local authoring
      // runtime option, but it must remain visible while editing.
      ...(cloudEditing && form.runtime && !ALLOWED_RUNTIME_TYPES.includes(form.runtime)
        ? [{ runtimeType: form.runtime, displayName: `${form.runtime} · AgentEngine Server` }]
        : []),
    ];
    const runtimeLabel = runtimeOptions.find(item => item.runtimeType === form.runtime)?.displayName || form.runtime;
    const ksxcCreationUnavailable = !editing && form.runtime === 'ksxc' && !useCloudKsxc && ksxcGateway.checked && !ksxcGateway.reachable;
    const templates = [['blank', '通用助手', '通用问答起点，可自由修改提示词。', '你是一个可靠的通用助手，请直接回答用户问题；信息不足时先提出澄清问题。'], ['research', '研究助手', '适合资料检索、分析和带来源输出。', '你是研究助手。先明确问题与范围，优先使用已绑定的检索资源验证事实；回答给出来源，区分确认事实与推测。缺少资源或证据时直接说明，不得编造引用。']];
    const chooseTemplate = value => setForm(previous => {
      const next = templates.find(item => item[0] === value), old = templates.find(item => item[0] === previous.template);
      return { ...previous, template: value,
        name: !previous.name.trim() || previous.name === '我的第一个 Agent' || previous.name === old?.[1] ? next[1] : previous.name,
        description: !previous.description.trim() || previous.description === old?.[2] ? next[2] : previous.description,
        prompt: !previous.prompt.trim() || previous.prompt === old?.[3] ? next[3] : previous.prompt };
    });
    const steps = ['基本信息', '绑定能力', '策略与确认'];
    const update = (key, value) => {
      if (key === 'runtime' && value !== form.runtime) setUseLocalModel(false);
      setForm(previous => ({ ...previous, [key]: value }));
    };

    useEffect(() => {
      if (form.runtime === 'dsh-native' && !editing) setSelectedTools([]);
    }, [form.runtime, cloudEditing]);

    useEffect(() => {
      let alive = true;
      const request = new AbortController();
      setCatalogError('');
      if (cloudEditing) {
        setCatalogStatus('ready');
        setCatalog({ model: [], tool: [], mcp: [], skill: [] });
        return () => { alive = false; };
      }
      setCatalogStatus('loading');
      const readModels = () => {
        if (cloudAuthUnavailable) return null;
        if (useKsxcEnvironment) return ksxcModelRequest && hostRemote.ksxcEnvironmentModels(ksxcModelRequest, request.signal);
        if (useCloudWps) return hostRemote.ksxcCloudWpsModels(request.signal);
        if (localKsxc) return hostRemote.ksxcModels(request.signal);
        if (form.runtime === 'codex') return hostRemote.codexModels();
        return authoringResources(hostRemote, 'model', form.runtime, request.signal);
      };
      Promise.allSettled([
        readModels(),
        hostRemote.resources({ kind: 'tool', runtimeType: form.runtime }),
        authoringResources(hostRemote, 'mcp', form.runtime, request.signal),
        authoringResources(hostRemote, 'skill', form.runtime, request.signal),
      ])
        .then(results => {
          if (!alive) return;
          const next = {};
          ['model', 'tool', 'mcp', 'skill'].forEach((kind, index) => {
            next[kind] = results[index]?.status === 'fulfilled' && Array.isArray(results[index].value?.items)
              ? results[index].value.items : [];
          });
          next.mcpWarning = results[2].status === 'rejected' ? 'MCP 目录读取失败，请刷新后重试' : results[2].value?.warnings?.[0]?.message;
          next.model = distinguishModels(next.model);
          setCatalog(next);
          if (!editing && form.runtime === 'harness' && !Object.hasOwn(originalBindings, 'tools'))
            setSelectedTools(nativeDefaultToolsFromCatalog(next.tool));
          const directory = results[0]?.value;
          const defaultId = directory?.defaultProfileId || directory?.defaultModel || next.model[0]?.resourceId || '';
          const listed = id => next.model.some(item => item.resourceId === id);
          if (form.runtime === 'ksxc') {
            setSelectedModel(current => listed(current) ? current
              : editing && results[0]?.status === 'rejected' ? current
                : editing ? '' : useKsxcEnvironment ? directory?.defaultModel || '' : defaultId);
            setSelectedModels([]);
          } else {
            // Older drafts could store a model wire ID instead of a profile.
            // Never infer a replacement connection from a label or a stale ID.
            const restore = id => {
              if (!id || isNativeModelProfileId(id) || next.model.some(item => item.contract?.profileId === id)) return id;
              // Match models.profile(): configured wire names take precedence
              // over a same-named entry on the default gateway.
              const configured = next.model.find(item => item.contract?.profileId && item.contract.model === id);
              if (configured) return configured.resourceId;
              return id === 'default' ? directory?.legacyDefaultProfileId || id : id;
            };
            setSelectedModel(current => {
              const restored = restore(current);
              return restored && (editing || useLocalModel || listed(restored)) ? restored : defaultId;
            });
            setSelectedModels(current => {
              const restored = [...new Set(current.map(restore))];
              if (editing || useLocalModel) return restored;
              const valid = restored.filter(listed);
              return valid.length ? valid : (defaultId ? [defaultId] : []);
            });
          }
          if (next.model.length) setCatalogStatus('ready');
          else {
            setCatalogStatus('error');
            if (form.runtime === 'harness' && results[0]?.status === 'fulfilled') {
              setCatalogError('请先在「设置 → 模型」中添加或启用模型，再刷新列表。');
              return;
            }
            const message = results[0]?.reason?.message;
            if (cloudAuthUnavailable) setCatalogError('当前连接无法读取此 Agent 的云端 KSXC 认证，请切换回原环境。');
            else if (useKsxcEnvironment && !ksxcModelRequest || localKsxcEditing && !useCloudKsxc && !ksxcGateway.reachable) setCatalogError('');
            else if (useCloudWps && message) setCatalogError('请确认已在「设置 → 模型 → 提供商 → KSXC → 托管 Agent」连接 WPS，并刷新企业模型目录。');
            else setCatalogError(message || (localKsxc ? '这个 KSXC 账号还没有可用模型。' : '模型资源目录读取失败'));
          }
        });
      return () => { alive = false; request.abort(); };
    }, [form.runtime, ksxcRevision, useKsxcEnvironment, useCloudWps, cloudAuthUnavailable, ksxcModelRequest]);

    const boundKinds = platformBindings.filter(item => item.enabled !== false).map(item => item?.config?.binding?.resource?.kind);
    const selectedCounts = { model: selectedModel ? 1 : 0, tool: selectedTools.length, mcp: selectedMcp.length, skill: selectedSkills.length };
    const capabilities = nativeCapabilitySummary({ tools: selectedTools, mcp: selectedMcp, skills: selectedSkills });
    const capabilitySummary = () => form.runtime === 'harness' && !cloudEditing ? h('section', { 'aria-label': 'Native 能力范围', className: 'af-stack', style: { margin: '0 0 12px' } },
      h('p', { className: 'af-note', style: { margin: 0 } }, capabilities.text),
      capabilities.names.length ? h('p', { className: 'af-note', style: { margin: 0, overflowWrap: 'anywhere' } }, capabilities.names.join('、')) : null,
      h('p', { className: 'af-note', style: { margin: 0 } }, capabilities.hint)) : null;
    const memoryCtx = memorySourceContext({ runtime: form.runtime, cloudEditing, creationSeed });
    const effectiveMemorySource = memoryCtx.canLocal ? memoryConfig.source : 'cloud';
    // A harness Agent using local-default memory satisfies a template's
    // memory-instance requirement through the local store, not a cloud binding.
    const localMemorySatisfiesMemoryRequirement = memoryCtx.canLocal && memoryConfig.enabled && effectiveMemorySource !== 'cloud';
    const missingRequirements = requirements.filter(item => item.required && !(boundKinds.includes(item.kind) || selectedCounts[item.kind] >= (item.count || 1) || (item.kind === 'memory-instance' && localMemorySatisfiesMemoryRequirement)));
    const memoryInstanceBound = boundKinds.includes('memory-instance');
    const requiresCloudBinding = memoryRequiresCloudBinding({ state: { ...memoryConfig, source: effectiveMemorySource }, ctx: memoryCtx, memoryInstanceBound });
    const memoryBindingOk = !memoryEnabled || !requiresCloudBinding || memoryInstanceBound;
    const bindingReady = !missingRequirements.length && memoryBindingOk;
    const hasKsxcInput = ksxcCredentials.token || (editing && ksxcModelRequest?.agentId && catalogStatus === 'ready'
      && !ksxcCredentials.baseUrl && !ksxcCredentials.companyCode);
    const idError = editing || workbenchForm ? '' : draftIdError(form.id);
    const chosenModel = catalog.model.find(item => item.resourceId === selectedModel);
    const modelReady = catalogStatus === 'ready' && Boolean(chosenModel) && !chosenModel.disabled;
    const missingModels = catalogStatus === 'ready' ? selectedModels.filter(id =>
      id !== selectedModel && !catalog.model.some(item => item.resourceId === id)) : [];
    const canNext = !idError && !cloudAuthUnavailable && creatableRuntime(form.runtime) && (!useKsxcEnvironment || hasKsxcInput) && (step === 0
      ? Boolean(form.name.trim())
      : cloudEditing || (modelReady && bindingReady));
    const canSaveWorkbench = canNext && (cloudEditing || (Boolean(form.prompt.trim()) && modelReady));
    const showAdvanced = step => { setStep(step); if (workbenchForm) setAdvancedOpen(true); };

    const protectedMcps = catalog.mcp.filter(item => selectedMcp.includes(item.resourceId) &&
      item.catalog === 'custom-mcp' && item.credentialRef);
    const create = async (saveForDelivery = false) => {
      if (idError) { setStep(0); return; }
      if (!creatableRuntime(form.runtime)) { setError(`请先${runtimeSetupHint(form.runtime)}。`); setStep(0); return; }
      if (workbenchForm && !cloudEditing && form.runtime !== 'ksxc' && useLocalModel && !localModelReady) {
        setError('请为云端选择已配置 API Key 的本机模型，或关闭「使用本机模型连接」。');
        return;
      }
      if (!cloudEditing && !bindingReady) { setError(requiresCloudBinding && !memoryInstanceBound ? '启用云记忆前，请选择记忆库。' : (missingRequirements.map(item => item.label).join('、') || '启用长期记忆前请选择记忆库')); showAdvanced(1); return; }
      const memoryValidation = validateAgentMemoryConfig({ ...memoryConfig, source: effectiveMemorySource });
      if (!memoryValidation.ok) { setError(memoryValidation.errors.map(item => item.message).join('；')); showAdvanced(2); return; }
      if (form.runtime === 'harness' && !cloudEditing) {
        const roleError = validateNativeRoleDrafts(nativeRoles, { defaultModelId: selectedModel,
          modelIds: selectedModels.length ? selectedModels : [selectedModel],
          toolIds: selectedTools, hasMcp: selectedMcp.length > 0, toolResources: catalog.tool });
        if (roleError) { setError(roleError); showAdvanced(2); return; }
      }
      let boundPolicy = null;
      if (form.runtime === 'harness' && !cloudEditing) {
        try { boundPolicy = normalizeNativeAgentPolicy({ contract: NATIVE_AGENT_POLICY_CONTRACT, mode: policy,
          rules: policy === 'custom' ? JSON.parse(policyRules) : {} }); }
        catch { setError('自定义权限规则必须是 JSON 对象：工具名对应 inherit、ask 或 deny。'); showAdvanced(2); return; }
      }
      if (saving || !form.name.trim() || (workbenchForm && !canSaveWorkbench)
        || (!cloudEditing && !modelReady)) return;
      setSaving(true); setError(''); setConflict(false);
      const slug = form.id.trim();
      try {
        if (protectedMcps.some(item => !item.configured && !mcpKeys[item.credentialRef]?.trim())) {
          showAdvanced(1);
          throw new Error('请填写自定义 MCP 的访问凭证或取消绑定');
        }
        for (const item of protectedMcps) {
          const value = mcpKeys[item.credentialRef]?.trim();
          if (value) await hostRemote.putCredential(item.credentialRef, value);
        }
        const prompt = cloudEditing ? form.prompt : form.prompt.trim() || form.description.trim() || templates.find(item => item[0] === form.template)?.[3] || templates[0][3];
        // The managed Harness executes through the local host process. Its
        // runtime admission contract requires this capability explicitly;
        // without it the build can succeed but conversation-surface must
        // fail closed with PLUGIN_PERMISSION_DENIED. MCP adds its own
        // network lease. DSH Native and Codex keep the deny-by-default
        // permission set because their native loops do not need the
        // KsADK host-user capability.
        const allowedPermissions = form.runtime === 'harness'
          ? ['process:host-user', ...(selectedMcp.length ? ['network:mcp'] : [])]
          : [];
        const builtMemory = writeAgentMemoryConfig({ state: { ...memoryConfig, source: effectiveMemorySource }, originalSpec, platformBindings, runtime: form.runtime, cloudEditing, creationSeed });
        const [cpu, ratio] = deploymentSpec.split(':').map(Number);
        const spec = {
          ...originalSpec,
          ...(workbenchForm && !cloudEditing ? { studioDeployment: { cpu, memoryGiB: cpu * ratio,
            ...(useLocalModel && form.runtime !== 'ksxc' ? { useLocalModel: true } : {}) } } : {}),
          // Editing keeps an intentionally cleared description empty; the
          // placeholder default only applies to first creation.
          description: cloudEditing || editing ? form.description.trim() : form.description.trim() || '由 AgentKit Studio 本地创建',
          runtime: form.runtime === 'ksxc' && !cloudEditing
            ? { type: 'ksxc', ...(useCloudKsxc ? { authMode: selectedKsxcAuth } : {}) }
            : { ...originalSpec.runtime, type: form.runtime },
          instructions: { ...originalSpec.instructions, system: prompt, task: taskPrompt },
          security: editing ? originalSpec.security : { toolPolicy: 'deny-by-default', allowedPermissions },
          bindings: {
            ...originalBindings,
            ...(!cloudEditing ? { modelProfileId: selectedModel, modelProfileIds: form.runtime === 'ksxc' ? [selectedModel] : boundModelIds({ modelProfileId: selectedModel, modelProfileIds: selectedModels }) } : {}),
            ...(boundPolicy ? { policyTemplate: policy, nativeAgentPolicy: boundPolicy } : {}),
            tools: selectedTools.map(resourceId => (originalBindings.tools || []).find(item => item.resourceId === resourceId) || { resourceId }),
            mcpServers: selectedMcp.map(resourceId => {
              const custom = catalog.mcp.find(item => item.resourceId === resourceId && item.catalog === 'custom-mcp');
              if (custom) return { resourceId, catalog: custom.catalog,
                ...(custom.credentialRef ? { credentialRef: custom.credentialRef } : {}) };
              const existing = (originalBindings.mcpServers || []).find(item => bindingId(item) === resourceId);
              return typeof existing === 'object' ? { ...existing, resourceId } : { resourceId };
            }),
            skills: selectedSkills.map(resourceId => (originalBindings.skills || []).find(item => item.resourceId === resourceId) || { resourceId }),
            plugins: builtMemory.plugins,
          },
          memory: builtMemory.memory,
          context: builtMemory.useLocal
            ? { ...originalSpec.context, rollout: { ...originalSpec.context?.rollout, memoryWrite: builtMemory.rollout } }
            : originalSpec.context,
        };
        if (form.runtime === 'harness' && !cloudEditing) { delete spec.sub_agents; spec.subAgents = nativeRoles; }
        const environmentInput = useKsxcEnvironment && ksxcCredentials.token ? ksxcCredentials : undefined;
        const created = editing ? await hostRemote.updateAgent(initialAgent.metadata.id, spec, initialAgent.metadata.revision, form.name.trim(), environmentInput) : await hostRemote.quickAuthorAgent({
          name: form.name.trim(), ...(!workbenchForm && slug ? { slug } : {}), runtimeType: form.runtime,
          template: form.template, ...(creationSeed ? { templateSource: creationSeed.templateSource } : {}),
          description: form.description.trim() || '由 AgentKit Studio 本地创建', spec,
          ...(environmentInput ? { ksxcCredentials: environmentInput } : {}),
        });
        const metadata = created?.metadata || {};
        // A confirm-without-changes save legitimately returns the same
        // revision; only an older one means the draft moved backwards.
        if (saveForDelivery && (!metadata.id || !Number.isSafeInteger(metadata.revision)
          || (editing && (metadata.id !== initialAgent.metadata.id || metadata.revision < initialAgent.metadata.revision)))) {
          setConflict(true);
          setError('无法确认保存后的配置版本，请读取最新版本后继续部署。');
          return;
        }
        const savedId = metadata.id || created?.id || initialAgent?.metadata?.id;
        if (!savedId) throw new Error('未收到保存后的 Agent ID，请在智能体列表核对草稿');
        const saved = { id: savedId, name: metadata.name || form.name.trim(), revision: metadata.revision || 1,
          ...(metadata.slug && { slug: metadata.slug }),
          ...(metadata.templateSource && { templateSource: metadata.templateSource }),
          ...(initialAgent?.source ? { source: initialAgent.source } : {}) };
        if (saveForDelivery) onSavedForDelivery(saved);
        else onCreated(saved);
      } catch (reason) {
        if (reason?.code === 'DRAFT_ID_TAKEN' || reason?.code === 'INVALID_DRAFT_ID') setStep(0);
        setConflict(reason?.code === 'AGENT_EXPECTED_REVISION_CONFLICT');
        reportFailure(showError, setError, reason?.code === 'AGENT_EXPECTED_REVISION_CONFLICT'
          ? 'Agent 已被其他窗口更新。当前未保存的内容仍保留；读取最新版本会替换这些内容，请重新核对后保存。'
          : reason?.message || '创建 Agent 失败');
      }
      finally { setSaving(false); }
    };

    const templateCards = !editing && !creationSeed ? Collapsible({ summary: workbenchForm ? '填入模板' : '使用提示词模板（可选）' },
      h('div', { className: 'af-choices' }, templates.map(([value, title, detail]) => Choice({
        key: value, selected: form.template === value, title, desc: detail, onClick: () => chooseTemplate(value),
      })))) : null;

    const capabilityPicker = (kind, title, values, setValues) => {
      const entries = catalog[kind] || [];
      const known = new Set(entries.map(resource => resource.resourceId));
      const unavailable = kind === 'mcp' || kind === 'skill'
        ? values.filter(id => !known.has(id)).map(id => ({ resourceId: id, unavailableReason: '当前目录未返回此资源，可取消绑定' })) : [];
      const choices = [...entries, ...unavailable];
      return Row({ title: title || '工具', desc: `${values.length} 已选择` },
        h('span', { className: 'af-selection-summary' }, values.length ? `${values.length} 项` : '未绑定'),
        Collapsible({ summary: values.length ? '更改' : '绑定', className: 'af-binding-picker' },
          choices.length ? h('div', { className: 'af-choices' }, choices.map(resource => {
            const id = resource.resourceId;
            const checked = values.includes(id);
            return CheckCard({ key: id, checked, disabled: resource.disabled === true && !checked,
              title: resource.displayName || resource.name || id, desc: resource.unavailableReason || resource.description || resource.version || '',
              onChange: event => setValues(current => event.target.checked ? [...new Set([...current, id])] : current.filter(value => value !== id)) });
          })) : h('div', { className: 'af-empty' }, catalogStatus === 'loading' ? '正在读取目录…' : '暂无可用资源')));
    };

    // Native memory configuration. The local-default path (harness, blank/edit)
    // exposes recall/write/rollout; every other enabled path is cloud-only and
    // keeps the original minimal memory UI. recall.enabled stays independent
    // of memory.enabled; shadow evaluates without writing. Both flush points
    // consume original user sources through the local Native Memory owner.
    const memoryConfigPanel = () => {
      if (!memoryEnabled) return null;
      if (cloudEditing) return Note({ 'data-memory-cloud-edit': true }, '云端 Agent 的记忆由 AgentEngine Server 管理记忆库绑定；如需调整请在「绑定能力」步骤操作，本地记忆配置不适用。');
      const canLocal = memoryCtx.canLocal;
      const source = effectiveMemorySource;
      const validation = validateAgentMemoryConfig({ ...memoryConfig, source });
      return FormSection({ 'data-memory-config': true, title: '记忆设置' },
        canLocal ? h('div', { className: 'af-choices', style: { marginBottom: '12px' } }, [['local', '本地记忆', 'Harness 自带本地记忆，无需绑定云记忆库。'], ['cloud', '云记忆库', '绑定云端记忆库，由 AICP 召回与写入。']].map(([value, title, detail]) => Choice({
          key: value, 'aria-label': '记忆来源-' + title, selected: source === value, title, desc: detail,
          onClick: () => { updateMemory({ source: value }); if (value === 'local') setPlatformBindings(bindings => bindings.filter(binding => binding?.config?.binding?.resource?.kind !== 'memory-instance')); },
        }))) : Note(null, '当前运行时使用云记忆库；请在「绑定能力」步骤选择记忆库。'),
        source === 'local' ? h(Fragment, null,
          Row({ title: '本地召回', help: RECALL_HELP }, Switch({ 'aria-label': '启用召回', checked: memoryConfig.recallEnabled, onChange: event => updateMemory({ recallEnabled: event.target.checked }) })),
          memoryConfig.recallEnabled ? h('div', { className: 'af-grid-3', style: { paddingTop: '12px' } },
            Field({ label: '召回最大 token' }, Input({ type: 'number', 'aria-label': '召回最大 token 数', min: 0, value: memoryConfig.recallMaxTokens, onChange: event => updateMemory({ recallMaxTokens: clampInt(event.target.value, 0, 100000, 1600) }) })),
            Field({ label: '召回条数' }, Input({ type: 'number', 'aria-label': '召回条数', min: 1, max: 64, value: memoryConfig.recallTopK, onChange: event => updateMemory({ recallTopK: clampInt(event.target.value, 1, 64, 8) }) })),
            Field({ label: '最低相似度' }, Input({ type: 'number', 'aria-label': '召回最低相似度', min: 0, max: 1, step: 0.05, value: memoryConfig.recallMinScore, onChange: event => updateMemory({ recallMinScore: clampFloat(event.target.value, 0, 1, 0.45) }) }))) : null,
          Row({ title: '记忆写入方式' }, Select({ 'aria-label': '记忆写入方式', value: memoryConfig.writeMode, onChange: event => updateMemory({ writeMode: event.target.value }) }, h('option', { value: 'off' }, '不提取记忆候选'), h('option', { value: 'explicit_only' }, '仅在我明确要求时记住'), h('option', { value: 'candidate' }, '每轮完成后提取可用记忆'))),
          Row({ title: '压缩前刷新', help: FLUSH_HELP }, Switch({ 'aria-label': '压缩前刷新记忆', checked: memoryConfig.writeFlushBeforeCompaction, onChange: event => updateMemory({ writeFlushBeforeCompaction: event.target.checked }) })),
          Row({ title: '轮次后刷新', help: FLUSH_HELP }, Switch({ 'aria-label': '轮次后刷新记忆', checked: memoryConfig.writeFlushAfterTurn, onChange: event => updateMemory({ writeFlushAfterTurn: event.target.checked }) })),
          Row({ title: '使用模型自动提炼记忆', help: EXTRACTION_HELP }, Switch({ 'aria-label': '启用模型记忆提炼', checked: memoryConfig.extractionEnabled, onChange: event => updateMemory({ extractionEnabled: event.target.checked }) })),
          memoryConfig.extractionEnabled ? Row({ title: '累计用户字符数' }, Input({ type: 'number', 'aria-label': '记忆提炼累计字符数', min: 1, max: 100000, value: memoryConfig.extractionMinUserCharacters, onChange: event => updateMemory({ extractionMinUserCharacters: clampInt(event.target.value, 1, 100000, 64) }) })) : null,
          Row({ title: '记忆写入开关', desc: ROLLOUT_DESC[memoryConfig.rollout] || ROLLOUT_DESC.off }, Select({ 'aria-label': '记忆写入开关', value: memoryConfig.rollout, onChange: event => updateMemory({ rollout: event.target.value }) }, h('option', { value: 'off' }, '关闭写入'), h('option', { value: 'shadow' }, '仅评估（shadow）'), h('option', { value: 'enabled' }, '实际写入')))) : h(Fragment, null,
          Row({ title: '记忆写入方式', desc: memoryInstanceBound ? '使用已绑定的记忆库，按当前用户与 Agent 隔离。' : '尚未绑定记忆库，请在「绑定能力」步骤选择。' }, Select({ 'aria-label': '记忆写入方式', value: memoryConfig.writeMode, onChange: event => updateMemory({ writeMode: event.target.value }) }, h('option', { value: 'explicit_only' }, '仅在我明确要求时记住'), h('option', { value: 'candidate' }, '每轮完成后提取可用记忆')))),
        !validation.ok ? Note({ role: 'alert', tone: 'danger', style: { marginTop: '10px' } }, validation.errors.map(item => item.message).join('；')) : null);
    };

    const basicFields = h(Fragment, null,
      templateSource ? Note(null, `基于${templateName} · v${templateSource.version}，所有配置均可修改。`) : null,
      h('div', { className: 'af-grid-2' },
        workbenchForm && !editing ? null : Field({ label: 'Agent ID' },
          Input({ value: form.id, disabled: editing, maxLength: 128, 'aria-invalid': Boolean(idError),
            onChange: e => update('id', e.target.value), placeholder: '留空自动生成' }),
          idError ? Note({ role: 'alert', tone: 'danger' }, idError) : null),
        Field({ label: '名称', 'data-required': workbenchForm || undefined }, Input({ value: form.name, onChange: e => update('name', e.target.value),
          placeholder: workbenchForm ? '请输入名称，最多 128 个字符' : '我的 Agent', maxLength: workbenchForm ? 128 : undefined, required: workbenchForm }))),
      h('div', { className: 'af-field' },
        h('div', { className: 'af-field-label' }, '运行时', h('small', null, '创建后不可更改')),
        h('div', { className: 'af-runtime-options', role: 'radiogroup', 'aria-label': '运行时' }, runtimeOptions.map(item => {
          const unavailable = !selectableRuntime(item.runtimeType);
          const disabled = editing || unavailable;
          const selected = form.runtime === item.runtimeType;
          const tabRuntime = runtimeOptions.some(option => option.runtimeType === form.runtime && selectableRuntime(option.runtimeType)) ? form.runtime : runtimeOptions.find(option => selectableRuntime(option.runtimeType))?.runtimeType;
          const description = RUNTIME_DESCRIPTIONS[item.runtimeType] || '由 AgentEngine Server 管理的运行环境。';
          return Button({ key: item.runtimeType, role: 'radio', 'data-runtime': item.runtimeType, 'aria-label': item.displayName || item.runtimeType, 'aria-checked': selected, disabled, tabIndex: !disabled && item.runtimeType === tabRuntime ? 0 : -1,
            variant: workbenchForm ? 'outline' : selected ? 'primary' : undefined, className: 'af-runtime-option', title: unavailable ? runtimeSetupHint(item.runtimeType) : undefined,
            onClick: () => { if (!disabled) update('runtime', item.runtimeType); },
            onKeyDown: event => {
              if (disabled || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const available = runtimeOptions.filter(option => selectableRuntime(option.runtimeType));
              const index = available.findIndex(option => option.runtimeType === item.runtimeType);
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? available.length - 1 : (index + (['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1) + available.length) % available.length;
              update('runtime', available[next].runtimeType);
              const radios = [...event.currentTarget.parentElement.querySelectorAll('[role="radio"]')].filter(radio => !radio.disabled);
              radios[next]?.focus();
            } }, h('span', { className: 'af-runtime-name' }, item.displayName || item.runtimeType, unavailable && !workbenchForm ? h('span', { className: 'af-runtime-tag' }, '未启用') : null),
          h('small', { title: description }, unavailable && workbenchForm ? '未启用 · ' + description : description));
        }))),
      Field({ label: workbenchForm ? '描述' : '用途描述', className: workbenchForm ? 'ak-agent-form-description' : undefined },
        TextArea({ value: form.description, onChange: e => update('description', e.target.value), placeholder: '例如：企业知识库问答与资料检索', rows: 3,
          maxLength: workbenchForm && !cloudEditing ? 200 : undefined }),
        workbenchForm && !cloudEditing ? h('small', { className: 'ak-agent-form-count' }, `${form.description.length}/200`) : null));
    const authFields = h(Fragment, null,
      localKsxc && canConfigureKsxcEnvironment ? Section({ title: 'KSXC 认证' },
        Row({ title: '认证方式' }, Select({ 'aria-label': 'KSXC 认证方式', value: selectedKsxcAuth, onChange: event => {
          setKsxcAuthMode(event.target.value); clearKsxcModels(); setKsxcCredentials(emptyKsxcCredentials()); setError('');
          setCatalogStatus('loading');
        } }, h('option', { value: 'wps' }, 'WPS（本机 Studio）'),
        hostRemote.ksxcCloudWpsModels ? h('option', { value: KSXC_CLOUD_WPS_AUTH }, 'WPS（托管 Agent）') : null,
        h('option', { value: KSXC_ENV_AUTH }, '环境变量'))),
        useKsxcEnvironment ? h(Fragment, null,
          Note(null, '部署后从云端实例对话。Token 仅暂存在当前 Studio 会话。重启 Studio 或修改网关、企业代码时，请重新输入 Token。'),
          ksxcCredentialFields({ h, Field, Input, values: ksxcCredentials, onChange: values => {
            setKsxcCredentials(values); clearKsxcModels();
          }, placeholders: { token: editing ? '留空使用当前会话中已输入的 Token' : undefined } }),
          workbenchForm ? Button({ size: 'sm', onClick: loadKsxcEnvironment }, '读取企业模型') : null) : null) : null,
      cloudEditing && initialAgent.managedRuntime && form.runtime === 'ksxc'
        ? h(KsxcCloudAuthForm, { agentId: initialAgent.metadata.id }) : null);
    const promptFields = h(Fragment, null,
      Field({ label: workbenchForm ? '系统提示词' : cloudEditing ? '云端系统 Prompt' : '角色与系统 Prompt', 'data-required': workbenchForm && !cloudEditing || undefined },
        TextArea({ value: form.prompt, onChange: e => update('prompt', e.target.value), placeholder: '描述 Agent 的身份、边界和回答方式',
          rows: workbenchForm ? 3 : 6, maxLength: workbenchForm && !cloudEditing && (originalSpec.instructions?.system?.length || 0) <= 1000 ? 1000 : undefined, required: workbenchForm && !cloudEditing }),
        workbenchForm && !cloudEditing ? h('small', { className: 'ak-agent-form-count' }, `${form.prompt.length}/1000`) : null),
      !workbenchForm && !cloudEditing ? Field({ label: '任务说明（可选）' }, TextArea({ value: taskPrompt, onChange: event => setTaskPrompt(event.target.value), rows: 3 })) : null);

    const modelSource = resource => resource.contract?.provider === 'ksyun' ? STARFLOW_SOURCE
      : resource.contract?.connectionName && resource.contract.connectionName !== STARFLOW_SOURCE
        ? resource.contract.connectionName : resource.source || (form.runtime === 'ksxc' ? 'KSXC 企业模型' : '已配置模型');
    const localModelReady = chosenModel?.contract?.profileId === selectedModel && chosenModel?.status === 'configured';
    const needsCredential = chosenModel?.status === 'credential-missing';
    const selectedSource = chosenModel ? modelSource(chosenModel) : '';
    const modelSources = [...new Set(catalog.model.map(modelSource))];
    const sourceModels = selectedSource ? catalog.model.filter(item => modelSource(item) === selectedSource) : catalog.model;
    const starflowSelected = selectedSource === STARFLOW_SOURCE;
    const selectedConnection = starflowSelected ? chosenModel.contract.connectionId : '';
    const connections = new Map();
    if (starflowSelected) for (const { contract: { connectionId, connectionName } } of sourceModels) {
      if (!connections.has(connectionId)) connections.set(connectionId, connectionName || '');
    }
    const connectionLabels = [...connections.values()];
    const visibleModels = starflowSelected ? sourceModels.filter(item => item.contract.connectionId === selectedConnection) : sourceModels;
    const setDefaultModel = model => {
      rememberChoices();
      setSelectedModel(model);
      if (model) setSelectedModels(current => [model, ...current.filter(id =>
        id !== model && (chosenModel || id !== selectedModel))]);
    };
    const modelPicker = (options, label) => Select({ 'aria-label': label, value: selectedModel, onChange: event => setDefaultModel(event.target.value) },
      h('option', { value: '' }, catalogStatus === 'loading' ? '正在读取模型…' : '请选择模型'),
      (editing || useLocalModel) && selectedModel && !chosenModel
        ? h('option', { value: selectedModel }, `${selectedModel}（当前绑定，目录暂不可用）`) : null,
      options.map(resource => h('option', { key: resource.resourceId, value: resource.resourceId }, resource.displayName || resource.name || resource.resourceId)));
    const modelSettings = () => window?.dispatchEvent(new window.CustomEvent('agentkit-studio:open-settings', { detail: 'models' }));
    const modelSection = h(Fragment, null,
      cloudEditing ? Note({ role: 'status' }, '保存后更新当前云端 Agent 的基本信息、系统提示词和平台资源绑定。') : null,
      localKsxc && !useCloudKsxc && ksxcGateway.checked && !ksxcReady
        ? Note({ role: 'status', tone: 'warn' }, '本机对话需要在「设置 → 模型 → 提供商 → KSXC」安装并启用 KSXC。') : null,
      localKsxc ? Row({ title: '企业模型目录', desc: useKsxcEnvironment ? '由 AgentEngine 使用输入的环境变量查询。'
        : useCloudWps ? '请在「设置 → 模型 → 提供商 → KSXC → 托管 Agent」登录 WPS，发布后在云端对话。'
          : '使用「设置 → 模型 → 提供商 → KSXC → 本机 Studio」连接的 WPS 账号。' },
        Button({ size: 'sm', onClick: refreshModels }, '刷新目录')) : null,
      !cloudEditing && form.runtime === 'codex' ? Note({ role: 'status' }, '可选 Codex 账户模型或已配置的网关模型；网关模型使用对应提供商的凭证和 API 设置。导出运行包时只支持网关模型。') : null,
      !cloudEditing && form.runtime === 'harness' ? Note({ role: 'status' }, '这里只列出本机已启用的模型。如需其他模型，请在「设置 → 模型」中添加后刷新。') : null,
      !cloudEditing ? Section({ title: workbenchForm ? '模型配置' : '模型' },
        workbenchForm ? h('div', { className: 'af-grid-2' },
          Field({ label: '模型来源', 'data-required': true }, Select({ 'aria-label': '模型来源', value: selectedSource, disabled: !modelSources.length,
            onChange: event => setDefaultModel(catalog.model.find(item => modelSource(item) === event.target.value)?.resourceId || '') },
          selectedSource ? null : h('option', { value: '', disabled: true }, catalogStatus === 'loading' ? '正在读取模型来源…' : '选择模型来源'),
          modelSources.map(source => h('option', { key: source, value: source }, source)))),
          h('div', { className: 'af-field' },
            h('div', { className: 'ak-agent-field-head' },
            h('span', { className: 'af-field-label' }, starflowSelected ? '星流 API-Key' : '模型凭证'),
            h('div', { className: 'ak-agent-field-actions' },
            Button({ variant: 'ghost', size: 'sm', className: 'studio-refresh-control', 'aria-label': '刷新模型', title: '刷新模型', onClick: refreshModels }, agentIcon(h, 'refresh')),
            form.runtime !== 'ksxc' ? externalLink(h, KSYUN_API_KEY_URL, '新建 API-Key') : null)),
            starflowSelected ? Select({ 'aria-label': '星流 API-Key', value: selectedConnection, onChange: event => {
              const sameModel = sourceModels.find(item => item.contract.connectionId === event.target.value && item.contract.model === chosenModel.contract.model);
              const firstModel = sourceModels.find(item => item.contract.connectionId === event.target.value);
              if (sameModel || firstModel) setDefaultModel((sameModel || firstModel).resourceId);
            } }, [...connections].map(([id, name], index) => h('option', { key: id, value: id },
              name && connectionLabels.indexOf(name) === connectionLabels.lastIndexOf(name) ? name
                : connections.size === 1 ? '默认连接' : (name ? name + ' · ' : '') + `连接 ${index + 1}`))) : null,
            h('div', { className: 'ak-agent-model-credentials' },
              needsCredential ? h('span', null, '待配置凭证') : null,
              Button({ variant: 'ghost', size: 'sm', onClick: modelSettings }, '模型设置'))),
          Field({ label: '模型', 'data-required': true }, h('div', { className: 'ak-agent-model-picker' },
            modelPicker(visibleModels, '默认模型'),
            /deepseek/i.test(chosenModel?.contract?.model || chosenModel?.name || selectedModel) ? agentIcon(h, 'deepseek') : null)))
          : Row({ title: '默认模型' }, modelPicker(catalog.model, '默认模型'),
            needsCredential
              ? Button({ variant: 'ghost', size: 'sm', onClick: modelSettings }, '配置模型凭证') : null),
        catalogStatus === 'ready' && selectedModel && !chosenModel
          ? Note({ role: 'alert', tone: 'warn' }, '当前目录中找不到默认模型 ' + selectedModel + '。请检查模型设置，或重新选择模型来源和默认模型。') : null,
        workbenchForm && form.runtime !== 'ksxc' ? Collapsible({
          summary: useLocalModel ? '云端模型凭证（使用本机连接）' : '云端模型凭证（默认自动申请）',
        }, CheckCard({
          title: '使用本机模型连接', checked: useLocalModel, disabled: !useLocalModel && !localModelReady,
          onChange: event => setUseLocalModel(event.target.checked),
          desc: localModelReady
            ? '首次发布时，将上方所选连接的 API Key 提交给云端，不再申请新 Key。星流使用内网地址。更新已有实例时保留云端凭证。'
            : '请在模型设置中配置提供商和 API Key，再选择对应的模型。',
        })) : null,
        form.runtime === 'ksxc' ? null : Row({ title: '可用模型', help: '对话中可切换到这些模型；默认模型始终可用。' },
          h('div', { className: 'af-selected-chips' }, catalog.model.filter(resource => selectedModels.includes(resource.resourceId)).map(resource => h('span', { key: resource.resourceId, className: 'af-runtime-tag' }, resource.displayName || resource.name || resource.resourceId))),
          missingModels.map(id => h('div', { key: id },
            Note({ role: 'status', tone: 'warn' }, '当前目录中找不到备用模型 ' + id + '。托管发布只使用默认模型。'),
            Button({ variant: 'ghost', size: 'sm', onClick: () => {
              rememberChoices();
              setSelectedModels(current => current.filter(value => value !== id));
            } }, '移除绑定'))),
          Collapsible({ summary: '添加', className: 'af-binding-picker' }, h('div', { className: 'af-choices' }, catalog.model.map(resource => CheckCard({ key: resource.resourceId, disabled: resource.resourceId === selectedModel, checked: selectedModels.includes(resource.resourceId), title: resource.displayName || resource.name || resource.resourceId,
          onChange: event => { rememberChoices(); setSelectedModels(current => event.target.checked ? [...current, resource.resourceId] : current.filter(id => id !== resource.resourceId)); } })))))) : null);
    const resourceSection = Section({ title: workbenchForm ? '能力与资源' : '能力' },
      workbenchForm && !cloudEditing ? h('h4', { className: 'ak-agent-resource-heading' }, '本地资源与能力') : null,
      !cloudEditing && form.runtime === 'dsh-native'
        ? Row({ title: '工具', desc: '使用 DSH Native 工具循环', help: 'DSH Native 使用自带的工具循环，无需绑定工具；MCP、Skill 和平台资源仍可按需绑定。' })
        : !cloudEditing && form.runtime === 'harness' ? FormSection({ title: '工具', help: NATIVE_TOOL_HELP, meta: `${selectedTools.length} 已选择` },
          catalog.tool.find(tool => tool.resourceId === 'web_search')?.disabled
            ? Note({ role: 'status' }, catalog.tool.find(tool => tool.resourceId === 'web_search').unavailableReason) : null,
          Collapsible({ summary: '按能力组调整（可选）' }, h('div', { className: 'af-chips', style: { marginBottom: 0 } }, NATIVE_CAPABILITY_PRESETS.map(preset => {
            const available = preset.tools.filter(name => catalog.tool.some(tool => tool.resourceId === name && !tool.disabled));
            return Button({ key: preset.id, size: 'sm', title: preset.detail, disabled: !available.length, onClick: () => changeTools(current => [...new Set([...current, ...available])]) }, preset.label);
          }))),
          Collapsible({ summary: '高级：调整工具范围', style: { marginBottom: 0 } }, capabilitySummary(), capabilityPicker('tool', '', selectedTools, changeTools)))
        : !cloudEditing ? FormSection({ title: '工具', meta: `${selectedTools.length} 已选择` }, capabilityPicker('tool', '工具', selectedTools, changeTools)) : null,
      !cloudEditing ? capabilityPicker('mcp', 'MCP 服务', selectedMcp, setSelectedMcp) : null,
      !cloudEditing && catalog.mcpWarning ? Note({}, catalog.mcpWarning) : null,
      !cloudEditing ? protectedMcps.map(item => Field({ key: item.credentialRef, label: item.name + ' · MCP 访问凭证' },
        Input({ type: 'password', autoComplete: 'off', value: mcpKeys[item.credentialRef] || '',
          placeholder: item.configured ? '已配置，留空保留' : '填写此 MCP 的 API Key',
          onChange: event => { const value = event.target.value; setMcpKeys(keys => ({ ...keys, [item.credentialRef]: value })); } }))) : null,
      !cloudEditing ? capabilityPicker('skill', workbenchForm ? '本地技能' : '技能', selectedSkills, setSelectedSkills) : null,
      localKsxc && selectedSkills.length
        ? Note({ role: 'status', tone: 'warn' }, '本地技能需要运行包。发布 KSXC 前请取消绑定，或改用云端技能空间。') : null,
      missingRequirements.length ? Note({ role: 'status', tone: 'warn' }, '此模板需要：' + missingRequirements.map(item => item.label).join('、')) : null,
      h(PlatformResourcePicker, { compact: workbenchForm, value: platformBindings, onChange: setPlatformBindings,
        onMemory: value => updateMemory({ enabled: value, source: value ? 'cloud' : (memoryCtx.canLocal ? 'local' : 'cloud') }) }));
    const policySections = editing || !workbenchForm ? h(Fragment, null,
      Section({ title: '权限' },
        form.runtime === 'harness' && !cloudEditing
          ? Row({ title: 'Agent 工具约束', help: POLICY_HELP }, Select({ value: policy, onChange: event => setPolicy(event.target.value) }, h('option', { value: 'strict' }, '严格：写入和未知副作用需审批'), h('option', { value: 'loose' }, '遵循会话与 Host 权限'), h('option', { value: 'custom' }, '自定义：默认拒绝未知副作用')))
          : Row({ title: '权限', desc: '由当前运行端和 Host 管理' }),
        form.runtime === 'harness' && editing && !originalBindings.nativeAgentPolicy && originalBindings.policyTemplate
          ? Note({ role: 'status', tone: 'warn' }, '旧版本的权限策略只保存了名称；本次保存会创建正式生效的策略。') : null,
        form.runtime === 'harness' && !cloudEditing && policy === 'custom' ? Field({ label: '逐工具规则（JSON）', hint: '例如 {"read_workspace_file":"inherit","save_crm":"ask"}；未列出的只读工具遵循 Host，其他工具拒绝。', style: { marginTop: '12px' } },
          TextArea({ 'data-mono': true, value: policyRules, onChange: event => setPolicyRules(event.target.value), rows: 5, 'aria-label': '逐工具权限规则' })) : null),
      Section({ title: '记忆' },
        Row({ title: '跨会话记忆' }, Switch({ 'aria-label': '启用跨会话记忆', checked: memoryEnabled, disabled: cloudEditing, onChange: event => updateMemory({ enabled: event.target.checked }) })), memoryConfigPanel())) : null;
    const roleSection = form.runtime === 'harness' && !cloudEditing ? nativeRoleFields({
      roles: nativeRoles, onChange: setNativeRoles,
      models: catalog.model, defaultModelId: selectedModel,
      tools: catalog.tool, selectedTools, hasMcp: selectedMcp.length > 0,
    }) : null;
    const confirmationSection =
      Section({ title: '确认配置' },
        capabilitySummary(),
        Summary({ rows: [['Agent ID', form.id.trim() || '保存时自动生成'], ['名称', form.name.trim()], ['运行时', runtimeLabel], ['默认模型', (model => model?.displayName || model?.name)(catalog.model.find(item => item.resourceId === selectedModel)) || selectedModel || '未选择'], ['可用模型', `${selectedModels.length || (selectedModel ? 1 : 0)} 个`], ['能力', `${selectedTools.length} Tool · ${selectedMcp.length} MCP · ${selectedSkills.length} Skill`], ['平台资源', `${platformBindings.length} 项`], ['记忆', memoryEnabled ? (effectiveMemorySource === 'local' ? '本地记忆' : '云记忆库') : '未启用'],
          ...(form.runtime === 'harness' && !cloudEditing ? [['子任务角色', nativeRoles.length ? nativeRoles.map(role => role.name).join('、') : '使用内置角色']] : []),
          ['模板', templateName || templates.find(item => item[0] === form.template)?.[1]]] }),
        editing ? Note({ style: { marginTop: '12px' } }, cloudEditing ? '保存后调用 AgentEngine UpdateAgent；云端已有会话继续使用旧快照，新运行使用更新后的组件绑定。' : `保存后创建新的配置版本（当前 r${initialAgent.metadata.revision}）；已有会话和构建不会被自动切换。`) : null);
    const stepContent = step === 0 ? h(Fragment, null, templateCards, basicFields, authFields, promptFields)
      : step === 1 ? h(Fragment, null, modelSection, resourceSection) : h(Fragment, null, policySections, roleSection, confirmationSection);

    if (simple) return h('div', { 'data-studio-agent-form': true, className: 'ak-quick-expert' },
      h('header', { className: 'ak-agent-form-back' }, Button({ variant: 'ghost', disabled: saving,
        onClick: () => addingModel ? setAddingModel(false) : leave() }, agentIcon(h, 'back'), addingModel ? '返回新建专家' : '返回我的专家')),
      addingModel ? h(ModelSettingsSection, { mode: 'model', simple: true, dshModel, onSaved: () => {
        setError(''); setAddingModel(false);
      } }) : h('section', { className: 'ak-quick-fields' },
        h('h2', null, '新建专家'),
        Field({ label: '专家名称' }, Input({ autoFocus: true, value: form.name, placeholder: '例如，产品评审顾问',
          onChange: e => update('name', e.target.value) })),
        Field({ label: '职责与要求' }, TextArea({ rows: 6, value: form.prompt,
          placeholder: '这个专家擅长什么？例如，审阅产品方案，找出遗漏的用户场景，按优先级给出修改建议。',
          onChange: e => update('prompt', e.target.value) })),
        Field({ label: '使用模型' }, modelPicker(catalog.model, '使用模型')),
        (catalogStatus === 'error' || needsCredential) && h('div', { className: 'ak-model-hint' },
          needsCredential && h('span', null, '模型还没有连接。可以先存为本地草稿，连接后再对话。'),
          ModelSettingsSection && Button({ variant: 'outline', onClick: () => setAddingModel(true) }, '连接模型')),
        error && Note({ role: 'alert', tone: 'danger' }, error),
        h('div', { className: 'ak-quick-footer' },
          Button({ variant: 'ghost', disabled: saving, onClick: () => { setSimple(false); setAdvancedOpen(true); } }, '更多设置'),
          Button({ variant: 'primary', disabled: saving || !canSaveWorkbench || !bindingReady || !!chosenModel?.disabled,
            onClick: () => create() }, saving ? '保存中…' : needsCredential ? '保存为草稿' : '创建专家'))));
    if (workbenchForm) return h('div', { 'data-studio-agent-form': true, className: 'ak-agent-form-workbench' },
      h('header', { className: 'ak-agent-form-back' },
        Button({ variant: 'ghost', 'aria-label': presetRuntime ? '返回运行目标' : quickExpert || personalExpert ? '返回我的专家' : '返回 Agents', disabled: saving, onClick: () => leave() },
          agentIcon(h, 'back'), cloudEditing ? '编辑云端配置' : personalExpert ? '编辑专家' : editing ? '编辑 Agent' : quickExpert ? '新建专家' : '新建 Agent')),
      Section({ title: '基本信息' }, basicFields, authFields),
      Section({ title: '提示词' }, promptFields, templateCards),
      modelSection,
      cloudEditing ? resourceSection : Collapsible({ summary: h(Fragment, null, '高级设置（选填）', h('span', null, '能力与资源 / 云上部署')), className: 'af-details ak-agent-form-advanced',
        open: advancedOpen, onToggle: event => setAdvancedOpen(event.currentTarget.open) },
      advancedOpen ? h(Fragment, null, resourceSection,
        Section({ title: '云上部署' }, h('div', { className: 'af-grid-2' },
          Field({ label: '实例规格', hint: '首次发布至云端时使用' }, Select({ 'aria-label': '实例规格', value: deploymentSpec, onChange: event => setDeploymentSpec(event.target.value) },
            DEPLOYMENT_SPEC_GROUPS.map(([label, entries]) => h('optgroup', { key: label, label },
              entries.map(([value, name]) => h('option', { key: value, value }, name)))))),
          Field({ label: '对话存储' }, Input({ readOnly: true, value: `${DEPLOYMENT_STORAGE.storageGiB} GiB 持久化云盘` })),
          Field({ label: '挂载路径' }, Input({ readOnly: true, value: DEPLOYMENT_STORAGE.mountPath })))),
        Section({ title: '任务提示词（可选）' }, Field({ label: '任务说明（可选）' }, TextArea({ value: taskPrompt, onChange: event => setTaskPrompt(event.target.value), rows: 3 }))),
        policySections, roleSection) : null),
      error ? Note({ role: 'alert', tone: 'danger' }, error) : null,
      conflict && onReload ? Button({ disabled: saving, onClick: () => leave(true) }, '读取最新版本') : null,
      h('div', { className: 'af-footer' },
        Button({ variant: 'primary', disabled: saving || !canSaveWorkbench, onClick: () => create() }, saving ? '保存中…' : cloudEditing ? '保存云端配置' : '确定'),
        Button({ variant: 'outline', disabled: saving, onClick: () => leave() }, '取消'),
        canSaveForDelivery ? Button({ variant: 'outline', disabled: saving || !canSaveWorkbench, onClick: () => create(true) }, '保存并发布') : null));
    return h('div', { 'data-studio-agent-form': true },
      Button({ disabled: saving, onClick: () => leave(), variant: 'ghost', size: 'sm', className: 'af-back', 'aria-label': creationSeed ? '返回模板' : '返回 Agents', title: creationSeed ? '返回模板' : '返回 Agents' }, creationSeed ? '‹ 返回模板' : '‹ 智能体'),
      h('header', { 'data-studio-heading': 'true', className: 'af-page-heading' },
        h(SectionHeading, { compact: true, title: editing ? '编辑 Agent' : creationSeed ? '配置你的专家' : '手动配置 Agent' })),
      h('section', { className: 'af-layout' },
        h('nav', { className: 'af-steps', 'aria-label': '创建流程' }, steps.map((label, index) => h('button', {
          key: label, type: 'button', className: 'af-step', 'aria-current': index === step ? 'step' : undefined, 'data-done': index < step ? 'true' : undefined,
          disabled: !(editing || index <= step) || (index > 0 && useKsxcEnvironment && !hasKsxcInput), onClick: () => {
            if (index > 0 && useKsxcEnvironment && !ksxcModelRequest) loadKsxcEnvironment();
            setStep(index);
          },
        }, h('span', { className: 'af-step-index', 'aria-hidden': 'true' }, index < step ? '✓' : index + 1), label))),
        h('div', { className: 'af-body' },
          localKsxcEditing && !useCloudKsxc && ksxcGateway.checked && !ksxcGateway.reachable
            ? Note({ role: 'status', tone: 'warn' }, '当前无法连接 KSXC 模型网关，请检查飞连或企业网络。已有 Agent 配置保留显示，网络恢复后可继续运行。') : null,
          ksxcCreationUnavailable
            ? Note({ role: 'status', tone: 'warn' }, creationSeed
              ? '当前无法连接 KSXC 模型网关。可以选择模板允许的其他运行时，或检查飞连和企业网络，恢复后再使用 KSXC 创建。'
              : '当前无法连接 KSXC 模型网关。已保留你的 KSXC 选择，请检查飞连或企业网络，恢复后再创建；也可以选择其他运行时。') : null,
          stepContent,
          error ? Note({ role: 'alert', tone: 'danger', style: { marginTop: '16px' } }, error) : null,
          conflict && onReload ? Button({ disabled: saving, onClick: () => leave(true) }, '读取最新版本') : null,
          h('div', { className: 'af-footer' },
            Button({ variant: 'ghost', className: 'af-cancel', disabled: saving, onClick: () => leave() }, '取消'),
            step > 0 ? Button({ variant: 'outline', onClick: () => setStep(step - 1) }, '上一步') : null,
            step === steps.length - 1 && canSaveForDelivery && !oneClickPublication
              ? Button({ variant: 'outline', disabled: saving || !canNext, onClick: () => create(true) }, '保存并部署') : null,
            step < steps.length - 1 ? Button({ variant: 'primary', disabled: !canNext, onClick: () => {
              if (step === 0 && useKsxcEnvironment) loadKsxcEnvironment();
              setStep(step + 1);
            } }, '下一步')
              : canSaveForDelivery && oneClickPublication
                ? h(Fragment, null,
                  Button({ variant: 'outline', disabled: saving || !canNext, onClick: () => create() }, '保存草稿'),
                  Button({ variant: 'primary', disabled: saving || !canNext, onClick: () => create(true) }, saving ? '保存中…' : '发布至云端'))
                : Button({ variant: 'primary', disabled: saving || !canNext, onClick: () => create() }, saving ? '保存中…' : editing ? '保存 Agent' : '创建 Agent'))
        )
      )
    );
  }
  return AgentCreatePage;
}
