import { createUnimplementedRouteHandlers } from '@/lib/api-handlers/stubs.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createUnimplementedRouteHandlers({
  groupName: 'Account recovery and session management',
  scheduledStage: 'Stage 4.2',
});
export const GET = handlers.GET;
export const POST = handlers.POST;
export const OPTIONS = handlers.OPTIONS;
