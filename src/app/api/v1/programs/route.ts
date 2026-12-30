import { createCatalogueHandlers } from '@/lib/api-handlers/catalogue.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createCatalogueHandlers();
export const GET = handlers.listPrograms;
export const OPTIONS = handlers.OPTIONS;
