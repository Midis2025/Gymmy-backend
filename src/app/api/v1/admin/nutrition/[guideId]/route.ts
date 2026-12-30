import { createCmsHandlers } from '@/lib/api-handlers/cms.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createCmsHandlers();
export const GET = handlers.getNutritionGuide;
export const PATCH = handlers.updateNutritionGuide;
export const OPTIONS = handlers.OPTIONS;
