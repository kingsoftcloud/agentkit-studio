const POLL_MS = 700
// The host ends the shared prediction after 20 seconds.
const POLL_TIMEOUT_MS = 23000
const PROMPT_PREDICTION_STATE_PATH = '/api/agentkit/prompt-prediction/state'
const PROMPT_PREDICTION_FEEDBACK_PATH = '/api/agentkit/prompt-prediction/feedback'
const PROMPT_PREDICTION_SETTING_EVENT = 'agentkit-studio:prompt-prediction-setting'

export function readPromptPredictionEnabled(window) {
  try { return window.localStorage.getItem('agentkit-studio.prompt-prediction.enabled') !== '0' } catch { return true }
}

export function setPromptPredictionEnabled(window, enabled) {
  try { window.localStorage.setItem('agentkit-studio.prompt-prediction.enabled', enabled ? '1' : '0') } catch { /* private mode */ }
  window.dispatchEvent(new CustomEvent(PROMPT_PREDICTION_SETTING_EVENT, { detail: { enabled } }))
}

function renderHint(h, ref, text, window) {
  const showKey = !window.matchMedia?.('(pointer: coarse)').matches
  return h('span', {
    ref, 'data-agentkit-prediction-anchor': 'ghost',
    style: { display: 'inline-flex', alignItems: 'center', maxWidth: '100%', verticalAlign: 'top', gap: '8px' },
  },
  h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, text),
  showKey && h('kbd', {
    'aria-hidden': true,
    style: {
      flex: 'none', fontFamily: 'inherit', fontSize: '11px', lineHeight: '15px', fontWeight: 500,
      border: '1px solid currentColor', borderRadius: '4px', paddingInline: '4px',
    },
  }, 'Tab'))
}

/** Observe the composer without adding a second editor or changing its layout. */
export function installPromptPrediction(ctx, { React, h, window }) {
  ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register(
    { name: 'conversation.input.overlay', id: 'agentkit-studio-prompt-prediction', order: -20 },
    props => h(PromptPredictionOverlay, { ...props, React, h, window, slots: ctx.slots }),
  ))
}

function PromptPredictionOverlay(props) {
  const { React, h, window, useInput, inputActions, sessionId, slots } = props
  if (typeof useInput !== 'function' || inputActions === undefined || sessionId === undefined) return null
  const empty = useInput(input => input?.phase === 'plain' && !input.draft
    && !input.attachmentIds?.length && !input.occurrences?.length && !input.queue?.length)
  const busy = typeof props.useSession === 'function' && props.useSession(session =>
    session.openState !== 'open' || session.running || session.removed || session.blank
    || session.awaitingFirstTurn || !!session.pendingSubmissions?.length || !!session.subagent)
  const plan = typeof props.useProjection === 'function'
    ? props.useProjection('plan', value => value != null && (value.pending ? !value.active : value.active))
    : false
  const [snapshot, setSnapshot] = React.useState(null)
  const [dismissed, setDismissed] = React.useState(null)
  const [enabled, setEnabled] = React.useState(() => readPromptPredictionEnabled(window))
  const hintRef = React.useRef(null)

  React.useEffect(() => {
    const onSetting = event => setEnabled(event.detail?.enabled !== false)
    window.addEventListener(PROMPT_PREDICTION_SETTING_EVENT, onSetting)
    return () => window.removeEventListener(PROMPT_PREDICTION_SETTING_EVENT, onSetting)
  }, [window])

  const active = enabled && empty && !busy && !plan
  const visible = active && snapshot?.sessionId === sessionId && snapshot.status === 'ready'
    && typeof snapshot.text === 'string' && snapshot.text.length > 0
    && !(dismissed?.sessionId === sessionId && dismissed.turnSeq === snapshot.turnSeq && dismissed.text === snapshot.text)

  React.useEffect(() => {
    if (!active) {
      setSnapshot(null)
      return undefined
    }
    let cancelled = false
    let timer
    let controller
    let revision = -1
    let lastStatus = null
    const poll = async () => {
      if (cancelled) return
      controller = new AbortController()
      const timeout = window.setTimeout(() => controller.abort(), POLL_TIMEOUT_MS)
      try {
        const response = await window.fetch(`${PROMPT_PREDICTION_STATE_PATH}?sessionId=${encodeURIComponent(sessionId)}&rev=${revision}&wait=1`, {
          headers: { accept: 'application/json' }, signal: controller.signal,
        })
        if (!response.ok) throw new Error(`prediction state ${response.status}`)
        const next = await response.json()
        if (!cancelled && next?.unchanged === true) {
          // The host can decline to start a prediction (for example while concurrent
          // models are saturated). Ask for a full snapshot again instead of letting the
          // revision short-circuit the poll forever.
          if (lastStatus === 'idle' || lastStatus === 'pending') revision = -1
        } else if (!cancelled && Number.isSafeInteger(next?.rev)) {
          revision = next.rev
          lastStatus = next.status
          setSnapshot({ ...next, sessionId })
        }
      } catch {
        if (!cancelled) { revision = -1; setSnapshot(null) }
      } finally {
        window.clearTimeout(timeout)
        // A new draft or turn changes active and restarts the effect. There
        // is nothing to poll after this turn has a final answer.
        if (!cancelled && !['ready', 'none', 'ineligible', 'failed', 'unknown-session'].includes(lastStatus)) {
          timer = window.setTimeout(poll, POLL_MS)
        }
      }
    }
    void poll()
    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
      controller?.abort()
    }
  }, [active, sessionId, window])

  // The editor owns the baseline, wrapping, composition visibility and fallback.
  // Claim the placeholder only for the session with a ready suggestion.
  const suggestion = visible ? snapshot.text : null
  React.useEffect(() => {
    if (!suggestion) return
    return slots.inject('conversation.input.placeholder', () => slots.register({
      name: 'conversation.input.placeholder', order: 100,
      select: owner => owner.sessionId === sessionId ? suggestion : null,
    }, ({ matched }) => renderHint(h, hintRef, matched, window)))
  }, [slots, sessionId, suggestion, window, h])

  const sendFeedback = React.useCallback(action => {
    void window.fetch(PROMPT_PREDICTION_FEEDBACK_PATH, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, action, turnSeq: snapshot?.turnSeq ?? null }),
    }).catch(() => {})
  }, [sessionId, snapshot?.turnSeq, window])

  const accept = React.useCallback(() => {
    if (!visible) return false
    try {
      const span = inputActions.captureInsertion()
      if (!inputActions.insertText(snapshot.text, span)) {
        sendFeedback('conflict')
        return false
      }
      sendFeedback('accepted')
      setDismissed(snapshot)
      setSnapshot(null)
      return true
    } catch {
      sendFeedback('conflict')
      return false
    }
  }, [inputActions, sendFeedback, snapshot, visible])

  React.useEffect(() => {
    if (!visible) return undefined
    const onKeyDown = event => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229) return
      if (!['Tab', 'ArrowRight', 'Escape'].includes(event.key)) return
      if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return
      const card = hintRef.current?.closest('[data-composer-card]')
      const editor = card?.querySelector('[data-composer-input]')
      if (!editor?.contains(editor.ownerDocument.activeElement) || editor.textContent
        || editor.hasAttribute('data-composer-composing')) return
      if (event.key === 'Escape') {
        setDismissed(snapshot)
        sendFeedback('dismissed')
        event.preventDefault()
        event.stopImmediatePropagation()
        return
      }
      if (!accept()) return
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [accept, sessionId, sendFeedback, snapshot, visible, window])

  return null
}
