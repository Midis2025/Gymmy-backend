import type { Logger } from 'pino';
import { createAdminHandlers } from '@/lib/api-handlers/admin.handlers';
import { createAuthHandlers } from '@/lib/api-handlers/auth.handlers';
import { createAnalyticsHandlers } from '@/lib/api-handlers/analytics.handlers';
import { createBillingAdminHandlers } from '@/lib/api-handlers/billing-admin.handlers';
import { createBillingHandlers } from '@/lib/api-handlers/billing.handlers';
import { createCmsHandlers } from '@/lib/api-handlers/cms.handlers';
import { createEnquiryHandlers } from '@/lib/api-handlers/enquiry.handlers';
import { createMemberManagementHandlers } from '@/lib/api-handlers/member-management.handlers';
import { createCatalogueHandlers } from '@/lib/api-handlers/catalogue.handlers';
import { createHealthHandlers } from '@/lib/api-handlers/health.handlers';
import { createInvitationHandlers } from '@/lib/api-handlers/invitations.handlers';
import { createMemberHandlers } from '@/lib/api-handlers/member.handlers';
import { createOperationsHandlers } from '@/lib/api-handlers/operations.handlers';
import { createNotFoundRouteHandlers } from '@/lib/api-handlers/stubs.handlers';
import { createTestDataHandlers } from '@/lib/api-handlers/test-data.handlers';
import { createUserHandlers } from '@/lib/api-handlers/users.handlers';
import { createWorkoutHandlers } from '@/lib/api-handlers/workout.handlers';
import type { AppEnv } from '@/lib/config/env';
import type { EmailVerificationHook } from '@/services/auth.service';
import type { MembershipStateProvider } from '@/services/entitlement.service';
import type { RefundProvider } from '@/services/refund.provider';
import type { EnquiryMailService } from '@/services/enquiry-mail.service';
import type { RenewalNotifier } from '@/services/jobs/renewal-reminder.job';
import type { VerificationIssuer } from '@/services/verification-oversight.service';
import { callRoute, type RouteHandler, type RouteResponse } from './routeClient';

/**
 * A minimal, supertest-shaped agent over the Next.js App Router handlers.
 *
 * Stage 6.2 removed Express, so there is no `app` object to hand to supertest.
 * This router reproduces the real `src/app/api/v1/**` tree — the same handler
 * factories the route files export — so migrated suites keep expressing
 * behaviour as HTTP requests while exercising the production pipeline.
 */
export interface AgentOverrides {
  env?: AppEnv;
  logger?: Logger;
  verificationHook?: EmailVerificationHook;
  membershipProvider?: MembershipStateProvider;
  refundProvider?: RefundProvider;
  verificationIssuer?: VerificationIssuer;
  mailService?: EnquiryMailService;
  renewalNotifier?: RenewalNotifier;
  version?: string;
}

interface RouteEntry {
  method: string;
  pattern: RegExp;
  paramNames: string[];
  handler: RouteHandler;
}

