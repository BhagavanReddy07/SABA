import { after, NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/server/auth';
import { correctMemory, forgetMemories } from '@/server/memory';
import { badRequest, handle, isUuid, readJson } from '@/server/http';

type Params = { params: Promise<{ id: string }> };
const notFound = () => NextResponse.json({ error: 'Memory not found' }, { status: 404 });

export const PATCH = handle(async (request: NextRequest, { params }: Params) => {
  const user = await requireUser();
  const { id } = await params;
  const { content } = await readJson(request);
  if (typeof content !== 'string' || !content.trim() || content.length > 500) {
    return badRequest('Content is required (max 500 characters)');
  }
  const memory = isUuid(id) ? await correctMemory(user.id, id, content, (work) => after(() => work.catch(() => {}))) : null;
  if (!memory) return notFound();
  if (memory === 'duplicate') {
    return NextResponse.json({ error: 'Another memory already says that' }, { status: 409 });
  }
  return NextResponse.json({ memory });
});

/**
 * Forgets a memory everywhere (Postgres + its Tier 3 vector).
 * `?undo=1` (Undo on an "Updated" toast) also restores the fact this one replaced.
 */
export const DELETE = handle(async (request: NextRequest, { params }: Params) => {
  const user = await requireUser();
  const { id } = await params;
  if (!isUuid(id)) return notFound();
  const undo = request.nextUrl.searchParams.get('undo') === '1';
  await forgetMemories(user.id, [id], undo);
  return NextResponse.json({ ok: true });
});
