import mongoose from 'mongoose';
import { describe, expect, it, vi } from 'vitest';
import { nextSuccess } from '@/lib/http/apiResponse';
import { createApiHandler } from '@/lib/http/handler';
import { createDatabaseManager, ensureServerlessDatabaseConnection } from '@/lib/db/database';
import { AppError } from '@/lib/utils/AppError';
import { callRoute, expectErrorEnvelope } from './helpers/routeClient';
import { createTestEnv } from './helpers/testEnv';

/**
 * Stage 6.2 replaced the long-lived Express server (and its `createServerLifecycle`
 * start/shutdown contract) with per-invocation serverless connection management.
 *
 * The behavioural guarantee carried over from the Express suite is unchanged:
 * when the database cannot be reached, the application must fail closed and must
 * never execute request handling logic.
 */
describe('Database connection lifecycle', () => {
  it('waits safely when mongoose is already in connecting state', async () => {
    const env = createTestEnv({
      MONGODB_URI: 'mongodb://localhost:27017/gymmy_test',
      MONGODB_CONNECT_TIMEOUT_MS: '1000',
    });
    const manager = createDatabaseManager(env);

    const readyStateSpy = vi
      .spyOn(mongoose.connection, 'readyState', 'get')
      .mockReturnValue(mongoose.ConnectionStates.connecting);

    try {
      const pending = manager.connect();
      mongoose.connection.emit('connected');
      await expect(pending).resolves.toBeUndefined();
    } finally {
      readyStateSpy.mockRestore();
      await manager.disconnect();
    }
  });

  it('bounds disconnect() duration when driver disconnect hangs', async () => {
    const env = createTestEnv({ MONGODB_URI: 'mongodb://localhost:27017/gymmy_test' });
    const manager = createDatabaseManager(env, undefined, { disconnectTimeoutMs: 40 });

    const readyStateSpy = vi
      .spyOn(mongoose.connection, 'readyState', 'get')
      .mockReturnValue(mongoose.ConnectionStates.connected);
    const disconnectSpy = vi
      .spyOn(mongoose, 'disconnect')
      .mockImplementation(() => new Promise(() => undefined));

    try {
      await expect(manager.disconnect()).rejects.toThrow(/timed out/i);
    } finally {
      readyStateSpy.mockRestore();
      disconnectSpy.mockRestore();
    }
  });

  it('treats a missing MONGODB_URI as a no-op rather than a crash', async () => {
    const env = createTestEnv();
    const manager = createDatabaseManager(env);
    await expect(manager.connect()).resolves.toBeUndefined();
    expect(manager.getStatus()).toBe('not_configured');
    expect(await manager.getHealth()).toEqual({ status: 'not_configured', configured: false });
  });
});

describe('Serverless fail-closed behaviour when the database is unreachable', () => {
  const unreachableEnv = () =>
    createTestEnv({
      MONGODB_URI: 'mongodb://127.0.0.1:1/gymmy_test?serverSelectionTimeoutMS=500',
      MONGODB_SERVER_SELECTION_TIMEOUT_MS: '1000',
      MONGODB_CONNECT_TIMEOUT_MS: '1000',
    });

  it('ensureServerlessDatabaseConnection rejects with an AppError instead of resolving', async () => {
    await mongoose.disconnect();
    const env = unreachableEnv();
    await expect(ensureServerlessDatabaseConnection(env)).rejects.toBeInstanceOf(AppError);
  });

  it('never executes a db-backed route handler when the connection cannot be established', async () => {
    await mongoose.disconnect();
    const env = unreachableEnv();
    const businessLogic = vi.fn();

    const handler = createApiHandler(
      { requireDb: true, csrfMode: 'exempt', envOverride: env },
      ({ requestId }) => {
        businessLogic();
        return nextSuccess(requestId, 200, { reached: true });
      },
    );

    const res = await callRoute(handler, { path: '/api/v1/guarded' });

    expect(res.status).toBe(503);
    expect(expectErrorEnvelope(res).error.code).toBe('DATABASE_CONNECTION_FAILED');
    expect(businessLogic).not.toHaveBeenCalled();
  });

  it('does not leak the connection string when the connection fails', async () => {
    await mongoose.disconnect();
    const env = createTestEnv({
      MONGODB_URI: 'mongodb://leakuser:leakpass@127.0.0.1:1/gymmy_test',
      MONGODB_SERVER_SELECTION_TIMEOUT_MS: '1000',
      MONGODB_CONNECT_TIMEOUT_MS: '1000',
    });

    const handler = createApiHandler(
      { requireDb: true, csrfMode: 'exempt', envOverride: env },
      ({ requestId }) => nextSuccess(requestId, 200, {}),
    );
    const res = await callRoute(handler, { path: '/api/v1/guarded' });

    const serialized = JSON.stringify(res.body);
    expect(res.status).toBe(503);
    expect(serialized).not.toContain('leakuser');
    expect(serialized).not.toContain('leakpass');
  });
});

/**
 * Stage 6.3 serverless review: the rate limiter is backed by a shared MongoDB
 * collection. On Vercel a process-local fallback would be per-instance, so it
 * would silently multiply the effective quota instead of enforcing it. The
 * limiter therefore fails closed.
 */
describe('Rate limiter fails closed when the shared counter is unavailable', () => {
  const rateLimited = (onInvoke: () => void) =>
    createApiHandler(
      {
        requireDb: false,
        csrfMode: 'exempt',
        envOverride: createTestEnv(),
        rateLimit: () => ({ windowMs: 60_000, max: 5, keyPrefix: 'failclosed-test' }),
      },
      ({ requestId }) => {
        onInvoke();
        return nextSuccess(requestId, 200, { reached: true });
      },
    );

  it('returns 503 RATE_LIMIT_UNAVAILABLE instead of degrading to a process-local counter', async () => {
    await mongoose.disconnect();
    const businessLogic = vi.fn();

    const res = await callRoute(rateLimited(businessLogic), { path: '/api/v1/rate-limited' });

    expect(res.status).toBe(503);
    expect(expectErrorEnvelope(res).error.code).toBe('RATE_LIMIT_UNAVAILABLE');
    expect(businessLogic).not.toHaveBeenCalled();
  });

  it('does not let repeated attempts through while the counter is unavailable', async () => {
    await mongoose.disconnect();
    const businessLogic = vi.fn();
    const handler = rateLimited(businessLogic);

    for (let attempt = 0; attempt < 10; attempt++) {
      const res = await callRoute(handler, { path: '/api/v1/rate-limited' });
      expect(res.status).toBe(503);
    }
    expect(businessLogic).not.toHaveBeenCalled();
  });
});
