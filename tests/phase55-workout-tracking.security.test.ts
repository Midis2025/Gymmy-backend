import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv } from '@/lib/config/env';
import { ProgramEnrollmentModel } from '@/models/program-enrollment.model';
import { ProgramModel } from '@/models/program.model';
import { WorkoutLogModel } from '@/models/workout-log.model';
import {
  DEFAULT_TEST_PASSWORD,
  resetTestDatabase,
  seedUser,
  setupTestDatabase,
  teardownTestDatabase,
} from './helpers/dbTestEnv';
import { createAgent, type RouteAgent } from './helpers/routeAgent';

interface MemberSession {
  cookieHeader: string;
  csrfToken: string;
  userId: string;
}

async function loginMember(agent: RouteAgent, email: string): Promise<MemberSession> {
  const csrfRes = await agent.get('/api/v1/auth/csrf');
  const csrfCookie = csrfRes.cookies.gymmy_csrf ?? '';
  const loginRes = await agent
    .post('/api/v1/auth/login')
    .set('Cookie', `gymmy_csrf=${csrfCookie}`)
    .set('X-CSRF-Token', csrfCookie)
    .send({ email, password: DEFAULT_TEST_PASSWORD });
  expect(loginRes.status).toBe(200);
  const accessCookie = loginRes.cookies.gymmy_access ?? '';
  const refreshCookie = loginRes.cookies.gymmy_refresh ?? '';
  const updatedCsrf = loginRes.cookies.gymmy_csrf ?? csrfCookie;
  return {
    cookieHeader: `gymmy_access=${accessCookie}; gymmy_refresh=${refreshCookie}; gymmy_csrf=${updatedCsrf}`,
    csrfToken: updatedCsrf,
    userId: (loginRes.body as { data: { user: { id: string } } }).data.user.id,
  };
}

function authed(
  agent: RouteAgent,
  method: 'get' | 'post' | 'patch' | 'delete',
  url: string,
  s: MemberSession,
) {
  return agent[method](url).set('Cookie', s.cookieHeader).set('X-CSRF-Token', s.csrfToken);
}

function manualWorkoutBody(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Upper body strength',
    category: 'Strength',
    performedAt: new Date().toISOString(),
    durationMinutes: 45,
    perceivedEffort: 7,
    notes: 'Felt strong',
    exercises: [
      {
        name: 'Bench Press',
        sets: [
          { reps: 10, weightKg: 60 },
          { reps: 8, weightKg: 65 },
        ],
      },
    ],
    ...overrides,
  };
}

async function seedActiveEnrollment(userId: string, sessionKeys: string[] = []) {
  const program = await ProgramModel.create({
    slug: `prog-${new Types.ObjectId().toString()}`,
    title: 'Progressive Strength',
    summary: 'A structured strength programme for testing.',
    category: 'Strength',
    tags: ['strength'],
    level: 'Beginner',
    environment: 'Gym',
    durationWeeks: 4,
    sessionsPerWeek: 3,
    sessionLengthMinutes: 45,
    equipment: ['Barbell'],
    whoItIsFor: ['Testers'],
    highlights: ['Progressive overload'],
    weeklyStructure: [{ weekNumber: 1, theme: 'Base', summary: 'Foundation week' }],
    sessions: [
      {
        sessionKey: 'w1-d1',
        weekNumber: 1,
        orderInWeek: 1,
        title: 'Day 1',
        category: 'Strength',
        estimatedMinutes: 45,
        isFreePreview: true,
        exercises: [{ name: 'Squat', sets: '3', reps: '8', restSeconds: 90, coachingCue: 'Brace' }],
      },
    ],
    accessTier: 'free',
    status: 'published',
    sortOrder: 1,
    publishedAt: new Date('2026-12-01T00:00:00Z'),
  });

  const enrollment = await ProgramEnrollmentModel.create({
    userId: new Types.ObjectId(userId),
    programId: program._id,
    programSlugSnapshot: program.slug,
    programTitleSnapshot: program.title,
    programLevelSnapshot: program.level,
    programCategorySnapshot: program.category,
    programEnvironmentSnapshot: program.environment,
    accessTierSnapshot: program.accessTier,
    totalSessionsSnapshot: 12,
    status: 'active',
    completedSessionKeys: sessionKeys,
    completedCount: sessionKeys.length,
  });

  return { program, enrollment };
}

