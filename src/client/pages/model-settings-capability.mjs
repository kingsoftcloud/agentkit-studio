/** Presentation helpers for the model-settings detail editor. Kept out of
 * model-settings.mjs so the section stays under the 1000-line source gate. */
import { lookupModelCapabilities } from '../../model-capability-catalog.mjs';
import { resolveModelBudgets } from '../../model-capabilities.mjs';
import { STUDIO_REASONING_LEVELS } from '../../model-reasoning.mjs';

import { leaseDocumentResource } from '../dsh/document-resource.mjs';
import modelSettingsStyles from '../styles/model-settings.css.mjs';
import modelCardStyles from '../styles/model-card.css.mjs';

/** The settings sheet is a document-level asset shared by every mount. */
export function ensureModelSettingsStyles(document) {
  if (!document?.head) return () => {};
  return leaseDocumentResource(document, 'agentkit-studio:model-settings', () => {
    if (document.querySelector('style[data-agentkit-studio-model-settings]')) return () => {};
    const style = document.createElement('style');
    style.setAttribute('data-agentkit-studio-model-settings', 'true');
    style.textContent = modelSettingsStyles + modelCardStyles;
    document.head.append(style);
    return () => style.remove();
  });
}

const SOURCE_LABELS = {
  file: '本机保存',
  'legacy-global': '全局配置',
  global: '全局配置',
  workspace: '当前工作区',
  environment: '环境变量',
  'workspace-alias': '当前工作区',
  'global-alias': '全局配置',
  session: '本次会话',
  missing: '未配置',
};

const PROVIDER_LABELS = { ksyun: '金山云模型服务', openai: 'OpenAI', custom: '自定义提供商', 'openai-compatible': 'OpenAI 兼容' };

export const providerLabel = provider => PROVIDER_LABELS[provider] || provider || '自定义提供商';
export const sourceLabel = source => SOURCE_LABELS[source] || source || '未配置';

/** A cloud-credential field; passwords never echo a stored value. */
export function renderCloudField(h, { SecretInput, label, key, placeholder, type = 'text', value, onChange }) {
  return h('label', { className: 'ms-field' },
    h('span', { className: 'ms-label' }, label),
    h(type === 'password' ? SecretInput : 'input', {
      label, type, className: 'ms-input', value: value || '', placeholder,
      autoComplete: type === 'password' ? 'new-password' : 'off',
      onChange: event => onChange(event.target.value),
    }));
}

/** The capacity block: context window and output budget with their source. */
export function renderCapabilitySummary(h, selected) {
  const catalog = lookupModelCapabilities(selected);
  const budgets = resolveModelBudgets(selected, null);
  const source = configured => configured !== undefined ? '用户填写' : catalog ? '目录' : '默认';
  return h('div', { className: 'ms-capability-summary', 'data-capability-summary': true },
    h('span', { className: 'ms-label' }, '容量'),
    h('span', { className: 'ms-capability-item' }, `上下文 ${budgets.contextWindow.toLocaleString()}`,
      h('span', { className: 'ms-hint' }, ` · ${source(selected.contextWindow)}`)),
    h('span', { className: 'ms-capability-item' }, `最大输出 ${budgets.maxOutputTokens.toLocaleString()}`,
      h('span', { className: 'ms-hint' }, ` · ${source(selected.maxOutputTokens)}`)),
    catalog ? h('span', { className: 'ms-hint' }, `目录：${catalog.providerName || 'models.dev'}`) : null);
}

/** Levels a probe found usable (accepted or confirmed), ready to write back. */
export function applicableProbeLevels(report) {
  return (report?.outcomes || []).filter(row => row.outcome === 'accepted' || row.outcome === 'confirmed').map(row => row.level);
}

/** Toggle one level on the selected profile, preserving its preferred default. */
export function createToggleReasoningLevel({ patchProfile, selectedIndex, selectedReasoning }) {
  return (level, checked) => {
    // 目录和探测都只是默认来源：档位集合可以手动校准，全部取消勾选即不启用。
    const levels = nextReasoningLevels(Object.keys(selectedReasoning?.efforts || {}), level, checked);
    const preferred = selectedReasoning?.defaultEffort;
    patchProfile(selectedIndex, { reasoningLevels: levels, reasoningEfforts: levels.length > 0,
      defaultReasoningEffort: levels.includes(preferred) ? preferred : levels.includes('high') ? 'high' : levels.at(-1) });
  };
}

/** Manually edit the selectable set, keeping Studio's canonical level order. */
export function nextReasoningLevels(current, level, checked) {
  const levels = new Set(current);
  if (checked) levels.add(level); else levels.delete(level);
  return STUDIO_REASONING_LEVELS.filter(item => levels.has(item));
}

