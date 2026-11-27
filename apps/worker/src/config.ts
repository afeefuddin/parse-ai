/** Coordination timings. Every decision that uses them re-reads Postgres; they only bound how fast we notice. */
export interface TimingConfig {
  /** A claim is considered dead if not renewed for this long. */
  leaseMs: number;
  heartbeatMs: number;
  reconcileIntervalMs: number;
  /** Claims allowed per retry window (attempts - attemptsAtLastRetry). */
  maxAttempts: number;
}

export interface S3Config {
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
}

export interface WorkerConfig {
  databaseUrl: string;
  redisUrl: string;
  s3: S3Config;
  timing: TimingConfig;
  concurrency: number;
}

type Env = Record<string, string | undefined>;

function required(env: Env, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

function positiveInt(env: Env, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer, got "${raw}"`);
  return value;
}

export function loadWorkerConfig(env: Env = process.env): WorkerConfig {
  const timing: TimingConfig = {
    leaseMs: positiveInt(env, 'LEASE_MS', 30_000),
    heartbeatMs: positiveInt(env, 'HEARTBEAT_MS', 10_000),
    reconcileIntervalMs: positiveInt(env, 'RECONCILE_INTERVAL_MS', 15_000),
    maxAttempts: positiveInt(env, 'MAX_ATTEMPTS', 3),
  };
  if (timing.heartbeatMs >= timing.leaseMs) throw new Error('HEARTBEAT_MS must be smaller than LEASE_MS');

  return {
    databaseUrl: required(env, 'DATABASE_URL'),
    redisUrl: required(env, 'REDIS_URL'),
    s3: {
      endpoint: required(env, 'S3_ENDPOINT'),
      region: env.S3_REGION || 'us-east-1',
      accessKeyId: required(env, 'S3_ACCESS_KEY'),
      secretAccessKey: required(env, 'S3_SECRET_KEY'),
      bucket: required(env, 'S3_BUCKET'),
    },
    timing,
    concurrency: positiveInt(env, 'WORKER_CONCURRENCY', 2),
  };
}
