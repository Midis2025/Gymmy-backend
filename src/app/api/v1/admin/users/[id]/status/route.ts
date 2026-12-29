import { createAdminHandlers } from '@/lib/api-handlers/admin.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createAdminHandlers();
export const PATCH = handlers.updateUserStatus;
export const OPTIONS = handlers.OPTIONS;
