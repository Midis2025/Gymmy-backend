import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDatabaseManager } from '@/lib/db/database';
import { ensureCoreIndexes } from '@/lib/config/models';
import { AuditLogModel } from '@/models/audit-log.model';
import { hashPassword } from '@/lib/auth/password.utils';
import { SessionModel } from '@/models/session.model';
import { UserModel, type AccountStatus, type UserRole } from '@/models/user.model';
import {
  clearVerifiedTestDatabase,
  startIsolatedTestMongo,
  stopIsolatedTestMongo,
} from './helpers/mongoTestEnv';
import { createAgent } from './helpers/routeAgent';
import { createTestEnv } from './helpers/testEnv';

interface ParsedCookies {
  [name: string]: string;
}

function parseCookieValues(header: string[] | string | undefined): ParsedCookies {
  const list = Array.isArray(header) ? header : header ? [header] : [];
  const out: ParsedCookies = {};
  for (const raw of list) {
    const first = raw.split(';')[0];
    if (!first) continue;
    const eq = first.indexOf('=');
    if (eq === -1) continue;
    out[first.slice(0, eq).trim()] = first.slice(eq + 1).trim();
  }
  return out;
}

describe('Admin API & RBAC Security Suite', () => {
  let testUri: string;

  beforeAll(async () => {
    testUri = await startIsolatedTestMongo();
  }, 60_000);

  afterAll(async () => {
    await stopIsolatedTestMongo();
  });

  beforeEach(async () => {
    if (mongoose.connection.readyState === mongoose.ConnectionStates.connected) {
      await clearVerifiedTestDatabase();
    } else {
      const env = createTestEnv({ MONGODB_URI: testUri });
      await createDatabaseManager(env).connect();
      await clearVerifiedTestDatabase();
    }
    await ensureCoreIndexes();
  });

  async function seedUser(opts: {
    name: string;
    email: string;
    password?: string;
    role?: UserRole;
    accountStatus?: AccountStatus;
  }) {
    const passwordHash = await hashPassword(opts.password ?? 'AdminSecure!2026');
    return UserModel.create({
      name: opts.name,
      email: opts.email,
      passwordHash,
      role: opts.role ?? 'member',
      accountStatus: opts.accountStatus ?? 'active',
      emailVerified: (opts.accountStatus ?? 'active') === 'active',
    });
  }

  async function loginAs(
    app: ReturnType<typeof createAgent>,
    email: string,
    password = 'AdminSecure!2026',
  ) {
    const res = await app.post('/api/v1/auth/login').send({ email, password });
    expect(res.status).toBe(200);
    const cookies = parseCookieValues(res.headers['set-cookie']);
    return {
      access: cookies.gymmy_access ?? '',
      refresh: cookies.gymmy_refresh ?? '',
      csrf: cookies.gymmy_csrf ?? '',
    };
  }

  it('rejects unauthenticated requests and member access across all admin endpoints', async () => {
    const env = createTestEnv({ MONGODB_URI: testUri });
    const app = createAgent({ env });
    const member = await seedUser({ name: 'Regular Member', email: 'member@example.com' });
    const memberAuth = await loginAs(app, 'member@example.com');

    // Unauthenticated
    const unauthOverview = await app.get('/api/v1/admin/overview');
    expect(unauthOverview.status).toBe(401);

    const unauthCreate = await app.post('/api/v1/admin/users').send({});
    expect(unauthCreate.status).toBe(401);

    // Authenticated member rejected with 403 FORBIDDEN on implemented & reserved admin endpoints
    for (const ep of [
      '/api/v1/admin/overview',
      '/api/v1/admin/users',
      `/api/v1/admin/users/${member._id.toString()}`,
      '/api/v1/admin/audit-logs',
      '/api/v1/admin/programs',
      '/api/v1/admin/subscriptions',
    ]) {
      const res = await app.get(ep).set('Cookie', `gymmy_access=${memberAuth.access}`);
      expect(res.status).toBe(403);
      expect((res.body as { error: { code: string } }).error.code).toBe('FORBIDDEN');
    }

    const memberPost = await app
      .post('/api/v1/admin/users')
      .set('Cookie', `gymmy_access=${memberAuth.access}; gymmy_csrf=${memberAuth.csrf}`)
      .set('X-CSRF-Token', memberAuth.csrf)
      .send({
        name: 'Rogue Admin',
        email: 'rogue@example.com',
        password: 'RoguePassword!123',
        role: 'admin',
      });
    expect(memberPost.status).toBe(403);
  });

  it('provides accurate admin overview metrics without fabricating billing/content data', async () => {
    const env = createTestEnv({ MONGODB_URI: testUri });
    const app = createAgent({ env });

    await seedUser({ name: 'Admin One', email: 'admin@example.com', role: 'admin' });
    await seedUser({ name: 'Super One', email: 'super@example.com', role: 'super_admin' });
    await seedUser({ name: 'Active Member', email: 'm1@example.com', role: 'member' });
    await seedUser({
      name: 'Suspended Member',
      email: 'm2@example.com',
      role: 'member',
      accountStatus: 'suspended',
    });
    await seedUser({
      name: 'Pending Member',
      email: 'm3@example.com',
      role: 'member',
      accountStatus: 'pending_verification',
    });

    const adminAuth = await loginAs(app, 'admin@example.com');
    const res = await app
      .get('/api/v1/admin/overview')
      .set('Cookie', `gymmy_access=${adminAuth.access}`);

    expect(res.status).toBe(200);
    const body = res.body as {
      data: {
        metrics: {
          totalUsers: number;
          activeUsers: number;
          suspendedUsers: number;
          pendingVerificationUsers: number;
          activeSessionsCount: number;
          roles: { member: number; admin: number; super_admin: number };
        };
        recentActivity: unknown[];
        unsupportedModules: {
          subscriptions: { available: boolean };
          payments: { available: boolean };
          pricing: { available: boolean };
          trials: { available: boolean };
        };
      };
    };

    expect(body.data.metrics.totalUsers).toBe(5);
    expect(body.data.metrics.activeUsers).toBe(3);
    expect(body.data.metrics.suspendedUsers).toBe(1);
    expect(body.data.metrics.pendingVerificationUsers).toBe(1);
    expect(body.data.metrics.activeSessionsCount).toBe(1);
    expect(body.data.metrics.roles).toEqual({ member: 3, admin: 1, super_admin: 1 });
    expect(body.data.recentActivity.length).toBeGreaterThanOrEqual(1);
    // Phase 6.1 built the billing consoles, so every module here now reports as
    // available. The role boundary below is what actually protects them.
    expect(body.data.unsupportedModules.subscriptions.available).toBe(true);
    expect(body.data.unsupportedModules.payments.available).toBe(true);
    expect(body.data.unsupportedModules.pricing.available).toBe(true);
    expect(body.data.unsupportedModules.trials.available).toBe(true);

    // Phase 5.7 shipped the catalogue CMS: a regular admin may now read the
    // programme back office, but publishing remains super_admin-only, and the
    // financial stubs still enforce super_admin (OD-01).
    const programsRes = await app
      .get('/api/v1/admin/programs')
      .set('Cookie', `gymmy_access=${adminAuth.access}`);
    expect(programsRes.status).toBe(200);

    const programWriteRes = await app
      .post('/api/v1/admin/programs')
      .set('Cookie', `gymmy_access=${adminAuth.access}; gymmy_csrf=${adminAuth.csrf}`)
      .set('X-CSRF-Token', adminAuth.csrf)
      .send({ title: 'Rogue Programme' });
    expect(programWriteRes.status).toBe(403);

    for (const restrictedEp of [
      '/api/v1/admin/subscriptions',
      '/api/v1/admin/payments',
      '/api/v1/admin/trials',
      '/api/v1/admin/pricing',
    ]) {
      const restrictedRes = await app
        .get(restrictedEp)
        .set('Cookie', `gymmy_access=${adminAuth.access}`);
      expect(restrictedRes.status).toBe(403);
    }

    const superAuth = await loginAs(app, 'super@example.com');
    // The same endpoint a regular admin is refused serves a Super Admin a real
    // directory: the 403 above is a role boundary, not an unbuilt feature.
    const superSubRes = await app
      .get('/api/v1/admin/subscriptions')
      .set('Cookie', `gymmy_access=${superAuth.access}`);
    expect(superSubRes.status).toBe(200);
    expect((superSubRes.body as { data: { items: unknown[] } }).data.items).toBeInstanceOf(Array);
  });

  it('supports search, role/status filtering, safe regex handling, pagination, and strips sensitive user fields', async () => {
    const env = createTestEnv({ MONGODB_URI: testUri });
    const app = createAgent({ env });

    await seedUser({ name: 'Root Super', email: 'super.viewer@example.com', role: 'super_admin' });
    await seedUser({ name: 'Admin Viewer', email: 'viewer@example.com', role: 'admin' });
    await seedUser({ name: 'Alice Strong', email: 'alice+gym@example.com', role: 'member' });
    await seedUser({ name: 'Bob Runner', email: 'bob@example.com', role: 'member' });
    await seedUser({
      name: 'Charlie Paused',
      email: 'charlie@example.com',
      role: 'member',
      accountStatus: 'suspended',
    });

    const adminAuth = await loginAs(app, 'viewer@example.com');
    const superAuth = await loginAs(app, 'super.viewer@example.com');

    // OD-01: Regular admin is blocked from querying members & unfiltered listing excludes members
    const adminMemberFilter = await app
      .get('/api/v1/admin/users?role=member')
      .set('Cookie', `gymmy_access=${adminAuth.access}`);
    expect(adminMemberFilter.status).toBe(403);

    const adminUnfiltered = await app
      .get('/api/v1/admin/users')
      .set('Cookie', `gymmy_access=${adminAuth.access}`);
    expect(adminUnfiltered.status).toBe(200);
    const adminListedUsers = (adminUnfiltered.body as { data: { users: Array<{ role: string }> } })
      .data.users;
    expect(adminListedUsers.every((u) => u.role !== 'member')).toBe(true);

    // Super Admin can paginate & filter role=member + status=active cleanly
    const listRes = await app
      .get('/api/v1/admin/users?role=member&status=active&page=1&limit=1&sortBy=name&sortOrder=asc')
      .set('Cookie', `gymmy_access=${superAuth.access}`);

    expect(listRes.status).toBe(200);
    const listBody = listRes.body as {
      data: {
        users: Record<string, unknown>[];
        pagination: { page: number; limit: number; totalItems: number; totalPages: number };
      };
    };
    expect(listBody.data.users).toHaveLength(1);
    expect(listBody.data.users[0]?.email).toBe('alice+gym@example.com');
    expect(listBody.data.pagination).toEqual({
      page: 1,
      limit: 1,
      totalItems: 2,
      totalPages: 2,
    });

    // Sensitive fields stripped
    const userJson = JSON.stringify(listBody.data.users[0]);
    expect(userJson).not.toContain('passwordHash');
    expect(userJson).not.toContain('tokenVersion');
    expect(userJson).not.toContain('$argon2id');

    // Regex metacharacters in search query are safely escaped
    const searchRes = await app
      .get('/api/v1/admin/users?search=alice%2Bgym')
      .set('Cookie', `gymmy_access=${superAuth.access}`);
    expect(searchRes.status).toBe(200);
    expect((searchRes.body as { data: { users: unknown[] } }).data.users).toHaveLength(1);
  });

  it('enforces strict hierarchy: super_admin-only user creation/deletion/role changes, blocks privilege escalation, and protects last super_admin', async () => {
    const env = createTestEnv({ MONGODB_URI: testUri });
    const app = createAgent({ env });

    const superAdmin = await seedUser({
      name: 'Root Super',
      email: 'root@example.com',
      role: 'super_admin',
    });
    const admin = await seedUser({
      name: 'Ops Admin',
      email: 'ops@example.com',
      role: 'admin',
    });
    const member = await seedUser({
      name: 'Gym Member',
      email: 'member2@example.com',
      role: 'member',
    });

    const superAuth = await loginAs(app, 'root@example.com');
    const adminAuth = await loginAs(app, 'ops@example.com');
    const memberAuth = await loginAs(app, 'member2@example.com');

    // 1. Admin CANNOT create users, change roles, delete users, or suspend super_admin/another admin
    const adminCreate = await app
      .post('/api/v1/admin/users')
      .set('Cookie', `gymmy_access=${adminAuth.access}; gymmy_csrf=${adminAuth.csrf}`)
      .set('X-CSRF-Token', adminAuth.csrf)
      .send({
        name: 'New Admin',
        email: 'newadmin@example.com',
        password: 'NewAdminPass!123',
        role: 'admin',
      });
    expect(adminCreate.status).toBe(403);

    const adminEscalateSelf = await app
      .patch(`/api/v1/admin/users/${admin._id.toString()}`)
      .set('Cookie', `gymmy_access=${adminAuth.access}; gymmy_csrf=${adminAuth.csrf}`)
      .set('X-CSRF-Token', adminAuth.csrf)
      .send({ role: 'super_admin' });
    expect([400, 403]).toContain(adminEscalateSelf.status);

    const adminEscalateMember = await app
      .patch(`/api/v1/admin/users/${member._id.toString()}`)
      .set('Cookie', `gymmy_access=${adminAuth.access}; gymmy_csrf=${adminAuth.csrf}`)
      .set('X-CSRF-Token', adminAuth.csrf)
      .send({ role: 'admin' });
    expect(adminEscalateMember.status).toBe(403);

    const adminSuspendSuper = await app
      .patch(`/api/v1/admin/users/${superAdmin._id.toString()}/status`)
      .set('Cookie', `gymmy_access=${adminAuth.access}; gymmy_csrf=${adminAuth.csrf}`)
      .set('X-CSRF-Token', adminAuth.csrf)
      .send({ accountStatus: 'suspended' });
    expect(adminSuspendSuper.status).toBe(403);

    // 2. Super-admin CAN create an admin, CANNOT create super_admin via HTTP
    const superCreateForbidden = await app
      .post('/api/v1/admin/users')
      .set('Cookie', `gymmy_access=${superAuth.access}; gymmy_csrf=${superAuth.csrf}`)
      .set('X-CSRF-Token', superAuth.csrf)
      .send({
        name: 'HTTP Super',
        email: 'httpsuper@example.com',
        password: 'SuperPassword!123',
        role: 'super_admin',
      });
    expect(superCreateForbidden.status).toBe(400);

    const superCreateAdmin = await app
      .post('/api/v1/admin/users')
      .set('Cookie', `gymmy_access=${superAuth.access}; gymmy_csrf=${superAuth.csrf}`)
      .set('X-CSRF-Token', superAuth.csrf)
      .send({
        name: 'Created Admin',
        email: 'created.admin@example.com',
        password: 'CreatedAdmin!123',
        role: 'admin',
      });
    expect(superCreateAdmin.status).toBe(201);
    const createdAdminId = (superCreateAdmin.body as { data: { user: { id: string } } }).data.user
      .id;

    // 3. OD-01: Regular admin CANNOT inspect, edit, or suspend a member; only super_admin can
    const adminViewMember = await app
      .get(`/api/v1/admin/users/${member._id.toString()}`)
      .set('Cookie', `gymmy_access=${adminAuth.access}`);
    expect(adminViewMember.status).toBe(403);

    const adminEditMember = await app
      .patch(`/api/v1/admin/users/${member._id.toString()}`)
      .set('Cookie', `gymmy_access=${adminAuth.access}; gymmy_csrf=${adminAuth.csrf}`)
      .set('X-CSRF-Token', adminAuth.csrf)
      .send({ name: 'Admin Edited' });
    expect(adminEditMember.status).toBe(403);

    const adminSuspendMember = await app
      .patch(`/api/v1/admin/users/${member._id.toString()}/status`)
      .set('Cookie', `gymmy_access=${adminAuth.access}; gymmy_csrf=${adminAuth.csrf}`)
      .set('X-CSRF-Token', adminAuth.csrf)
      .send({ accountStatus: 'suspended', reason: 'policy_violation' });
    expect(adminSuspendMember.status).toBe(403);

    // Super Admin CAN suspend a member -> member sessions & access tokens are revoked IMMEDIATELY
    const suspendMember = await app
      .patch(`/api/v1/admin/users/${member._id.toString()}/status`)
      .set('Cookie', `gymmy_access=${superAuth.access}; gymmy_csrf=${superAuth.csrf}`)
      .set('X-CSRF-Token', superAuth.csrf)
      .send({ accountStatus: 'suspended', reason: 'policy_violation' });
    expect(suspendMember.status).toBe(200);
    expect(
      await SessionModel.countDocuments({ userId: member._id, rotationStatus: 'active' }),
    ).toBe(0);

    const suspendedMemberMe = await app
      .get('/api/v1/auth/me')
      .set('Cookie', `gymmy_access=${memberAuth.access}`);
    expect(suspendedMemberMe.status).toBe(403);

    // 4. Last super_admin cannot be suspended or deleted, even by themselves
    const suspendLastSuper = await app
      .patch(`/api/v1/admin/users/${superAdmin._id.toString()}/status`)
      .set('Cookie', `gymmy_access=${superAuth.access}; gymmy_csrf=${superAuth.csrf}`)
      .set('X-CSRF-Token', superAuth.csrf)
      .send({ accountStatus: 'suspended' });
    expect(suspendLastSuper.status).toBe(409);
    expect((suspendLastSuper.body as { error: { code: string } }).error.code).toBe(
      'LAST_SUPER_ADMIN_PROTECTED',
    );

    const deleteLastSuper = await app
      .delete(`/api/v1/admin/users/${superAdmin._id.toString()}`)
      .set('Cookie', `gymmy_access=${superAuth.access}; gymmy_csrf=${superAuth.csrf}`)
      .set('X-CSRF-Token', superAuth.csrf);
    expect(deleteLastSuper.status).toBe(409);

    // 5. Super-admin CAN promote member -> admin, demote/delete created admin, and inspect audit logs
    const deleteCreatedAdmin = await app
      .delete(`/api/v1/admin/users/${createdAdminId}`)
      .set('Cookie', `gymmy_access=${superAuth.access}; gymmy_csrf=${superAuth.csrf}`)
      .set('X-CSRF-Token', superAuth.csrf);
    expect(deleteCreatedAdmin.status).toBe(200);

    // 6. CSRF protection enforced on admin state changes
    const missingCsrf = await app
      .patch(`/api/v1/admin/users/${member._id.toString()}/status`)
      .set('Cookie', `gymmy_access=${superAuth.access}; gymmy_csrf=${superAuth.csrf}`)
      .send({ accountStatus: 'active' });
    expect(missingCsrf.status).toBe(403);
    expect((missingCsrf.body as { error: { code: string } }).error.code).toBe('CSRF_TOKEN_INVALID');

    // 7. Super Admin views member-targeted audit logs; regular admin cannot see member actor logs
    const adminAuditRes = await app
      .get('/api/v1/admin/audit-logs?action=ADMIN_USER_STATUS_UPDATED')
      .set('Cookie', `gymmy_access=${adminAuth.access}`);
    expect(adminAuditRes.status).toBe(200);
    expect((adminAuditRes.body as { data: { auditLogs: unknown[] } }).data.auditLogs).toHaveLength(
      0,
    );

    const adminMemberLoginAudit = await app
      .get('/api/v1/admin/audit-logs?action=AUTH_LOGIN_SUCCESS')
      .set('Cookie', `gymmy_access=${adminAuth.access}`);
    expect(adminMemberLoginAudit.status).toBe(200);
    const leakedMemberActor = (
      adminMemberLoginAudit.body as { data: { auditLogs: Array<{ actorUserId: string | null }> } }
    ).data.auditLogs.some((l) => l.actorUserId === member._id.toString());
    expect(leakedMemberActor).toBe(false);

    const adminByMemberActor = await app
      .get(`/api/v1/admin/audit-logs?actorUserId=${member._id.toString()}`)
      .set('Cookie', `gymmy_access=${adminAuth.access}`);
    expect(adminByMemberActor.status).toBe(403);

    const superAuditRes = await app
      .get('/api/v1/admin/audit-logs?action=ADMIN_USER_STATUS_UPDATED')
      .set('Cookie', `gymmy_access=${superAuth.access}`);
    expect(superAuditRes.status).toBe(200);
    expect(
      (superAuditRes.body as { data: { auditLogs: unknown[] } }).data.auditLogs.length,
    ).toBeGreaterThanOrEqual(1);
    expect(await AuditLogModel.countDocuments({ action: 'ADMIN_USER_DELETED' })).toBe(1);
  });
});
