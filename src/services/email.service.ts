import { createHash } from 'node:crypto';
import type { Logger } from 'pino';
import type { AppEnv } from '@/lib/config/env';
import type { EmailDeliveryResult, InvitationDeliveryDto } from '@/types/api';

export type EmailServiceEnv = Pick<
  AppEnv,
  'NODE_ENV' | 'FRONTEND_URL' | 'RESEND_API_KEY' | 'EMAIL_FROM'
> &
  Partial<Pick<AppEnv, 'EMAIL_REQUEST_TIMEOUT_MS' | 'EMAIL_MAX_RETRIES'>>;

export interface SendAdminInvitationEmailInput {
  toEmail: string;
  toName: string;
  invitedByName: string;
  rawToken: string;
  expiresAt: Date;
}

export interface SendEmailVerificationInput {
  toEmail: string;
  toName: string;
  rawToken: string;
  expiresAt: Date;
  idempotencyKey?: string;
}

export interface SendPasswordResetInput {
  toEmail: string;
  toName: string;
  rawToken: string;
  expiresAt: Date;
  idempotencyKey?: string;
}

export interface SendPasswordChangedNotificationInput {
  toEmail: string;
  toName: string;
  source: 'password_reset' | 'password_change';
  occurredAt: Date;
  idempotencyKey?: string;
}

export interface SendEmailChangeVerificationInput {
  toEmail: string;
  toName: string;
  rawToken: string;
  expiresAt: Date;
  idempotencyKey?: string;
}

export interface SendAccountDeletedNotificationInput {
  toEmail: string;
  toName: string;
  occurredAt: Date;
  idempotencyKey?: string;
}

export interface SendEnquiryAcknowledgementInput {
  toEmail: string;
  toName: string;
  reference: string;
  idempotencyKey: string;
}

export interface SendEnquiryAdminNotificationInput {
  toEmail: string;
  toName: string;
  reference: string;
  enquiryType: string;
  subject: string;
  idempotencyKey: string;
}

export interface SendEnquiryAssignmentInput {
  toEmail: string;
  toName: string;
  reference: string;
  subject: string;
  assignedByName: string;
  idempotencyKey: string;
}

export interface SendEnquiryFollowUpReminderInput {
  toEmail: string;
  toName: string;
  reference: string;
  subject: string;
  followUpAt: Date;
  idempotencyKey: string;
}

export interface SendEnquiryResolutionInput {
  toEmail: string;
  toName: string;
  reference: string;
  idempotencyKey: string;
}

/** Footer for mail that goes to staff, not to a member of the public. */
const STAFF_FOOTER_NOTICE =
  'This notification was sent to a Gymmy administrator. The enquiry itself is readable only in the admin dashboard.';

/** Footer for the resolution notice sent to a submitter. */
const RESOLUTION_FOOTER_NOTICE =
  'This message confirms the status of an enquiry you submitted. No account or subscription has been changed.';

interface EmailTemplateContent {
  subject: string;
  html: string;
  text: string;
}

interface DispatchEmailRequest {
  emailType:
    | 'admin_invitation'
    | 'email_verification'
    | 'resend_verification'
    | 'email_change_verification'
    | 'password_reset'
    | 'password_changed_notification'
    | 'account_deleted_notification'
    | 'enquiry_acknowledgement'
    | 'enquiry_admin_notification'
    | 'enquiry_assignment'
    | 'enquiry_followup_reminder'
    | 'enquiry_resolution';
  toEmail: string;
  actionPath?: string;
  idempotencyKey?: string;
  template: EmailTemplateContent;
}

