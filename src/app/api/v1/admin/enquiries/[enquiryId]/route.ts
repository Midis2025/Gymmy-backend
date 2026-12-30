import { createEnquiryHandlers } from '@/lib/api-handlers/enquiry.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createEnquiryHandlers();
export const GET = handlers.getEnquiry;
export const PATCH = handlers.updateEnquiry;
export const OPTIONS = handlers.OPTIONS;
