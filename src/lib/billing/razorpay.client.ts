import type { Logger } from 'pino';
import type { AppEnv } from '@/lib/config/env';
import { AppError } from '@/lib/utils/AppError';

export interface RazorpayOrder {
  id: string;
  amount: number;
  currency: string;
  receipt: string | null;
  status: string;
}

export interface RazorpayPayment {
  id: string;
  order_id: string | null;
  amount: number;
  currency: string;
  status: string;
  method: string | null;
  captured: boolean;
  error_code?: string | null;
  error_source?: string | null;
}

export interface RazorpayRefund {
  id: string;
  payment_id: string;
  amount: number;
  status: string;
  created_at: number;
}

interface CreateOrderInput {
  amountPaise: number;
  currency: string;
  receipt: string;
  notes?: Record<string, string>;
  idempotencyKey: string;
}

/**
 * Minimal Razorpay REST client.
 *
 * Deliberately not the `razorpay` npm package: the three endpoints this system
 * needs are plain authenticated JSON calls, and avoiding the SDK keeps the
 * serverless bundle and the dependency surface smaller. Credentials are read
 * from the validated environment and are never logged, echoed into errors, or
 * placed in a URL.
 */
export class RazorpayClient {
  private readonly keyId: string | undefined;
  private readonly keySecret: string | undefined;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(
    env: AppEnv,
    private readonly logger?: Logger,
  ) {
    this.keyId = env.RAZORPAY_KEY_ID;
    this.keySecret = env.RAZORPAY_KEY_SECRET;
    this.baseUrl = env.RAZORPAY_API_BASE_URL.replace(/\/+$/, '');
    this.timeoutMs = env.RAZORPAY_REQUEST_TIMEOUT_MS;
  }

  get isConfigured(): boolean {
    return typeof this.keyId === 'string' && typeof this.keySecret === 'string';
  }

  /** The publishable key. Safe to return to a browser; the secret never is. */
  get publishableKeyId(): string | null {
    return this.keyId ?? null;
  }

  private assertConfigured(): { keyId: string; keySecret: string } {
    if (typeof this.keyId !== 'string' || typeof this.keySecret !== 'string') {
      // Fail closed. A payment provider that is not configured must not be
      // approximated by a local success path.
      throw new AppError(
        503,
        'PAYMENTS_NOT_CONFIGURED',
        'Online payments are not available at the moment.',
      );
    }
    return { keyId: this.keyId, keySecret: this.keySecret };
  }

  private async request<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    idempotencyKey?: string,
  ): Promise<T> {
    const { keyId, keySecret } = this.assertConfigured();
    const authorization = `Basic ${Buffer.from(`${keyId}:${keySecret}`, 'utf8').toString('base64')}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: authorization,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(idempotencyKey ? { 'X-Razorpay-Idempotency-Key': idempotencyKey } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
        cache: 'no-store',
      });
    } catch (err) {
      this.logger?.error(
        {
          provider: 'razorpay',
          path,
          errorName: err instanceof Error ? err.name : 'RazorpayTransportError',
        },
        'Razorpay request failed before a response was received',
      );
      throw new AppError(
        502,
        'PAYMENT_PROVIDER_UNAVAILABLE',
        'The payment provider could not be reached. Please try again.',
      );
    } finally {
      clearTimeout(timer);
    }

    const text = await response.text();
    if (!response.ok) {
      // Log the provider's own error *code* for reconciliation, never the body:
      // Razorpay error payloads can echo back customer contact details.
      let providerCode: string | null = null;
      try {
        const parsed = JSON.parse(text) as { error?: { code?: string } };
        providerCode = parsed.error?.code ?? null;
      } catch {
        providerCode = null;
      }
      this.logger?.error(
        { provider: 'razorpay', path, httpStatus: response.status, providerCode },
        'Razorpay returned an error response',
      );
      throw new AppError(
        502,
        'PAYMENT_PROVIDER_ERROR',
        'The payment provider rejected this request. Please try again.',
      );
    }

    return JSON.parse(text) as T;
  }

  async createOrder(input: CreateOrderInput): Promise<RazorpayOrder> {
    return this.request<RazorpayOrder>(
      'POST',
      '/v1/orders',
      {
        // Razorpay requires an integer in the smallest currency sub-unit.
        amount: input.amountPaise,
        currency: input.currency,
        receipt: input.receipt,
        payment_capture: 1,
        ...(input.notes ? { notes: input.notes } : {}),
      },
      input.idempotencyKey,
    );
  }

  async fetchPayment(paymentId: string): Promise<RazorpayPayment> {
    return this.request<RazorpayPayment>('GET', `/v1/payments/${encodeURIComponent(paymentId)}`);
  }

  async createRefund(
    paymentId: string,
    amountPaise: number,
    idempotencyKey: string,
  ): Promise<RazorpayRefund> {
    return this.request<RazorpayRefund>(
      'POST',
      `/v1/payments/${encodeURIComponent(paymentId)}/refund`,
      { amount: amountPaise, speed: 'normal' },
      idempotencyKey,
    );
  }
}
