import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv } from '@/lib/config/env';
import { AuditLogModel } from '@/models/audit-log.model';
import { SessionModel } from '@/models/session.model';
import { UserModel } from '@/models/user.model';
import {
  resetTestDatabase,
  seedUser,
  setupTestDatabase,
  teardownTestDatabase,
} from './helpers/dbTestEnv';
import { createAgent, type RouteAgent } from './helpers/routeAgent';
import { createTestEnv } from './helpers/testEnv';

let testUri = '';
let env: AppEnv;
let app: RouteAgent;

const SETUP_PASSWORD = 'FirstRootAdmin!2026';

/** Fetches a CSRF token the way the browser does, then returns setup request helpers. */
async function csrfPair(agent: RouteAgent, cookieName: string) {
  const res = await agent.get('/api/v1/auth/csrf');
  expect(res.status).toBe(200);
  const token = (res.body as { data: { csrfToken: string } }).data.csrfToken;
  return { token, cookie: `${cookieName}=${token}` };
}

function postSetup(agent: RouteAgent, body: unknown, csrf?: { token: string; cookie: string }) {
  const req = agent.post('/api/v1/auth/initial-setup');
  if (csrf) {
    req.set('Cookie', csrf.cookie).set('X-CSRF-Token', csrf.token);
  }
  return req.send(body);
}

beforeAll(async () => {
  const ctx = await setupTestDatabase();
  testUri = ctx.uri;
  env = ctx.env;
  app = createAgent({ env });
}, 120_000);

afterAll(async () => {
  await teardownTestDatabase();
});

beforeEach(async () => {
  await resetTestDatabase();
});

