/** Platform display values (`380f****a964`, `********`) are never credentials.
 *
 * The platform masks sensitive values on read (for example the model credential
 * projected into `OPENAI_API_KEY` / `AGENTKIT_MODEL_API_KEY`, or MCP credentials
 * returned by GetAgent). A masked value must always mean "unchanged / unavailable"
 * and never be treated, forwarded, or persisted as the real secret.
 */
export const MASKED_SECRET_MARKER = '****';

export function isMaskedSecret(value) {
  return typeof value === 'string' && value.includes(MASKED_SECRET_MARKER);
}

export function assertUsableSecret(value, fail) {
  if (isMaskedSecret(value)) fail();
  return value;
}
