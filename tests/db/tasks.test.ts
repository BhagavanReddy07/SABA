import { uniqueEmail } from './setup';
import { after, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';

import { completeTaskById, createTask, createUser, deleteUser, listTasks, pool, setTaskCompleted, snoozeTaskById } from '@/server/db';
import { deliverReminders } from '@/server/pulse';

const realFetch = globalThis.fetch;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(Math.floor((Date.now() - ms) / 1000) * 1000).toISOString();
const until = (iso: string | null) => Date.parse(iso!) - Date.now();
const soon = () => Date.now() + 30_000;

afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.TELEGRAM_BOT_TOKEN;
});
after(() => pool.end());

function stubTelegram(ok = true, onSend?: () => Promise<unknown>) {
  process.env.TELEGRAM_BOT_TOKEN = 'token';
  const sent: string[] = [];
  globalThis.fetch = async (_url, init) => {
    await onSend?.();
    if (!ok) return Response.json({ ok: false, description: 'down' });
    sent.push(JSON.parse(String(init!.body)).text);
    return Response.json({ ok: true, result: { message_id: 1 } });
  };
  return sent;
}

async function linkedUser() {
  const user = await createUser(uniqueEmail(), 'Priya', 'hash');
  await pool.query(`UPDATE users SET telegram_chat_id = $2 WHERE id = $1`, [user.id, user.id]);
  return user;
}

const reminder = (userId: string, dueAt: string, recurrence: 'daily' | null) =>
  createTask(userId, { content: 'Take vitamins', kind: 'reminder', dueAt, recurrence, timezone: 'Asia/Kolkata' });

test('a one-off task completes and can be reopened', async () => {
  const user = await linkedUser();
  const task = await reminder(user.id, ago(HOUR), null);
  assert.ok((await setTaskCompleted(task.id, user.id, true))!.completedAt);
  assert.equal((await setTaskCompleted(task.id, user.id, false))!.completedAt, null);
  assert.equal(await setTaskCompleted(task.id, '00000000-0000-0000-0000-000000000000', true), null);
  await deleteUser(user.id);
});

test('completing a repeating task moves it on once, however many times it is tapped', async () => {
  const user = await linkedUser();
  const task = await reminder(user.id, ago(HOUR), 'daily');
  const [first, second] = await Promise.all([
    setTaskCompleted(task.id, user.id, true, task.dueAt!),
    setTaskCompleted(task.id, user.id, true, task.dueAt!),
  ]);
  assert.equal(first!.completedAt, null);
  assert.equal(first!.dueAt, new Date(Date.parse(task.dueAt!) + DAY).toISOString());
  assert.equal(second!.dueAt, first!.dueAt);
  await deleteUser(user.id);
});

test('Done and Snooze buttons act once per delivered occurrence', async () => {
  stubTelegram();
  const user = await linkedUser();
  const task = await reminder(user.id, ago(HOUR), 'daily');
  await deliverReminders('http://localhost', soon());

  const snoozed = await snoozeTaskById(task.id, 15);
  assert.ok(until(snoozed!.dueAt) > 14 * 60_000 && until(snoozed!.dueAt) < 16 * 60_000);
  await pool.query(`UPDATE tasks SET due_at = now() - interval '1 minute' WHERE id = $1`, [task.id]);
  await deliverReminders('http://localhost', soon());

  const expected = new Date(Date.parse(task.dueAt!) + DAY).toISOString();
  assert.equal((await completeTaskById(task.id))!.dueAt, expected);
  assert.equal((await completeTaskById(task.id))!.dueAt, expected);
  assert.equal(await snoozeTaskById(task.id, 15), null);
  await deleteUser(user.id);
});

test('an ignored repeating reminder fires again, once, for the latest occurrence', async () => {
  const sent = stubTelegram();
  const user = await linkedUser();
  const task = await reminder(user.id, ago(3 * DAY + HOUR), 'daily');
  await deliverReminders('http://localhost', soon());
  assert.equal(sent.length, 1);
  await deliverReminders('http://localhost', soon());
  assert.equal(sent.length, 2);
  await deliverReminders('http://localhost', soon());
  assert.equal(sent.length, 2);
  const [current] = await listTasks(user.id);
  assert.equal(current.dueAt, new Date(Date.parse(task.dueAt!) + 3 * DAY).toISOString());
  await deleteUser(user.id);
});

test('overlapping cron runs deliver a reminder once', async () => {
  const sent = stubTelegram();
  const user = await linkedUser();
  await reminder(user.id, ago(60_000), null);
  await Promise.all([deliverReminders('http://localhost', soon()), deliverReminders('http://localhost', soon())]);
  assert.equal(sent.length, 1);
  await deleteUser(user.id);
});

test('a failed delivery is retried after its claim expires', async () => {
  const user = await linkedUser();
  const task = await reminder(user.id, ago(60_000), null);
  stubTelegram(false);
  assert.equal((await deliverReminders('http://localhost', soon())).failed, 1);
  const sent = stubTelegram();
  assert.equal((await deliverReminders('http://localhost', soon())).due, 0);
  await pool.query(`UPDATE tasks SET remind_claimed_at = now() - interval '3 minutes' WHERE id = $1`, [task.id]);
  await deliverReminders('http://localhost', soon());
  assert.equal(sent.length, 1);
  await deleteUser(user.id);
});

test('completing a repeating task while its reminder is being sent keeps the next one armed', async () => {
  const user = await linkedUser();
  const task = await reminder(user.id, ago(60_000), 'daily');
  stubTelegram(true, () => setTaskCompleted(task.id, user.id, true, task.dueAt!));
  await deliverReminders('http://localhost', soon());
  const { rows } = await pool.query(`SELECT reminded_at, due_at > now() AS future FROM tasks WHERE id = $1`, [task.id]);
  assert.deepEqual(rows[0], { reminded_at: null, future: true });
  await deleteUser(user.id);
});
