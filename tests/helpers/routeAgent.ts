import type { Logger } from 'pino';
import { createAdminHandlers } from '@/lib/api-handlers/admin.handlers';
import { createAuthHandlers } from '@/lib/api-handlers/auth.handlers';
import { createHealthHandlers } from '@/lib/api-handlers/health.handlers';
import { createInvitationHandlers } from '@/lib/api-handlers/invitations.handlers';
import {
  createNotFoundRouteHandlers,
  createUnimplementedRouteHandlers,
} from '@/lib/api-handlers/stubs.handlers';
import { createUserHandlers } from '@/lib/api-handlers/users.handlers';
import type { AppEnv } from '@/lib/config/env';
import type { EmailVerificationHook } from '@/services/auth.service';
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
    const { env, logger, verificationHook, version } = overrides;

    const auth = createAuthHandlers({ env, logger, verificationHook });
    const admin = createAdminHandlers({ env, logger });
    const invitations = createInvitationHandlers({ env, logger });
    const users = createUserHandlers({ env, logger });
    const health = createHealthHandlers({ env, logger, version });
    this.notFound = createNotFoundRouteHandlers({ env, logger });

    const stub = (
      groupName: string,
      requireAuth?: boolean,
      roles?: readonly ('member' | 'admin' | 'super_admin')[],
    ) =>
      createUnimplementedRouteHandlers({
        groupName,
        scheduledStage: 'a later stage',
        requireAuth,
        allowedRoles: roles,
        env,
        logger,
      });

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

    // --- auth stubs -------------------------------------------------------
    for (const path of ['/api/v1/auth/sessions']) {
      const handlers = stub('Auth');
      this.add('GET', path, handlers.GET);
      this.add('POST', path, handlers.POST);
    }

    // --- users ------------------------------------------------------------
    this.add('GET', '/api/v1/users/profile', users.getProfile);
    this.add('PATCH', '/api/v1/users/profile', users.updateProfile);
    {
      const handlers = stub('Account', true);
      this.add('GET', '/api/v1/users/account', handlers.GET);
      this.add('DELETE', '/api/v1/users/account', handlers.DELETE);
    }

    // --- admin ------------------------------------------------------------
    this.add('GET', '/api/v1/admin/overview', admin.getOverview);
    this.add('GET', '/api/v1/admin/users', admin.listUsers);
    this.add('POST', '/api/v1/admin/users', admin.createUser);
    this.add('GET', '/api/v1/admin/users/:id', admin.getUserById);
    this.add('PATCH', '/api/v1/admin/users/:id', admin.updateUser);
    this.add('DELETE', '/api/v1/admin/users/:id', admin.deleteUser);
    this.add('PATCH', '/api/v1/admin/users/:id/status', admin.updateUserStatus);
    this.add('GET', '/api/v1/admin/audit-logs', admin.listAuditLogs);

    // --- invitations ------------------------------------------------------
    this.add('GET', '/api/v1/admin/invitations', invitations.listInvitations);
    this.add('POST', '/api/v1/admin/invitations', invitations.createInvitation);
    this.add('POST', '/api/v1/admin/invitations/accept', invitations.acceptInvitation);
    this.add('POST', '/api/v1/admin/invitations/:id/resend', invitations.resendInvitation);

    // --- admin stubs ------------------------------------------------------
    for (const name of [
      'nutrition',
      'payments',
      'pricing',
      'programs',
      'subscriptions',
      'trials',
    ]) {
      const handlers = stub('Admin', true, ['admin', 'super_admin']);
      this.add('GET', `/api/v1/admin/${name}`, handlers.GET);
      this.add('POST', `/api/v1/admin/${name}`, handlers.POST);
    }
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

    const query: Record<string, string> = {};
    parsed.searchParams.forEach((v, k) => {
      query[k] = v;
    });

    const res = await callRoute(handler, {
      method,
      path: pathname,
      query,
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
