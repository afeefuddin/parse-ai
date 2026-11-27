import { describe, expect, it } from 'vitest';
import { loadWorkerConfig } from '../../src/config.js';

const required = {
  DATABASE_URL: 'postgresql://u:p@h:1/db',
  REDIS_URL: 'redis://h:2',
  S3_ENDPOINT: 'http://h:3',
  S3_ACCESS_KEY: 'a',
  S3_SECRET_KEY: 's',
  S3_BUCKET: 'b',
};

describe('loadWorkerConfig', () => {
  it('applies the coordination defaults', () => {
    const config = loadWorkerConfig(required);
    expect(config.timing).toEqual({
      leaseMs: 30_000,
      heartbeatMs: 10_000,
      reconcileIntervalMs: 15_000,
      maxAttempts: 3,
    });
    expect(config.concurrency).toBe(2);
    expect(config.s3.region).toBe('us-east-1');
  });

  it('lets every timing constant be overridden from env', () => {
    const config = loadWorkerConfig({
      ...required,
      LEASE_MS: '3000',
      HEARTBEAT_MS: '500',
      RECONCILE_INTERVAL_MS: '1000',
      MAX_ATTEMPTS: '5',
      WORKER_CONCURRENCY: '4',
    });
    expect(config.timing).toEqual({ leaseMs: 3000, heartbeatMs: 500, reconcileIntervalMs: 1000, maxAttempts: 5 });
    expect(config.concurrency).toBe(4);
  });

  it('rejects a heartbeat that would not renew the lease in time', () => {
    expect(() => loadWorkerConfig({ ...required, LEASE_MS: '1000', HEARTBEAT_MS: '1000' })).toThrow(
      /HEARTBEAT_MS must be smaller than LEASE_MS/,
    );
  });

  it('rejects non-positive integers', () => {
    expect(() => loadWorkerConfig({ ...required, MAX_ATTEMPTS: '0' })).toThrow(/MAX_ATTEMPTS/);
    expect(() => loadWorkerConfig({ ...required, LEASE_MS: 'soon' })).toThrow(/LEASE_MS/);
  });

  it('names the missing required variable', () => {
    const { REDIS_URL: _omit, ...rest } = required;
    expect(() => loadWorkerConfig(rest)).toThrow(/REDIS_URL is not set/);
  });
});
