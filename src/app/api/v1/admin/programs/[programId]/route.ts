import { createCmsHandlers } from '@/lib/api-handlers/cms.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createCmsHandlers();
export const GET = handlers.getProgram;
export const PATCH = handlers.updateProgram;
export const OPTIONS = handlers.OPTIONS;
