import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chunkPages, decodeText } from './documents';

test('text files decode as UTF-8 or, with a byte order mark, UTF-16', () => {
  const text = 'नमस्ते, lease ends in May';
  const le = Buffer.from(`\ufeff${text}`, 'utf16le');
  assert.equal(decodeText(new Uint8Array(le)), text);
  assert.equal(decodeText(new Uint8Array(Buffer.from(le).swap16())), text);
  assert.equal(decodeText(new Uint8Array(Buffer.from(`\ufeff${text}`))), text);
});

test('NUL characters, which Postgres rejects, never reach a chunk', () => {
  const [chunk] = chunkPages(['The deposit is\u0000 two months of rent.\u0000']);
  assert.equal(chunk.content, 'The deposit is two months of rent.');
});

test('a short note is kept rather than reported as empty', () => {
  assert.deepEqual(chunkPages(['Locker code 4821']), [{ page: null, content: 'Locker code 4821' }]);
  assert.deepEqual(chunkPages(['1', '2']), []);
});
