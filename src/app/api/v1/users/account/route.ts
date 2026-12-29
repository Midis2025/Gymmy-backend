import { createUnimplementedRouteHandlers } from '@/lib/api-handlers/stubs.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createUnimplementedRouteHandlers({
  groupName: 'Account deletion',
  scheduledStage: 'Phase 2',
  requireAuth: true,
});
export const GET = handlers.GET;
export const DELETE = handlers.DELETE;
export const OPTIONS = handlers.OPTIONS;
