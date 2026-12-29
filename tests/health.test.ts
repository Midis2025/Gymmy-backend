import { describe, expect, it } from 'vitest';
import { createHealthHandlers } from '@/lib/api-handlers/health.handlers';
import type { DatabaseProbe } from '@/lib/db/database';
import { callRoute, expectSuccessEnvelope } from './helpers/routeClient';
import { createTestEnv } from './helpers/testEnv';

interface HealthData {
  status: string;
  version: string;
  uptimeSeconds: number;
  database: { status: string; configured: boolean };
}

const probeOf = (health: Awaited<ReturnType<DatabaseProbe['getHealth']>>): DatabaseProbe => ({
  getHealth: () => Promise.resolve(health),
  disconnect: () => Promise.resolve(),
});

async function getHealth(overrides: Parameters<typeof createHealthHandlers>[0] = {}) {
  const handlers = createHealthHandlers(overrides);
  return callRoute(handlers.GET, { path: '/api/v1/health' });
}

describe('GET /api/v1/health', () => {
  it('returns 200 and reports database as not_configured when MONGODB_URI is unset', async () => {
    const res = await getHealth({ env: createTestEnv(), version: '0.2.0' });

    expect(res.status).toBe(200);
    const body = expectSuccessEnvelope<HealthData>(res);
    expect(body.data.status).toBe('ok');
    expect(body.data.version).toBe('0.2.0');
    expect(typeof body.data.uptimeSeconds).toBe('number');
    expect(body.data.database).toEqual({ status: 'not_configured', configured: false });
    expect(body.meta.requestId).toBeTruthy();
    expect(res.headers.get('x-request-id')).toBe(body.meta.requestId);
  });

  it('preserves a safe incoming X-Request-Id header and ignores unsafe ones', async () => {
    const handlers = createHealthHandlers({ env: createTestEnv() });

    const safe = await callRoute(handlers.GET, {
      path: '/api/v1/health',
      headers: { 'x-request-id': 'req-trace_12345' },
    });
    expect(expectSuccessEnvelope(safe).meta.requestId).toBe('req-trace_12345');
    expect(safe.headers.get('x-request-id')).toBe('req-trace_12345');

    const unsafe = await callRoute(handlers.GET, {
      path: '/api/v1/health',
      headers: { 'x-request-id': 'bad<script>id' },
    });
    expect(expectSuccessEnvelope(unsafe).meta.requestId).not.toBe('bad<script>id');
  });

  it('does not leak secrets or MongoDB URI when configured database is disconnected', async () => {
    const env = createTestEnv({
      MONGODB_URI: 'mongodb+srv://secretuser:secretpass@cluster.example.mongodb.net/gymmy',
    });
    const res = await getHealth({ env });
    const serialized = JSON.stringify(res.body);

    expect(res.status).toBe(503);
    expect(serialized).not.toContain('secretuser');
    expect(serialized).not.toContain('secretpass');
    expect(serialized).not.toContain(env.JWT_ACCESS_SECRET);
    expect(serialized).not.toContain(env.REFRESH_TOKEN_SECRET);
    expect(expectSuccessEnvelope<HealthData>(res).data).toMatchObject({
      status: 'degraded',
      database: { status: 'disconnected', configured: true },
    });
  });

  it('returns accurate HTTP status and state for connected, connecting, disconnected, and degraded probes', async () => {
    const env = createTestEnv();

    const connected = await getHealth({
      env,
      dbProbe: probeOf({ status: 'connected', configured: true }),
    });
    expect(connected.status).toBe(200);
    expect(expectSuccessEnvelope<HealthData>(connected).data).toMatchObject({
      status: 'ok',
      database: { status: 'connected', configured: true },
    });

    const connecting = await getHealth({
      env,
      dbProbe: probeOf({ status: 'connecting', configured: true }),
    });
    expect(connecting.status).toBe(503);
    expect(expectSuccessEnvelope<HealthData>(connecting).data).toMatchObject({
      status: 'degraded',
      database: { status: 'connecting', configured: true },
    });

    const disconnected = await getHealth({
      env,
      dbProbe: probeOf({ status: 'disconnected', configured: true }),
    });
    expect(disconnected.status).toBe(503);
    expect(expectSuccessEnvelope<HealthData>(disconnected).data).toMatchObject({
      status: 'degraded',
      database: { status: 'disconnected', configured: true },
    });

    const failing: DatabaseProbe = {
      getHealth: () => Promise.reject(new Error('internal mongo failure')),
      disconnect: () => Promise.resolve(),
    };
    const failed = await getHealth({ env, dbProbe: failing });
    expect(failed.status).toBe(503);
    expect(expectSuccessEnvelope<HealthData>(failed).data).toMatchObject({
      status: 'degraded',
      database: { status: 'degraded', configured: true },
    });
    expect(JSON.stringify(failed.body)).not.toContain('internal mongo failure');
  });
});
