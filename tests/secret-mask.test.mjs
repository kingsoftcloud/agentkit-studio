import test from 'node:test';
import assert from 'node:assert/strict';
import { MASKED_SECRET_MARKER, isMaskedSecret, assertUsableSecret } from '../src/secret-mask.mjs';

test('display masks are recognized while real keys and ordinary tokens are not', () => {
  for (const value of ['380f****a964', '********', 'ab****cd', MASKED_SECRET_MARKER])
    assert.equal(isMaskedSecret(value), true, `expected masked: ${value}`);
  for (const value of [
    '',
    '   ',
    'fixture-key',
    '0123456789abcdef0123456789abcdef0123',
    'single*star',
    undefined,
    null,
    42,
  ]) assert.equal(isMaskedSecret(value), false, `expected usable: ${String(value)}`);
});

test('assertUsableSecret fails on a mask instead of forwarding it', () => {
  let failed = null;
  assert.throws(() => assertUsableSecret('380f****a964', () => { failed = 'masked'; throw new Error('masked'); }));
  assert.deepEqual(failed, 'masked');
  assert.equal(assertUsableSecret('0123456789abcdef0123456789abcdef0123', () => { throw new Error('never'); }),
    '0123456789abcdef0123456789abcdef0123');
});
