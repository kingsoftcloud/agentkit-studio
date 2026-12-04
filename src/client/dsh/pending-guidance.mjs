const dockStyle = {
  display: 'grid', gap: 6, padding: '6px 10px', fontSize: 12,
  color: 'var(--dsw-alias-label-secondary, #777)',
};
const rowStyle = { display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 };
const previewStyle = {
  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  color: 'var(--dsw-alias-label-primary, inherit)',
};

export function installPendingGuidance(ctx, h) {
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register(
    { name: 'conversation.input.dock', id: 'agentkit-studio-pending-guidance', order: 19 },
    ({ useProjection }) => {
      const inbox = useProjection('inbox');
      const pending = inbox?.['next-step']?.filter(message => message.source?.kind === 'user');
      if (!pending?.length) return null;
      return h('div', { 'aria-live': 'polite', 'data-studio-pending-guidance': '', style: dockStyle },
        pending.map(message => {
          const preview = message.content.filter(part => part.type === 'text')
            .map(part => part.text).join('').trim() || '附件消息';
          return h('div', { key: message.id, style: rowStyle },
            h('span', { style: { flexShrink: 0 } }, '已发送 · 等待当前步骤'),
            h('span', { style: previewStyle, title: preview }, preview),
          );
        }));
    },
  ));
}
