import { createAdminHandlers } from '@/lib/api-handlers/admin.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createAdminHandlers();
export const GET = handlers.listUsers;
export const POST = handlers.createUser;
export const OPTIONS = handlers.OPTIONS;