/** Write the probed levels into the profile as a reversible draft. */
export function createApplyProbeLevels({ patchProfile, selectedIndex, setMessage }) {
  return levels => {
    patchProfile(selectedIndex, {
      reasoningLevels: levels, reasoningEfforts: true,
      defaultReasoningEffort: levels.includes('high') ? 'high' : levels[levels.length - 1],
    });
    setMessage(`已应用探测到的 ${levels.length} 个档位，保存后生效`);
  };
}

/** Always-visible remove button, disabled with an explanation on the last enabled model. */
export function renderRemoveButton(h, { lastEnabled, onClick }) {
  return h('button', { type: 'button', 'data-size': 'sm', 'data-variant': 'danger', className: 'ms-btn',
    disabled: lastEnabled, title: lastEnabled ? '请先添加或启用另一个模型，再移除当前模型' : undefined,
    onClick }, '移除');
}

/** Chinese save-failure message, mapping the internal capabilities error code. */
export function saveFailureMessage(reason) {
  return reason?.code === 'invalid_model_capabilities'
    ? '模型预算校验失败：最大输出 Token 必须为正整数，并小于上下文窗口。'
    : reason?.message || '保存模型与凭证失败';
}

/** Sync to DSH, rolling the Host config back to its pre-save state on failure
 * so the two never end up out of sync. */
export async function applyProfilesWithRollback({ dshModel, persistedProfiles, keys, hostRemote, rollbackProfiles, rollbackPayload }) {
  try {
    await dshModel.applyProfiles({ profiles: persistedProfiles, keys });
  } catch (reason) {
    // Restore every field the save touched, not just the profiles.
    await hostRemote.updateSettings(rollbackPayload || { modelProfiles: rollbackProfiles }).catch(() => {});
    throw Object.assign(new Error(`同步到对话引擎失败：${reason?.message || reason}。本机配置已回滚到保存前，请重试。`), { code: reason?.code });
  }
}

/** Jobs for "probe all levels": only models the catalog does not describe. */
export function createProbeAllJobs({ profiles, lookupModelCapabilities, profileKey }) {
  return profiles.map((profile, index) => ({ key: profileKey(profile, index), index, modelName: profile.modelName, connection: profile }))
    .filter(job => job.modelName?.trim());
}

/** "Probe all levels" runner plus the batch write-back effect. */
export function createProbeAll({ allProbe, form, lookupModelCapabilities, probeEfforts, setMessage, profileKey, useEffect, useRef, patchProfile, applicableProbeLevels, hostRemote, setModelCapabilityCatalog }) {
  // Pull the Host's refreshed catalog once per mount. Doing this in the render
  // body sent a 1.2 MB readFile+JSON.parse round trip on every keystroke.
  const catalogFetched = typeof useRef === 'function' ? useRef(false) : { current: false };
  if (typeof useEffect === 'function') useEffect(() => {
    if (catalogFetched.current || !hostRemote.capabilityCatalog) return;
    catalogFetched.current = true;
    hostRemote.capabilityCatalog().then(catalog => { if (catalog) setModelCapabilityCatalog(catalog); }).catch(() => {});
  }, []);
  const probeAllEfforts = () => {
    if (allProbe.progress) { allProbe.stop(); return; }
    const jobs = createProbeAllJobs({ profiles: form.profiles, lookupModelCapabilities, profileKey });
    if (!jobs.length) { setMessage('没有可探测的模型'); return; }
    void allProbe.run(jobs, (job, signal) => probeEfforts(job.connection, job.modelName, signal));
  };
  const autoApplyJson = form.profiles.map((p, i) => allProbe.reportFor(profileKey(p, i))).filter(Boolean).map(r => JSON.stringify(r.outcomes)).join('|');
  useEffect(() => {
    applyAllProbeResults({ profiles: form.profiles, reportFor: allProbe.reportFor, patchProfile, applicableProbeLevels, profileKey });
  }, [autoApplyJson]);
  return { probeAllEfforts };
}

/** Write every model's probed-usable levels back into its own profile (draft). */
export function applyAllProbeResults({ profiles, reportFor, patchProfile, applicableProbeLevels, profileKey }) {
  for (const [index, profile] of profiles.entries()) {
    const levels = applicableProbeLevels(reportFor(profileKey(profile, index)));
    if (!levels.length) continue;
    if (JSON.stringify(profile.reasoningLevels || []) === JSON.stringify(levels)) continue;
    patchProfile(index, {
      reasoningLevels: levels, reasoningEfforts: true,
      defaultReasoningEffort: levels.includes('high') ? 'high' : levels[levels.length - 1],
    });
  }
}
