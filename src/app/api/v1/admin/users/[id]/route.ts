import { createAdminHandlers } from '@/lib/api-handlers/admin.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createAdminHandlers();
export const GET = handlers.getUserById;
export const PATCH = handlers.updateUser;
export const DELETE = handlers.deleteUser;
export const OPTIONS = handlers.OPTIONS;
