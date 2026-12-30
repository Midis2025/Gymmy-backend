import { createBillingAdminHandlers } from '@/lib/api-handlers/billing-admin.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createBillingAdminHandlers();
export const PATCH = handlers.updateRefund;
export const OPTIONS = handlers.OPTIONS;
