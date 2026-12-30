import { createBillingHandlers } from '@/lib/api-handlers/billing.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createBillingHandlers();
export const GET = handlers.getMembership;
export const OPTIONS = handlers.OPTIONS;
