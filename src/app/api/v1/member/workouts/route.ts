import { createWorkoutHandlers } from '@/lib/api-handlers/workout.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createWorkoutHandlers();
export const GET = handlers.listWorkouts;
export const POST = handlers.createWorkout;
export const OPTIONS = handlers.OPTIONS;
