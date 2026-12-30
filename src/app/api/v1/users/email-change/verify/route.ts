import { createUserHandlers } from '@/lib/api-handlers/users.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createUserHandlers();
export const POST = handlers.verifyEmailChange;
export const OPTIONS = handlers.OPTIONS;
