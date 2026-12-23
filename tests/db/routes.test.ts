import { uniqueEmail } from './setup';
import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

import {
  createConversation,
  createUser,
  deleteUser,
  listDocuments,
  listMemories,
  pool,
  saveGoogleToken,
  saveMemory,
  saveMessage,
  setUserTimezone,
  getGoogleToken,
  getSharedConversation,
  getUserByEmail,
  type DbUser,
} from '@/server/db';
import { createSessionToken } from '@/server/auth';
import { DELETE as unshare, POST as share } from '@/app/api/conversations/[id]/share/route';
import { ingestDocument } from '@/server/documents';
import { verifyToken } from '@/server/tokens';
import { createEvent, listEvents } from '@/server/calendar';
import { seal } from '@/server/tokens';

let signedIn = '';
const headers = require('next/headers');
headers.cookies = async () => ({
  get: () => (signedIn ? { value: signedIn } : undefined),
  set: () => {},
  delete: () => {},
});

const signIn = (user: DbUser) => {
  signedIn = createSessionToken(user);
};
const withId = (id: string) => ({ params: Promise.resolve({ id }) });

after(() => pool.end());

test('deleting a chat also forgets the summaries written from it', async () => {
  const { DELETE } = await import('@/app/api/conversations/[id]/route');
  const user = await createUser(uniqueEmail(), 'Priya', 'hash');
  const chat = await createConversation(user.id, 'Clinic', false);
  const other = await createConversation(user.id, 'Garden', false);
  const message = await saveMessage(chat.id, 'user', 'My test results came back');
  const kept = await saveMessage(other.id, 'user', 'I grow basil');
  await saveMemory(user.id, 'Summary of “Clinic”: User discussed test results.', 'summary', 'extracted', { sourceMessageId: message.id });
  await saveMemory(user.id, 'Summary of “Garden”: User grows basil.', 'summary', 'extracted', { sourceMessageId: kept.id });
  await saveMemory(user.id, 'User lives in Pune.', 'fact', 'extracted', { sourceMessageId: message.id });

  signIn(user);
  const res = await DELETE(new NextRequest(`http://localhost/api/conversations/${chat.id}`, { method: 'DELETE' }), withId(chat.id));
  assert.equal(res.status, 200);
  assert.deepEqual(
    (await listMemories(user.id, true)).map((m) => m.content).sort(),
    ['Summary of “Garden”: User grows basil.', 'User lives in Pune.']
  );
  await deleteUser(user.id);
});

test('deleting someone else’s chat leaves their summaries alone', async () => {
  const { DELETE } = await import('@/app/api/conversations/[id]/route');
  const owner = await createUser(uniqueEmail(), 'Owner', 'hash');
  const stranger = await createUser(uniqueEmail(), 'Stranger', 'hash');
  const chat = await createConversation(owner.id, 'Clinic', false);
  const message = await saveMessage(chat.id, 'user', 'private');
  await saveMemory(owner.id, 'Summary of “Clinic”: private.', 'summary', 'extracted', { sourceMessageId: message.id });

  signIn(stranger);
  await DELETE(new NextRequest(`http://localhost/api/conversations/${chat.id}`, { method: 'DELETE' }), withId(chat.id));
  assert.equal((await listMemories(owner.id)).length, 1);
  await deleteUser(owner.id);
  await deleteUser(stranger.id);
});

