import { randomUUID } from 'node:crypto';

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('Set TEST_DATABASE_URL to a disposable database with scripts/init.sql applied.');

process.env.TZ = 'UTC';
process.env.DATABASE_URL = url;
process.env.AUTH_SECRET = 'test-secret-for-db-tests-only';
for (const key of [
  'REDIS_URL',
  'GROQ_API_KEY',
  'GEMINI_API_KEY',
  'OLLAMA_URL',
  'PINECONE_API_KEY',
  'BREVO_API_KEY',
  'BREVO_FROM',
  'TELEGRAM_BOT_TOKEN',
  'VAPID_PUBLIC_KEY',
  'VAPID_PRIVATE_KEY',
]) {
  delete process.env[key];
}

export const uniqueEmail = () => `test+${randomUUID()}@example.com`;
