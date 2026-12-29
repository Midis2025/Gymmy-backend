import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDatabaseManager } from '@/lib/db/database';
import { ensureCoreIndexes } from '@/lib/config/models';
import { AuditLogModel } from '@/models/audit-log.model';
import { hashPassword } from '@/lib/auth/password.utils';
import { SessionModel } from '@/models/session.model';
import { UserModel } from '@/models/user.model';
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

describe('User Profile & Password Change Security Suite', () => {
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

  it('allows authenticated profile updates while blocking role/status escalation', async () => {
    const env = createTestEnv({ MONGODB_URI: testUri });
    const app = createAgent({ env });

    const passwordHash = await hashPassword('ProfilePass!2026');
    await UserModel.create({
      name: 'Profile Member',
      email: 'profile@example.com',
      passwordHash,
      role: 'member',
      accountStatus: 'active',
      emailVerified: true,
    });

    const loginRes = await app.post('/api/v1/auth/login').send({
      email: 'profile@example.com',
      password: 'ProfilePass!2026',
    });
    const c = parseCookieValues(loginRes.headers['set-cookie']);

    const getRes = await app
      .get('/api/v1/users/profile')
      .set('Cookie', `gymmy_access=${c.gymmy_access ?? ''}`);
    expect(getRes.status).toBe(200);
    expect((getRes.body as { data: { user: { name: string } } }).data.user.name).toBe(
      'Profile Member',
    );

    // Attempt privilege escalation on /users/profile -> rejected 400 strict schema
    const escalateRes = await app
      .patch('/api/v1/users/profile')
      .set('Cookie', `gymmy_access=${c.gymmy_access ?? ''}; gymmy_csrf=${c.gymmy_csrf ?? ''}`)
      .set('X-CSRF-Token', c.gymmy_csrf ?? '')
      .send({ name: 'Hacker', role: 'super_admin' });
    expect(escalateRes.status).toBe(400);

    // Valid update
    const patchRes = await app
      .patch('/api/v1/users/profile')
      .set('Cookie', `gymmy_access=${c.gymmy_access ?? ''}; gymmy_csrf=${c.gymmy_csrf ?? ''}`)
      .set('X-CSRF-Token', c.gymmy_csrf ?? '')
      .send({
        name: 'Updated Name',
        fitnessLevel: 'Advanced',
        preferredEnvironment: 'Gym',
        weeklyGoalSessions: 5,
      });
    expect(patchRes.status).toBe(200);
    const updatedUser = (
      patchRes.body as {
        data: { user: { name: string; role: string; weeklyGoalSessions: number } };
      }
    ).data.user;
    expect(updatedUser.name).toBe('Updated Name');
    expect(updatedUser.role).toBe('member');
    expect(updatedUser.weeklyGoalSessions).toBe(5);
    expect(await AuditLogModel.countDocuments({ action: 'USER_PROFILE_UPDATED' })).toBe(1);
  });

  it('requires currentPassword on /auth/change-password, revokes prior sessions, and rotates credentials', async () => {
    const env = createTestEnv({ MONGODB_URI: testUri });
    const app = createAgent({ env });

    const passwordHash = await hashPassword('OldPass!2026');
    const user = await UserModel.create({
      name: 'Pass Changer',
      email: 'changer@example.com',
      passwordHash,
      role: 'super_admin',
      accountStatus: 'active',
      emailVerified: true,
    });

    const login1 = await app.post('/api/v1/auth/login').send({
      email: 'changer@example.com',
      password: 'OldPass!2026',
    });
    const c1 = parseCookieValues(login1.headers['set-cookie']);

    const login2 = await app.post('/api/v1/auth/login').send({
      email: 'changer@example.com',
      password: 'OldPass!2026',
    });
    const c2 = parseCookieValues(login2.headers['set-cookie']);

    // Wrong current password rejected
    const wrongCurr = await app
      .post('/api/v1/auth/change-password')
      .set('Cookie', `gymmy_access=${c1.gymmy_access ?? ''}; gymmy_csrf=${c1.gymmy_csrf ?? ''}`)
      .set('X-CSRF-Token', c1.gymmy_csrf ?? '')
      .send({
        currentPassword: 'WrongCurrent!2026',
        newPassword: 'BrandNewPass!2026',
        confirmNewPassword: 'BrandNewPass!2026',
      });
    expect(wrongCurr.status).toBe(401);

    // Valid password change
    const okChange = await app
      .post('/api/v1/auth/change-password')
      .set('Cookie', `gymmy_access=${c1.gymmy_access ?? ''}; gymmy_csrf=${c1.gymmy_csrf ?? ''}`)
      .set('X-CSRF-Token', c1.gymmy_csrf ?? '')
      .send({
        currentPassword: 'OldPass!2026',
        newPassword: 'BrandNewPass!2026',
        confirmNewPassword: 'BrandNewPass!2026',
      });
    expect(okChange.status).toBe(200);
    const newCookies = parseCookieValues(okChange.headers['set-cookie']);

    // Second device session & old access tokens are invalidated immediately
    const c2Me = await app
      .get('/api/v1/auth/me')
      .set('Cookie', `gymmy_access=${c2.gymmy_access ?? ''}`);
    expect(c2Me.status).toBe(401);

    // Fresh cookies work on /me, and strictly 1 active session remains
    expect(await SessionModel.countDocuments({ userId: user._id, rotationStatus: 'active' })).toBe(
      1,
    );
    const newMe = await app
      .get('/api/v1/auth/me')
      .set('Cookie', `gymmy_access=${newCookies.gymmy_access ?? ''}`);
    expect(newMe.status).toBe(200);
    expect(await AuditLogModel.countDocuments({ action: 'AUTH_PASSWORD_CHANGED' })).toBe(1);
  });
});
