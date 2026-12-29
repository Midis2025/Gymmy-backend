import { createUnimplementedRouteHandlers } from '@/lib/api-handlers/stubs.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createUnimplementedRouteHandlers({
  groupName: 'Admin business domain management',
  scheduledStage: 'Phase 2',
  requireAuth: true,
  allowedRoles: ['admin', 'super_admin'],
});
export const GET = handlers.GET;
export const POST = handlers.POST;
export const OPTIONS = handlers.OPTIONS;
