import { uniqueEmail } from './setup';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';

import { addGoalLog, createUser, deleteMemory, deleteUser, listGoals, pool, saveMemory, supersedeMemory } from '@/server/db';
import { correctMemory } from '@/server/memory';
import { runTool, type ToolContext } from '@/server/tools';

after(() => pool.end());

test('a goal keeps its progress when it is reworded, and gets it back on undo', async () => {
  const user = await createUser(uniqueEmail(), 'Priya', 'hash');
  const { memory: before } = await saveMemory(user.id, 'User wants to run a 10k.', 'goal', 'extracted');
  await addGoalLog(user.id, before.id, 'ran 5k', 5);
  const { memory: updated } = await saveMemory(user.id, 'User wants to run a half-marathon.', 'goal', 'extracted');
  await supersedeMemory(before.id, updated.id, user.id);

  const [goal] = await listGoals(user.id);
  assert.equal(goal.memory.id, updated.id);
  assert.deepEqual(goal.logs.map((l) => l.note), ['ran 5k']);

  await deleteMemory(updated.id, user.id, true);
  const [restored] = await listGoals(user.id);
  assert.equal(restored.memory.id, before.id);
  assert.deepEqual(restored.logs.map((l) => l.note), ['ran 5k']);
  await deleteUser(user.id);
});

test('a dropped idle connection does not crash the process', () => {
  assert.ok(pool.listenerCount('error') > 0);
});

test('correcting a fact rewrites it in place, with its date and people', async () => {
  const user = await createUser(uniqueEmail(), 'Priya', 'hash');
  const { memory } = await saveMemory(user.id, "User's sister Ananya's birthday is on May 3.", 'fact', 'extracted', {
    eventDate: '05-03',
    entities: ['Ananya'],
  });
  await saveMemory(user.id, 'User lives in Pune.', 'fact', 'extracted');
  const correct = (content: string, owner = user.id) => correctMemory(owner, memory.id, content, () => {});

  const fixed = await correct("User's sister Ananya's birthday is on May 13.");
  assert.ok(fixed && fixed !== 'duplicate');
  assert.equal(fixed.id, memory.id);
  assert.equal(fixed.eventDate, '05-13');
  assert.deepEqual(fixed.entities, ['Ananya']);
  assert.equal(fixed.source, 'manual');

  const renamed = await correct("User's sister Meera's birthday is on May 13.");
  assert.ok(renamed && renamed !== 'duplicate');
  assert.deepEqual(renamed.entities, []);

  assert.equal(await correct('user lives in pune'), 'duplicate');
  assert.equal(await correct('Something else entirely', '00000000-0000-0000-0000-000000000000'), null);
  await deleteUser(user.id);
});

test('an explicit "remember" in chat is saved, a passing mention is not', async () => {
  const user = await createUser(uniqueEmail(), 'Priya', 'hash');
  const remember = (userMessage: string, fact: string) =>
    runTool({ id: 'call', name: 'remember', args: { fact } }, {
      userId: user.id,
      channel: 'chat',
      incognito: false,
      userMessage,
      learned: [],
      defer: () => {},
    } as unknown as ToolContext);

  assert.equal((await remember('I had peanuts yesterday', 'User ate peanuts.')).ok, false);
  assert.equal((await remember('I was remembering old songs', 'User likes old songs.')).ok, false);
  assert.equal((await remember("Please remember that I'm allergic to peanuts", 'User is allergic to peanuts.')).ok, true);
  assert.equal((await remember("Don't forget I work nights", 'User works nights.')).ok, true);
  await deleteUser(user.id);
});
