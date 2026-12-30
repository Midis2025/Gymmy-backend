import { createOperationsHandlers } from '@/lib/api-handlers/operations.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createOperationsHandlers();
export const GET = handlers.getOperations;
export const OPTIONS = handlers.OPTIONS;
