import { createMemberHandlers } from '@/lib/api-handlers/member.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createMemberHandlers();
export const GET = handlers.listActivity;
export const OPTIONS = handlers.OPTIONS;
