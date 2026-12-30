import { createWorkoutHandlers } from '@/lib/api-handlers/workout.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createWorkoutHandlers();
export const GET = handlers.getProgress;
export const OPTIONS = handlers.OPTIONS;
