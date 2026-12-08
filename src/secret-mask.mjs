/** Marker used in platform display values for model and MCP credentials. */
const MASKED_SECRET_MARKER = '****';

export function isMaskedSecret(value) {
  return typeof value === 'string' && value.includes(MASKED_SECRET_MARKER);
}
