import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hashInvitationToken } from '@/lib/auth/token.utils';
import type { AppEnv } from '@/lib/config/env';
import { AdminInvitationModel } from '@/models/admin-invitation.model';
import { AuditLogModel } from '@/models/audit-log.model';
import { UserModel } from '@/models/user.model';
import {
  DEFAULT_TEST_PASSWORD,
  resetTestDatabase,
  seedUser,
  setupTestDatabase,
  teardownTestDatabase,
} from './helpers/dbTestEnv';
import { createAgent, type RouteAgent } from './helpers/routeAgent';

let env: AppEnv;
let app: RouteAgent;

const NEW_ADMIN_PASSWORD = 'InviteAccept!2026x';

/** Logs in and returns the cookie header + CSRF token for authenticated calls. */
async function authFor(email: string): Promise<{ cookie: string; csrf: string }> {
  const res = await app.post('/api/v1/auth/login').send({
    email,
    password: DEFAULT_TEST_PASSWORD,
  });
  expect(res.status).toBe(200);
  const access = res.cookies[env.ACCESS_COOKIE_NAME] ?? '';
  const csrf = res.cookies[env.CSRF_COOKIE_NAME] ?? '';
  return {
    cookie: `${env.ACCESS_COOKIE_NAME}=${access}; ${env.CSRF_COOKIE_NAME}=${csrf}`,
    csrf,
  };
}

function createInvite(auth: { cookie: string; csrf: string }, body: unknown) {
  return app
    .post('/api/v1/admin/invitations')
    .set('Cookie', auth.cookie)
    .set('X-CSRF-Token', auth.csrf)
    .send(body);
}

beforeAll(async () => {
  const ctx = await setupTestDatabase();
  env = ctx.env;
  app = createAgent({ env });
}, 120_000);

afterAll(async () => {
  await teardownTestDatabase();
});

beforeEach(async () => {
  await resetTestDatabase();
});

