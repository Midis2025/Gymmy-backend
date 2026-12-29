import { createInvitationHandlers } from '@/lib/api-handlers/invitations.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createInvitationHandlers();
export const GET = handlers.listInvitations;
export const POST = handlers.createInvitation;
export const OPTIONS = handlers.OPTIONS;
