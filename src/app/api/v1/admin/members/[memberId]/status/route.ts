import { createMemberManagementHandlers } from '@/lib/api-handlers/member-management.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createMemberManagementHandlers();
export const PATCH = handlers.changeMemberStatus;
export const OPTIONS = handlers.OPTIONS;
