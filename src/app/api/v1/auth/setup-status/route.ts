import { createAuthHandlers } from '@/lib/api-handlers/auth.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createAuthHandlers();
export const GET = handlers.getSetupStatus;
export const OPTIONS = handlers.OPTIONS;
