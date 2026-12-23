import { uniqueEmail } from './setup';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

import {
  createAccessToken,
  createConversation,
  createUser,
  deleteUser,
  getUserByAccessTokenHash,
  getUserByEmail,
  linkGoogleId,
  markEmailVerified,
  pool,
  saveMessage,
  setPassword,
} from '@/server/db';
import { searchChats, searchMemory } from '@/server/memory';
import { sha256 } from '@/server/tokens';
import { POST as mcp } from '@/app/api/mcp/route';

after(() => pool.end());

test('incognito chats never surface through memory search, only in the owner’s own sidebar', async () => {
  const user = await createUser(uniqueEmail(), 'Priya', 'hash');
  const open = await createConversation(user.id, 'Open', false);
  const secret = await createConversation(user.id, 'Secret', true);
  await saveMessage(open.id, 'user', 'I planted marigolds on the balcony');
  await saveMessage(secret.id, 'user', 'I planted a surprise marigolds party');

  const recalled = await searchMemory(user.id, 'marigolds');
  assert.deepEqual(recalled.map((item) => 'conversationId' in item && item.conversationId), [open.id]);

  const sidebar = await searchChats(user.id, 'marigolds');
  assert.equal(sidebar.length, 2);
  await deleteUser(user.id);
});

test('Google sign-in evicts whoever pre-registered an address they never verified', async () => {
  const email = uniqueEmail();
  const squatter = await createUser(email, 'Squatter', 'attacker-hash');
  await createAccessToken(squatter.id, 'backdoor', sha256(`saba_${email}`), 'saba_back');
  await pool.query(`UPDATE users SET telegram_chat_id = $2 WHERE id = $1`, [squatter.id, `chat-${email}`]);

  await linkGoogleId(squatter.id, `google-${email}`);

  const owner = (await getUserByEmail(email))!;
  assert.equal(owner.passwordHash, null);
  assert.equal(owner.telegramChatId, null);
  assert.ok(owner.sessionVersion > squatter.sessionVersion);
  assert.ok(owner.emailVerifiedAt);
  assert.equal(await getUserByAccessTokenHash(sha256(`saba_${email}`)), null);
  await deleteUser(owner.id);
});

test('Google sign-in keeps the password and connections of a verified account', async () => {
  const email = uniqueEmail();
  const user = await createUser(email, 'Priya', 'my-hash');
  await markEmailVerified(user.id, email);
  await createAccessToken(user.id, 'laptop', sha256(`saba_${email}`), 'saba_lapt');

  await linkGoogleId(user.id, `google-${email}`);

  const linked = (await getUserByEmail(email))!;
  assert.equal(linked.passwordHash, 'my-hash');
  assert.equal(linked.sessionVersion, user.sessionVersion);
  assert.equal((await getUserByAccessTokenHash(sha256(`saba_${email}`)))?.id, user.id);
  await deleteUser(user.id);
});

test('a password reset on an unverified account revokes tokens issued before it', async () => {
  const email = uniqueEmail();
  const user = await createUser(email, 'Squatter', 'attacker-hash');
  await createAccessToken(user.id, 'backdoor', sha256(`saba_${email}`), 'saba_back');
  await setPassword(user.id, 'owner-hash');
  assert.equal(await getUserByAccessTokenHash(sha256(`saba_${email}`)), null);
  await deleteUser(user.id);
});

test('every message in an MCP batch counts towards the rate limit', async () => {
  const user = await createUser(uniqueEmail(), 'Priya', 'hash');
  const token = `saba_${user.id}`;
  await createAccessToken(user.id, 'client', sha256(token), 'saba_clie');
  const call = (count: number) =>
    mcp(
      new NextRequest('http://localhost/api/mcp', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify(Array.from({ length: count }, (_, id) => ({ jsonrpc: '2.0', id, method: 'ping' }))),
      })
    );

  assert.equal((await call(500)).status, 400);
  for (let i = 0; i < 6; i++) assert.equal((await call(20)).status, 200);
  assert.equal((await call(20)).status, 429);
  await deleteUser(user.id);
});
