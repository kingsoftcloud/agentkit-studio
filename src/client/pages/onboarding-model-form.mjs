import { externalLink, KSYUN_API_KEY_URL } from '../components/external-link.mjs';

const TABS = [
  { id: 'ksyun', label: '金山云模型服务' },
  { id: 'custom', label: '自定义' },
];
const PROTOCOL_OPTIONS = [
  { value: 'openai-chat', label: 'OpenAI Chat Completions' },
  { value: 'openai-responses', label: 'OpenAI Responses' },
  { value: 'anthropic-messages', label: 'Anthropic Messages' },
  { value: 'gemini-api', label: 'Gemini API' },
];
const DEFAULT_CUSTOM = { supplierName: '', protocol: 'openai-chat', baseUrl: '', apiKey: '', modelIds: [''] };
const messageOf = reason => String(reason?.message || reason || '操作失败，请稍后重试');

/** Choose the input that owns a backend error, so the message can sit under it. */
export function placementForKsyunError(message) {
  const text = String(message || '');
  if (/完整模型设置|模型设置已变化|默认模型保存失败/.test(text)) return { general: text };
  if (/所选模型|选择模型/.test(text)) return { field: 'ksyunModel' };
  return { field: 'ksyunKey' };
}
export function placementForCustomError(message) {
  const text = String(message || '');
  if (/完整模型设置|模型设置已变化|默认模型保存失败/.test(text)) return { general: text };
  if (/供应商名称/.test(text)) return { field: 'supplier' };
  if (/API 协议|协议/.test(text)) return { field: 'protocol' };
  if (/API 地址|服务地址|模型目录|有效.*地址/.test(text)) return { field: 'baseUrl' };
  if (/模型\s*ID|模型名称|至少一个模型|模型.*(?:不可用|无效|不存在)/.test(text)) return { field: 'models-0' };
  if (/API[- ]?Key|密钥|鉴权|凭证|权限|未授权|unauthor/i.test(text)) return { field: 'apiKey' };
  if (/模型/.test(text)) return { field: 'models-0' };
  return { general: text };
}

