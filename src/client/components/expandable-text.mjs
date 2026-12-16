/** Measure the text at its rendered width so resizing can reveal or remove the disclosure. */
export function createExpandableText({ React: { createElement: h, useEffect, useRef, useState } }) {
  return function ExpandableText({ text, label }) {
    const ref = useRef(null);
    const [overflows, setOverflows] = useState(false);
    const [open, setOpen] = useState(false);
    useEffect(() => {
      const element = ref.current;
      if (!element) return;
      const measure = () => {
        const lineHeight = parseFloat(getComputedStyle(element).lineHeight);
        setOverflows(element.scrollHeight > lineHeight * 2 + 1);
      };
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(element);
      return () => observer.disconnect();
    }, [text]);
    return h('div', { className: 'ak-expandable-text' },
      h('div', { ref, className: 'ak-expandable-body', 'data-expanded': open && overflows ? 'true' : undefined }, text),
      overflows ? h('button', { type: 'button', className: 'studio-inline-action', 'aria-expanded': open, 'aria-label': (open ? '收起' : '展开') + label,
        onClick: () => setOpen(value => !value) }, open ? '收起' : '展开') : null);
  };
}
