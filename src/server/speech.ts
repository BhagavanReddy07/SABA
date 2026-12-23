const GROQ_TRANSCRIBE = 'https://api.groq.com/openai/v1/audio/transcriptions';

export const hasTranscription = (): boolean => Boolean(process.env.GROQ_API_KEY);

export async function transcribe(bytes: Uint8Array, filename: string, mimeType: string): Promise<string> {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(bytes)], { type: mimeType }), filename.replace(/\.(oga|opus)$/i, '.ogg'));
  form.append('model', process.env.GROQ_TRANSCRIBE_MODEL || 'whisper-large-v3-turbo');
  form.append('response_format', 'json');
  const res = await fetch(GROQ_TRANSCRIBE, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
    body: form,
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`transcription: HTTP ${res.status}`);
  const data = await res.json();
  return String(data?.text ?? '').trim();
}
