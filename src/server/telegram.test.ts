import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

import { hasTranscription, transcribe } from './speech';
import { classifyMessage, pickPhoto } from './telegram';

const realFetch = globalThis.fetch;
const realEnv = { ...process.env };
const MB = 1024 * 1024;

beforeEach(() => {
  delete process.env.OLLAMA_URL;
  delete process.env.GROQ_TRANSCRIBE_MODEL;
  process.env.GROQ_API_KEY = 'gsk-secret';
  process.env.GEMINI_API_KEY = 'gemini-secret';
});

afterEach(() => {
  globalThis.fetch = realFetch;
  process.env = { ...realEnv };
});

function stubFetch(response: Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init: init! });
    return response;
  };
  return calls;
}

test('transcribe posts a Groq multipart request and trims the text', async () => {
  const calls = stubFetch(Response.json({ text: '  call mum  ' }));
  assert.equal(await transcribe(new Uint8Array([1, 2, 3]), 'file_0.oga', 'audio/ogg'), 'call mum');
  const [{ url, init }] = calls;
  assert.equal(url, 'https://api.groq.com/openai/v1/audio/transcriptions');
  assert.equal(init.method, 'POST');
  assert.equal((init.headers as Record<string, string>).Authorization, 'Bearer gsk-secret');
  assert.ok(init.signal);
  const form = init.body as FormData;
  assert.equal(form.get('model'), 'whisper-large-v3-turbo');
  assert.equal(form.get('response_format'), 'json');
  const file = form.get('file') as File;
  assert.equal(file.name, 'file_0.ogg');
  assert.equal(file.type, 'audio/ogg');
  assert.equal(file.size, 3);
});

test('transcription model can be overridden', async () => {
  process.env.GROQ_TRANSCRIBE_MODEL = 'whisper-large-v3';
  const calls = stubFetch(Response.json({ text: 'hi' }));
  await transcribe(new Uint8Array([1]), 'a.mp3', 'audio/mpeg');
  assert.equal((calls[0].init.body as FormData).get('model'), 'whisper-large-v3');
});

test('a failed transcription throws without leaking the key', async () => {
  stubFetch(new Response('invalid key gsk-secret', { status: 401 }));
  await assert.rejects(transcribe(new Uint8Array([1]), 'a.ogg', 'audio/ogg'), (err: Error) => {
    assert.match(err.message, /401/);
    assert.doesNotMatch(err.message, /gsk-secret/);
    return true;
  });
});

test('hasTranscription follows GROQ_API_KEY', () => {
  assert.equal(hasTranscription(), true);
  delete process.env.GROQ_API_KEY;
  assert.equal(hasTranscription(), false);
});

test('pickPhoto takes the largest size within 2 MB', () => {
  const size = (file_id: string, width: number, file_size: number) => ({ file_id, width, height: width, file_size });
  assert.equal(pickPhoto([size('s', 90, 1000), size('l', 2560, 3 * MB), size('m', 800, MB)])?.file_id, 'm');
  assert.equal(pickPhoto([size('l', 2560, 3 * MB)]), null);
});

test('classifyMessage recognises text, voice, audio, photos and image documents', () => {
  assert.deepEqual(classifyMessage({ text: 'hi' }), { kind: 'text' });
  assert.deepEqual(classifyMessage({ voice: { file_id: 'v', duration: 4, mime_type: 'audio/ogg' } }), {
    kind: 'audio',
    fileId: 'v',
    filename: undefined,
    mimeType: 'audio/ogg',
  });
  assert.deepEqual(classifyMessage({ audio: { file_id: 'a', duration: 300, file_name: 'x.mp3', mime_type: 'audio/mpeg' } }), {
    kind: 'audio',
    fileId: 'a',
    filename: 'x.mp3',
    mimeType: 'audio/mpeg',
  });
  assert.deepEqual(classifyMessage({ photo: [{ file_id: 'p', width: 90, height: 90 }] }), {
    kind: 'image',
    fileId: 'p',
    mimeType: 'image/jpeg',
  });
  assert.deepEqual(classifyMessage({ document: { file_id: 'd', mime_type: 'image/png', file_size: MB } }), {
    kind: 'image',
    fileId: 'd',
    mimeType: 'image/png',
  });
});

test('classifyMessage rejects oversized, unsupported and unconfigured input', () => {
  const reply = (msg: object) => {
    const result = classifyMessage(msg);
    assert.equal(result.kind, 'rejected');
    return result.kind === 'rejected' ? result.reply : '';
  };
  assert.match(reply({ voice: { file_id: 'v', duration: 301 } }), /5 minutes/);
  assert.match(reply({ audio: { file_id: 'a', duration: 10, file_size: 21 * MB } }), /20 MB/);
  assert.match(reply({ document: { file_id: 'd', mime_type: 'image/png', file_size: 3 * MB } }), /2 MB/);
  assert.match(reply({ document: { file_id: 'd', mime_type: 'application/pdf' } }), /text, voice notes, photos/);
  assert.match(reply({ sticker: {} }), /only read/);
  delete process.env.GROQ_API_KEY;
  delete process.env.GEMINI_API_KEY;
  assert.equal(reply({ voice: { file_id: 'v', duration: 1 } }), 'I can only read text here for now.');
  assert.equal(reply({ photo: [{ file_id: 'p', width: 90, height: 90 }] }), 'I can only read text here for now.');
});

test('a caption on an unsupported attachment is still answered as text', () => {
  assert.deepEqual(classifyMessage({ video: { file_id: 'v' }, caption: 'what should I cook?' }), { kind: 'text' });
  assert.equal(classifyMessage({ video: { file_id: 'v' } }).kind, 'rejected');
});