describe('Super Admin first-time web setup (POST /api/v1/auth/initial-setup)', () => {
  it('reports setup as required while no super_admin exists', async () => {
    const res = await app.get('/api/v1/auth/setup-status');
    expect(res.status).toBe(200);
    expect((res.body as { data: unknown }).data).toEqual({
      setupRequired: true,
      superAdminExists: false,
    });
  });

  it('creates the first super_admin, logs the operator in, and writes a mandatory audit record', async () => {
    const csrf = await csrfPair(app, env.CSRF_COOKIE_NAME);

    const res = await postSetup(
      app,
      {
        name: 'Root Operator',
        email: 'Root.Operator@Example.COM',
        password: SETUP_PASSWORD,
        confirmPassword: SETUP_PASSWORD,
      },
      csrf,
    );

    expect(res.status).toBe(201);
    const data = (res.body as { data: { user: Record<string, unknown>; csrfToken: string } }).data;
    expect(data.user.role).toBe('super_admin');
    expect(data.user.email).toBe('root.operator@example.com');
    expect(data.user.passwordHash).toBeUndefined();
    expect(data.csrfToken).toBeTruthy();

    // The operator is signed in immediately: session cookies are issued.
    expect(res.cookies[env.ACCESS_COOKIE_NAME]).toBeTruthy();
    expect(res.cookies[env.REFRESH_COOKIE_NAME]).toBeTruthy();
    expect(await SessionModel.countDocuments()).toBe(1);

    const stored = await UserModel.findOne({ email: 'root.operator@example.com' })
      .select('+passwordHash +bootstrapState')
      .lean();
    expect(stored?.role).toBe('super_admin');
    expect(stored?.accountStatus).toBe('active');
    expect(stored?.emailVerified).toBe(true);
    expect(stored?.bootstrapState).toBe('completed');
    expect(stored?.passwordHash).toMatch(/^\$argon2id\$/);
    expect(stored?.passwordHash).not.toContain(SETUP_PASSWORD);

    // The web first-run path records ADMIN_SUPER_ADMIN_INITIALIZED; the CLI path
    // records ADMIN_SUPER_ADMIN_BOOTSTRAPPED. Audit logging is mandatory: a
    // failure to persist it aborts the whole provisioning operation.
    const audit = await AuditLogModel.findOne({
      action: 'ADMIN_SUPER_ADMIN_INITIALIZED',
    }).lean();
    expect(audit).not.toBeNull();
    expect(JSON.stringify(audit?.metadata ?? {})).not.toContain(SETUP_PASSWORD);

    // Setup is now permanently closed.
    const status = await app.get('/api/v1/auth/setup-status');
    expect((status.body as { data: unknown }).data).toEqual({
      setupRequired: false,
      superAdminExists: true,
    });
  });

  it('permanently closes setup: a second attempt is rejected with 409', async () => {
    await seedUser({ email: 'existing-root@example.com', role: 'super_admin' });

    const csrf = await csrfPair(app, env.CSRF_COOKIE_NAME);
    const res = await postSetup(
      app,
      {
        name: 'Second Root',
        email: 'second@example.com',
        password: SETUP_PASSWORD,
        confirmPassword: SETUP_PASSWORD,
      },
      csrf,
    );

    expect(res.status).toBe(409);
    expect((res.body as { error: { code: string } }).error.code).toBe('SUPER_ADMIN_ALREADY_EXISTS');
    expect(await UserModel.countDocuments({ role: 'super_admin' })).toBe(1);
    expect(await UserModel.countDocuments({ email: 'second@example.com' })).toBe(0);
  });

  it('allows only one winner when two setup requests race', async () => {
    const csrfA = await csrfPair(app, env.CSRF_COOKIE_NAME);
    const csrfB = await csrfPair(app, env.CSRF_COOKIE_NAME);

    const [a, b] = await Promise.all([
      postSetup(
        app,
        {
          name: 'Racer A',
          email: 'racer-a@example.com',
          password: SETUP_PASSWORD,
          confirmPassword: SETUP_PASSWORD,
        },
        csrfA,
      ),
      postSetup(
        app,
        {
          name: 'Racer B',
          email: 'racer-b@example.com',
          password: SETUP_PASSWORD,
          confirmPassword: SETUP_PASSWORD,
        },
        csrfB,
      ),
    ]);

    const statuses = [a.status, b.status].sort((x, y) => x - y);
    expect(statuses[0]).toBe(201);
    expect(statuses[1]).toBeGreaterThanOrEqual(400);

    // Exactly one super_admin must exist, whichever request won.
    expect(await UserModel.countDocuments({ role: 'super_admin' })).toBe(1);
    expect(await UserModel.countDocuments()).toBe(1);
  });

  it('requires a CSRF token even though no session exists yet (csrfMode: required)', async () => {
    const res = await postSetup(app, {
      name: 'No Csrf',
      email: 'nocsrf@example.com',
      password: SETUP_PASSWORD,
      confirmPassword: SETUP_PASSWORD,
    });

    expect(res.status).toBe(403);
    expect((res.body as { error: { code: string } }).error.code).toBe('CSRF_TOKEN_INVALID');
    expect(await UserModel.countDocuments()).toBe(0);
  });

  it('rejects a disallowed Origin before touching the database', async () => {
    const csrf = await csrfPair(app, env.CSRF_COOKIE_NAME);
    const res = await app
      .post('/api/v1/auth/initial-setup')
      .set('Origin', 'https://evil.example.com')
      .set('Cookie', csrf.cookie)
      .set('X-CSRF-Token', csrf.token)
      .send({
        name: 'Evil Root',
        email: 'evil@example.com',
        password: SETUP_PASSWORD,
        confirmPassword: SETUP_PASSWORD,
      });

    expect(res.status).toBe(403);
    expect(await UserModel.countDocuments()).toBe(0);
  });

  it('never honours a client-supplied role and validates the payload strictly', async () => {
    const csrf = await csrfPair(app, env.CSRF_COOKIE_NAME);

    const withRole = await postSetup(
      app,
      {
        name: 'Role Injector',
        email: 'injector@example.com',
        password: SETUP_PASSWORD,
        confirmPassword: SETUP_PASSWORD,
        role: 'member',
        accountStatus: 'suspended',
      },
      csrf,
    );

    if (withRole.status === 201) {
      const created = await UserModel.findOne({ email: 'injector@example.com' }).lean();
      // Server-assigned values win regardless of what the client sent.
      expect(created?.role).toBe('super_admin');
      expect(created?.accountStatus).toBe('active');
    } else {
      expect(withRole.status).toBe(400);
      expect(await UserModel.countDocuments()).toBe(0);
    }

    const weak = await postSetup(
      app,
      {
        name: 'Weak Root',
        email: 'weak@example.com',
        password: 'weak',
        confirmPassword: 'weak',
      },
      await csrfPair(app, env.CSRF_COOKIE_NAME),
    );
    expect(weak.status).toBe(400);

    const mismatch = await postSetup(
      app,
      {
        name: 'Mismatch Root',
        email: 'mismatch@example.com',
        password: SETUP_PASSWORD,
        confirmPassword: 'DifferentPassword!2026',
      },
      await csrfPair(app, env.CSRF_COOKIE_NAME),
    );
    expect(mismatch.status).toBe(400);
  });

  it('enforces the authentication rate limit on the setup endpoint', async () => {
    const limitedEnv = createTestEnv({
      MONGODB_URI: testUri,
      AUTH_RATE_LIMIT_MAX: '3',
      AUTH_RATE_LIMIT_WINDOW_MS: '60000',
    });
    const limitedApp = createAgent({ env: limitedEnv });

    let limited = false;
    for (let i = 0; i < 8; i++) {
      const csrf = await csrfPair(limitedApp, limitedEnv.CSRF_COOKIE_NAME);
      const res = await postSetup(
        limitedApp,
        {
          name: 'Flood Root',
          email: `flood${String(i)}@example.com`,
          password: 'weak',
          confirmPassword: 'weak',
        },
        csrf,
      );
      if (res.status === 429) {
        expect((res.body as { error: { code: string } }).error.code).toBe('RATE_LIMIT_EXCEEDED');
        limited = true;
        break;
      }
    }

    expect(limited).toBe(true);
  });
});
