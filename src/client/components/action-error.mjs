// One announcement per Studio window, outside scrolling panels and dialogs.
export function createActionError({ document }) {
  let dismiss, disposed = false;
  function show(message) {
    if (disposed || !message || !document?.body) return;
    dismiss?.();
    const notice = document.createElement('div');
    notice.className = 'ak-action-error';
    const text = document.createElement('span');
    text.setAttribute('role', 'alert');
    text.setAttribute('aria-atomic', 'true');
    const close = document.createElement('button');
    close.type = 'button';
    close.setAttribute('aria-label', '关闭错误提示');
    close.textContent = '×';
    notice.append(text, close);
    document.body.append(notice);
    text.textContent = String(message);
    let timer;
    const pause = () => clearTimeout(timer);
    const hide = () => {
      pause();
      notice.remove();
      if (dismiss === hide) dismiss = null;
    };
    const resume = () => {
      pause();
      if (dismiss === hide && !notice.matches(':hover, :focus-within')) timer = setTimeout(hide, 6000);
    };
    dismiss = hide;
    close.onclick = hide;
    notice.onmouseenter = close.onfocus = pause;
    notice.onmouseleave = resume;
    close.onblur = () => queueMicrotask(resume);
    resume();
    return hide;
  }
  return { show, dispose() { disposed = true; dismiss?.(); } };
}

// Keep field validation and recovery controls in context. Only failures of
// explicit actions also get a top-of-window announcement.
export function reportFailure(showError, setError, message) {
  setError(message);
  showError?.(message);
}