test('uploads with NUL bytes or UTF-16 encoding are indexed', async () => {
  const { POST } = await import('@/app/api/documents/route');
  const user = await createUser(uniqueEmail(), 'Priya', 'hash');
  signIn(user);
  const upload = (name: string, bytes: Uint8Array) => {
    const form = new FormData();
    form.set('file', new File([new Uint8Array(bytes)], name, { type: 'text/plain' }));
    return POST(new NextRequest('http://localhost/api/documents', { method: 'POST', body: form }));
  };

  const nul = await upload('nul.txt', new TextEncoder().encode('The deposit is\u0000 two months of rent.'));
  assert.equal(nul.status, 200, JSON.stringify(await nul.clone().json()));
  const wide = await upload('wide.csv', new Uint8Array(Buffer.from('\ufeffname,amount\nrent,25000 rupees\n', 'utf16le')));
  assert.equal(wide.status, 200, JSON.stringify(await wide.clone().json()));
  const short = await upload('code.txt', new TextEncoder().encode('Locker code 4821'));
  assert.equal(short.status, 200, JSON.stringify(await short.clone().json()));
  assert.equal((await listDocuments(user.id)).length, 3);
  const { rows } = await pool.query(
    `SELECT dc.content FROM document_chunks dc JOIN documents d ON d.id = dc.document_id WHERE d.user_id = $1 AND d.name = 'wide.csv'`,
    [user.id]
  );
  assert.equal(rows[0].content, 'name,amount\nrent,25000 rupees');
  await deleteUser(user.id);
});

test('Wrapped starts the month at the user’s local midnight', async () => {
  const { GET } = await import('@/app/api/wrapped/route');
  const user = await createUser(uniqueEmail(), 'Priya', 'hash');
  await setUserTimezone(user.id, 'Asia/Kolkata');
  const chat = await createConversation(user.id, 'Plans', false);
  const at = async (iso: string) => {
    const message = await saveMessage(chat.id, 'user', 'hello');
    await pool.query(`UPDATE messages SET created_at = $2 WHERE id = $1`, [message.id, iso]);
  };
  await at('2026-11-30T17:00:00Z');
  await at('2026-11-30T19:00:00Z');

  signIn({ ...user, timezone: 'Asia/Kolkata' });
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-30T20:00:00Z') });
  try {
    const { wrapped } = await (await GET(new NextRequest('http://localhost/api/wrapped?period=month'))).json();
    assert.equal(wrapped.since, '2026-12-01T00:00:00.000Z');
    assert.equal(wrapped.messages, 1);
  } finally {
    mock.timers.reset();
  }
  await deleteUser(user.id);
});

function stubGoogle(tokenStatus: number, tokenBody: unknown) {
  const sent: any[] = [];
  const stub = mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (url.includes('oauth2.googleapis.com/token')) return new Response(JSON.stringify(tokenBody), { status: tokenStatus });
    sent.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ summary: 'x', htmlLink: 'y' }));
  });
  return { sent, stub };
}

async function calendarUser(): Promise<DbUser> {
  const user = await createUser(uniqueEmail(), 'Priya', 'hash');
  await setUserTimezone(user.id, 'Asia/Kolkata');
  await saveGoogleToken(user.id, seal('refresh'), 'scope');
  return user;
}

test('a server-side OAuth misconfiguration does not delete the user’s Calendar connection', async () => {
  const user = await calendarUser();
  const { stub } = stubGoogle(401, { error: 'invalid_client' });
  await assert.rejects(listEvents(user.id, 7, 'UTC'), /HTTP 401/);
  assert.ok(await getGoogleToken(user.id));
  stub.mock.restore();

  const revoked = stubGoogle(400, { error: 'invalid_grant' });
  assert.match(await listEvents(user.id, 7, 'UTC'), /not connected/);
  assert.equal(await getGoogleToken(user.id), null);
  revoked.stub.mock.restore();
  await deleteUser(user.id);
});

test('calendar times without an offset are the user’s local time, and bare dates are all-day', async () => {
  const user = await calendarUser();
  const { sent, stub } = stubGoogle(200, { access_token: 'a', expires_in: 3600 });
  await createEvent(user.id, { title: 'Dentist', start: '2026-12-24T15:00' });
  await createEvent(user.id, { title: 'Call', start: '2026-12-24T15:00:00+05:30', end: '2026-12-24T16:00:00' });
  await createEvent(user.id, { title: 'Holiday', start: '2026-12-31' });
  stub.mock.restore();

  assert.deepEqual(sent[0].start, { dateTime: '2026-12-24T15:00:00', timeZone: 'Asia/Kolkata' });
  assert.deepEqual(sent[0].end, { dateTime: '2026-12-24T15:30:00', timeZone: 'Asia/Kolkata' });
  assert.deepEqual(sent[1].start, { dateTime: '2026-12-24T09:30:00.000Z' });
  assert.deepEqual(sent[1].end, { dateTime: '2026-12-24T16:00:00', timeZone: 'Asia/Kolkata' });
  assert.deepEqual(sent[2].start, { date: '2026-12-31' });
  assert.deepEqual(sent[2].end, { date: '2027-01-01' });
  await deleteUser(user.id);
});

