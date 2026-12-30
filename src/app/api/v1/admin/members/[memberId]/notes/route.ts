import { createMemberManagementHandlers } from '@/lib/api-handlers/member-management.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createMemberManagementHandlers();
export const GET = handlers.listMemberNotes;
export const POST = handlers.createMemberNote;
export const OPTIONS = handlers.OPTIONS;
