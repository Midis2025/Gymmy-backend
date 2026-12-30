import { createCmsHandlers } from '@/lib/api-handlers/cms.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createCmsHandlers();
export const GET = handlers.listNutritionGuides;
export const POST = handlers.createNutritionGuide;
export const OPTIONS = handlers.OPTIONS;
