import type { Logger } from 'pino';
import type { AppEnv } from '@/lib/config/env';
import type { InvitationDeliveryDto } from '@/types/api';

export interface SendAdminInvitationEmailInput {
  toEmail: string;
  toName: string;
  invitedByName: string;
  rawToken: string;
  expiresAt: Date;
}

export class EmailService {
  constructor(
    private readonly env: Pick<
      AppEnv,
      'NODE_ENV' | 'FRONTEND_URL' | 'RESEND_API_KEY' | 'EMAIL_FROM'
    >,
    private readonly logger?: Logger,
  ) {}

  async sendAdminInvitation(input: SendAdminInvitationEmailInput): Promise<InvitationDeliveryDto> {
    const setupPath = `/admin/invite/accept?token=${encodeURIComponent(input.rawToken)}`;
    const setupUrl = `${this.env.FRONTEND_URL}${setupPath}`;

    if (!this.env.RESEND_API_KEY || !this.env.EMAIL_FROM) {
      this.logger?.info(
        {
          channel: 'local_dev_outbox',
          recipient: input.toEmail,
          expiresAt: input.expiresAt.toISOString(),
        },
        'Resend is not configured; invitation created without outbound email delivery',
      );

      if (this.env.NODE_ENV !== 'production') {
        return {
          channel: 'local_dev_outbox',
          configured: false,
          sent: false,
          message:
            'Resend email delivery is not configured. Use the local development setup link to accept this invitation.',
          setupPath,
        };
      }

      return {
        channel: 'unconfigured',
        configured: false,
        sent: false,
        message:
          'Invitation created, but Resend email delivery is not configured in this environment.',
      };
    }

    const html = [
      `<p>Hello ${escapeHtml(input.toName)},</p>`,
      `<p>${escapeHtml(input.invitedByName)} invited you to join the <strong>Gymmy Admin Console</strong> as an administrator.</p>`,
      `<p>Set your password before ${input.expiresAt.toUTCString()} using the link below:</p>`,
      `<p><a href="${setupUrl}">Accept Administrator Invitation</a></p>`,
      `<p>If you did not expect this invitation, you can safely ignore this email.</p>`,
    ].join('');

    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: this.env.EMAIL_FROM,
        to: [input.toEmail],
        subject: 'You are invited to Gymmy Admin Console',
        html,
      }),
    });

    if (!response.ok) {
      this.logger?.error(
        { status: response.status, recipient: input.toEmail },
        'Failed to deliver administrator invitation via Resend',
      );
      return {
        channel: 'resend',
        configured: true,
        sent: false,
        message: 'Invitation recorded, but Resend delivery failed. You may resend the invitation.',
      };
    }

    this.logger?.info(
      { channel: 'resend', recipient: input.toEmail },
      'Administrator invitation email dispatched via Resend',
    );

    return {
      channel: 'resend',
      configured: true,
      sent: true,
      message: 'Invitation email sent via Resend.',
    };
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
