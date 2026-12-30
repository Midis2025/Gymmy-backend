import type { NextResponse } from 'next/server';
import type { Logger } from 'pino';
import type { AppEnv } from '@/lib/config/env';
import { nextSuccess } from '@/lib/http/apiResponse';
import { createApiHandler, createOptionsHandler } from '@/lib/http/handler';
import { AppError } from '@/lib/utils/AppError';
import { parseSearchParamsStrict } from '@/lib/utils/query';
import {
  createAdminNoteSchema,
  listAdminMembersQuerySchema,
  changeMemberStatusSchema,
  listMemberSubResourceQuerySchema,
  listMemberWorkoutsQuerySchema,
  updateAdminMemberSchema,
  updateAdminNoteSchema,
} from '@/lib/validation/member-management.validation';
import { AuditLogService } from '@/services/audit-log.service';
import { EntitlementService, type MembershipStateProvider } from '@/services/entitlement.service';
import { MemberManagementService } from '@/services/member-management.service';
import { databaseMembershipProvider } from '@/services/membership.provider';
import {
  DatabaseVerificationIssuer,
  type VerificationIssuer,
} from '@/services/verification-oversight.service';
import type { AuthContext } from '@/types/api';

export interface MemberManagementHandlerOverrides {
  env?: AppEnv;
  logger?: Logger;
  membershipProvider?: MembershipStateProvider;
  /** Injected by tests so verification resending is exercised without a mailer. */
  verificationIssuer?: VerificationIssuer;
}

function getService(
  logger?: Logger,
  membershipProvider: MembershipStateProvider = databaseMembershipProvider,
  verificationIssuer?: VerificationIssuer,
): MemberManagementService {
  return new MemberManagementService(
    new AuditLogService(logger),
    new EntitlementService(membershipProvider),
    logger,
    verificationIssuer,
  );
}

/**
 * Member records are private, per-member data read by one administrator. A
 * shared cache must never be able to serve one Super Admin's view to anyone
 * else, so every response is explicitly uncacheable and varies by credential.
 */
function setPrivateNoStore(res: NextResponse): NextResponse {
  res.headers.set('Cache-Control', 'private, no-store');
  res.headers.set('Vary', 'Cookie, Authorization');
  return res;
}

function requireAuth(auth: AuthContext | null): AuthContext {
  if (!auth) {
    throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
  }
  return auth;
}

function requireParam(params: Record<string, string>, key: string, code: string): string {
  const raw = params[key];
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new AppError(400, code, `${key} is required.`);
  }
  return raw;
}

