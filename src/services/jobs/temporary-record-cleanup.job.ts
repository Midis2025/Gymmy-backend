import type { Types } from 'mongoose';
import { AdminInvitationModel } from '@/models/admin-invitation.model';
import { SessionModel } from '@/models/session.model';
import { UserModel } from '@/models/user.model';
import { EMPTY_OUTCOME, type JobContext, type JobOutcome } from './types';

/** How long a dead session row is kept before it is removed. */
export const SESSION_RETENTION_DAYS = 30;

/**
 * Removes short-lived records that have served their purpose.
 *
 * The boundary this job must not cross is financial and legal retention. It
 * touches four things and nothing else:
 *
 * - **Dead session rows** \u2014 expired or revoked, and older than the retention
 *   window. A revoked session is kept for a while because it is evidence of a
 *   sign-out; it is not evidence worth keeping forever.
 * - **Expired single-use token hashes** on users \u2014 verification, password
 *   reset and pending-email-change. Past their expiry they cannot be redeemed,
 *   so holding the hash is pure liability.
 * - **Expired invitations** \u2014 marked `revoked`, not deleted, so who invited
 *   whom stays on the record.
 *
 * It never touches payments, refunds, subscriptions, enquiries or audit logs.
 * Those are either financial records or the evidence trail for them, and a
 * cleanup job is exactly the wrong thing to let near either.
 */
export async function runTemporaryRecordCleanup(ctx: JobContext): Promise<JobOutcome> {
  const notes: string[] = [];
  const sessionCutoff = new Date(ctx.now.getTime() - SESSION_RETENTION_DAYS * 86_400_000);

  // --- dead sessions ---------------------------------------------------
  const deadSessions = await SessionModel.find({
    $or: [{ expiresAt: { $lt: sessionCutoff } }, { revokedAt: { $lt: sessionCutoff } }],
  })
    .select({ _id: 1 })
    .limit(ctx.batchLimit)
    .lean<{ _id: Types.ObjectId }[]>();

  let changed = 0;
  if (deadSessions.length > 0) {
    const removal = await SessionModel.deleteMany({
      _id: { $in: deadSessions.map((s) => s._id) },
    });
    changed += removal.deletedCount;
    notes.push(`SESSIONS_REMOVED:${String(removal.deletedCount)}`);
  }

  // --- expired token hashes --------------------------------------------
  // `$unset`-style clearing via null keeps the documents valid under the
  // schema; the fields are nullable by design.
  const [verification, reset, pendingEmail] = await Promise.all([
    UserModel.updateMany(
      {
        emailVerificationTokenHash: { $ne: null },
        emailVerificationExpiresAt: { $lt: ctx.now },
      },
      { $set: { emailVerificationTokenHash: null, emailVerificationExpiresAt: null } },
    ),
    UserModel.updateMany(
      { passwordResetTokenHash: { $ne: null }, passwordResetExpiresAt: { $lt: ctx.now } },
      { $set: { passwordResetTokenHash: null, passwordResetExpiresAt: null } },
    ),
    UserModel.updateMany(
      { pendingEmailTokenHash: { $ne: null }, pendingEmailExpiresAt: { $lt: ctx.now } },
      {
        $set: {
          pendingEmail: null,
          pendingEmailTokenHash: null,
          pendingEmailExpiresAt: null,
        },
      },
    ),
  ]);

  const tokensCleared =
    verification.modifiedCount + reset.modifiedCount + pendingEmail.modifiedCount;
  if (tokensCleared > 0) {
    notes.push(`EXPIRED_TOKEN_HASHES_CLEARED:${String(tokensCleared)}`);
  }
  changed += tokensCleared;

  // --- expired invitations ----------------------------------------------
  const invitations = await AdminInvitationModel.updateMany(
    { status: 'pending', expiresAt: { $lt: ctx.now } },
    { $set: { status: 'revoked' } },
  );
  if (invitations.modifiedCount > 0) {
    notes.push(`INVITATIONS_EXPIRED:${String(invitations.modifiedCount)}`);
  }
  changed += invitations.modifiedCount;

  if (deadSessions.length === ctx.batchLimit) {
    notes.push(`BATCH_LIMIT_REACHED:${String(ctx.batchLimit)}`);
  }

  return {
    ...EMPTY_OUTCOME,
    examined:
      deadSessions.length +
      verification.matchedCount +
      reset.matchedCount +
      pendingEmail.matchedCount +
      invitations.matchedCount,
    changed,
    skipped: 0,
    notes,
  };
}
