import credentialOnboardingStyles from '../styles/credential-onboarding.css.mjs';
import neonGlyphsStyles from '../styles/neon-glyphs.css.mjs';
import onboardingFormStyles from '../styles/onboarding-model-form.css.mjs';
import { resolvePaletteStyles } from '../styles/palette.mjs';
import { leaseDocumentResource } from '../dsh/document-resource.mjs';
import { BRAND as DEFAULT_BRAND } from '../theme.mjs';
import { bridgeStartupMessage } from '../../contracts/transport.mjs';
import { createNeonGlyphs } from '../components/neon-glyphs.mjs';
import { createOnboardingModelForm } from './onboarding-model-form.mjs';

/** Set once the user finishes or dismisses the guide, so it is not auto-shown again. */
const ONBOARDING_DONE_KEY = 'agentkit-studio:onboarding-done';
const ONBOARDING_GLYPH_PROPS = Object.freeze({
  colors: Object.freeze(['#b8a6fa', '#6f90ea', '#60bdf5']),
  cellSize: 15,
  depth: 12,
  tilt: 25,
  turn: 0,
  perspective: 60,
  sway: 0.5,
  density: 0.1,
  speed: 0.15,
  trails: 0.25,
  glow: 0.75,
  scramble: 0.5,
  fade: 0.75,
  aberration: 0.5,
  lightMode: false,
  // Cap the canvas backing store at 1.25x. The full-screen ray-marched scene is
  // GPU-heavy; on a 1.5x desktop the default DPR dropped ambient motion to ~17 fps.
  dpr: 1.25,
  mouseInteraction: true,
  // The tutorial's default click burst fires from empty modal space; in a
  // first-run credential form that is distraction rather than feedback.
  burstOnClick: false,
});