test('signing up twice at once reports a conflict instead of crashing', async () => {
  const { POST } = await import('@/app/api/auth/signup/route');
  const email = uniqueEmail();
  const signup = () =>
    POST(
      new NextRequest('http://localhost/api/auth/signup', {
        method: 'POST',
        headers: { 'x-forwarded-for': email },
        body: JSON.stringify({ email, name: 'Priya', password: 'password123' }),
      })
    );
  const statuses = (await Promise.all([signup(), signup()])).map((res) => res.status);
  assert.deepEqual(statuses.sort(), [200, 409]);
  await deleteUser((await getUserByEmail(email))!.id);
});

test('sharing again after "Stop sharing" makes a new link and leaves the old one dead', async () => {
  const user = await createUser(uniqueEmail(), 'Priya', 'hash');
  signedIn = createSessionToken(user);
  const chat = await createConversation(user.id, 'Trip');
  const params = { params: Promise.resolve({ id: chat.id }) };
  const request = () => new NextRequest('http://localhost/api', { method: 'POST' });
  const link = async () => {
    const { url } = await (await share(request(), params)).json();
    return verifyToken<{ cid: string; v?: number }>(url.split('/share/')[1])!;
  };

  const first = await link();
  assert.deepEqual(await link(), first);
  assert.ok(await getSharedConversation(first.cid, first.v));
  await unshare(request(), params);
  assert.equal(await getSharedConversation(first.cid, first.v), null);
  await new Promise((r) => setTimeout(r, 5));
  const second = await link();
  assert.ok(await getSharedConversation(second.cid, second.v));
  assert.equal(await getSharedConversation(first.cid, first.v), null);
  assert.ok(await getSharedConversation(chat.id));
  await deleteUser(user.id);
});

test('a scanned PDF is read by the vision model and cited by page', async () => {
  const user = await createUser(uniqueEmail(), 'Priya', 'hash');
  const stream = 'BT ET';
  const pdf = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 5 0 R>>endobj
4 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 5 0 R>>endobj
5 0 obj<</Length ${stream.length}>>stream
${stream}
endstream endobj
trailer<</Root 1 0 R>>`;
  const scan = () => ({ name: 'scan.pdf', mime: 'application/pdf', bytes: new TextEncoder().encode(pdf) });
  await assert.rejects(ingestDocument(user.id, scan()), /scanned/);

  process.env.GEMINI_API_KEY = 'key';
  const sent: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes('streamGenerateContent')) return new Response('', { status: 500 });
    sent.push(JSON.parse(String(init!.body)).contents[0].parts[1].inline_data.mime_type);
    const text = '=== PAGE 1 ===\nTenant: Priya Rao, Pune\n=== PAGE 2 ===\nThe deposit is 50,000 rupees.';
    return new Response(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] })}\n\n`);
  };
  try {
    const { doc, partial } = await ingestDocument(user.id, scan());
    assert.deepEqual(sent, ['application/pdf']);
    assert.equal(doc.pages, 2);
    assert.equal(partial, false);
    const { rows } = await pool.query(`SELECT page, content FROM document_chunks WHERE document_id = $1 ORDER BY idx`, [doc.id]);
    assert.deepEqual(rows, [{ page: 1, content: 'Tenant: Priya Rao, Pune' }, { page: 2, content: 'The deposit is 50,000 rupees.' }]);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.GEMINI_API_KEY;
  }
  await deleteUser(user.id);
});