export function createOnboardingModelForm({ React: { createElement: h, useEffect, useRef, useState }, SecretInput, window = globalThis.window }) {
  function OnboardingModelForm({ dshModel, onSaved, onSkip, onOpenFullSettings }) {
    const [tab, setTab] = useState('ksyun');
    const [ksyunKey, setKsyunKey] = useState('');
    const [models, setModels] = useState([]);
    const [modelId, setModelId] = useState('');
    const [fetching, setFetching] = useState(false);
    const [fetchNotice, setFetchNotice] = useState('');
    const [custom, setCustom] = useState(DEFAULT_CUSTOM);
    const [fieldErrors, setFieldErrors] = useState({});
    const [formError, setFormError] = useState('');
    const [focusRequest, setFocusRequest] = useState(null);
    const [saving, setSaving] = useState(false);
    const requestRef = useRef(0);
    const aliveRef = useRef(true);
    const tabRefs = useRef([]);
    const panelRef = useRef(null);
    const previousModelCountRef = useRef(1);

    useEffect(() => () => { aliveRef.current = false; requestRef.current += 1; }, []);
    useEffect(() => {
      if (tab !== 'custom') return;
      const count = custom.modelIds.length;
      if (count <= previousModelCountRef.current) { previousModelCountRef.current = count; return; }
      previousModelCountRef.current = count;
      const panel = panelRef.current;
      if (panel) panel.scrollTop = panel.scrollHeight;
    }, [tab, custom.modelIds.length]);
    useEffect(() => {
      if (!focusRequest) return;
      const panel = panelRef.current;
      const ownerDocument = panel?.ownerDocument || window?.document || null;
      const wrapper = panel?.querySelector?.(`[data-error-key="${focusRequest.key}"]`)
        || ownerDocument?.querySelector?.(`[data-error-key="${focusRequest.key}"]`);
      if (!wrapper) return;
      const reduce = Boolean(window?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
      wrapper.scrollIntoView?.({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
      const target = wrapper.matches?.('input, select, button') ? wrapper : (wrapper.querySelector?.('input, select, button') || wrapper);
      target?.focus?.({ preventScroll: true });
    }, [focusRequest]);

    const dispatchCredentialChanged = () => {
      try { window?.dispatchEvent?.(new window.CustomEvent('agentkit-studio:model-credential-changed')); } catch { /* host will recheck on open */ }
    };
    const clearAllErrors = () => { setFieldErrors({}); setFormError(''); setFocusRequest(null); };
    const clearFieldErrors = (...keys) => {
      if (!keys.length) { clearAllErrors(); return; }
      setFieldErrors(current => {
        let changed = false;
        const next = { ...current };
        for (const key of keys) if (key in next) { delete next[key]; changed = true; }
        return changed ? next : current;
      });
      setFormError('');
    };
    const clearModelErrors = () => {
      setFieldErrors(current => {
        const kept = Object.entries(current).filter(([key]) => !key.startsWith('models-'));
        return kept.length === Object.keys(current).length ? current : Object.fromEntries(kept);
      });
      setFormError('');
    };
    const showErrors = (errors, general = '') => {
      setFieldErrors(errors);
      setFormError(general);
      const first = Object.keys(errors)[0];
      setFocusRequest(first ? { key: first } : general ? { key: 'form' } : null);
    };
    const showPlacement = (message, placement) => {
      if (placement.field) showErrors({ [placement.field]: message });
      else showErrors({}, placement.general || message);
    };

    const changeTab = next => {
      if (tab === next) return;
      setTab(next);
      clearAllErrors();
    };
    const onTabKeyDown = (event, index) => {
      const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (!delta) return;
      event.preventDefault();
      const next = (index + delta + TABS.length) % TABS.length;
      changeTab(TABS[next].id);
      tabRefs.current[next]?.focus?.();
    };
    const changeKsyunKey = event => {
      requestRef.current += 1;
      setKsyunKey(event.target.value);
      setModels([]);
      setModelId('');
      setFetching(false);
      setFetchNotice('');
      clearFieldErrors('ksyunKey', 'ksyunModel');
    };
    const fetchModels = async () => {
      const key = ksyunKey.trim();
      if (!key) { showErrors({ ksyunKey: '请填写星流 API-Key' }); return; }
      const request = ++requestRef.current;
      setFetching(true); clearAllErrors(); setFetchNotice('');
      try {
        const result = await dshModel.listKingsoftModels(key);
        if (!aliveRef.current || request !== requestRef.current) return;
        const list = Array.isArray(result?.models) ? result.models : [];
        setModels(list);
        setModelId(result?.preferredId || list[0]?.id || '');
        setFetchNotice(list.length ? `已获取 ${list.length} 个可用模型` : '没有获取到可用模型');
      } catch (reason) {
        if (!aliveRef.current || request !== requestRef.current) return;
        setModels([]); setModelId('');
        const message = messageOf(reason);
        showPlacement(message, placementForKsyunError(message));
      } finally {
        if (aliveRef.current && request === requestRef.current) setFetching(false);
      }
    };
    const patchCustom = (patch, errorKey) => {
      setCustom(current => ({ ...current, ...patch }));
      clearFieldErrors(errorKey);
    };
    const changeModelId = (index, value) => {
      setCustom(current => ({ ...current, modelIds: current.modelIds.map((item, cursor) => cursor === index ? value : item) }));
      clearFieldErrors(`models-${index}`);
    };
    const addModelId = () => { setCustom(current => ({ ...current, modelIds: [...current.modelIds, ''] })); clearModelErrors(); };
    const removeModelId = index => {
      setCustom(current => ({ ...current, modelIds: current.modelIds.filter((_, cursor) => cursor !== index) }));
      clearModelErrors();
    };

    const finishSave = () => {
      dispatchCredentialChanged();
      onSaved?.();
    };
    const submit = async () => {
      if (saving) return;
      if (tab === 'ksyun') {
        const key = ksyunKey.trim();
        if (!key) { showErrors({ ksyunKey: '请填写星流 API-Key' }); return; }
        clearAllErrors();
        setSaving(true);
        try {
          await dshModel.connectKingsoftPreset(key, modelId || undefined);
          finishSave();
        } catch (reason) {
          if (aliveRef.current) {
            const message = messageOf(reason);
            showPlacement(message, placementForKsyunError(message));
          }
        } finally {
          if (aliveRef.current) setSaving(false);
        }
        return;
      }
      const supplierName = custom.supplierName.trim();
      const protocol = custom.protocol.trim();
      const baseUrl = custom.baseUrl.trim();
      const apiKey = custom.apiKey.trim();
      const errors = {};
      if (!supplierName) errors.supplier = '请填写供应商名称';
      if (!protocol) errors.protocol = '请选择 API 协议';
      if (!baseUrl) errors.baseUrl = '请填写 API 地址';
      if (!apiKey) errors.apiKey = '请填写 API Key';
      custom.modelIds.forEach((value, index) => {
        if (!value.trim()) errors[`models-${index}`] = '请填写模型 ID';
      });
      if (Object.keys(errors).length) { showErrors(errors); return; }
      clearAllErrors();
      setSaving(true);
      try {
        await dshModel.connectOnboardingCustomProvider({ connectionName: supplierName, protocol, baseUrl, apiKey, modelIds: custom.modelIds.map(item => item.trim()) });
        finishSave();
      } catch (reason) {
        if (aliveRef.current) {
          const message = messageOf(reason);
          showPlacement(message, placementForCustomError(message));
        }
      } finally {
        if (aliveRef.current) setSaving(false);
      }
    };

    const errorProps = key => fieldErrors[key] ? { 'aria-invalid': 'true', 'aria-describedby': `ako-error-${key}` } : {};
    const renderFieldError = key => fieldErrors[key]
      ? h('p', { key: `error-${key}`, id: `ako-error-${key}`, className: 'ako-field-error', role: 'alert' }, fieldErrors[key])
      : null;

    return h('div', { className: 'agentkit-onboarding-form-wrap' },
      h('div', { className: 'ako-tabs', role: 'tablist', 'aria-label': '选择模型服务方式' },
        TABS.map((item, index) => h('button', {
          key: item.id, ref: element => { tabRefs.current[index] = element; }, type: 'button', role: 'tab',
          id: `ako-tab-${item.id}`, 'aria-selected': tab === item.id ? 'true' : 'false',
          'aria-controls': `ako-panel-${item.id}`, tabIndex: tab === item.id ? 0 : -1,
          className: 'ako-tab', onClick: () => changeTab(item.id), onKeyDown: event => onTabKeyDown(event, index),
        }, item.label))),
      h('form', { className: 'ako-form', onSubmit: event => { event.preventDefault(); void submit(); }, noValidate: true, 'aria-busy': saving ? 'true' : 'false' },
          h('div', { ref: panelRef, id: `ako-panel-${tab}`, role: 'tabpanel', 'aria-labelledby': `ako-tab-${tab}`, className: 'ako-panel', 'data-onboarding-tab': tab },
          tab === 'ksyun' ? [
            h('div', { key: 'key', className: 'ako-field', 'data-error-key': 'ksyunKey' },
              h('label', { className: 'ako-label', htmlFor: 'ako-ksyun-key' }, '星流 API-Key'),
              h('div', { className: 'ako-key-row' },
                h(SecretInput, { id: 'ako-ksyun-key', label: '星流 API-Key', value: ksyunKey, className: 'ako-input', placeholder: '请输入星流 API-Key', autoComplete: 'new-password', 'data-modal-autofocus': true, ...errorProps('ksyunKey'), onChange: changeKsyunKey }),
                h('button', { type: 'button', className: 'ako-btn ako-btn-outline ako-fetch-button', disabled: fetching || saving, onClick: () => { void fetchModels(); } }, fetching ? '获取中…' : '获取可用模型')),
              renderFieldError('ksyunKey'),
              h('p', { className: 'ako-helper' }, '若无可用 API-Key，请前往星流平台 ', externalLink(h, KSYUN_API_KEY_URL, '新建 API-Key')),
              fetchNotice ? h('p', { className: 'ako-note', role: 'status' }, fetchNotice) : null),
            h('div', { key: 'model', className: 'ako-field', 'data-error-key': 'ksyunModel' },
              h('label', { className: 'ako-label', htmlFor: 'ako-ksyun-model' }, '选择模型'),
              h('select', { id: 'ako-ksyun-model', className: 'ako-select', 'aria-label': '选择模型', value: modelId, ...errorProps('ksyunModel'), onChange: event => { setModelId(event.target.value); clearFieldErrors('ksyunModel'); }, disabled: fetching || saving },
                h('option', { value: '' }, '默认第一个'),
                ...models.map(item => h('option', { key: item.id, value: item.id }, item.name || item.id))),
              renderFieldError('ksyunModel'))
          ] : [
            h('div', { key: 'supplier', className: 'ako-field', 'data-error-key': 'supplier' },
              h('label', { className: 'ako-label', htmlFor: 'ako-custom-supplier' }, '供应商名称'),
              h('input', { id: 'ako-custom-supplier', className: 'ako-input', 'aria-label': '供应商名称', value: custom.supplierName, placeholder: '请输入，如 小米MiMo / Deepseek', autoComplete: 'off', ...errorProps('supplier'), onChange: event => patchCustom({ supplierName: event.target.value }, 'supplier') }),
              renderFieldError('supplier')),
            h('div', { key: 'protocol', className: 'ako-field', 'data-error-key': 'protocol' },
              h('label', { className: 'ako-label', htmlFor: 'ako-custom-protocol' }, 'API 协议'),
              h('select', { id: 'ako-custom-protocol', className: 'ako-select', 'aria-label': 'API 协议', value: custom.protocol, ...errorProps('protocol'), onChange: event => patchCustom({ protocol: event.target.value }, 'protocol') },
                ...PROTOCOL_OPTIONS.map(item => h('option', { key: item.value, value: item.value }, item.label))),
              renderFieldError('protocol')),
            h('div', { key: 'url', className: 'ako-field', 'data-error-key': 'baseUrl' },
              h('label', { className: 'ako-label', htmlFor: 'ako-custom-url' }, 'API 地址'),
              h('input', { id: 'ako-custom-url', className: 'ako-input', 'aria-label': 'API 地址', value: custom.baseUrl, placeholder: '请填写基础 API 地址，如 https://kspmas.ksyun.com/v1', autoComplete: 'off', spellCheck: false, ...errorProps('baseUrl'), onChange: event => patchCustom({ baseUrl: event.target.value }, 'baseUrl') }),
              renderFieldError('baseUrl')),
            h('div', { key: 'key', className: 'ako-field', 'data-error-key': 'apiKey' },
              h('label', { className: 'ako-label', htmlFor: 'ako-custom-key' }, 'API Key'),
              h(SecretInput, { id: 'ako-custom-key', label: 'API Key', value: custom.apiKey, className: 'ako-input', placeholder: '请输入 API Key', autoComplete: 'new-password', ...errorProps('apiKey'), onChange: event => patchCustom({ apiKey: event.target.value }, 'apiKey') }),
              renderFieldError('apiKey')),
            h('div', { key: 'models', className: 'ako-field' },
              h('label', { className: 'ako-label', htmlFor: 'ako-custom-model-0' }, '模型 ID'),
              ...custom.modelIds.map((value, index) => h('div', { key: index, className: 'ako-model-item', 'data-error-key': `models-${index}` },
                h('div', { className: 'ako-model-row' },
                  h('input', { id: `ako-custom-model-${index}`, className: 'ako-input', 'aria-label': index === 0 ? '模型 ID' : `模型 ID ${index + 1}`, value, placeholder: '如 DeepSeek', autoComplete: 'off', spellCheck: false, ...errorProps(`models-${index}`), onChange: event => changeModelId(index, event.target.value) }),
                  custom.modelIds.length > 1 ? h('button', { type: 'button', className: 'ako-remove', title: '删除模型', 'aria-label': `移除模型 ID ${index + 1}`, onClick: () => removeModelId(index) },
                    h('i', { className: 'kpc-font k-icon-delete', 'aria-hidden': true })) : null),
                renderFieldError(`models-${index}`))),
              h('button', { type: 'button', className: 'ako-add-model', onClick: addModelId }, '+ 添加模型'))
          ]),
        formError ? h('p', { className: 'ako-error', role: 'alert', tabIndex: -1, 'data-error-key': 'form' }, formError) : null,
        h('div', { className: 'ako-footer' },
          h('button', { type: 'button', className: 'ako-btn ako-btn-secondary', onClick: onOpenFullSettings }, '前往完整设置'),
          h('button', { type: 'button', className: 'ako-btn ako-btn-secondary', onClick: onSkip }, '稍后设置'),
          h('button', { type: 'submit', 'data-variant': 'primary', className: 'ako-btn ako-btn-primary', disabled: saving }, saving ? '检查中…' : '保存并检查'))));
  }
  return OnboardingModelForm;
}