describe('Phase 5.5 — Workout Tracking & Member Progress Security', () => {
  let env: AppEnv;
  let agent: RouteAgent;

  beforeAll(async () => {
    const ctx = await setupTestDatabase();
    env = ctx.env;
  }, 120_000);

  afterAll(async () => {
    await teardownTestDatabase();
  });

  beforeEach(async () => {
    await resetTestDatabase();
    agent = createAgent({ env });
  });

  describe('Ownership and IDOR', () => {
    it('derives ownership from the session and ignores any client-supplied owner', async () => {
      await seedUser({ email: 'owner@gymmy.test', name: 'Owner', role: 'member' });
      const attackerId = new Types.ObjectId();
      const session = await loginMember(agent, 'owner@gymmy.test');

      const res = await authed(agent, 'post', '/api/v1/member/workouts', session).send({
        ...manualWorkoutBody(),
        userId: attackerId.toString(),
      });

      // `.strict()` rejects the smuggled field outright rather than ignoring it.
      expect(res.status).toBe(400);

      const clean = await authed(agent, 'post', '/api/v1/member/workouts', session).send(
        manualWorkoutBody(),
      );
      expect(clean.status).toBe(201);
      const stored = await WorkoutLogModel.findOne({}).lean();
      expect(stored?.userId.toString()).toBe(session.userId);
      expect(stored?.userId.toString()).not.toBe(attackerId.toString());
    });

    it('returns 404 rather than another member\u2019s workout for read, update and delete', async () => {
      await seedUser({ email: 'alice@gymmy.test', name: 'Alice', role: 'member' });
      await seedUser({ email: 'bob@gymmy.test', name: 'Bob', role: 'member' });
      const alice = await loginMember(agent, 'alice@gymmy.test');

      const created = await authed(agent, 'post', '/api/v1/member/workouts', alice).send(
        manualWorkoutBody({ title: 'ALICE_PRIVATE_WORKOUT' }),
      );
      expect(created.status).toBe(201);
      const workoutId = (created.body as { data: { workout: { id: string } } }).data.workout.id;

      const bob = await loginMember(agent, 'bob@gymmy.test');
      const read = await authed(agent, 'get', `/api/v1/member/workouts/${workoutId}`, bob);
      expect(read.status).toBe(404);
      expect(JSON.stringify(read.body)).not.toContain('ALICE_PRIVATE_WORKOUT');

      const patched = await authed(
        agent,
        'patch',
        `/api/v1/member/workouts/${workoutId}`,
        bob,
      ).send({ title: 'HIJACKED' });
      expect(patched.status).toBe(404);

      const removed = await authed(agent, 'delete', `/api/v1/member/workouts/${workoutId}`, bob);
      expect(removed.status).toBe(404);

      const untouched = await WorkoutLogModel.findById(workoutId).lean();
      expect(untouched?.title).toBe('ALICE_PRIVATE_WORKOUT');
    });

    it('scopes list results to the authenticated member only', async () => {
      await seedUser({ email: 'alice2@gymmy.test', name: 'Alice', role: 'member' });
      await seedUser({ email: 'bob2@gymmy.test', name: 'Bob', role: 'member' });
      const alice = await loginMember(agent, 'alice2@gymmy.test');
      await authed(agent, 'post', '/api/v1/member/workouts', alice).send(
        manualWorkoutBody({ title: 'ALICE_ONLY' }),
      );

      const bob = await loginMember(agent, 'bob2@gymmy.test');
      await authed(agent, 'post', '/api/v1/member/workouts', bob).send(
        manualWorkoutBody({ title: 'BOB_ONLY' }),
      );

      const res = await authed(agent, 'get', '/api/v1/member/workouts', bob);
      expect(res.status).toBe(200);
      const body = res.body as { data: { workouts: Array<{ title: string }> } };
      expect(body.data.workouts).toHaveLength(1);
      expect(body.data.workouts[0]?.title).toBe('BOB_ONLY');
    });
  });

  describe('Authentication and account state', () => {
    it('rejects unauthenticated access to every workout endpoint with 401', async () => {
      const endpoints: Array<['get' | 'post' | 'patch' | 'delete', string]> = [
        ['get', '/api/v1/member/workouts'],
        ['post', '/api/v1/member/workouts'],
        ['get', `/api/v1/member/workouts/${new Types.ObjectId().toString()}`],
        ['patch', `/api/v1/member/workouts/${new Types.ObjectId().toString()}`],
        ['delete', `/api/v1/member/workouts/${new Types.ObjectId().toString()}`],
        ['get', '/api/v1/member/progress'],
        ['post', '/api/v1/member/program-sessions'],
      ];
      for (const [method, url] of endpoints) {
        const res = await agent[method](url).send({});
        expect(res.status, `${method.toUpperCase()} ${url}`).toBe(401);
      }
    });

    it('denies admin and super_admin accounts the member workout surface', async () => {
      await seedUser({ email: 'admin@gymmy.test', name: 'Admin', role: 'admin' });
      const admin = await loginMember(agent, 'admin@gymmy.test');
      const res = await authed(agent, 'get', '/api/v1/member/workouts', admin);
      expect(res.status).toBe(403);
    });

    it('blocks a suspended account from reading or writing workouts', async () => {
      const user = await seedUser({ email: 'susp@gymmy.test', name: 'Susp', role: 'member' });
      const session = await loginMember(agent, 'susp@gymmy.test');
      await authed(agent, 'post', '/api/v1/member/workouts', session).send(manualWorkoutBody());

      user.accountStatus = 'suspended';
      await user.save();

      const read = await authed(agent, 'get', '/api/v1/member/workouts', session);
      expect([401, 403]).toContain(read.status);
      const write = await authed(agent, 'post', '/api/v1/member/workouts', session).send(
        manualWorkoutBody(),
      );
      expect([401, 403]).toContain(write.status);
    });

    it('allows an unverified restricted member to log personal workouts', async () => {
      await seedUser({
        email: 'unverified@gymmy.test',
        name: 'Unverified',
        role: 'member',
        emailVerified: false,
        accountStatus: 'pending_verification',
      });
      const session = await loginMember(agent, 'unverified@gymmy.test');
      const res = await authed(agent, 'post', '/api/v1/member/workouts', session).send(
        manualWorkoutBody(),
      );
      // Entitlement policy grants `canLogManualWorkouts` to restricted members.
      expect(res.status).toBe(201);
    });
  });

  describe('CSRF and input validation', () => {
    it('rejects a state-changing workout request without a CSRF token', async () => {
      await seedUser({ email: 'csrf@gymmy.test', name: 'Csrf', role: 'member' });
      const session = await loginMember(agent, 'csrf@gymmy.test');
      const res = await agent
        .post('/api/v1/member/workouts')
        .set('Cookie', session.cookieHeader)
        .send(manualWorkoutBody());
      expect(res.status).toBe(403);
    });

    it('rejects invalid payloads: bad category, future date, excessive sets, empty patch', async () => {
      await seedUser({ email: 'valid@gymmy.test', name: 'Valid', role: 'member' });
      const session = await loginMember(agent, 'valid@gymmy.test');

      const badCategory = await authed(agent, 'post', '/api/v1/member/workouts', session).send(
        manualWorkoutBody({ category: 'Telekinesis' }),
      );
      expect(badCategory.status).toBe(400);

      const future = await authed(agent, 'post', '/api/v1/member/workouts', session).send(
        manualWorkoutBody({
          performedAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        }),
      );
      expect(future.status).toBe(400);

      const tooManySets = await authed(agent, 'post', '/api/v1/member/workouts', session).send(
        manualWorkoutBody({
          exercises: [
            { name: 'Squat', sets: Array.from({ length: 31 }, () => ({ reps: 5, weightKg: 50 })) },
          ],
        }),
      );
      expect(tooManySets.status).toBe(400);

      const created = await authed(agent, 'post', '/api/v1/member/workouts', session).send(
        manualWorkoutBody(),
      );
      const id = (created.body as { data: { workout: { id: string } } }).data.workout.id;
      const emptyPatch = await authed(
        agent,
        'patch',
        `/api/v1/member/workouts/${id}`,
        session,
      ).send({});
      expect(emptyPatch.status).toBe(400);
    });

    it('rejects a malformed workout identifier without touching the database', async () => {
      await seedUser({ email: 'badid@gymmy.test', name: 'BadId', role: 'member' });
      const session = await loginMember(agent, 'badid@gymmy.test');
      const res = await authed(agent, 'get', '/api/v1/member/workouts/not-an-objectid', session);
      expect(res.status).toBe(400);
      expect((res.body as { error: { code: string } }).error.code).toBe('INVALID_WORKOUT_ID');
    });

    it('bounds pagination and rejects operator-smuggling query syntax', async () => {
      await seedUser({ email: 'page@gymmy.test', name: 'Page', role: 'member' });
      const session = await loginMember(agent, 'page@gymmy.test');

      const overLimit = await authed(agent, 'get', '/api/v1/member/workouts?limit=5000', session);
      expect(overLimit.status).toBe(400);

      const injected = await authed(
        agent,
        'get',
        '/api/v1/member/workouts?source[$ne]=manual',
        session,
      );
      expect(injected.status).toBe(400);
    });
  });

  describe('Manual vs programme progress separation', () => {
    it('never lets a manual entry claim programme progress', async () => {
      await seedUser({ email: 'sep@gymmy.test', name: 'Sep', role: 'member' });
      const session = await loginMember(agent, 'sep@gymmy.test');
      const { enrollment } = await seedActiveEnrollment(session.userId);

      const attempt = await authed(agent, 'post', '/api/v1/member/workouts', session).send(
        manualWorkoutBody({
          source: 'program_session',
          enrollmentId: enrollment._id.toString(),
          sessionKey: 'w1-d1',
        }),
      );
      expect(attempt.status).toBe(400);

      const created = await authed(agent, 'post', '/api/v1/member/workouts', session).send(
        manualWorkoutBody(),
      );
      expect(created.status).toBe(201);
      const workout = (created.body as { data: { workout: Record<string, unknown> } }).data.workout;
      expect(workout.source).toBe('manual');
      expect(workout.countsTowardProgramProgress).toBe(false);
      expect(workout.program).toBeNull();

      const unchanged = await ProgramEnrollmentModel.findById(enrollment._id).lean();
      expect(unchanged?.completedCount).toBe(0);
      expect(unchanged?.completedSessionKeys).toEqual([]);
    });

    it('reports manual and programme statistics under separate keys', async () => {
      await seedUser({ email: 'stats@gymmy.test', name: 'Stats', role: 'member' });
      const session = await loginMember(agent, 'stats@gymmy.test');
      const { enrollment } = await seedActiveEnrollment(session.userId);

      await authed(agent, 'post', '/api/v1/member/workouts', session).send(
        manualWorkoutBody({ durationMinutes: 40 }),
      );
      await authed(agent, 'post', '/api/v1/member/workouts', session).send(
        manualWorkoutBody({ durationMinutes: 60 }),
      );
      const completed = await authed(
        agent,
        'post',
        '/api/v1/member/program-sessions',
        session,
      ).send({ enrollmentId: enrollment._id.toString(), sessionKey: 'w1-d1', durationMinutes: 45 });
      expect(completed.status).toBe(201);

      const res = await authed(agent, 'get', '/api/v1/member/progress', session);
      expect(res.status).toBe(200);
      const data = (res.body as { data: Record<string, never> }).data as unknown as {
        manual: {
          totalWorkouts: number;
          totalDurationMinutes: number;
          averageDurationMinutes: number;
          totalVolumeKg: number;
        };
        programSessions: { totalCompleted: number; totalDurationMinutes: number };
        programCompletion: Array<{
          completedCount: number;
          totalSessions: number;
          completionPercent: number;
        }>;
      };

      expect(data.manual.totalWorkouts).toBe(2);
      expect(data.manual.totalDurationMinutes).toBe(100);
      expect(data.manual.averageDurationMinutes).toBe(50);
      // 10x60 + 8x65 = 1120 kg per workout, twice.
      expect(data.manual.totalVolumeKg).toBe(2240);

      expect(data.programSessions.totalCompleted).toBe(1);
      expect(data.programSessions.totalDurationMinutes).toBe(45);

      expect(data.programCompletion[0]?.completedCount).toBe(1);
      expect(data.programCompletion[0]?.totalSessions).toBe(12);
      expect(data.programCompletion[0]?.completionPercent).toBeCloseTo(8.3, 1);
    });

    it('refuses to edit or delete a programme session completion', async () => {
      await seedUser({ email: 'immutable@gymmy.test', name: 'Imm', role: 'member' });
      const session = await loginMember(agent, 'immutable@gymmy.test');
      const { enrollment } = await seedActiveEnrollment(session.userId);

      const completed = await authed(
        agent,
        'post',
        '/api/v1/member/program-sessions',
        session,
      ).send({ enrollmentId: enrollment._id.toString(), sessionKey: 'w1-d1' });
      expect(completed.status).toBe(201);
      const id = (completed.body as { data: { workout: { id: string } } }).data.workout.id;

      const patched = await authed(agent, 'patch', `/api/v1/member/workouts/${id}`, session).send({
        durationMinutes: 999,
      });
      expect(patched.status).toBe(409);
      expect((patched.body as { error: { code: string } }).error.code).toBe(
        'PROGRAM_SESSION_IMMUTABLE',
      );

      const removed = await authed(agent, 'delete', `/api/v1/member/workouts/${id}`, session);
      expect(removed.status).toBe(409);
      expect(await WorkoutLogModel.countDocuments({ source: 'program_session' })).toBe(1);
    });
  });

  describe('Programme session completion integrity', () => {
    it('rejects completing a session on another member\u2019s enrolment', async () => {
      await seedUser({ email: 'victim@gymmy.test', name: 'Victim', role: 'member' });
      await seedUser({ email: 'attacker@gymmy.test', name: 'Attacker', role: 'member' });
      const victim = await loginMember(agent, 'victim@gymmy.test');
      const { enrollment } = await seedActiveEnrollment(victim.userId);

      const attacker = await loginMember(agent, 'attacker@gymmy.test');
      const res = await authed(agent, 'post', '/api/v1/member/program-sessions', attacker).send({
        enrollmentId: enrollment._id.toString(),
        sessionKey: 'w1-d1',
      });
      expect(res.status).toBe(404);

      const unchanged = await ProgramEnrollmentModel.findById(enrollment._id).lean();
      expect(unchanged?.completedCount).toBe(0);
    });

    it('is idempotent: the same session cannot be completed twice', async () => {
      await seedUser({ email: 'dup@gymmy.test', name: 'Dup', role: 'member' });
      const session = await loginMember(agent, 'dup@gymmy.test');
      const { enrollment } = await seedActiveEnrollment(session.userId);

      const first = await authed(agent, 'post', '/api/v1/member/program-sessions', session).send({
        enrollmentId: enrollment._id.toString(),
        sessionKey: 'w1-d1',
      });
      expect(first.status).toBe(201);

      const second = await authed(agent, 'post', '/api/v1/member/program-sessions', session).send({
        enrollmentId: enrollment._id.toString(),
        sessionKey: 'w1-d1',
      });
      expect(second.status).toBe(409);
      expect((second.body as { error: { code: string } }).error.code).toBe(
        'SESSION_ALREADY_COMPLETED',
      );

      const after = await ProgramEnrollmentModel.findById(enrollment._id).lean();
      expect(after?.completedCount).toBe(1);
      expect(after?.completedSessionKeys).toEqual(['w1-d1']);
      expect(await WorkoutLogModel.countDocuments({ source: 'program_session' })).toBe(1);
    });

    it('counts a concurrent burst for one session key exactly once', async () => {
      await seedUser({ email: 'race@gymmy.test', name: 'Race', role: 'member' });
      const session = await loginMember(agent, 'race@gymmy.test');
      const { enrollment } = await seedActiveEnrollment(session.userId);

      const results = await Promise.allSettled(
        Array.from({ length: 8 }, () =>
          authed(agent, 'post', '/api/v1/member/program-sessions', session).send({
            enrollmentId: enrollment._id.toString(),
            sessionKey: 'w1-d1',
          }),
        ),
      );
      const created = results.filter(
        (r) => r.status === 'fulfilled' && r.value.status === 201,
      ).length;
      expect(created).toBe(1);

      const after = await ProgramEnrollmentModel.findById(enrollment._id).lean();
      expect(after?.completedCount).toBe(1);
      expect(await WorkoutLogModel.countDocuments({ source: 'program_session' })).toBe(1);
    });

    it('refuses completion against a non-active enrolment', async () => {
      await seedUser({ email: 'paused@gymmy.test', name: 'Paused', role: 'member' });
      const session = await loginMember(agent, 'paused@gymmy.test');
      const { enrollment } = await seedActiveEnrollment(session.userId);
      await ProgramEnrollmentModel.updateOne(
        { _id: enrollment._id },
        { $set: { status: 'paused' } },
      );

      const res = await authed(agent, 'post', '/api/v1/member/program-sessions', session).send({
        enrollmentId: enrollment._id.toString(),
        sessionKey: 'w1-d1',
      });
      expect(res.status).toBe(409);
      expect((res.body as { error: { code: string } }).error.code).toBe('ENROLLMENT_NOT_ACTIVE');
    });
  });

  describe('CRUD lifecycle and caching', () => {
    it('creates, reads, updates and deletes a manual workout with recomputed totals', async () => {
      await seedUser({ email: 'crud@gymmy.test', name: 'Crud', role: 'member' });
      const session = await loginMember(agent, 'crud@gymmy.test');

      const created = await authed(agent, 'post', '/api/v1/member/workouts', session).send(
        manualWorkoutBody(),
      );
      expect(created.status).toBe(201);
      const createdWorkout = (
        created.body as { data: { workout: Record<string, number | string> } }
      ).data.workout;
      expect(createdWorkout.totalSets).toBe(2);
      expect(createdWorkout.totalReps).toBe(18);
      expect(createdWorkout.totalVolumeKg).toBe(1120);
      const id = String(createdWorkout.id);

      const read = await authed(agent, 'get', `/api/v1/member/workouts/${id}`, session);
      expect(read.status).toBe(200);
      expect(read.headers['cache-control']).toBe('private, no-store');

      const patched = await authed(agent, 'patch', `/api/v1/member/workouts/${id}`, session).send({
        exercises: [{ name: 'Deadlift', sets: [{ reps: 5, weightKg: 100 }] }],
      });
      expect(patched.status).toBe(200);
      const patchedWorkout = (patched.body as { data: { workout: Record<string, number> } }).data
        .workout;
      expect(patchedWorkout.totalSets).toBe(1);
      expect(patchedWorkout.totalReps).toBe(5);
      expect(patchedWorkout.totalVolumeKg).toBe(500);

      const removed = await authed(agent, 'delete', `/api/v1/member/workouts/${id}`, session);
      expect(removed.status).toBe(200);
      expect(await WorkoutLogModel.countDocuments({})).toBe(0);
    });

    it('returns a weekly trend series with one point per requested week', async () => {
      await seedUser({ email: 'trend@gymmy.test', name: 'Trend', role: 'member' });
      const session = await loginMember(agent, 'trend@gymmy.test');
      await authed(agent, 'post', '/api/v1/member/workouts', session).send(manualWorkoutBody());

      const res = await authed(agent, 'get', '/api/v1/member/progress?weeks=6', session);
      expect(res.status).toBe(200);
      const data = (res.body as { data: Record<string, never> }).data as unknown as {
        windowWeeks: number;
        weeklyTrend: Array<{ weekStart: string; totalWorkouts: number }>;
        consistency: { currentStreakWeeks: number; weeklyGoalSessions: number };
      };
      expect(data.windowWeeks).toBe(6);
      expect(data.weeklyTrend).toHaveLength(6);
      // The newest bucket holds the workout just logged.
      expect(data.weeklyTrend[5]?.totalWorkouts).toBe(1);
      expect(data.consistency.currentStreakWeeks).toBe(1);
      expect(data.consistency.weeklyGoalSessions).toBe(3);
    });

    it('exposes the real workout summary on the member dashboard overview', async () => {
      await seedUser({ email: 'overview@gymmy.test', name: 'Overview', role: 'member' });
      const session = await loginMember(agent, 'overview@gymmy.test');
      await authed(agent, 'post', '/api/v1/member/workouts', session).send(
        manualWorkoutBody({ title: 'Dashboard Visible Workout' }),
      );

      const res = await authed(agent, 'get', '/api/v1/member/overview', session);
      expect(res.status).toBe(200);
      const summary = (
        res.body as {
          data: {
            workoutsSummary: {
              available: boolean;
              scheduledPhase: string | null;
              totalWorkouts: number;
              recentWorkouts: Array<{ title: string }>;
            };
          };
        }
      ).data.workoutsSummary;
      expect(summary.available).toBe(true);
      expect(summary.scheduledPhase).toBeNull();
      expect(summary.totalWorkouts).toBe(1);
      expect(summary.recentWorkouts[0]?.title).toBe('Dashboard Visible Workout');
    });
  });
});
