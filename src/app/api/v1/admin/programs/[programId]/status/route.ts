import { createCmsHandlers } from '@/lib/api-handlers/cms.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createCmsHandlers();
export const PATCH = handlers.changeProgramStatus;
export const OPTIONS = handlers.OPTIONS;
