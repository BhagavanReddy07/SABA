import { afterEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';

import { streamChat, type ChatEvent } from './llm';
import { isPushEndpoint } from './push';

const realFetch = globalThis.fetch;
const realEnv = { ...process.env };

afterEach(() => {
  globalThis.fetch = realFetch;
  process.env = { ...realEnv };
  mock.timers.reset();
});

test('a provider that never answers gives way to the next model', async () => {
  delete process.env.OLLAMA_URL;
  delete process.env.GEMINI_API_KEY;
  process.env.GROQ_API_KEY = 'key';
  process.env.GROQ_MODELS = 'stuck,healthy';
  mock.timers.enable({ apis: ['setTimeout'] });
  globalThis.fetch = (_url, init) => {
    const { model } = JSON.parse(String(init!.body));
    if (model === 'healthy') return Promise.resolve(new Response('data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n'));
    return new Promise((_, reject) => {
      init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason));
      queueMicrotask(() => mock.timers.tick(12_000));
    });
  };

  const events: ChatEvent[] = [];
  for await (const event of streamChat({ system: 's', messages: [{ role: 'user', content: 'hey' }] })) events.push(event);
  assert.deepEqual(events, [
    { type: 'model', model: 'groq/healthy', fallbacks: 1 },
    { type: 'text', text: 'hi' },
  ]);
});

test('push subscriptions may only point at browser push services', () => {
  assert.ok(isPushEndpoint('https://fcm.googleapis.com/fcm/send/abc'));
  assert.ok(isPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc'));
  assert.ok(isPushEndpoint('https://web.push.apple.com/abc'));
  assert.ok(isPushEndpoint('https://wns2-par02p.notify.windows.com/w/?token=abc'));
  assert.ok(!isPushEndpoint('https://169.254.169.254/latest/meta-data'));
  assert.ok(!isPushEndpoint('https://fcm.googleapis.com.evil.example/x'));
  assert.ok(!isPushEndpoint('https://fcm.googleapis.com:8443/x'));
  assert.ok(!isPushEndpoint('http://fcm.googleapis.com/x'));
  assert.ok(!isPushEndpoint('not a url'));
});