function toPattern(path: string): { pattern: RegExp; paramNames: string[] } {
  const paramNames: string[] = [];
  const source = path
    .split('/')
    .map((segment) => {
      if (segment.startsWith(':')) {
        paramNames.push(segment.slice(1));
        return '([^/]+)';
      }
      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return { pattern: new RegExp(`^${source}$`), paramNames };
}

export class RouteAgent {
  private readonly routes: RouteEntry[] = [];
  private readonly notFound: ReturnType<typeof createNotFoundRouteHandlers>;

  constructor(private readonly overrides: AgentOverrides = {}) {
    const {
      env,
      logger,
      verificationHook,
      membershipProvider,
      refundProvider,
      verificationIssuer,
      mailService,
      renewalNotifier,
      version,
    } = overrides;

    const auth = createAuthHandlers({ env, logger, verificationHook });
    const admin = createAdminHandlers({ env, logger });
    const catalogue = createCatalogueHandlers({ env, logger, membershipProvider });
    const member = createMemberHandlers({ env, logger, membershipProvider });
    const invitations = createInvitationHandlers({ env, logger });
    const users = createUserHandlers({ env, logger });
    const workouts = createWorkoutHandlers({ env, logger, membershipProvider });
    const billing = createBillingHandlers({ env, logger, membershipProvider });
    const memberAdmin = createMemberManagementHandlers({
      env,
      logger,
      membershipProvider,
      verificationIssuer,
    });
    const billingAdmin = createBillingAdminHandlers({ env, logger, refundProvider });
    const analytics = createAnalyticsHandlers({ env, logger });
    const testData = createTestDataHandlers({ env, logger });
    const operations = createOperationsHandlers({
      env,
      logger,
      renewalNotifier,
      mailService,
    });
    const cms = createCmsHandlers({ env, logger });
    const enquiries = createEnquiryHandlers({ env, logger, mailService });
    const health = createHealthHandlers({ env, logger, version });
    this.notFound = createNotFoundRouteHandlers({ env, logger });

    // --- health -----------------------------------------------------------
    this.add('GET', '/api/v1/health', health.GET);

    // --- auth -------------------------------------------------------------
    this.add('GET', '/api/v1/auth/csrf', auth.getCsrf);
    this.add('GET', '/api/v1/auth/setup-status', auth.getSetupStatus);
    this.add('POST', '/api/v1/auth/initial-setup', auth.initialSetup);
    this.add('POST', '/api/v1/auth/register', auth.register);
    this.add('POST', '/api/v1/auth/verify-email', auth.verifyEmail);
    this.add('POST', '/api/v1/auth/resend-verification', auth.resendVerification);
    this.add('POST', '/api/v1/auth/forgot-password', auth.forgotPassword);
    this.add('POST', '/api/v1/auth/reset-password', auth.resetPassword);
    this.add('POST', '/api/v1/auth/login', auth.login);
    this.add('POST', '/api/v1/auth/refresh', auth.refresh);
    this.add('POST', '/api/v1/auth/logout', auth.logout);
    this.add('POST', '/api/v1/auth/logout-all', auth.logoutAll);
    this.add('POST', '/api/v1/auth/change-password', auth.changePassword);
    this.add('GET', '/api/v1/auth/me', auth.me);

    // --- auth sessions ----------------------------------------------------
    this.add('GET', '/api/v1/auth/sessions', auth.listSessions);
    this.add('DELETE', '/api/v1/auth/sessions/:sessionId', auth.revokeSession);

    // --- users ------------------------------------------------------------
    this.add('GET', '/api/v1/users/profile', users.getProfile);
    this.add('PATCH', '/api/v1/users/profile', users.updateProfile);
    this.add('POST', '/api/v1/users/email-change', users.requestEmailChange);
    this.add('POST', '/api/v1/users/email-change/verify', users.verifyEmailChange);
    this.add('DELETE', '/api/v1/users/account', users.deleteAccount);

    // --- public catalogue -------------------------------------------------
    this.add('GET', '/api/v1/programs', catalogue.listPrograms);
    this.add('GET', '/api/v1/programs/:slug', catalogue.getProgramBySlug);
    this.add('GET', '/api/v1/nutrition', catalogue.listNutrition);
    this.add('GET', '/api/v1/nutrition/:slug', catalogue.getNutritionBySlug);

    // --- member dashboard & enrolments ------------------------------------
    this.add('GET', '/api/v1/member/overview', member.getOverview);
    this.add('GET', '/api/v1/member/activity', member.listActivity);
    this.add('GET', '/api/v1/member/enrollments', member.listEnrollments);
    this.add('POST', '/api/v1/member/enrollments', member.createEnrollment);
    this.add('GET', '/api/v1/member/enrollments/:enrollmentId', member.getEnrollmentById);
    this.add('PATCH', '/api/v1/member/enrollments/:enrollmentId', member.updateEnrollment);
    this.add('GET', '/api/v1/member/nutrition', member.listNutrition);
    this.add('GET', '/api/v1/member/nutrition/:slug', member.getNutritionBySlug);

    // --- member workouts & progress (Phase 5.5) ---------------------------
    this.add('GET', '/api/v1/member/workouts', workouts.listWorkouts);
    this.add('POST', '/api/v1/member/workouts', workouts.createWorkout);
    this.add('GET', '/api/v1/member/workouts/:workoutId', workouts.getWorkoutById);
    this.add('PATCH', '/api/v1/member/workouts/:workoutId', workouts.updateWorkout);
    this.add('DELETE', '/api/v1/member/workouts/:workoutId', workouts.deleteWorkout);
    this.add('POST', '/api/v1/member/program-sessions', workouts.completeProgramSession);
    this.add('GET', '/api/v1/member/progress', workouts.getProgress);

    // --- membership, trials & payments (Phase 5.6) ------------------------
    this.add('GET', '/api/v1/membership/plans', billing.listPlans);
    this.add('GET', '/api/v1/member/membership', billing.getMembership);
    this.add('POST', '/api/v1/member/membership/trial', billing.startTrial);
    this.add('POST', '/api/v1/member/membership/checkout', billing.createCheckout);
    this.add('POST', '/api/v1/member/membership/verify', billing.verifyCheckout);
    this.add('POST', '/api/v1/member/membership/cancel', billing.cancelSubscription);
    this.add('GET', '/api/v1/member/payments', billing.listPayments);
    this.add('GET', '/api/v1/member/subscriptions', billing.listSubscriptions);
    this.add('POST', '/api/v1/webhooks/razorpay', billing.razorpayWebhook);

    // --- admin ------------------------------------------------------------
    this.add('GET', '/api/v1/admin/overview', admin.getOverview);
    this.add('GET', '/api/v1/admin/users', admin.listUsers);
    this.add('POST', '/api/v1/admin/users', admin.createUser);
    this.add('GET', '/api/v1/admin/users/:id', admin.getUserById);
    this.add('PATCH', '/api/v1/admin/users/:id', admin.updateUser);
    this.add('DELETE', '/api/v1/admin/users/:id', admin.deleteUser);
    this.add('PATCH', '/api/v1/admin/users/:id/status', admin.updateUserStatus);
    this.add('GET', '/api/v1/admin/audit-logs', admin.listAuditLogs);

    // --- super admin member management (Phase 5.7) ------------------------
    this.add('GET', '/api/v1/admin/members', memberAdmin.listMembers);
    this.add('GET', '/api/v1/admin/members/analytics/overview', memberAdmin.getAnalyticsOverview);
    this.add('GET', '/api/v1/admin/members/:memberId', memberAdmin.getMember);
    this.add('PATCH', '/api/v1/admin/members/:memberId', memberAdmin.updateMember);
    this.add('PATCH', '/api/v1/admin/members/:memberId/status', memberAdmin.changeMemberStatus);
    this.add(
      'POST',
      '/api/v1/admin/members/:memberId/resend-verification',
      memberAdmin.resendMemberVerification,
    );
    this.add(
      'GET',
      '/api/v1/admin/members/:memberId/enrollments',
      memberAdmin.listMemberEnrollments,
    );
    this.add(
      'GET',
      '/api/v1/admin/members/:memberId/subscriptions',
      memberAdmin.listMemberSubscriptions,
    );
    this.add('GET', '/api/v1/admin/members/:memberId/payments', memberAdmin.listMemberPayments);
    this.add('GET', '/api/v1/admin/members/:memberId/workouts', memberAdmin.listMemberWorkouts);
    this.add('GET', '/api/v1/admin/members/:memberId/services', memberAdmin.listMemberServices);
    this.add('GET', '/api/v1/admin/members/:memberId/activity', memberAdmin.listMemberActivity);
    this.add('GET', '/api/v1/admin/members/:memberId/audit-logs', memberAdmin.listMemberAuditLogs);
    this.add('GET', '/api/v1/admin/members/:memberId/notes', memberAdmin.listMemberNotes);
    this.add('POST', '/api/v1/admin/members/:memberId/notes', memberAdmin.createMemberNote);
    this.add(
      'PATCH',
      '/api/v1/admin/members/:memberId/notes/:noteId',
      memberAdmin.updateMemberNote,
    );

    // --- admin CMS (Phase 5.7) -------------------------------------------
    this.add('GET', '/api/v1/admin/programs', cms.listPrograms);
    this.add('POST', '/api/v1/admin/programs', cms.createProgram);
    this.add('GET', '/api/v1/admin/programs/:programId', cms.getProgram);
    this.add('PATCH', '/api/v1/admin/programs/:programId', cms.updateProgram);
    this.add('PATCH', '/api/v1/admin/programs/:programId/status', cms.changeProgramStatus);
    this.add('GET', '/api/v1/admin/nutrition', cms.listNutritionGuides);
    this.add('POST', '/api/v1/admin/nutrition', cms.createNutritionGuide);
    this.add('GET', '/api/v1/admin/nutrition/:guideId', cms.getNutritionGuide);
    this.add('PATCH', '/api/v1/admin/nutrition/:guideId', cms.updateNutritionGuide);
    this.add('PATCH', '/api/v1/admin/nutrition/:guideId/status', cms.changeNutritionGuideStatus);

    // --- contact & enquiries (Phase 5.8) ----------------------------------
    this.add('POST', '/api/v1/contact', enquiries.submitEnquiry);
    this.add('GET', '/api/v1/admin/enquiries', enquiries.listEnquiries);
    this.add('GET', '/api/v1/admin/enquiries/analytics', enquiries.getEnquiryAnalytics);
    this.add('GET', '/api/v1/admin/enquiries/:enquiryId', enquiries.getEnquiry);
    this.add('PATCH', '/api/v1/admin/enquiries/:enquiryId', enquiries.updateEnquiry);
    this.add('POST', '/api/v1/admin/enquiries/:enquiryId/notes', enquiries.addEnquiryNote);

    // --- invitations ------------------------------------------------------
    this.add('GET', '/api/v1/admin/invitations', invitations.listInvitations);
    this.add('POST', '/api/v1/admin/invitations', invitations.createInvitation);
    this.add('POST', '/api/v1/admin/invitations/accept', invitations.acceptInvitation);
    this.add('POST', '/api/v1/admin/invitations/:id/resend', invitations.resendInvitation);

    // --- billing administration (Phase 6.1) --------------------------------
    this.add('GET', '/api/v1/admin/pricing', billingAdmin.listPlans);
    this.add('POST', '/api/v1/admin/pricing', billingAdmin.createPlan);
    this.add('GET', '/api/v1/admin/pricing/:planId', billingAdmin.getPlan);
    this.add('PATCH', '/api/v1/admin/pricing/:planId', billingAdmin.updatePlan);
    this.add('PATCH', '/api/v1/admin/pricing/:planId/status', billingAdmin.changePlanStatus);
    this.add('GET', '/api/v1/admin/subscriptions', billingAdmin.listSubscriptions);
    this.add('GET', '/api/v1/admin/subscriptions/:subscriptionId', billingAdmin.getSubscription);
    this.add('GET', '/api/v1/admin/payments', billingAdmin.listPayments);
    this.add('GET', '/api/v1/admin/payments/:paymentId', billingAdmin.getPayment);
    this.add('GET', '/api/v1/admin/refunds', billingAdmin.listRefunds);
    this.add('POST', '/api/v1/admin/refunds', billingAdmin.createRefund);
    this.add('PATCH', '/api/v1/admin/refunds/:refundId', billingAdmin.updateRefund);
    this.add('GET', '/api/v1/admin/trials', billingAdmin.listTrials);
    this.add('GET', '/api/v1/admin/billing/analytics', billingAdmin.getAnalytics);

    // Phase 6.4 — platform analytics and secure CSV exports.
    this.add('GET', '/api/v1/admin/analytics', analytics.getAnalytics);
    this.add('GET', '/api/v1/admin/exports/:kind', analytics.exportCsv);

    // Phase 6.5 — operational diagnostics and background jobs.
    this.add('GET', '/api/v1/admin/operations', operations.getOperations);
    this.add('GET', '/api/v1/admin/jobs', operations.listJobs);
    this.add('POST', '/api/v1/admin/jobs/:jobName', operations.runJob);

    // Phase 6 — synthetic test-data management.
    this.add('GET', '/api/v1/admin/test-data', testData.getSummary);
    this.add('GET', '/api/v1/admin/test-data/users', testData.listTestUsers);
    this.add('POST', '/api/v1/admin/test-data/preview', testData.previewDeletion);
    this.add('POST', '/api/v1/admin/test-data/delete', testData.deleteTestUsers);
  }

  private add(method: string, path: string, handler: RouteHandler): void {
    const { pattern, paramNames } = toPattern(path);
    this.routes.push({ method, pattern, paramNames, handler });
  }

  get env(): AppEnv | undefined {
    return this.overrides.env;
  }

  request(method: string, url: string): RequestBuilder {
    return new RequestBuilder(this, method, url);
  }

  get = (url: string) => this.request('GET', url);
  post = (url: string) => this.request('POST', url);
  patch = (url: string) => this.request('PATCH', url);
  put = (url: string) => this.request('PUT', url);
  delete = (url: string) => this.request('DELETE', url);

  async dispatch(
    method: string,
    url: string,
    init: {
      headers: Record<string, string>;
      body?: unknown;
      rawBody?: string;
      hasBody: boolean;
    },
  ): Promise<AgentResponse> {
    const parsed = new URL(url.startsWith('http') ? url : `http://localhost:3000${url}`);
    const pathname = parsed.pathname;

    const match = this.routes.find(
      (r) => r.method === method.toUpperCase() && r.pattern.test(pathname),
    );

    let handler: RouteHandler;
    let params: Record<string, string> = {};

    if (match) {
      handler = match.handler;
      const groups = match.pattern.exec(pathname)?.slice(1) ?? [];
      match.paramNames.forEach((name, i) => {
        const value = groups[i];
        if (value !== undefined) params[name] = decodeURIComponent(value);
      });
    } else {
      // Mirrors the real catch-all at src/app/api/v1/[...notFound]/route.ts
      const fallback = this.notFound as unknown as Record<string, RouteHandler>;
      handler = fallback[method.toUpperCase()] ?? this.notFound.GET;
      params = {};
    }

    const res = await callRoute(handler, {
      method,
      path: `${pathname}${parsed.search}`,
      headers: init.headers,
      params,
      ...(init.rawBody !== undefined
        ? { rawBody: init.rawBody }
        : init.hasBody
          ? { body: init.body }
          : {}),
    });

    return toAgentResponse(res);
  }
}

/** Supertest-shaped response: `status`, `body`, and lowercase `headers`. */
export interface AgentResponse {
  status: number;
  body: Record<string, unknown>;
  text: string;
  headers: Record<string, string | string[] | undefined>;
  cookies: Record<string, string>;
  rawSetCookie: string[];
}

function toAgentResponse(res: RouteResponse): AgentResponse {
  const headers: Record<string, string | string[] | undefined> = {};
  res.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  if (res.rawSetCookie.length > 0) {
    headers['set-cookie'] = res.rawSetCookie;
  }
  return {
    status: res.status,
    body: (res.body ?? {}) as Record<string, unknown>,
    text: res.text,
    headers,
    cookies: res.cookies,
    rawSetCookie: res.rawSetCookie,
  };
}

class RequestBuilder implements PromiseLike<AgentResponse> {
  private readonly headers: Record<string, string> = {};
  private body: unknown = undefined;
  private rawBody: string | undefined = undefined;
  private hasBody = false;

  constructor(
    private readonly agent: RouteAgent,
    private readonly method: string,
    private readonly url: string,
  ) {}

  set(name: string, value: string): this {
    this.headers[name.toLowerCase()] = value;
    return this;
  }

  send(payload?: unknown): this {
    if (typeof payload === 'string') {
      this.rawBody = payload;
      if (!this.headers['content-type']) {
        this.headers['content-type'] = 'application/json';
      }
    } else {
      this.body = payload ?? {};
    }
    this.hasBody = true;
    return this;
  }

  private exec(): Promise<AgentResponse> {
    return this.agent.dispatch(this.method, this.url, {
      headers: this.headers,
      body: this.body,
      rawBody: this.rawBody,
      hasBody: this.hasBody,
    });
  }

  then<TResult1 = AgentResponse, TResult2 = never>(
    onfulfilled?: ((value: AgentResponse) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return this.exec().then(onfulfilled, onrejected);
  }
}

export function createAgent(overrides: AgentOverrides = {}): RouteAgent {
  return new RouteAgent(overrides);
}
