/** Default for new local authoring only; never reinterpret persisted records.
 * StarOrigin Harness stays available when editing an existing Agent but is hidden
 * from new creation until that runtime stabilizes. */
export const STUDIO_DEFAULT_AUTHORING_RUNTIME = 'dsh-native';

// User-chosen draft IDs are aliases. Generated local and cloud IDs must
// remain unambiguous in search, routing and recovery.
export function draftIdError(value) {
  if (value == null || value === '') return '';
  const slug = typeof value === 'string' ? value.trim() : '';
  if (!slug || slug.length > 128 || /\p{Cc}/u.test(slug)) return 'Agent ID 需要 1 至 128 个可显示字符';
  if (/^ar-(?:local-[\da-f]{16}|\d{14}-[\da-f]{8})$/i.test(slug)) return '该 ID 格式用于系统生成的 Agent，请换一个 ID';
  return '';
}
