import { createBillingHandlers } from '@/lib/api-handlers/billing.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createBillingHandlers();
export const POST = handlers.cancelSubscription;
export const OPTIONS = handlers.OPTIONS;
