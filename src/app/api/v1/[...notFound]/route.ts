import { createNotFoundRouteHandlers } from '@/lib/api-handlers/stubs.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createNotFoundRouteHandlers();
export const GET = handlers.GET;
export const POST = handlers.POST;
export const PUT = handlers.PUT;
export const PATCH = handlers.PATCH;
export const DELETE = handlers.DELETE;
export const OPTIONS = handlers.OPTIONS;
