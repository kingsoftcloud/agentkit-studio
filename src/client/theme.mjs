// The runtime vocabulary lives in the dependency-free registry module; the client
// only re-exports it so a new runtime cannot appear in the bundle without also
// being admitted by the Host. `runtime-contract.mjs` re-exports the same values.
import { STUDIO_RUNTIME_TYPES } from '../runtime-types.mjs';

export const BRAND = {
  // Use the established Studio neutral console tokens. The AgentKit mark,
  // layout and product surfaces remain owned by this application.
  ink: 'var(--dsw-alias-label-primary, #0d0d0d)',
  inkMuted: 'var(--dsw-alias-label-secondary, #676767)',
  canvas: 'var(--dsw-alias-bg-layer-2, #f4f5f6)',
  surface: 'var(--dsw-alias-bg-layer-1, #ffffff)',
  border: 'var(--dsw-alias-border-l3, #d4d4d4)',
  controlBorder: 'var(--dsw-alias-border-l4, #d4d4d4)',
  accent: 'var(--dsw-alias-brand-primary, #0d0d0d)',
  accentStrong: 'var(--dsw-alias-label-primary, #000000)',
  primaryFill: 'var(--dsw-alias-button-primary-fill, #0b0b0d)',
  primaryText: 'var(--dsw-alias-label-primary-foreground, #ffffff)',
  accentSoft: 'var(--dsw-alias-interactive-bg-hover, #f0f0f0)',
  signal: 'var(--dsw-alias-state-warn-primary, #946200)',
  danger: 'var(--dsw-alias-state-error-primary, #b42318)',
};

export const PANELS = [
  { id: 'studio-overview', page: 'overview', label: '总览', note: '工作区状态', glyph: '⌂' },
  { id: 'studio-agents', page: 'agents', label: '智能体', note: '我的智能体与智能体广场', glyph: '✦' },
  { id: 'studio-resources', page: 'resource-hub', label: '资源库', note: '管理本地和云端资源，发现可用模板', glyph: '◈' },
  { id: 'studio-schedules', page: 'schedules', label: '本地 Agent 计划', note: '已有本地计划', glyph: '◷' },
  { id: 'studio-operations', page: 'operations', label: '运行工具', note: '构建、部署与观测', glyph: '↗' },
];

export const ALLOWED_RUNTIME_TYPES = STUDIO_RUNTIME_TYPES;

export const RUNTIME_DESCRIPTIONS = {
  'dsh-native': '调用工作区的工具和资源，处理日常问答与文档任务。',
  harness: '拆分多步任务，分派给多个角色协作完成。',
  codex: '在项目中阅读代码、修改文件和运行测试。',
  ksxc: '使用 KSXC 企业模型。',
};

export const RUNTIME_LABELS = {
  'dsh-native': 'DSH Native Harness',
  harness: 'StarOrigin Harness',
  codex: 'Codex Agent',
  ksxc: 'KSXC',
  // Experimental: not in ALLOWED_RUNTIME_TYPES, so the Agent form does not offer it.
  'native-engine': 'Native 引擎（独立进程）',
};
