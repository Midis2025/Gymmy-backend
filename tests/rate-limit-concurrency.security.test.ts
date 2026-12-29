import mongoose from 'mongoose';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  enforceRateLimit,
  RateLimitExceededError,
  type RateLimitOptions,
} from '@/lib/http/rateLimit';
import { RateLimitModel } from '@/models/rate-limit.model';
import { resetTestDatabase, setupTestDatabase, teardownTestDatabase } from './helpers/dbTestEnv';

/**
 * Concurrency and shared-state coverage for the MongoDB-backed rate limiter.
 *
 * The limiter's whole purpose is to hold a single quota across serverless instances that
 * share no memory. Sequential tests cannot show that: a per-process counter would pass them
 * all. These drive the limiter in parallel against one isolated MongoDB, which is the closest
 * faithful model of several Vercel instances hitting the same Atlas collection.
 */

const OPTIONS: RateLimitOptions = {
  windowMs: 60_000,
  max: 5,
  keyPrefix: 'test-concurrency',
};

beforeAll(async () => {
  await setupTestDatabase();
}, 120_000);

afterEach(async () => {
  await resetTestDatabase();
});

afterAll(async () => {
  await teardownTestDatabase();
});

describe('MongoDB-backed rate limiter under concurrency', () => {
  it('counts parallel requests atomically and never lets more than `max` through', async () => {
    const ip = '203.0.113.10';

    // Twenty simultaneous attempts against a quota of five. An increment implemented as
    // read-then-write would let several callers observe the same count and overshoot.
    const settled = await Promise.allSettled(
      Array.from({ length: 20 }, () => enforceRateLimit(ip, OPTIONS)),
    );

    const allowed = settled.filter((r) => r.status === 'fulfilled');
    const rejected = settled.filter((r) => r.status === 'rejected');

    expect(allowed).toHaveLength(OPTIONS.max);
    expect(rejected).toHaveLength(20 - OPTIONS.max);
    for (const r of rejected) {
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(RateLimitExceededError);
    }

    const bucket = await RateLimitModel.findOne({}).lean();
    expect(bucket?.count).toBe(20);
  });

  it('reports strictly decreasing remaining quota with no duplicate values', async () => {
    const ip = '203.0.113.11';

    const results = [];
    for (let i = 0; i < OPTIONS.max; i++) {
      results.push(await enforceRateLimit(ip, OPTIONS));
    }

    expect(results.map((r) => r.remaining)).toEqual([4, 3, 2, 1, 0]);
    expect(results.every((r) => r.limit === OPTIONS.max)).toBe(true);
  });

  it('shares one quota across callers, as separate serverless instances must', async () => {
    const ip = '203.0.113.12';

    // Two "instances" calling the same module against the same collection. The limiter holds
    // no process-local state, so these are indistinguishable from two Vercel functions.
    await Promise.all([enforceRateLimit(ip, OPTIONS), enforceRateLimit(ip, OPTIONS)]);
    const third = await enforceRateLimit(ip, OPTIONS);

    expect(third.remaining).toBe(2);
    expect(await RateLimitModel.countDocuments({})).toBe(1);
  });

  it('keeps separate buckets per client IP and per key prefix', async () => {
    await enforceRateLimit('203.0.113.20', OPTIONS);
    await enforceRateLimit('203.0.113.21', OPTIONS);
    await enforceRateLimit('203.0.113.20', { ...OPTIONS, keyPrefix: 'test-other' });

    expect(await RateLimitModel.countDocuments({})).toBe(3);
    // Exhausting one client must not affect another.
    const other = await enforceRateLimit('203.0.113.21', OPTIONS);
    expect(other.remaining).toBe(OPTIONS.max - 2);
  });

  it('stamps every bucket with a future expiry so the TTL index can reclaim it', async () => {
    await enforceRateLimit('203.0.113.30', OPTIONS);

    const bucket = await RateLimitModel.findOne({}).lean();
    expect(bucket?.expiresAt).toBeInstanceOf(Date);
    expect(bucket?.expiresAt.getTime()).toBeGreaterThan(Date.now());

    const indexes = await mongoose.connection.db?.collection('rate_limits').indexes();
    const ttl = indexes?.find((i) => i.name === 'expiresAt_1');
    expect(ttl?.expireAfterSeconds).toBe(0);
  });

  it('starts a fresh quota once the window rolls over', async () => {
    const ip = '203.0.113.40';
    const shortWindow: RateLimitOptions = { windowMs: 1000, max: 2, keyPrefix: 'test-window' };

    await enforceRateLimit(ip, shortWindow);
    await enforceRateLimit(ip, shortWindow);
    await expect(enforceRateLimit(ip, shortWindow)).rejects.toBeInstanceOf(RateLimitExceededError);

    // The bucket id embeds the window number, so the next window is a different document
    // rather than a mutation of the current one.
    await new Promise((resolve) => setTimeout(resolve, 1100));

    const afterRollover = await enforceRateLimit(ip, shortWindow);
    expect(afterRollover.remaining).toBe(1);
  });
});