export function createMemberManagementHandlers(overrides: MemberManagementHandlerOverrides = {}) {
  const OPTIONS = createOptionsHandler(overrides.env);

  // `super_admin` only, enforced by the pipeline before the handler body runs
  // and again inside the service. Frontend navigation is never the control.
  const baseRead = {
    requireDb: true,
    requireAuth: true,
    allowedRoles: ['super_admin'] as const,
    envOverride: overrides.env,
    loggerOverride: overrides.logger,
  };

  const baseWrite = {
    ...baseRead,
    csrfMode: 'auto' as const,
    rateLimit: (env: AppEnv) => ({
      windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
      max: 60,
      keyPrefix: 'admin-member-write-ip',
    }),
  };

  const listMembers = createApiHandler(baseRead, async ({ req, requestId, logger, auth }) => {
    const actor = requireAuth(auth);
    const query = listAdminMembersQuerySchema.parse(
      parseSearchParamsStrict(req.nextUrl.searchParams),
    );
    const data = await getService(logger, overrides.membershipProvider).listMembers(actor, query);
    return setPrivateNoStore(nextSuccess(requestId, 200, data));
  });

  const getAnalyticsOverview = createApiHandler(baseRead, async ({ requestId, logger, auth }) => {
    const actor = requireAuth(auth);
    const analytics = await getService(logger, overrides.membershipProvider).getAnalyticsOverview(
      actor,
    );
    return setPrivateNoStore(nextSuccess(requestId, 200, { analytics }));
  });

  const getMember = createApiHandler(baseRead, async ({ requestId, logger, auth, params }) => {
    const actor = requireAuth(auth);
    const member = await getService(logger, overrides.membershipProvider).getMemberProfile(
      actor,
      requireParam(params, 'memberId', 'INVALID_MEMBER_ID'),
    );
    return setPrivateNoStore(nextSuccess(requestId, 200, { member }));
  });

  const updateMember = createApiHandler(
    baseWrite,
    async ({ requestId, logger, auth, body, meta, params }) => {
      const actor = requireAuth(auth);
      const input = updateAdminMemberSchema.parse(body);
      const data = await getService(logger, overrides.membershipProvider).updateMember(
        actor,
        requireParam(params, 'memberId', 'INVALID_MEMBER_ID'),
        input,
        meta,
      );
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  /** Shared shape for the paged per-member sub-resources. */
  function subResourceHandler<T>(
    run: (
      service: MemberManagementService,
      actor: AuthContext,
      memberId: string,
      query: ReturnType<typeof listMemberSubResourceQuerySchema.parse>,
    ) => Promise<T>,
  ) {
    return createApiHandler(baseRead, async ({ req, requestId, logger, auth, params }) => {
      const actor = requireAuth(auth);
      const query = listMemberSubResourceQuerySchema.parse(
        parseSearchParamsStrict(req.nextUrl.searchParams),
      );
      const data = await run(
        getService(logger, overrides.membershipProvider),
        actor,
        requireParam(params, 'memberId', 'INVALID_MEMBER_ID'),
        query,
      );
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    });
  }

  const listMemberEnrollments = subResourceHandler((s, a, id, q) =>
    s.listMemberEnrollments(a, id, q),
  );
  const listMemberSubscriptions = subResourceHandler((s, a, id, q) =>
    s.listMemberSubscriptions(a, id, q),
  );
  const listMemberPayments = subResourceHandler((s, a, id, q) => s.listMemberPayments(a, id, q));
  const listMemberActivity = subResourceHandler((s, a, id, q) => s.listMemberActivity(a, id, q));
  const listMemberAuditLogs = subResourceHandler((s, a, id, q) => s.listMemberAuditLogs(a, id, q));
  const listMemberNotes = subResourceHandler((s, a, id, q) => s.listNotes(a, id, q));

  const listMemberWorkouts = createApiHandler(
    baseRead,
    async ({ req, requestId, logger, auth, params }) => {
      const actor = requireAuth(auth);
      const query = listMemberWorkoutsQuerySchema.parse(
        parseSearchParamsStrict(req.nextUrl.searchParams),
      );
      const data = await getService(logger, overrides.membershipProvider).listMemberWorkouts(
        actor,
        requireParam(params, 'memberId', 'INVALID_MEMBER_ID'),
        query,
      );
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  const listMemberServices = createApiHandler(
    baseRead,
    async ({ requestId, logger, auth, params }) => {
      const actor = requireAuth(auth);
      const data = await getService(logger, overrides.membershipProvider).listMemberServices(
        actor,
        requireParam(params, 'memberId', 'INVALID_MEMBER_ID'),
      );
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  const createMemberNote = createApiHandler(
    baseWrite,
    async ({ requestId, logger, auth, body, meta, params }) => {
      const actor = requireAuth(auth);
      const input = createAdminNoteSchema.parse(body);
      const data = await getService(logger, overrides.membershipProvider).createNote(
        actor,
        requireParam(params, 'memberId', 'INVALID_MEMBER_ID'),
        input,
        meta,
      );
      return setPrivateNoStore(nextSuccess(requestId, 201, data));
    },
  );

  const updateMemberNote = createApiHandler(
    baseWrite,
    async ({ requestId, logger, auth, body, meta, params }) => {
      const actor = requireAuth(auth);
      const input = updateAdminNoteSchema.parse(body);
      const data = await getService(logger, overrides.membershipProvider).updateNote(
        actor,
        requireParam(params, 'memberId', 'INVALID_MEMBER_ID'),
        requireParam(params, 'noteId', 'INVALID_NOTE_ID'),
        input,
        meta,
      );
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  /**
   * Suspending or reactivating a member.
   *
   * A write, so it carries CSRF and the write rate limit. The destructive half
   * of the pair — suspension — also revokes sessions inside the service, which
   * is why the audit entry is written strictly rather than best-effort.
   */
  const changeMemberStatus = createApiHandler(
    baseWrite,
    async ({ requestId, logger, auth, body, meta, params }) => {
      const actor = requireAuth(auth);
      const input = changeMemberStatusSchema.parse(body);
      const data = await getService(logger, overrides.membershipProvider).changeMemberStatus(
        actor,
        requireParam(params, 'memberId', 'INVALID_MEMBER_ID'),
        input,
        meta,
      );
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  /**
   * Re-sending a member's verification email.
   *
   * Rate limited more tightly than the other writes: this one causes outbound
   * mail to a third party, so a mistake here is a mistake in someone else's
   * inbox.
   */
  const resendMemberVerification = createApiHandler(
    {
      ...baseWrite,
      rateLimit: (env: AppEnv) => ({
        windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
        max: 10,
        keyPrefix: 'admin-member-verify-resend-ip',
      }),
    },
    async ({ requestId, env, logger, auth, meta, params }) => {
      const actor = requireAuth(auth);
      const issuer = overrides.verificationIssuer ?? new DatabaseVerificationIssuer(env, logger);
      const data = await getService(
        logger,
        overrides.membershipProvider,
        issuer,
      ).resendMemberVerification(
        actor,
        requireParam(params, 'memberId', 'INVALID_MEMBER_ID'),
        meta,
      );
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  return {
    OPTIONS,
    listMembers,
    changeMemberStatus,
    resendMemberVerification,
    getAnalyticsOverview,
    getMember,
    updateMember,
    listMemberEnrollments,
    listMemberSubscriptions,
    listMemberPayments,
    listMemberWorkouts,
    listMemberServices,
    listMemberActivity,
    listMemberAuditLogs,
    listMemberNotes,
    createMemberNote,
    updateMemberNote,
  };
}
