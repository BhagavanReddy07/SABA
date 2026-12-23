import { uniqueEmail } from './setup';
import { after, afterEach, before, beforeEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';

import type { ChatStreamEvent } from '@/lib/types';
import { chatStream } from '@/server/assistant';
import {
  createConversation,
  createUser,
  deleteConversation,
  deleteUser,
  getMemoriesByIds,
  listCurrentFacts,
  listTasks,
  pool,
  saveMemory,
  saveMessage,
  type DbUser,
} from '@/server/db';
import { addManualMemory, indexMemories, recall, searchChats, searchMemory, unspacedPairs } from '@/server/memory';
import { consolidateUser } from '@/server/memory/consolidate';
import { ingestDocument } from '@/server/documents';
import { fetchVectors, removeVectors, vectorStore } from '@/server/memory/vectors';
import { runTool, type ToolContext } from '@/server/tools';

const realFetch = globalThis.fetch;
const pending: Promise<unknown>[] = [];
const defer = (work: Promise<unknown>) => void pending.push(work.catch(() => {}));
const settle = async () => {
  while (pending.length) await pending.shift();
};

type ChatBody = { messages: { role: string; content: string }[]; tools?: unknown[] };
let model: (body: ChatBody) => object = () => ({ content: 'Okay.' });
let requests: ChatBody[] = [];
let user: DbUser;
let hasVectors = false;

function bagOfWords(text: string): number[] {
  const v = new Array<number>(768).fill(0);
  const words = (text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).filter((w) => w.length >= 4);
  for (const word of [...words, ...unspacedPairs(text)]) {
    let h = 0;
    for (const c of word) h = (h * 31 + c.codePointAt(0)!) % 768;
    v[h] += 1;
  }
  const norm = Math.hypot(...v);
  return norm ? v.map((x) => x / norm) : v.map((_, i) => (i === 0 ? 1 : 0));
}

before(async () => {
  process.env.OLLAMA_URL = 'http://ollama.test';
  hasVectors = Boolean(await vectorStore());
});

beforeEach(async () => {
  requests = [];
  model = () => ({ content: 'Okay.' });
  user = await createUser(uniqueEmail(), 'Priya', 'hash');
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(String(init!.body));
    if (String(url).endsWith('/api/embed')) return Response.json({ embeddings: body.input.map(bagOfWords) });
    requests.push(body);
    const delta = model(body);
    return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`);
  };
});

afterEach(async () => {
  await settle();
  globalThis.fetch = realFetch;
  await deleteUser(user.id);
});
after(() => pool.end());

const needsVectors = (t: TestContext) => {
  if (!hasVectors) t.skip('needs a database with pgvector');
  return !hasVectors;
};

const context = (over: Partial<ToolContext> = {}): ToolContext => ({
  userId: user.id,
  timezone: 'Asia/Kolkata',
  sources: [],
  actions: [],
  tasks: [],
  taskRefs: new Map(),
  learned: [],
  forgotten: [],
  defer,
  calendar: false,
  incognito: false,
  memorySearch: true,
  userMessage: '',
  channel: 'chat',
  ...over,
});

async function turn(message: string, conversationId?: string) {
  const events: ChatStreamEvent[] = [];
  for await (const event of chatStream({ user, message, conversationId, defer })) events.push(event);
  await settle();
  const done = events.find((e) => e.type === 'done');
  assert.ok(done?.type === 'done');
  return done.message;
}

const facts = async () => (await listCurrentFacts(user.id)).map((f) => f.content).sort();
const isChat = (body: ChatBody) => body.messages[0].content.startsWith('You are SABA');

test('a past conversation is recalled by meaning in a new chat', async (t) => {
  if (needsVectors(t)) return;
  await turn('Which retirement account suits freelancers?');
  const fresh = await createConversation(user.id, 'New');
  const { sources } = await recall(user.id, fresh.id, 'that retirement account freelancers question');
  assert.ok(sources.some((s) => s.kind === 'moment' && s.content.includes('retirement account')));
});

test('a long chat still recalls its own beginning', async (t) => {
  if (needsVectors(t)) return;
  const first = await turn('The wifi password at the cottage is bluebird');
  for (let i = 0; i < 11; i++) await turn(`Tell another short story number ${i}`, first.conversationId);
  const { window, sources } = await recall(user.id, first.conversationId, 'the wifi password at the cottage');
  assert.ok(!window.some((m) => m.content.includes('bluebird')));
  assert.ok(sources.some((s) => s.kind === 'moment' && s.content.includes('bluebird')));
});

test('what is still in the working window is not recalled twice', async (t) => {
  if (needsVectors(t)) return;
  const first = await turn('The wifi password at the cottage is bluebird');
  const { sources } = await recall(user.id, first.conversationId, 'the wifi password at the cottage');
  assert.equal(sources.length, 0);
});

test('forgetting by description leaves loosely related facts alone', async () => {
  await addManualMemory(user.id, "User's sister Ananya's birthday is on May 3.", 'fact', defer);
  await addManualMemory(user.id, "User's sister is a doctor.", 'fact', defer);
  await settle();
  const result = await runTool({ id: 'c', name: 'forget', args: { description: "sister's birthday" } }, context());
  assert.equal(result.ok, true);
  assert.deepEqual(await facts(), ["User's sister is a doctor."]);
});

test('an ambiguous forget deletes nothing and offers the candidates', async () => {
  await addManualMemory(user.id, "User's sister Ananya is a doctor.", 'fact', defer);
  await addManualMemory(user.id, "User's sister Ananya lives in Pune.", 'fact', defer);
  await settle();
  const ctx = context();
  const result = await runTool({ id: 'c', name: 'forget', args: { description: 'sister' } }, ctx);
  assert.equal(result.ok, false);
  assert.equal((await facts()).length, 2);
  assert.match(result.content, /\[M1\][^]*\[M2\]/);

  const again = await runTool({ id: 'c', name: 'forget', args: { refs: ['M1'] } }, ctx);
  assert.equal(again.ok, true);
  assert.equal((await facts()).length, 1);
});

test('a forgotten fact is not learned again from the request to forget it', async () => {
  await addManualMemory(user.id, 'User lives in Pune.', 'fact', defer);
  await settle();
  model = (body) => {
    if (!isChat(body)) return { content: '{"ops":[{"op":"add","fact":"User lives in Pune.","category":"fact"}]}' };
    if (body.messages.at(-1)!.role === 'tool') return { content: 'Forgotten.' };
    return { tool_calls: [{ index: 0, id: 'c', function: { name: 'forget', arguments: '{"refs":["M1"]}' } }] };
  };
  const reply = await turn('Forget that I live in Pune');
  assert.equal(reply.content, 'Forgotten.');
  assert.deepEqual(await facts(), []);
  const { sources } = await recall(user.id, (await createConversation(user.id, 'New')).id, 'where do I live, is it Pune');
  assert.equal(sources.length, 0);
});

test('earlier citation tags are not replayed to the model', async (t) => {
  await addManualMemory(user.id, 'User lives in Pune.', 'fact', defer);
  await settle();
  model = () => ({ content: 'You live in Pune [M1].' });
  const first = await turn('Tell me which city is my home');
  requests = [];
  await turn('And what is the weather like there', first.conversationId);
  const history = requests.find(isChat)!.messages.filter((m) => m.role === 'assistant');
  assert.deepEqual(history.map((m) => m.content), ['You live in Pune.']);
  if (!hasVectors) return t.diagnostic('moments not checked: no pgvector');
  const { sources } = await recall(user.id, (await createConversation(user.id, 'New')).id, 'Tell me which city is my home');
  const moment = sources.find((s) => s.kind === 'moment');
  assert.ok(moment && !moment.content.includes('[M1]'));
});

test('a reminder time without an offset is the user’s local time', async () => {
  const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  const result = await runTool(
    { id: 'c', name: 'create_reminder', args: { content: 'Call mom', due_at: `${day}T18:00:00` } },
    context()
  );
  assert.equal(result.ok, true);
  assert.equal((await listTasks(user.id))[0].dueAt, `${day}T12:30:00.000Z`);

  const dateOnly = await runTool({ id: 'c', name: 'create_reminder', args: { content: 'Pay rent', due_at: day } }, context());
  assert.equal(dateOnly.ok, false);
  assert.equal((await listTasks(user.id)).length, 1);
});

test('tasks and memories can be matched in Indian languages', async () => {
  await runTool({ id: 'c', name: 'create_reminder', args: { content: 'అమ్మకు ఫోన్ చేయాలి' } }, context());
  const done = await runTool({ id: 'c', name: 'complete_task', args: { description: 'అమ్మకు ఫోన్' } }, context());
  assert.equal(done.ok, true);

  const chat = await createConversation(user.id, 'Hindi');
  await saveMessage(chat.id, 'user', 'मेरी बहन का जन्मदिन मई में है');
  const found = await searchMemory(user.id, 'जन्मदिन');
  assert.ok(found.some((s) => s.kind === 'moment' && s.content.includes('जन्मदिन')));
});

test('memory search ranks what was asked about above filler words', async () => {
  const chat = await createConversation(user.id, 'Chat');
  await saveMessage(chat.id, 'user', 'My dentist appointment went well');
  for (let i = 0; i < 12; i++) await saveMessage(chat.id, 'user', `What did I say, and what did I do about it, story ${i}?`);
  const found = await searchMemory(user.id, 'what did I say about the dentist');
  assert.ok(found[0]?.kind === 'moment' && found[0].content.includes('dentist'));
});

test('deleting a chat deletes its summary and vectors, but keeps learned facts', async () => {
  const chat = await createConversation(user.id, 'Divorce lawyer');
  for (let i = 0; i < 4; i++) {
    await saveMessage(chat.id, 'user', `Question ${i} about the divorce lawyer`);
    await saveMessage(chat.id, 'assistant', `Answer ${i}`);
  }
  await pool.query(`UPDATE conversations SET updated_at = now() - interval '1 day' WHERE id = $1`, [chat.id]);
  await saveMemory(user.id, 'User lives in Pune.', 'fact', 'extracted');
  model = () => ({ content: 'User asked about hiring a divorce lawyer and compared fees.' });
  assert.equal((await consolidateUser(user.id)).summarized, 1);
  const { rows } = await pool.query(`SELECT id FROM memories WHERE user_id = $1 AND category = 'summary'`, [user.id]);
  assert.equal(rows.length, 1);

  await removeVectors(await deleteConversation(chat.id, user.id));
  assert.deepEqual(await getMemoriesByIds(user.id, [rows[0].id]), []);
  assert.equal((await fetchVectors([`memory-${rows[0].id}`])).size, 0);
  assert.deepEqual(await facts(), ['User lives in Pune.']);
});

test('the nightly pass indexes facts whose embedding failed earlier', async (t) => {
  if (needsVectors(t)) return;
  const { memory } = await saveMemory(user.id, 'User lives in Pune.', 'fact', 'extracted');
  const { memory: indexed } = await saveMemory(user.id, 'User plays chess.', 'fact', 'extracted');
  await indexMemories(user.id, [indexed]);
  model = () => ({ content: '{"merges":[],"retire":[]}' });
  await consolidateUser(user.id);
  assert.equal((await fetchVectors([`memory-${memory.id}`, `memory-${indexed.id}`])).size, 2);
});

test('Chinese, Japanese and Thai text is found mid-sentence', async () => {
  const chat = await createConversation(user.id, 'Chat');
  await saveMessage(chat.id, 'user', '我喜欢东京的樱花');
  await saveMessage(chat.id, 'user', '来週の月曜日に歯医者へ行きます');
  await saveMessage(chat.id, 'user', 'ฉันชอบกินมะม่วงมาก');
  await saveMessage(chat.id, 'user', '今天天气很好');
  await ingestDocument(user.id, { name: 'lease.txt', mime: 'text/plain', bytes: new TextEncoder().encode('この賃貸契約は来年の三月に終了します。') });

  for (const [query, expected] of [['东京', '东京'], ['歯医者', '歯医者'], ['มะม่วง', 'มะม่วง']]) {
    const hits = await searchChats(user.id, query);
    assert.equal(hits.length, 1, query);
    assert.ok(hits[0].snippet.includes(expected));
  }
  const asked = await searchMemory(user.id, '歯医者の予約はいつですか');
  assert.ok(asked[0]?.kind === 'moment' && asked[0].content.includes('歯医者'));
  const doc = await searchMemory(user.id, '賃貸契約はいつ終わる');
  assert.ok(doc.some((s) => s.kind === 'doc' && s.name === 'lease.txt'));

  await runTool({ id: 'c', name: 'create_reminder', args: { content: '母に電話する' } }, context());
  assert.equal((await runTool({ id: 'c', name: 'complete_task', args: { description: '母に電話' } }, context())).ok, true);
});
