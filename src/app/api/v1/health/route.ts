import { createHealthHandlers } from '@/lib/api-handlers/health.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createHealthHandlers();
export const GET = handlers.GET;
export const OPTIONS = handlers.OPTIONS;
