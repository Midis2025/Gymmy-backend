import type { Types } from 'mongoose';
import { EnquiryModel } from '@/models/enquiry.model';
import { UserModel } from '@/models/user.model';
import type { EnquiryMailService } from '@/services/enquiry-mail.service';
import { EMPTY_OUTCOME, type JobContext, type JobOutcome } from './types';

/** How many staff mailboxes one reminder may fan out to. */
const MAX_REMINDER_RECIPIENTS = 5;

interface DueEnquiry {
  _id: Types.ObjectId;
  type: string;
  subject: string;
  followUpAt: Date;
  assignedToUserId: Types.ObjectId | null;
}

/**
 * Sends the reminder for every follow-up that has come due.
 *
 * The query reads exactly the rows the `pending_followup_reminders` index
 * covers: a scheduled follow-up whose time has passed and for which no reminder
 * has gone out. `followUpRemindedAt` is stamped only after the mail service has
 * accepted or deliberately suppressed the message, and the stamp is claimed
 * conditionally, so two overlapping runs produce one reminder.
 *
 * A reminder that fails outright leaves the stamp null. That is the safe
 * direction: the next run tries again, rather than the follow-up being silently
 * forgotten because a provider was down for a minute.
 */
export async function runEnquiryFollowup(
  ctx: JobContext,
  mail: EnquiryMailService,
): Promise<JobOutcome> {
  const notes: string[] = [];
  let changed = 0;
  let skipped = 0;

  const due = await EnquiryModel.find({
    followUpAt: { $lte: ctx.now, $type: 'date' },
    followUpRemindedAt: null,
    status: { $nin: ['resolved', 'closed', 'spam'] },
  })
    .select({ _id: 1, type: 1, subject: 1, followUpAt: 1, assignedToUserId: 1 })
    .sort({ followUpAt: 1 })
    .limit(ctx.batchLimit)
    .lean<DueEnquiry[]>();

  if (due.length === 0) return { ...EMPTY_OUTCOME, notes };

  // Recipients are resolved once for the whole run, not once per enquiry.
  const assignedIds = due
    .map((e) => e.assignedToUserId)
    .filter((id): id is Types.ObjectId => id !== null);

  const [assignees, fallbackStaff] = await Promise.all([
    assignedIds.length > 0
      ? UserModel.find({ _id: { $in: assignedIds }, accountStatus: 'active' })
          .select({ name: 1, email: 1 })
          .lean<{ _id: Types.ObjectId; name: string; email: string }[]>()
      : Promise.resolve([]),
    UserModel.find({ role: { $in: ['super_admin', 'admin'] }, accountStatus: 'active' })
      .select({ name: 1, email: 1 })
      .sort({ role: 1 })
      .limit(MAX_REMINDER_RECIPIENTS)
      .lean<{ _id: Types.ObjectId; name: string; email: string }[]>(),
  ]);

  const assigneeIndex = new Map(assignees.map((u) => [u._id.toString(), u]));

  for (const enquiry of due) {
    const assignee = enquiry.assignedToUserId
      ? assigneeIndex.get(enquiry.assignedToUserId.toString())
      : undefined;
    // An unassigned follow-up still has to reach somebody: the whole point of
    // the reminder is that nobody has picked it up.
    const recipients = assignee ? [assignee] : fallbackStaff;

    if (recipients.length === 0) {
      skipped += 1;
      if (!notes.includes('NO_STAFF_RECIPIENT')) notes.push('NO_STAFF_RECIPIENT');
      continue;
    }

    let anyHandled = false;
    for (const recipient of recipients) {
      try {
        const outcome = await mail.sendFollowUpReminder(
          {
            enquiryId: enquiry._id,
            reference: enquiry._id.toString().slice(-8).toUpperCase(),
            enquiryType: enquiry.type,
            subject: enquiry.subject,
          },
          { email: recipient.email, name: recipient.name },
          enquiry.followUpAt,
        );
        // A suppressed message counts as handled: the delivery log records
        // that no provider was configured, and retrying forever would not
        // change that.
        if (outcome.sent || outcome.suppressed) anyHandled = true;
        if (outcome.suppressed && !notes.includes('EMAIL_NOT_CONFIGURED')) {
          notes.push('EMAIL_NOT_CONFIGURED');
        }
      } catch {
        // Logged by the mail service; the job carries on with the next record.
        if (!notes.includes('MAIL_DISPATCH_FAILED')) notes.push('MAIL_DISPATCH_FAILED');
      }
    }

    if (!anyHandled) {
      skipped += 1;
      continue;
    }

    const claim = await EnquiryModel.updateOne(
      { _id: enquiry._id, followUpRemindedAt: null },
      { $set: { followUpRemindedAt: ctx.now } },
    );
    if (claim.modifiedCount === 1) changed += 1;
    else skipped += 1;
  }

  if (due.length === ctx.batchLimit) {
    notes.push(`BATCH_LIMIT_REACHED:${String(ctx.batchLimit)}`);
  }

  return { ...EMPTY_OUTCOME, examined: due.length, changed, skipped, notes };
}
