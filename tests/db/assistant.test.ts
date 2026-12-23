import { uniqueEmail } from './setup';
import { after, afterEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';

import type { ChatStreamEvent } from '@/lib/types';
import { chatStream } from '@/server/assistant';
import { createUser, deleteUser, listMessages, listTasks, pool, type DbUser } from '@/server/db';

const realFetch = globalThis.fetch;
const pending: Promise<unknown>[] = [];

afterEach(() => {
  globalThis.fetch = realFetch;
  mock.restoreAll();
  delete process.env.GROQ_API_KEY;
});
after(() => pool.end());

const sse = (...deltas: object[]) =>
  new Response([...deltas.map((delta) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`), 'data: [DONE]\n\n'].join(''));
const cutOff = (content: string) =>
  new Response(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }] })}\n\ndata: [DONE]\n\n`);

async function turn(user: DbUser, message: string) {
  const events: ChatStreamEvent[] = [];
  const defer = (work: Promise<unknown>) => void pending.push(work.catch(() => {}));
  for await (const event of chatStream({ user, message, defer })) events.push(event);
  await Promise.all(pending.splice(0));
  const done = events.find((e) => e.type === 'done');
  assert.ok(done?.type === 'done');
  return done.message;
}

test('a repeating reminder asked for in chat is created and reported', async () => {
  process.env.GROQ_API_KEY = 'key';
  const user = await createUser(uniqueEmail(), 'Priya', 'hash');
  const dueAt = new Date(Date.now() + 3_600_000).toISOString();
  const toolResults: string[] = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init!.body));
    if (!body.tools) return sse({ content: '{"ops":[]}' });
    const last = body.messages.at(-1);
    if (last.role === 'tool') {
      toolResults.push(last.content);
      return sse({ content: 'Set, every day.' });
    }
    const args = JSON.stringify({ content: 'Take vitamins', due_at: dueAt, repeat: 'daily' });
    return sse({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'create_reminder', arguments: args } }] });
  };

  const reply = await turn(user, 'Remind me to take vitamins every day');
  assert.equal(reply.content, 'Set, every day.');
  assert.match(toolResults[0], /repeating every day/);
  const [task] = await listTasks(user.id);
  assert.equal(task.recurrence, 'daily');
  assert.equal(task.dueAt, dueAt);
  await deleteUser(user.id);
});

test('a turn that runs out of time is still answered and saved', async () => {
  process.env.GROQ_API_KEY = 'key';
  const user = await createUser(uniqueEmail(), 'Priya', 'hash');
  const realTimeout = AbortSignal.timeout.bind(AbortSignal);
  mock.method(AbortSignal, 'timeout', (ms: number) => realTimeout(ms === 42_000 ? 50 : ms));
  globalThis.fetch = (_url, init) =>
    new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)));

  const reply = await turn(user, 'hello there');
  assert.match(reply.content, /took too long/);
  const saved = await listMessages(reply.conversationId);
  assert.deepEqual(saved.map((m) => m.role), ['user', 'assistant']);
  await deleteUser(user.id);
});

test('a reply that hits the length limit carries on where it stopped', async () => {
  process.env.GROQ_API_KEY = 'key';
  const user = await createUser(uniqueEmail(), 'Priya', 'hash');
  const parts = [cutOff('One two thr'), cutOff('ee four fi'), sse({ content: 've six.' })];
  const asked: string[] = [];
  globalThis.fetch = async (_url, init) => {
    const { messages } = JSON.parse(String(init!.body));
    if (!messages[0].content.startsWith('You are SABA')) return sse({ content: '{"ops":[]}' });
    asked.push(messages.at(-2)?.content ?? '');
    return parts.shift()!;
  };
  const reply = await turn(user, 'Count to six for me');
  assert.equal(reply.content, 'One two three four five six.');
  assert.equal(reply.meta?.notice, undefined);
  assert.equal(asked.at(-1), 'One two three four fi');
  await deleteUser(user.id);
});

test('an endless reply, or a continuation that fails, is kept and marked', async () => {
  process.env.GROQ_API_KEY = 'key';
  const user = await createUser(uniqueEmail(), 'Priya', 'hash');
  let rounds = 0;
  let failAfter = Infinity;
  globalThis.fetch = async (_url, init) => {
    const { messages } = JSON.parse(String(init!.body));
    if (!messages[0].content.startsWith('You are SABA')) return sse({ content: '{"ops":[]}' });
    return ++rounds > failAfter ? new Response('down', { status: 500 }) : cutOff('more ');
  };
  const endless = await turn(user, 'Talk about anything you like');
  assert.equal(endless.content, 'more more more ');
  assert.match(endless.meta?.notice ?? '', /continue/);

  rounds = 0;
  failAfter = 1;
  const failed = await turn(user, 'Talk about anything you like');
  assert.equal(failed.content, 'more ');
  assert.match(failed.meta?.notice ?? '', /continue/);
  await deleteUser(user.id);
});

test('a provider that drops the connection mid-reply is picked up again', async () => {
  process.env.GROQ_API_KEY = 'key';
  const user = await createUser(uniqueEmail(), 'Priya', 'hash');
  let rounds = 0;
  globalThis.fetch = async (_url, init) => {
    const { messages } = JSON.parse(String(init!.body));
    if (!messages[0].content.startsWith('You are SABA')) return sse({ content: '{"ops":[]}' });
    if (rounds++) return sse({ content: 'world.' });
    let sent = false;
    return new Response(
      new ReadableStream({
        pull(controller) {
          if (sent) return controller.error(new Error('socket closed'));
          sent = true;
          controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n'));
        },
      })
    );
  };
  assert.equal((await turn(user, 'Say hello to the world')).content, 'Hello world.');
  await deleteUser(user.id);
});
