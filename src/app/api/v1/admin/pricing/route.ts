import { createBillingAdminHandlers } from '@/lib/api-handlers/billing-admin.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createBillingAdminHandlers();
export const GET = handlers.listPlans;
export const POST = handlers.createPlan;
export const OPTIONS = handlers.OPTIONS;
