import { createInvitationHandlers } from '@/lib/api-handlers/invitations.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createInvitationHandlers();
export const POST = handlers.acceptInvitation;
export const OPTIONS = handlers.OPTIONS;
