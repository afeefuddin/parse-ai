/**
 * Seeds version 1 of every document in fixtures/documents.json. Idempotent: documents keep their manifest
 * ids, so a document that already exists is skipped (safe on every `docker compose up`).
 * Later versions in the manifest are deliberately not seeded — they exist to exercise re-extraction.
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pino } from 'pino';
import { documentTypeSchema } from '@parse/contracts';
import { createPrismaClient } from '@parse/db';
import { createBullQueue, enqueueExtraction } from './queue.js';
import { createS3Storage, pdfStorageKey } from './storage.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

interface ManifestDocument {
  id: string;
  type: string;
  title: string;
  versions: { version: number; file: string }[];
}

const logger = pino({ name: 'seed', level: process.env.LOG_LEVEL ?? 'info' });

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

async function main() {
  const fixturesDir = resolve(process.env.FIXTURES_DIR ?? fileURLToPath(new URL('../../../fixtures', import.meta.url)));
  const manifest = JSON.parse(readFileSync(resolve(fixturesDir, 'documents.json'), 'utf8')) as ManifestDocument[];

  const prisma = createPrismaClient(required('DATABASE_URL'));
  const storage = createS3Storage({
    endpoint: process.env.S3_ENDPOINT,
    region: process.env.S3_REGION ?? 'us-east-1',
    accessKeyId: process.env.S3_ACCESS_KEY,
    secretAccessKey: process.env.S3_SECRET_KEY,
    bucket: required('S3_BUCKET'),
  });
  const queue = createBullQueue({ redisUrl: required('REDIS_URL'), logger });
  await storage.ensureBucket();

  try {
    for (const doc of manifest) {
      if (await prisma.document.findUnique({ where: { id: doc.id }, select: { id: true } })) {
        logger.info({ documentId: doc.id }, 'already seeded');
        continue;
      }
      const v1 = doc.versions.find((v) => v.version === 1);
      if (!v1) throw new Error(`${doc.id} has no version 1 in the manifest`);
      const type = documentTypeSchema.parse(doc.type);
      const bytes = readFileSync(resolve(fixturesDir, v1.file));
      const versionId = randomUUID();
      const storageKey = pdfStorageKey(doc.id, versionId);
      await storage.put(storageKey, bytes, 'application/pdf');

      const version = await prisma.$transaction(async (tx) => {
        await tx.document.create({ data: { id: doc.id, type, title: doc.title } });
        return tx.documentVersion.create({
          data: {
            id: versionId,
            documentId: doc.id,
            number: 1,
            status: 'queued',
            storageKey,
            sha256: createHash('sha256').update(bytes).digest('hex'),
            byteSize: bytes.length,
          },
          select: { id: true, attempts: true },
        });
      });
      // Best effort, like uploads: the worker's reconciler enqueues anything left `queued`.
      await enqueueExtraction({ prisma, queue, logger }, version);
      logger.info({ documentId: doc.id, versionId }, 'seeded version 1');
    }
  } finally {
    await queue.close();
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  logger.fatal({ err }, 'seed failed');
  process.exit(1);
});
