import { ROUTEMIND_INTRODUCTION_PATH } from '../../star-harness-detail.mjs';
import { isStarFlowInferenceEndpoint } from '../../routemind-endpoint.mjs';
import overviewStyles from '../styles/routemind-detail.css.mjs';

/** Product overview inside the DSH plugin detail shell. */
export function routeMindOverview(h, document, configuration) {
  const image = new URL(ROUTEMIND_INTRODUCTION_PATH.slice(1), document.baseURI).href;
  return h('section', { 'aria-label': 'RouteMind 功能介绍', 'data-studio-routemind-overview': true },
    h('style', null, overviewStyles),
    h('figure', { className: 'rm-figure' },
      h('figcaption', { className: 'rm-caption' },
        h('h3', null, '让任务决定用哪个模型'),
        h('p', null, '在 Studio 选 Auto 后，可把请求交给已配置的星流均衡接入点。未配置接入点时，继续按模型能力和费用自动选择。'),
        h('p', null, '在 AgentKit 中也可接入同一套选模策略。')),
      h('img', { className: 'rm-illustration', src: image,
        alt: 'Studio 模型菜单中的 Auto 和星流模型能力参考图示意', width: 1180, height: 840 })),
    h('p', { className: 'rm-note' },
      '悬停 Auto 可查看路由能力参考，悬停具体模型可查看已有的评分和价格。'), configuration);
}


export function createRouteMindOverview({ React: { createElement: h, useEffect, useState }, hostRemote, document }) {
  return function RouteMindOverview() {
    const [settings, setSettings] = useState(null);
    const [profileId, setProfileId] = useState('');
    const [feedback, setFeedback] = useState('');
    const [saving, setSaving] = useState(false);
    useEffect(() => {
      let mounted = true;
      void hostRemote.settings().then(value => {
        if (!mounted) return;
        setSettings(value);
        setProfileId(value.routeMindBalancedProfileId || '');
      }).catch(() => { if (mounted) setFeedback('读取星流接入点失败。'); });
      return () => { mounted = false; };
    }, []);

    const endpoints = (settings?.modelProfiles ?? []).filter(profile => profile.enabled !== false
      && isStarFlowInferenceEndpoint(profile));
    async function save(event) {
      event.preventDefault();
      setSaving(true);
      setFeedback('');
      try {
        const updated = await hostRemote.updateSettings({ routeMindBalancedProfileId: profileId });
        setProfileId(updated.routeMindBalancedProfileId || '');
        setSettings(updated);
        setFeedback('已保存。');
      } catch {
        setFeedback('保存星流接入点失败。');
      } finally {
        setSaving(false);
      }
    }

    return routeMindOverview(h, document, h('form', { className: 'rm-routing-settings', onSubmit: save },
      h('label', null, '星流均衡接入点',
        h('select', { value: profileId, disabled: !settings || saving, onChange: event => setProfileId(event.target.value) },
          h('option', { value: '' }, '选择已配置的接入点'),
          ...endpoints.map(profile => h('option', { key: profile.id, value: profile.id }, profile.displayName || profile.modelName)))),
      h('p', { className: 'rm-note' }, '在星流控制台把接入点的路由策略设为「均衡」，再到「模型与凭证」添加该接入点。'),
      h('button', { type: 'submit', disabled: !settings || saving
        || profileId === (settings.routeMindBalancedProfileId || '') }, saving ? '保存中…' : '保存'),
      h('output', { role: 'status' }, feedback)));
  };
}