const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_MAX_RETRIES = 2;
const RETRY_BASE_DELAY_MS = 150;
const SENDER_FORMAT_REGEX =
  /^(?:[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+|.+<[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+>)$/;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildBrandedEmailHtml(opts: {
  preheader: string;
  heading: string;
  greetingName: string;
  bodyParagraphs: readonly string[];
  ctaLabel?: string;
  ctaUrl?: string;
  expiryNotice?: string;
  footerNotice: string;
}): string {
  const safeName = escapeHtml(opts.greetingName);
  const safeHeading = escapeHtml(opts.heading);
  const safePreheader = escapeHtml(opts.preheader);
  const paragraphsHtml = opts.bodyParagraphs
    .map(
      (p) =>
        `<p style="margin:0 0 14px 0;color:#334155;font-size:15px;line-height:1.6;">${escapeHtml(p)}</p>`,
    )
    .join('');

  const ctaHtml =
    opts.ctaLabel && opts.ctaUrl
      ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0;">
           <tr>
             <td style="border-radius:10px;background-color:#059669;">
               <a href="${escapeHtml(opts.ctaUrl)}" style="display:inline-block;padding:12px 24px;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;border-radius:10px;">
                 ${escapeHtml(opts.ctaLabel)}
               </a>
             </td>
           </tr>
         </table>
         <p style="margin:0 0 14px 0;color:#64748b;font-size:12px;line-height:1.5;word-break:break-all;">
           Or copy this link into your browser:<br />
           <a href="${escapeHtml(opts.ctaUrl)}" style="color:#059669;text-decoration:underline;">${escapeHtml(opts.ctaUrl)}</a>
         </p>`
      : '';

  const expiryHtml = opts.expiryNotice
    ? `<p style="margin:12px 0;padding:10px 14px;background-color:#f8fafc;border-left:3px solid #059669;color:#475569;font-size:13px;line-height:1.5;">
         ${escapeHtml(opts.expiryNotice)}
       </p>`
    : '';

  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1.0" /></head>',
    '<body style="margin:0;padding:0;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif;">',
    `<span style="display:none!important;visibility:hidden;opacity:0;color:transparent;height:0;width:0;">${safePreheader}</span>`,
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f1f5f9;padding:32px 16px;">',
    '<tr><td align="center">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;">',
    '<tr><td style="padding:24px 28px;background-color:#0f172a;color:#ffffff;">',
    '<div style="font-size:20px;font-weight:700;letter-spacing:-0.02em;color:#ffffff;">Gymmy</div>',
    '<div style="font-size:12px;color:#94a3b8;margin-top:2px;">Fitness Platform Security &amp; Account Services</div>',
    '</td></tr>',
    '<tr><td style="padding:28px;">',
    `<h1 style="margin:0 0 16px 0;font-size:20px;line-height:1.3;color:#0f172a;">${safeHeading}</h1>`,
    `<p style="margin:0 0 14px 0;color:#334155;font-size:15px;line-height:1.6;">Hello ${safeName},</p>`,
    paragraphsHtml,
    ctaHtml,
    expiryHtml,
    `<p style="margin:20px 0 0 0;padding-top:16px;border-top:1px solid #e2e8f0;color:#64748b;font-size:12px;line-height:1.5;">${escapeHtml(opts.footerNotice)}</p>`,
    '</td></tr>',
    '</table>',
    '</td></tr>',
    '</table>',
    '</body>',
    '</html>',
  ].join('');
}

function buildPlainTextEmail(opts: {
  greetingName: string;
  bodyParagraphs: readonly string[];
  ctaLabel?: string;
  ctaUrl?: string;
  expiryNotice?: string;
  footerNotice: string;
}): string {
  const lines = [`Hello ${opts.greetingName},`, '', ...opts.bodyParagraphs];
  if (opts.ctaLabel && opts.ctaUrl) {
    lines.push('', `${opts.ctaLabel}: ${opts.ctaUrl}`);
  }
  if (opts.expiryNotice) {
    lines.push('', opts.expiryNotice);
  }
  lines.push('', '---', opts.footerNotice);
  return lines.join('\n');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

export class EmailService {
  constructor(
    private readonly env: EmailServiceEnv,
    private readonly logger?: Logger,
  ) {}

  private buildTrustedAppUrl(path: string): string {
    const base = this.env.FRONTEND_URL.replace(/\/+$/, '');
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    return `${base}${normalizedPath}`;
  }

  private async dispatchEmail(req: DispatchEmailRequest): Promise<EmailDeliveryResult> {
    const apiKey = this.env.RESEND_API_KEY?.trim();
    const from = this.env.EMAIL_FROM?.trim();

    if (!apiKey || !from) {
      this.logger?.info(
        {
          channel: 'local_dev_outbox',
          emailType: req.emailType,
          recipient: req.toEmail,
        },
        'Resend is not configured; skipping outbound email dispatch',
      );

      if (this.env.NODE_ENV !== 'production') {
        return {
          channel: 'local_dev_outbox',
          configured: false,
          accepted: false,
          sent: false,
          attempts: 0,
          reason: 'provider_unconfigured',
          ...(req.actionPath ? { actionPath: req.actionPath } : {}),
        };
      }

      return {
        channel: 'unconfigured',
        configured: false,
        accepted: false,
        sent: false,
        attempts: 0,
        reason: 'provider_unconfigured',
      };
    }

    if (!SENDER_FORMAT_REGEX.test(from)) {
      this.logger?.error(
        { emailType: req.emailType, recipient: req.toEmail },
        'Invalid EMAIL_FROM configuration prevented outbound email dispatch',
      );
      return {
        channel: 'resend',
        configured: false,
        accepted: false,
        sent: false,
        attempts: 0,
        reason: 'invalid_sender_configuration',
      };
    }

    const timeoutMs = this.env.EMAIL_REQUEST_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS;
    const maxRetries = this.env.EMAIL_MAX_RETRIES ?? DEFAULT_MAX_RETRIES;
    const maxAttempts = 1 + Math.max(0, maxRetries);

    let lastStatusCode: number | undefined;
    let lastReason = 'provider_delivery_failed';

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => {
        controller.abort();
      }, timeoutMs);

      try {
        const headers: Record<string, string> = {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        };
        if (req.idempotencyKey) {
          headers['Idempotency-Key'] = req.idempotencyKey;
        }

        const response = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            from,
            to: [req.toEmail],
            subject: req.template.subject,
            html: req.template.html,
            text: req.template.text,
          }),
          signal: controller.signal,
        });

        if (response.ok) {
          let providerMessageId: string | undefined;
          try {
            const payload = (await response.json()) as { id?: unknown };
            if (typeof payload?.id === 'string' && payload.id.trim().length > 0) {
              providerMessageId = payload.id;
            }
          } catch {
            // Provider returned 2xx without JSON id; still accepted cleanly
          }

          this.logger?.info(
            {
              channel: 'resend',
              emailType: req.emailType,
              recipient: req.toEmail,
              attempts: attempt,
              providerMessageId,
            },
            'Email accepted by Resend for delivery',
          );

          return {
            channel: 'resend',
            configured: true,
            accepted: true,
            sent: true,
            attempts: attempt,
            ...(providerMessageId ? { providerMessageId } : {}),
            statusCode: response.status,
          };
        }

        lastStatusCode = response.status;
        lastReason =
          response.status === 429 ? 'provider_rate_limited' : `provider_http_${response.status}`;

        if (!isRetryableStatus(response.status) || attempt === maxAttempts) {
          this.logger?.error(
            {
              emailType: req.emailType,
              recipient: req.toEmail,
              status: response.status,
              attempts: attempt,
              reason: lastReason,
            },
            'Resend rejected outbound email request',
          );
          return {
            channel: 'resend',
            configured: true,
            accepted: false,
            sent: false,
            attempts: attempt,
            statusCode: response.status,
            reason: lastReason,
          };
        }
      } catch (err) {
        const isTimeout = err instanceof DOMException && err.name === 'AbortError';
        lastReason = isTimeout ? 'provider_timeout' : 'provider_network_error';

        if (attempt === maxAttempts) {
          this.logger?.error(
            {
              emailType: req.emailType,
              recipient: req.toEmail,
              attempts: attempt,
              reason: lastReason,
              errorName: err instanceof Error ? err.name : 'EmailNetworkError',
            },
            'Outbound email delivery failed after bounded retries',
          );
          return {
            channel: 'resend',
            configured: true,
            accepted: false,
            sent: false,
            attempts: attempt,
            ...(lastStatusCode !== undefined ? { statusCode: lastStatusCode } : {}),
            reason: lastReason,
          };
        }
      } finally {
        clearTimeout(timeoutHandle);
      }

      await sleep(RETRY_BASE_DELAY_MS * attempt);
    }

    return {
      channel: 'resend',
      configured: true,
      accepted: false,
      sent: false,
      attempts: maxAttempts,
      ...(lastStatusCode !== undefined ? { statusCode: lastStatusCode } : {}),
      reason: lastReason,
    };
  }

  async sendAdminInvitation(input: SendAdminInvitationEmailInput): Promise<InvitationDeliveryDto> {
    const setupPath = `/admin/invite/accept?token=${encodeURIComponent(input.rawToken)}`;
    const setupUrl = this.buildTrustedAppUrl(setupPath);
    const bodyParagraphs = [
      `${input.invitedByName} invited you to join the Gymmy Admin Console as an administrator.`,
      'Use the secure link below to set your password and activate your account.',
    ];
    const expiryNotice = `This invitation expires at ${input.expiresAt.toUTCString()}.`;
    const footerNotice = 'If you did not expect this invitation, you can safely ignore this email.';

    const result = await this.dispatchEmail({
      emailType: 'admin_invitation',
      toEmail: input.toEmail,
      actionPath: setupPath,
      idempotencyKey: `invite:${createHash('sha256').update(input.rawToken).digest('hex').slice(0, 24)}`,
      template: {
        subject: 'You are invited to Gymmy Admin Console',
        html: buildBrandedEmailHtml({
          preheader: 'Your Gymmy administrator invitation link',
          heading: 'Administrator Invitation',
          greetingName: input.toName,
          bodyParagraphs,
          ctaLabel: 'Accept Administrator Invitation',
          ctaUrl: setupUrl,
          expiryNotice,
          footerNotice,
        }),
        text: buildPlainTextEmail({
          greetingName: input.toName,
          bodyParagraphs,
          ctaLabel: 'Accept Administrator Invitation',
          ctaUrl: setupUrl,
          expiryNotice,
          footerNotice,
        }),
      },
    });

    if (!result.configured) {
      if (this.env.NODE_ENV !== 'production') {
        return {
          channel: 'local_dev_outbox',
          configured: false,
          accepted: false,
          sent: false,
          message:
            'Resend email delivery is not configured. Use the local development setup link to accept this invitation.',
          setupPath,
        };
      }
      return {
        channel: 'unconfigured',
        configured: false,
        accepted: false,
        sent: false,
        message:
          'Invitation created, but Resend email delivery is not configured in this environment.',
      };
    }

    if (!result.sent) {
      return {
        channel: 'resend',
        configured: true,
        accepted: false,
        sent: false,
        message: 'Invitation recorded, but Resend delivery failed. You may resend the invitation.',
      };
    }

    return {
      channel: 'resend',
      configured: true,
      accepted: true,
      sent: true,
      message: 'Invitation email sent via Resend.',
    };
  }

  async sendEmailVerification(input: SendEmailVerificationInput): Promise<EmailDeliveryResult> {
    const verifyPath = `/admin/verify-email?token=${encodeURIComponent(input.rawToken)}`;
    const verifyUrl = this.buildTrustedAppUrl(verifyPath);
    const bodyParagraphs = [
      'Thank you for registering with Gymmy. Please verify your email address to activate your account and enable sign-in.',
    ];
    const expiryNotice = `This verification link is valid once and expires at ${input.expiresAt.toUTCString()}.`;
    const footerNotice =
      'If you did not register a Gymmy account, you can safely ignore this message.';

    return this.dispatchEmail({
      emailType: 'email_verification',
      toEmail: input.toEmail,
      actionPath: verifyPath,
      idempotencyKey: input.idempotencyKey,
      template: {
        subject: 'Verify your Gymmy email address',
        html: buildBrandedEmailHtml({
          preheader: 'Verify your email address to activate your Gymmy account',
          heading: 'Verify your email address',
          greetingName: input.toName,
          bodyParagraphs,
          ctaLabel: 'Verify Email Address',
          ctaUrl: verifyUrl,
          expiryNotice,
          footerNotice,
        }),
        text: buildPlainTextEmail({
          greetingName: input.toName,
          bodyParagraphs,
          ctaLabel: 'Verify Email Address',
          ctaUrl: verifyUrl,
          expiryNotice,
          footerNotice,
        }),
      },
    });
  }

  async sendResendVerification(input: SendEmailVerificationInput): Promise<EmailDeliveryResult> {
    const verifyPath = `/admin/verify-email?token=${encodeURIComponent(input.rawToken)}`;
    const verifyUrl = this.buildTrustedAppUrl(verifyPath);
    const bodyParagraphs = [
      'We received a request to send a new email verification link for your Gymmy account.',
      'Any previous verification link has been invalidated. Use the new link below to activate your account.',
    ];
    const expiryNotice = `This verification link is valid once and expires at ${input.expiresAt.toUTCString()}.`;
    const footerNotice =
      'If you did not request another verification email, you can safely ignore this message.';

    return this.dispatchEmail({
      emailType: 'resend_verification',
      toEmail: input.toEmail,
      actionPath: verifyPath,
      idempotencyKey: input.idempotencyKey,
      template: {
        subject: 'Your new Gymmy verification link',
        html: buildBrandedEmailHtml({
          preheader: 'Here is your new Gymmy email verification link',
          heading: 'New Verification Link',
          greetingName: input.toName,
          bodyParagraphs,
          ctaLabel: 'Verify Email Address',
          ctaUrl: verifyUrl,
          expiryNotice,
          footerNotice,
        }),
        text: buildPlainTextEmail({
          greetingName: input.toName,
          bodyParagraphs,
          ctaLabel: 'Verify Email Address',
          ctaUrl: verifyUrl,
          expiryNotice,
          footerNotice,
        }),
      },
    });
  }

  async sendPasswordReset(input: SendPasswordResetInput): Promise<EmailDeliveryResult> {
    const resetPath = `/admin/reset-password?token=${encodeURIComponent(input.rawToken)}`;
    const resetUrl = this.buildTrustedAppUrl(resetPath);
    const bodyParagraphs = [
      'We received a request to reset the password for your Gymmy account.',
      'Choose a strong password of at least 12 characters. Resetting your password will sign out all existing sessions across every device.',
    ];
    const expiryNotice = `For your security, this password reset link can be used once and expires at ${input.expiresAt.toUTCString()}.`;
    const footerNotice =
      'If you did not request a password reset, no changes have been made to your account and you may safely ignore this email.';

    return this.dispatchEmail({
      emailType: 'password_reset',
      toEmail: input.toEmail,
      actionPath: resetPath,
      idempotencyKey: input.idempotencyKey,
      template: {
        subject: 'Reset your Gymmy password',
        html: buildBrandedEmailHtml({
          preheader: 'Reset your Gymmy account password',
          heading: 'Password Reset Request',
          greetingName: input.toName,
          bodyParagraphs,
          ctaLabel: 'Reset Password',
          ctaUrl: resetUrl,
          expiryNotice,
          footerNotice,
        }),
        text: buildPlainTextEmail({
          greetingName: input.toName,
          bodyParagraphs,
          ctaLabel: 'Reset Password',
          ctaUrl: resetUrl,
          expiryNotice,
          footerNotice,
        }),
      },
    });
  }

  async sendPasswordChangedNotification(
    input: SendPasswordChangedNotificationInput,
  ): Promise<EmailDeliveryResult> {
    const loginUrl = this.buildTrustedAppUrl('/admin/login');
    const actionDescription =
      input.source === 'password_reset'
        ? 'Your Gymmy password was successfully reset using a one-time recovery link.'
        : 'Your Gymmy password was recently updated from your account settings.';
    const bodyParagraphs = [
      actionDescription,
      `Completed at ${input.occurredAt.toUTCString()}. All previously active sessions and refresh tokens have been revoked.`,
    ];
    const footerNotice =
      'If you did not authorise this change, contact a Gymmy Super Admin immediately to suspend the account and investigate.';

    return this.dispatchEmail({
      emailType: 'password_changed_notification',
      toEmail: input.toEmail,
      idempotencyKey: input.idempotencyKey,
      template: {
        subject: 'Security alert: Your Gymmy password was changed',
        html: buildBrandedEmailHtml({
          preheader: 'Security confirmation: your Gymmy password was updated',
          heading: 'Password Changed Successfully',
          greetingName: input.toName,
          bodyParagraphs,
          ctaLabel: 'Sign In to Gymmy',
          ctaUrl: loginUrl,
          footerNotice,
        }),
        text: buildPlainTextEmail({
          greetingName: input.toName,
          bodyParagraphs,
          ctaLabel: 'Sign In to Gymmy',
          ctaUrl: loginUrl,
          footerNotice,
        }),
      },
    });
  }

  async sendEmailChangeVerification(
    input: SendEmailChangeVerificationInput,
  ): Promise<EmailDeliveryResult> {
    const verifyPath = `/account/verify-email-change?token=${encodeURIComponent(input.rawToken)}`;
    const verifyUrl = this.buildTrustedAppUrl(verifyPath);
    const bodyParagraphs = [
      'We received a request to change the email address associated with your Gymmy account.',
      'Your existing email remains active until you confirm this new address using the link below.',
    ];
    const expiryNotice = `This confirmation link is valid once and expires at ${input.expiresAt.toUTCString()}.`;
    const footerNotice =
      'If you did not request an email address change, please change your password and review your active sessions immediately.';

    return this.dispatchEmail({
      emailType: 'email_change_verification',
      toEmail: input.toEmail,
      actionPath: verifyPath,
      idempotencyKey: input.idempotencyKey,
      template: {
        subject: 'Confirm your new Gymmy email address',
        html: buildBrandedEmailHtml({
          preheader: 'Confirm your new Gymmy email address',
          heading: 'Confirm Email Change',
          greetingName: input.toName,
          bodyParagraphs,
          ctaLabel: 'Confirm New Email Address',
          ctaUrl: verifyUrl,
          expiryNotice,
          footerNotice,
        }),
        text: buildPlainTextEmail({
          greetingName: input.toName,
          bodyParagraphs,
          ctaLabel: 'Confirm New Email Address',
          ctaUrl: verifyUrl,
          expiryNotice,
          footerNotice,
        }),
      },
    });
  }

  async sendAccountDeletedNotification(
    input: SendAccountDeletedNotificationInput,
  ): Promise<EmailDeliveryResult> {
    const bodyParagraphs = [
      'Your Gymmy member account deletion request has been processed.',
      `Completed at ${input.occurredAt.toUTCString()}. All active sessions have been revoked and personal profile details removed.`,
    ];
    const footerNotice =
      'Legally required non-identifying financial transaction records remain preserved where applicable.';

    return this.dispatchEmail({
      emailType: 'account_deleted_notification',
      toEmail: input.toEmail,
      idempotencyKey: input.idempotencyKey,
      template: {
        subject: 'Confirmation: Your Gymmy account has been deleted',
        html: buildBrandedEmailHtml({
          preheader: 'Confirmation of your Gymmy account deletion',
          heading: 'Account Deleted',
          greetingName: input.toName,
          bodyParagraphs,
          footerNotice,
        }),
        text: buildPlainTextEmail({
          greetingName: input.toName,
          bodyParagraphs,
          footerNotice,
        }),
      },
    });
  }
  // --- enquiry correspondence (Phase 6.3) -------------------------------

  /**
   * Acknowledges a contact submission to the person who sent it.
   *
   * Carries a reference and nothing else of substance. It deliberately does not
   * echo the message back: a contact form accepts an address nobody has proven
   * belongs to the sender, so quoting the submission would turn the form into a
   * way to send arbitrary text to a stranger's inbox over our domain.
   */
  async sendEnquiryAcknowledgement(
    input: SendEnquiryAcknowledgementInput,
  ): Promise<EmailDeliveryResult> {
    const bodyParagraphs = [
      'Thank you for contacting Gymmy. Your enquiry has been received and someone will be in touch.',
      `Your reference is ${input.reference}. Please quote it in any follow-up.`,
    ];
    const footerNotice =
      'If you did not contact Gymmy, you can safely ignore this message; no account or subscription has been changed.';

    return this.dispatchEmail({
      emailType: 'enquiry_acknowledgement',
      toEmail: input.toEmail,
      idempotencyKey: input.idempotencyKey,
      template: {
        subject: `We have received your enquiry (${input.reference})`,
        html: buildBrandedEmailHtml({
          preheader: 'We have received your enquiry',
          heading: 'Enquiry received',
          greetingName: input.toName,
          bodyParagraphs,
          footerNotice,
        }),
        text: buildPlainTextEmail({
          greetingName: input.toName,
          bodyParagraphs,
          footerNotice,
        }),
      },
    });
  }

  /**
   * Tells the team a new enquiry arrived.
   *
   * Goes to a staff address, so it may name the subject. It still omits the
   * message body and the submitter's address: whoever picks it up reads those
   * in the admin dashboard, behind authentication, rather than from an inbox.
   */
  async sendEnquiryAdminNotification(
    input: SendEnquiryAdminNotificationInput,
  ): Promise<EmailDeliveryResult> {
    const enquiryPath = '/admin/enquiries';
    const enquiryUrl = this.buildTrustedAppUrl(enquiryPath);
    const bodyParagraphs = [
      `A new ${input.enquiryType} enquiry has been received: "${input.subject}".`,
      `Reference ${input.reference}. Open the dashboard to read it and respond.`,
    ];

    return this.dispatchEmail({
      emailType: 'enquiry_admin_notification',
      toEmail: input.toEmail,
      actionPath: enquiryPath,
      idempotencyKey: input.idempotencyKey,
      template: {
        subject: `New ${input.enquiryType} enquiry (${input.reference})`,
        html: buildBrandedEmailHtml({
          preheader: 'A new enquiry needs triage',
          heading: 'New enquiry received',
          greetingName: input.toName,
          bodyParagraphs,
          ctaLabel: 'Open Enquiries',
          ctaUrl: enquiryUrl,
          footerNotice: STAFF_FOOTER_NOTICE,
        }),
        text: buildPlainTextEmail({
          greetingName: input.toName,
          bodyParagraphs,
          ctaLabel: 'Open Enquiries',
          ctaUrl: enquiryUrl,
          footerNotice: STAFF_FOOTER_NOTICE,
        }),
      },
    });
  }

  /** Tells an administrator an enquiry is now theirs. */
  async sendEnquiryAssignment(input: SendEnquiryAssignmentInput): Promise<EmailDeliveryResult> {
    const enquiryPath = '/admin/enquiries';
    const enquiryUrl = this.buildTrustedAppUrl(enquiryPath);
    const bodyParagraphs = [
      `${input.assignedByName} has assigned an enquiry to you: "${input.subject}".`,
      `Reference ${input.reference}.`,
    ];

    return this.dispatchEmail({
      emailType: 'enquiry_assignment',
      toEmail: input.toEmail,
      actionPath: enquiryPath,
      idempotencyKey: input.idempotencyKey,
      template: {
        subject: `An enquiry has been assigned to you (${input.reference})`,
        html: buildBrandedEmailHtml({
          preheader: 'An enquiry has been assigned to you',
          heading: 'Enquiry assigned to you',
          greetingName: input.toName,
          bodyParagraphs,
          ctaLabel: 'Open Enquiries',
          ctaUrl: enquiryUrl,
          footerNotice: STAFF_FOOTER_NOTICE,
        }),
        text: buildPlainTextEmail({
          greetingName: input.toName,
          bodyParagraphs,
          ctaLabel: 'Open Enquiries',
          ctaUrl: enquiryUrl,
          footerNotice: STAFF_FOOTER_NOTICE,
        }),
      },
    });
  }

  /** Reminds whoever owns an enquiry that its follow-up date has arrived. */
  async sendEnquiryFollowUpReminder(
    input: SendEnquiryFollowUpReminderInput,
  ): Promise<EmailDeliveryResult> {
    const enquiryPath = '/admin/enquiries';
    const enquiryUrl = this.buildTrustedAppUrl(enquiryPath);
    const bodyParagraphs = [
      `A follow-up is due on enquiry ${input.reference}: "${input.subject}".`,
      `It was scheduled for ${input.followUpAt.toUTCString()} and is still open.`,
    ];

    return this.dispatchEmail({
      emailType: 'enquiry_followup_reminder',
      toEmail: input.toEmail,
      actionPath: enquiryPath,
      idempotencyKey: input.idempotencyKey,
      template: {
        subject: `Follow-up due on enquiry ${input.reference}`,
        html: buildBrandedEmailHtml({
          preheader: 'A follow-up is due',
          heading: 'Follow-up due',
          greetingName: input.toName,
          bodyParagraphs,
          ctaLabel: 'Open Enquiries',
          ctaUrl: enquiryUrl,
          footerNotice: STAFF_FOOTER_NOTICE,
        }),
        text: buildPlainTextEmail({
          greetingName: input.toName,
          bodyParagraphs,
          ctaLabel: 'Open Enquiries',
          ctaUrl: enquiryUrl,
          footerNotice: STAFF_FOOTER_NOTICE,
        }),
      },
    });
  }

  /**
   * Tells the submitter their enquiry was resolved.
   *
   * Carries no resolution detail. `resolutionSummary` is an internal note
   * written for colleagues, and sending it onward would leak whatever candour
   * it contains to the person it is about.
   */
  async sendEnquiryResolution(input: SendEnquiryResolutionInput): Promise<EmailDeliveryResult> {
    const bodyParagraphs = [
      `Your enquiry ${input.reference} has been marked as resolved.`,
      'If the matter is not settled, reply to this message or submit a new enquiry and quote the reference above.',
    ];

    return this.dispatchEmail({
      emailType: 'enquiry_resolution',
      toEmail: input.toEmail,
      idempotencyKey: input.idempotencyKey,
      template: {
        subject: `Your enquiry has been resolved (${input.reference})`,
        html: buildBrandedEmailHtml({
          preheader: 'Your enquiry has been resolved',
          heading: 'Enquiry resolved',
          greetingName: input.toName,
          bodyParagraphs,
          footerNotice: RESOLUTION_FOOTER_NOTICE,
        }),
        text: buildPlainTextEmail({
          greetingName: input.toName,
          bodyParagraphs,
          footerNotice: RESOLUTION_FOOTER_NOTICE,
        }),
      },
    });
  }
}
