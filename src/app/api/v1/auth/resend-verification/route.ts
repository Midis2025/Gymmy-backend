import { createAuthHandlers } from '@/lib/api-handlers/auth.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createAuthHandlers();
export const POST = handlers.resendVerification;
export const OPTIONS = handlers.OPTIONS;
