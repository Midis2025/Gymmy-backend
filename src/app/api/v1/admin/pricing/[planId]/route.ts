import { createBillingAdminHandlers } from '@/lib/api-handlers/billing-admin.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createBillingAdminHandlers();
export const GET = handlers.getPlan;
export const PATCH = handlers.updatePlan;
export const OPTIONS = handlers.OPTIONS;
