import { createFormKit } from './form-kit.mjs';

const acceptedTypes = ['image/png', 'image/jpeg', 'image/webp'];
const maxInputBytes = 8 * 1024 ** 2;
const maxAvatarBytes = 256 * 1024;
const outputSize = 224;
const dataPattern = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const agentIdOf = agent => agent?.metadata?.id || agent?.id || '';
const avatarUrlOf = agent => dataPattern.test(agent?.avatarUrl) ? agent.avatarUrl : '';

export function agentAvatarCell(agentId) {
  let hash = 2166136261;
  for (const character of String(agentId || 'agent')) hash = Math.imul(hash ^ character.codePointAt(0), 16777619);
  return hash & 15;
}

export async function prepareAgentAvatar(file, document) {
  if (!file || !acceptedTypes.includes(file.type) || !file.size) throw new Error('请选择 PNG、JPEG 或 WebP 图片。');
  if (file.size > maxInputBytes) throw new Error('请选择 8 MB 以内的图片。');
  const view = document.defaultView || globalThis;
  const bitmap = await view.createImageBitmap(file).catch(() => { throw new Error('无法读取图片，请换一张。'); });
  try {
    if (!bitmap.width || !bitmap.height) throw new Error('无法读取图片，请换一张。');
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = outputSize;
    const size = Math.min(bitmap.width, bitmap.height);
    const x = (bitmap.width - size) / 2;
    const y = (bitmap.height - size) / 2;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('当前窗口无法处理图片。');
    context.drawImage(bitmap, x, y, size, size, 0, 0, outputSize, outputSize);
    const avatarUrl = canvas.toDataURL('image/webp', 0.88);
    if (!dataPattern.test(avatarUrl) || (avatarUrl.length - avatarUrl.indexOf(',') - 1) * 3 / 4 > maxAvatarBytes) throw new Error('图片处理失败，请换一张。');
    return avatarUrl;
  } finally {
    bitmap.close();
  }
}

// #23854: the default avatar is one product-designated portrait (sprite cell
// 0), identical for every Agent. Custom uploads (avatarUrl) keep priority.
const DEFAULT_AVATAR_CELL = 0;

export function createAgentAvatar({ React: { createElement: h } }) {
  return function AgentAvatar({ agent, avatarId, size = 40, onClick, label = '更换 Agent 头像', buttonRef }) {
    const cell = DEFAULT_AVATAR_CELL;
    const url = avatarUrlOf(agent);
    const position = `${(cell % 4) * 100 / 3}% ${Math.floor(cell / 4) * 100 / 3}%`;
    return h(onClick ? 'button' : 'span', {
      className: 'ak-agent-avatar',
      style: { width: size, height: size, backgroundPosition: position },
      ...(onClick ? { type: 'button', onClick, ref: buttonRef, 'aria-label': label, 'aria-haspopup': 'dialog', title: label } : { 'aria-hidden': 'true' }),
    }, url ? h('img', { key: url, src: url, alt: '', draggable: false, onError: event => { event.currentTarget.hidden = true; } }) : null);
  };
}

export function createAgentAvatarEditor({ ui, hostRemote, document = globalThis.document }) {
  const { React: { createElement: h, useEffect, useRef, useState }, ResourceDialog } = ui;
  const AgentAvatar = createAgentAvatar(ui);
  const { Button, Note } = createFormKit(ui);

  function Editor({ agent, agentId, avatarId, size, onUpdated }) {
    const [open, setOpen] = useState(false);
    const [preview, setPreview] = useState('');
    const [status, setStatus] = useState('idle');
    const [error, setError] = useState('');
    const trigger = useRef(null);
    const request = useRef(null);
    const fileVersion = useRef(0);
    const avatarUrl = avatarUrlOf(agent);

    useEffect(() => () => { fileVersion.current++; request.current?.abort(); }, []);

    function close() {
      fileVersion.current++;
      setOpen(false);
      setPreview('');
      setStatus('idle');
      setError('');
      trigger.current?.focus();
    }

    useEffect(() => {
      if (!open) return undefined;
      const escape = event => {
        if (event.key === 'Escape' && !request.current) {
          event.preventDefault();
          close();
        }
      };
      document.addEventListener('keydown', escape);
      return () => document.removeEventListener('keydown', escape);
    }, [open]);

    const chooseFile = async event => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;
      const version = ++fileVersion.current;
      setPreview('');
      setError('');
      setStatus('preparing');
      try {
        const next = await prepareAgentAvatar(file, document);
        if (version === fileVersion.current) setPreview(next);
      } catch (reason) {
        if (version === fileVersion.current) setError(reason?.message || '无法读取图片，请换一张。');
      } finally {
        if (version === fileVersion.current) setStatus('idle');
      }
    };

    const save = async next => {
      if (request.current) return;
      const controller = new AbortController();
      request.current = controller;
      setError('');
      setStatus('saving');
      try {
        const result = await hostRemote.setAgentAvatar(agentId, next, controller.signal);
        if (controller.signal.aborted) return;
        if (result?.agentId !== agentId) throw new Error('未能确认头像已更新，请刷新后重试。');
        onUpdated?.(result);
        close();
      } catch (reason) {
        if (controller.signal.aborted) return;
        setError(reason?.message || '头像更新失败，请重试。');
        setStatus('idle');
      } finally {
        request.current = null;
      }
    };

    const idle = status === 'idle';
    const display = h(AgentAvatar, { agent, avatarId, size, buttonRef: trigger, onClick: () => setOpen(true) });
    return h('div', { className: 'ak-agent-avatar-editor' }, display, open ? h(ResourceDialog, {
      title: '更换 Agent 头像',
      onClose: () => { if (!request.current) close(); },
    }, h('div', { className: 'ak-agent-avatar-chooser' },
      h(AgentAvatar, { agent: preview ? { ...agent, avatarUrl: preview } : agent, avatarId, size: 96 }),
      h('label', { className: 'ak-agent-avatar-picker' },
        h('span', null, '选择图片'),
        h('input', { type: 'file', accept: acceptedTypes.join(','), autoFocus: true, disabled: !idle, onChange: chooseFile }),
        h('small', null, 'PNG、JPEG 或 WebP，最大 8 MB'))),
    error ? Note({ tone: 'danger', role: 'alert' }, error) : null,
    !idle ? Note({ role: 'status' }, status === 'preparing' ? '正在处理图片…' : '正在保存头像…') : null,
    h('div', { className: 'ak-agent-avatar-actions' },
      avatarUrl ? Button({ variant: 'ghost', disabled: !idle, onClick: () => void save(null) }, '恢复默认头像') : null,
      Button({ variant: 'primary', disabled: !idle || !preview, onClick: () => void save(preview) }, '保存头像'))) : null);
  }

  return function AgentAvatarEditor({ size = 56, ...props }) {
    const agentId = props.agentId || agentIdOf(props.agent);
    return agentId ? h(Editor, { ...props, size, agentId, key: agentId }) : h(AgentAvatar, { ...props, size });
  };
}
