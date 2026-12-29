import { createUserHandlers } from '@/lib/api-handlers/users.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createUserHandlers();
export const GET = handlers.getProfile;
export const PATCH = handlers.updateProfile;
export const OPTIONS = handlers.OPTIONS;
