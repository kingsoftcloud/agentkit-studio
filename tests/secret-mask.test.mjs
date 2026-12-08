import test from 'node:test';
import assert from 'node:assert/strict';
import { isMaskedSecret } from '../src/secret-mask.mjs';

test('display masks are recognized while real keys and ordinary tokens are not', () => {
  for (const value of ['fixture****tail', '********', 'ab****cd', '****']) {
    assert.equal(isMaskedSecret(value), true, `expected masked: ${value}`);
  }
  for (const value of [
    '',
    '   ',
    'fixture-key',
    '0123456789abcdef0123456789abcdef0123',
    'single*star',
    undefined,
    null,
    42,
  ]) {
    assert.equal(isMaskedSecret(value), false, `expected no mask: ${String(value)}`);
  }
});