describe('Admin invitation lifecycle & security', () => {
  it('lets only a super_admin create invitations and stores the token as a hash, never in clear text', async () => {
    await seedUser({ email: 'root@example.com', role: 'super_admin', name: 'Root Admin' });
    const auth = await authFor('root@example.com');

    const res = await createInvite(auth, { name: 'New Admin', email: 'New.Admin@Example.COM' });
    expect(res.status).toBe(201);

    const data = (res.body as { data: { invitation: Record<string, unknown> } }).data;
    expect(data.invitation.email).toBe('new.admin@example.com');
    expect(data.invitation.status).toBe('pending');
    // The raw token must never be echoed in the API response.
    expect(data.invitation.token).toBeUndefined();
    expect(data.invitation.tokenHash).toBeUndefined();

    const stored = await AdminInvitationModel.findOne({ email: 'new.admin@example.com' })
      .select('+tokenHash')
      .lean();
    expect(stored).not.toBeNull();
    expect(stored?.tokenHash).toBeTruthy();
    expect(stored?.tokenHash).not.toContain('new.admin@example.com');
    expect(JSON.stringify(res.body)).not.toContain(stored?.tokenHash ?? 'NO_HASH');

    const audit = await AuditLogModel.findOne({ action: 'ADMIN_INVITATION_CREATED' }).lean();
    expect(audit).not.toBeNull();
  });

  it('sets a 48-hour expiry on new invitations', async () => {
    await seedUser({ email: 'root@example.com', role: 'super_admin' });
    const auth = await authFor('root@example.com');

    const before = Date.now();
    const res = await createInvite(auth, { name: 'Timed Admin', email: 'timed@example.com' });
    expect(res.status).toBe(201);

    const stored = await AdminInvitationModel.findOne({ email: 'timed@example.com' }).lean();
    const ttlMs = (stored?.expiresAt.getTime() ?? 0) - before;
    const fortyEightHours = 48 * 60 * 60 * 1000;
    expect(ttlMs).toBeGreaterThan(fortyEightHours - 60_000);
    expect(ttlMs).toBeLessThanOrEqual(fortyEightHours + 60_000);
  });

  it('refuses invitation management to admins, members, and unauthenticated callers', async () => {
    await seedUser({ email: 'root@example.com', role: 'super_admin' });
    await seedUser({ email: 'ops@example.com', role: 'admin' });
    await seedUser({ email: 'member@example.com', role: 'member' });

    const unauth = await app
      .post('/api/v1/admin/invitations')
      .send({ name: 'X', email: 'x@example.com' });
    expect(unauth.status).toBe(401);

    for (const email of ['ops@example.com', 'member@example.com']) {
      const auth = await authFor(email);
      const create = await createInvite(auth, { name: 'X', email: 'x@example.com' });
      expect(create.status).toBe(403);

      const list = await app.get('/api/v1/admin/invitations').set('Cookie', auth.cookie);
      expect(list.status).toBe(403);
    }

    expect(await AdminInvitationModel.countDocuments()).toBe(0);
  });

  it('rejects a duplicate pending invitation and an invitation for an existing account', async () => {
    await seedUser({ email: 'root@example.com', role: 'super_admin' });
    await seedUser({ email: 'taken@example.com', role: 'member' });
    const auth = await authFor('root@example.com');

    const first = await createInvite(auth, { name: 'Dup Admin', email: 'dup@example.com' });
    expect(first.status).toBe(201);

    const duplicate = await createInvite(auth, { name: 'Dup Admin', email: 'dup@example.com' });
    expect(duplicate.status).toBe(409);
    expect((duplicate.body as { error: { code: string } }).error.code).toBe(
      'INVITATION_ALREADY_EXISTS',
    );

    const existingAccount = await createInvite(auth, {
      name: 'Taken',
      email: 'taken@example.com',
    });
    expect(existingAccount.status).toBe(409);
    expect((existingAccount.body as { error: { code: string } }).error.code).toBe(
      'EMAIL_ALREADY_EXISTS',
    );
  });

  it('accepts a valid invitation exactly once, assigning the admin role server-side', async () => {
    await seedUser({ email: 'root@example.com', role: 'super_admin' });
    const auth = await authFor('root@example.com');
    await createInvite(auth, { name: 'Invited Admin', email: 'invited@example.com' });

    // The raw token only exists in the delivered email; re-derive it for the test
    // by minting a known token and storing its hash, mirroring the service.
    const rawToken = 'test-invitation-raw-token-0123456789abcdef';
    await AdminInvitationModel.updateOne(
      { email: 'invited@example.com' },
      { $set: { tokenHash: hashInvitationToken(rawToken, env.REFRESH_TOKEN_SECRET) } },
    );

    const accept = await app.post('/api/v1/admin/invitations/accept').send({
      token: rawToken,
      password: NEW_ADMIN_PASSWORD,
      confirmPassword: NEW_ADMIN_PASSWORD,
      // A client-supplied role must be ignored or rejected outright.
      role: 'super_admin',
    });

    // The schema is strict, so an unknown key is rejected; retry without it.
    const effective =
      accept.status === 400
        ? await app.post('/api/v1/admin/invitations/accept').send({
            token: rawToken,
            password: NEW_ADMIN_PASSWORD,
            confirmPassword: NEW_ADMIN_PASSWORD,
          })
        : accept;

    expect(effective.status).toBeGreaterThanOrEqual(200);
    expect(effective.status).toBeLessThan(300);

    const created = await UserModel.findOne({ email: 'invited@example.com' }).lean();
    expect(created).not.toBeNull();
    // Role is assigned by the server, never by the client.
    expect(created?.role).toBe('admin');
    expect(created?.accountStatus).toBe('active');
    expect(created?.emailVerified).toBe(true);

    const invitation = await AdminInvitationModel.findOne({
      email: 'invited@example.com',
    }).lean();
    expect(invitation?.status).toBe('accepted');

    // Second use of the same token must fail: consumption is atomic and final.
    const replay = await app.post('/api/v1/admin/invitations/accept').send({
      token: rawToken,
      password: NEW_ADMIN_PASSWORD,
      confirmPassword: NEW_ADMIN_PASSWORD,
    });
    expect(replay.status).toBeGreaterThanOrEqual(400);
    expect(await UserModel.countDocuments({ email: 'invited@example.com' })).toBe(1);
  });

  it('rejects an unknown token and an expired invitation', async () => {
    await seedUser({ email: 'root@example.com', role: 'super_admin' });
    const auth = await authFor('root@example.com');

    const unknown = await app.post('/api/v1/admin/invitations/accept').send({
      token: 'definitely-not-a-real-invitation-token-xyz',
      password: NEW_ADMIN_PASSWORD,
      confirmPassword: NEW_ADMIN_PASSWORD,
    });
    expect(unknown.status).toBe(400);
    expect((unknown.body as { error: { code: string } }).error.code).toBe(
      'INVALID_INVITATION_TOKEN',
    );

    await createInvite(auth, { name: 'Expired Admin', email: 'expired@example.com' });
    const rawToken = 'expired-invitation-raw-token-0123456789ab';
    await AdminInvitationModel.updateOne(
      { email: 'expired@example.com' },
      {
        $set: {
          tokenHash: hashInvitationToken(rawToken, env.REFRESH_TOKEN_SECRET),
          expiresAt: new Date(Date.now() - 60_000),
        },
      },
    );

    const expired = await app.post('/api/v1/admin/invitations/accept').send({
      token: rawToken,
      password: NEW_ADMIN_PASSWORD,
      confirmPassword: NEW_ADMIN_PASSWORD,
    });
    expect(expired.status).toBe(410);
    expect((expired.body as { error: { code: string } }).error.code).toBe('INVITATION_EXPIRED');
    expect(await UserModel.countDocuments({ email: 'expired@example.com' })).toBe(0);
  });

  it('consumes an invitation atomically under concurrent acceptance', async () => {
    await seedUser({ email: 'root@example.com', role: 'super_admin' });
    const auth = await authFor('root@example.com');
    await createInvite(auth, { name: 'Race Admin', email: 'race@example.com' });

    const rawToken = 'race-invitation-raw-token-0123456789abcdef';
    await AdminInvitationModel.updateOne(
      { email: 'race@example.com' },
      { $set: { tokenHash: hashInvitationToken(rawToken, env.REFRESH_TOKEN_SECRET) } },
    );

    const accept = () =>
      app.post('/api/v1/admin/invitations/accept').send({
        token: rawToken,
        password: NEW_ADMIN_PASSWORD,
        confirmPassword: NEW_ADMIN_PASSWORD,
      });

    const results = await Promise.all([accept(), accept()]);
    const successes = results.filter((r) => r.status >= 200 && r.status < 300);

    expect(successes).toHaveLength(1);
    expect(await UserModel.countDocuments({ email: 'race@example.com' })).toBe(1);
  });

  it('resends a pending invitation and rotates its token', async () => {
    await seedUser({ email: 'root@example.com', role: 'super_admin' });
    const auth = await authFor('root@example.com');

    const created = await createInvite(auth, {
      name: 'Resend Admin',
      email: 'resend@example.com',
    });
    expect(created.status).toBe(201);
    const invitationId = (created.body as { data: { invitation: { id: string } } }).data.invitation
      .id;

    const before = await AdminInvitationModel.findOne({ email: 'resend@example.com' })
      .select('+tokenHash')
      .lean();

    const resend = await app
      .post(`/api/v1/admin/invitations/${invitationId}/resend`)
      .set('Cookie', auth.cookie)
      .set('X-CSRF-Token', auth.csrf)
      .send({});
    expect(resend.status).toBe(200);

    const after = await AdminInvitationModel.findOne({ email: 'resend@example.com' })
      .select('+tokenHash')
      .lean();

    // Resending must invalidate the previous token.
    expect(after?.tokenHash).toBeTruthy();
    expect(after?.tokenHash).not.toBe(before?.tokenHash);
    expect(after?.status).toBe('pending');
  });

  it('requires a CSRF token on cookie-authenticated invitation mutations', async () => {
    await seedUser({ email: 'root@example.com', role: 'super_admin' });
    const auth = await authFor('root@example.com');

    const noCsrf = await app
      .post('/api/v1/admin/invitations')
      .set('Cookie', auth.cookie)
      .send({ name: 'No CSRF', email: 'nocsrf@example.com' });

    expect(noCsrf.status).toBe(403);
    expect((noCsrf.body as { error: { code: string } }).error.code).toBe('CSRF_TOKEN_INVALID');
    expect(await AdminInvitationModel.countDocuments()).toBe(0);
  });

  it('lists invitations for a super_admin without exposing token hashes', async () => {
    await seedUser({ email: 'root@example.com', role: 'super_admin' });
    const auth = await authFor('root@example.com');
    await createInvite(auth, { name: 'A Admin', email: 'a@example.com' });
    await createInvite(auth, { name: 'B Admin', email: 'b@example.com' });

    const list = await app.get('/api/v1/admin/invitations').set('Cookie', auth.cookie);
    expect(list.status).toBe(200);

    const serialized = JSON.stringify(list.body);
    expect(serialized).not.toMatch(/tokenHash/i);

    const stored = await AdminInvitationModel.find().select('+tokenHash').lean();
    for (const invite of stored) {
      expect(serialized).not.toContain(invite.tokenHash);
    }
  });
});
