import assert from 'node:assert/strict';
import test from 'node:test';
import { createLocalOutputCapture, localInputPayload } from '../src/local-trace-text.mjs';
import { displayText } from '../src/dsh-history-display.mjs';

test('new text captures keep exact append boundaries and the distinct settled snapshot', () => {
  const capture = createLocalOutputCapture();
  const parts = ['好', '🌱', '🌱'];
  const payloads = parts.map(part => capture.append(part));
  assert.ok(payloads.every(payload => !Object.hasOwn(payload, 'text')));
  assert.deepEqual(capture.settle(parts.join('')), { operation: 'snapshot', chars: 5, text: parts.join('') });
  assert.deepEqual(payloads, parts.map(text => ({ operation: 'append', chars: text.length, text })));
  const next = capture.append('edited');
  assert.equal(capture.settle('revised').text, 'revised');
  assert.equal(next.text, undefined);
});

test('redaction sees the complete reply even when a credential crosses chunks', () => {
  const capture = createLocalOutputCapture();
  const parts = ['Bear', 'er dummy-', 'credential'];
  const payloads = parts.map(part => capture.append(part));
  const snapshot = capture.settle(parts.join(''));
  assert.equal(snapshot.text, '[redacted]');
  assert.ok(payloads.every(payload => !Object.hasOwn(payload, 'text')));
  assert.equal(localInputPayload('password=dummy-credential').text, 'password=[redacted]');
});

test('Trace previews and hosted history mask both sides of credential changes and named environment values', () => {
  const text = [
    'Authorization: Bearer sentinel-token',
    'Model.ApiKey : sentinel-old -> sentinel-new',
    '{"ApiKeyMasked":"sentinel-copy","ak_secret":"sentinel-private"}',
    '{"Key":"MODEL_API_KEY","Value":"sentinel-env"},{"Key":"MODE","Value":"debug"}',
    'postgresql://demo:sentinel-db@db.invalid/db',
  ].join('\n');
  for (const preview of [displayText(text), localInputPayload(text).text]) {
    assert.doesNotMatch(preview, /sentinel/);
    assert.match(preview, /debug/);
  }
});

test('bounded input, snapshot and append previews retain the full original lengths', () => {
  const text = '🌱'.repeat(2000);
  const input = localInputPayload(text);
  assert.equal(input.chars, text.length);
  assert.equal(input.truncated, true);
  assert.ok(input.text.isWellFormed() && Buffer.byteLength(input.text) <= 4096);
  const capture = createLocalOutputCapture();
  const fragment = capture.append(text), tail = capture.append('tail');
  const snapshot = capture.settle(text + 'tail');
  assert.deepEqual(fragment, { ...input, operation: 'append' });
  assert.deepEqual(tail, { operation: 'append', chars: 4 });
  assert.equal(snapshot.text, input.text);
});
