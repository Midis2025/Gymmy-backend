import { createTestDataHandlers } from '@/lib/api-handlers/test-data.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createTestDataHandlers();
export const POST = handlers.previewDeletion;
export const OPTIONS = handlers.OPTIONS;
