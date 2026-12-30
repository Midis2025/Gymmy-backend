import { createTestDataHandlers } from '@/lib/api-handlers/test-data.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// POST rather than DELETE: the request carries a selection and a confirmation
// phrase in its body, and a DELETE body is not reliably forwarded by every
// proxy and client in between.
const handlers = createTestDataHandlers();
export const POST = handlers.deleteTestUsers;
export const OPTIONS = handlers.OPTIONS;
