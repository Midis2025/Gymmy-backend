import { createAnalyticsHandlers } from '@/lib/api-handlers/analytics.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createAnalyticsHandlers();
export const GET = handlers.getAnalytics;
export const OPTIONS = handlers.OPTIONS;
