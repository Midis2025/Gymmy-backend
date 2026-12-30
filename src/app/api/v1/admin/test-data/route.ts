import { createTestDataHandlers } from '@/lib/api-handlers/test-data.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createTestDataHandlers();
export const GET = handlers.getSummary;
export const OPTIONS = handlers.OPTIONS;
