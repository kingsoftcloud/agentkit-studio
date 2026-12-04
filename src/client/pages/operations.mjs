import { OPERATIONS_FOCUS_KEY, consumeOperationsFocus, readOperationsFocus } from '../operations-focus.mjs';

export function createOperationsWorkspace({
  ui: { React: { createElement: h, useState, useEffect }, ChannelsPage, EvaluationPage, ObservabilityPage, DeliveryPage, StudioSubnav },
  window = globalThis.window,
}) {
  function OperationalPage({ page, focus, onClearFocus }) {
    if (page === 'evaluation') return h(EvaluationPage);
    if (page === 'observability') return h(ObservabilityPage, { focus, onClearFocus });
    if (page === 'channels') return h(ChannelsPage);
    return null;
  }

  function OperationsWorkspace() {
    const [focus, setFocus] = useState(() => readOperationsFocus(window));
    const [tab, setTab] = useState(() => focus?.tab || 'delivery');
    useEffect(() => {
      const receive = event => { setFocus(event.detail); setTab(event.detail.tab); };
      window.addEventListener(OPERATIONS_FOCUS_KEY, receive);
      return () => window.removeEventListener(OPERATIONS_FOCUS_KEY, receive);
    }, []);
    useEffect(() => {
      if (focus?.tab === 'observability' && tab === focus.tab) consumeOperationsFocus(window, focus);
    }, [tab, focus]);
    return h('div', null,
      h(StudioSubnav, { variant: 'segmented', value: tab, onChange: setTab, items: [{ id: 'delivery', label: '构建与部署' }, { id: 'evaluation', label: '评测' }, { id: 'observability', label: '观测' }, { id: 'channels', label: 'Channels' }] }),
      tab === 'delivery' ? h(DeliveryPage, { focus: focus?.tab === tab ? focus : undefined }) : h(OperationalPage, { page: tab, focus: focus?.tab === tab ? focus : undefined, onClearFocus: () => setFocus(null) }));
  }
  return { OperationalPage, OperationsWorkspace };
}
