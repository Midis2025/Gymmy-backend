import { createEnquiryHandlers } from '@/lib/api-handlers/enquiry.handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createEnquiryHandlers();
export const POST = handlers.addEnquiryNote;
export const OPTIONS = handlers.OPTIONS;
