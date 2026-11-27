import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: {
    // Fallback lets `prisma generate` run without a DB (e.g. in Docker build).
    url: process.env.DATABASE_URL ?? 'postgresql://parse:parse@localhost:55432/parse',
  },
});
