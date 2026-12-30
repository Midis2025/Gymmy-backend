import { createWorkoutHandlers } from '@/lib/api-handlers/workout.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createWorkoutHandlers();
export const POST = handlers.completeProgramSession;
export const OPTIONS = handlers.OPTIONS;
