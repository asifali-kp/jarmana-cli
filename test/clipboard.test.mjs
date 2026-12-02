import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePaste, osc52 } from '../src/clipboard.mjs';

test('osc52 encodes UTF-8 text as base64 OSC 52 sequence', () => {
  assert.equal(osc52('héllo'), '\x1b]52;c;aMOpbGxv\x07');
});

test('normalizePaste converts CRLF and LF to CR', () => {
  assert.equal(normalizePaste('a\r\nb\nc'), 'a\rb\rc');
});