export function createCredentialOnboarding({
  ui: { React: { createElement: h, useEffect, useRef, useState }, Modal, StudioMark, SecretInput, BRAND = DEFAULT_BRAND },
  hostRemote, window = globalThis.window, document = globalThis.document
}) {
  const NeonGlyphs = createNeonGlyphs({ React: { createElement: h, useEffect, useRef, useState }, window, document });
  const OnboardingModelForm = createOnboardingModelForm({ React: { createElement: h, useEffect, useRef, useState }, SecretInput, window });

  function ensureCredentialOnboardingStyles() {
    if (!document?.head) return () => {};
    return leaseDocumentResource(document, 'agentkit-studio:onboarding', () => {
      if (document.getElementById('agentkit-credential-onboarding-motion')) return () => {};
      const style = document.createElement('style');
      style.id = 'agentkit-credential-onboarding-motion';
      style.textContent = resolvePaletteStyles(credentialOnboardingStyles + '\n' + onboardingFormStyles + '\n' + neonGlyphsStyles, { ...BRAND, controlBorder: BRAND.controlBorder || BRAND.border });
      document.head.appendChild(style);
      return () => style.remove();
    });
  }

  function CredentialOnboarding({ explicit = false, complete = () => {}, openSection = () => {}, dshModel } = {}) {
    const [state, setState] = useState({ status: 'loading', configured: false });
    const [open, setOpen] = useState(false);
    const [reduceMotion, setReduceMotion] = useState(() => Boolean(window?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches));
    const lifetime = useRef({ active: true, generation: 0, dismissed: false, completed: false });
    const check = async ({ manual = false } = {}) => {
      const generation = ++lifetime.current.generation;
      setState(current => ({ ...current, status: 'loading', error: '' }));
      const acknowledged = (() => { try { return window.localStorage?.getItem(ONBOARDING_DONE_KEY) === '1'; } catch { return false; } })();
      try {
        const result = await hostRemote.modelCredentialStatus();
        if (!lifetime.current.active || generation !== lifetime.current.generation) return;
        const next = { status: 'ready', configured: result?.configured === true };
        setState(next);
        // 已配置就不自动弹（首次就有、或刚在引导里配好都一样），只有手动打开才显示。
        // 未配置且用户没跳过才首次弹一次；跳过（有标记）后不再自动弹。
        if (next.configured && !explicit && !manual) {
          setOpen(false);
          if (!lifetime.current.completed) { lifetime.current.completed = true; complete(); }
        } else {
          setOpen(explicit || manual || (!next.configured && !acknowledged && !lifetime.current.dismissed));
        }
      } catch {
        if (!lifetime.current.active || generation !== lifetime.current.generation) return;
        // Host 未连接且用户没跳过才显示「正在连接」；连接就绪后由 credential-recheck 重试。
        setState({ status: 'error', configured: false, error: bridgeStartupMessage() });
        if (!lifetime.current.dismissed && (explicit || manual || !acknowledged)) setOpen(true);
      }
    };
    useEffect(() => {
      lifetime.current.active = true;
      const releaseStyles = ensureCredentialOnboardingStyles();
      void check();
      const refresh = event => {
        // A successful explicit key deletion invalidates the old "later"
        // acknowledgement. The next launch must be allowed to show onboarding
        // again instead of silently keeping an unusable workspace.
        if (event?.detail?.configured === false) {
          try { window.localStorage?.removeItem(ONBOARDING_DONE_KEY); } catch { /* storage unavailable */ }
        }
        void check();
      };
      window.addEventListener('agentkit-studio:model-credential-changed', refresh);
      window.addEventListener('agentkit-studio:credential-recheck', refresh);
      return () => {
        releaseStyles();
        lifetime.current.active = false; lifetime.current.generation += 1;
        window.removeEventListener('agentkit-studio:model-credential-changed', refresh);
        window.removeEventListener('agentkit-studio:credential-recheck', refresh);
      };
    }, []);
    useEffect(() => {
      const query = window?.matchMedia?.('(prefers-reduced-motion: reduce)');
      if (!query) return undefined;
      const sync = () => setReduceMotion(Boolean(query.matches));
      query.addEventListener?.('change', sync);
      query.addListener?.(sync);
      return () => {
        query.removeEventListener?.('change', sync);
        query.removeListener?.(sync);
      };
    }, []);
    // The welcome dialog is a full-screen modal that starts below the traffic
    // lights, so the blank macOS title band above it has no drag surface: DSH's
    // chrome drag rows and product-document's Studio strip both only exist for
    // mounted chrome pages, and the shell is not mounted yet on a first run.
    // Mount the same transparent strip while the dialog is open, and take it
    // away with the dialog.
    useEffect(() => {
      if (!open) return () => {};
      const doc = document;
      if (!doc?.body || doc.documentElement?.dataset?.platform !== 'darwin') return () => {};
      const strip = doc.createElement('div');
      strip.setAttribute('data-studio-onboarding-drag', 'true');
      strip.setAttribute('aria-hidden', 'true');
      strip.style.cssText = 'position:fixed;top:0;left:80px;right:0;height:var(--dsh-frame-chrome-top,40px);'
        + 'margin:0;padding:0;border:0;background:transparent;pointer-events:none;z-index:2147483000;'
        + '-webkit-app-region:drag;app-region:drag';
      doc.body.appendChild(strip);
      return () => strip.remove();
    }, [open]);
    if (!open) return null;
    const close = () => {
      lifetime.current.dismissed = true;
      setOpen(false);
      try { window.localStorage?.setItem(ONBOARDING_DONE_KEY, '1'); } catch { /* storage unavailable: only this run is affected */ }
      complete();
    };
    const loading = state.status === 'loading';
    // 未配置默认就是可填的简洁表单；已配置显示「可以开始对话了」，点更换模型才进表单。
    const showForm = !state.configured;
    const errorState = state.status === 'error';
    const formState = showForm && !errorState;
    const openModels = () => { close(); openSection('models'); };
    const actions = formState ? null : h('div', { className: 'agentkit-onboarding-actions', 'data-studio-controls': true },
      errorState
        ? [
          h('button', { key: 'retry', type: 'button', 'data-variant': 'primary', onClick: () => check({ manual: true }), className: 'ako-btn ako-btn-primary' }, '重试'),
          h('button', { key: 'later', type: 'button', onClick: close, className: 'ako-btn ako-btn-secondary' }, '稍后设置'),
          h('button', { key: 'full', type: 'button', onClick: openModels, className: 'ako-btn ako-btn-secondary' }, '前往完整设置'),
        ]
        : [
          h('button', { key: 'chat', type: 'button', 'data-modal-autofocus': true, 'data-variant': 'primary', onClick: close, className: 'ako-btn ako-btn-primary' }, '开始对话'),
          h('button', { key: 'change', type: 'button', onClick: openModels, className: 'ako-btn ako-btn-secondary' }, '更换模型'),
        ]);
    const brand = h('div', { className: 'agentkit-onboarding-brand' }, h(StudioMark, { size: 24, title: '' }), h('span', null, 'AgentKit Studio'));
    const card = formState
      ? h('section', { className: 'agentkit-onboarding-card', 'aria-label': '连接模型' },
        brand,
        h('h1', { className: 'agentkit-onboarding-sr-only' }, '连接你的模型'),
        h(OnboardingModelForm, { dshModel, onSaved: close, onSkip: close, onOpenFullSettings: openModels }))
      : h('section', { className: 'agentkit-onboarding-card agentkit-onboarding-card-summary' },
        brand,
        h('h1', { className: 'agentkit-onboarding-summary-title' }, showForm ? '连接你的模型' : '可以开始对话了'),
        h('p', { className: 'agentkit-onboarding-intro' }, errorState ? state.error : (loading ? '正在检查本机模型配置…' : '已检测到可用模型凭证。')),
        actions);
    return h(Modal, {
      open, onClose: close, headless: true, className: 'agentkit-onboarding-dialog', title: showForm ? '连接你的模型' : '模型凭证已就绪', footer: formState ? undefined : actions,
    }, h('div', { className: 'agentkit-onboarding-stage' },
      h('div', { className: 'agentkit-onboarding-scene', 'aria-hidden': 'true', 'data-studio-onboarding-scene': true },
        reduceMotion ? null : h(NeonGlyphs, ONBOARDING_GLYPH_PROPS),
        h('div', { className: 'agentkit-onboarding-scrim' })),
      h('div', { className: 'agentkit-credential-onboarding-content', 'data-studio-onboarding-stage': 'welcome' },
        card)));
  }
  return { ensureCredentialOnboardingStyles, CredentialOnboarding };
}
