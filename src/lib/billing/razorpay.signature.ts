import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Razorpay signs both webhooks and checkout callbacks with HMAC-SHA256 over a
 * hex digest. Verification is the only thing that makes a provider claim
 * authoritative, so both helpers here compare in constant time and treat any
 * malformed input as a failure rather than throwing.
 *
 * Reference: https://razorpay.com/docs/webhooks/validate-test
 */

const HEX_DIGEST_PATTERN = /^[0-9a-f]{64}$/i;

function safeHexEqual(expectedHex: string, providedHex: string): boolean {
  // A length mismatch would make `timingSafeEqual` throw, which would itself
  // leak the comparison outcome through the error path.
  if (!HEX_DIGEST_PATTERN.test(providedHex) || expectedHex.length !== providedHex.length) {
    return false;
  }
  try {
    return timingSafeEqual(
      Buffer.from(expectedHex, 'hex'),
      Buffer.from(providedHex.toLowerCase(), 'hex'),
    );
  } catch {
    return false;
  }
}

export function sha256Hex(payload: string): string {
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

/**
 * Verifies the `X-Razorpay-Signature` header against the **raw** request body.
 *
 * The body must be the exact bytes received. Parsing and re-serialising JSON
 * changes key order and whitespace, which changes the digest even though the
 * content is semantically identical — the signature would never match.
 */
export function verifyWebhookSignature(
  rawBody: string,
  signature: string | null | undefined,
  secret: string,
): boolean {
  if (typeof signature !== 'string' || signature.length === 0 || secret.length === 0) {
    return false;
  }
  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  return safeHexEqual(expected, signature.trim());
}

/**
 * Verifies a Standard Checkout callback: HMAC-SHA256 of `order_id|payment_id`.
 *
 * This proves the browser-reported ids came from Razorpay, but it is NOT by
 * itself proof that money was captured — a caller can still replay a valid
 * triple. Capture state comes from the webhook or a server-side payment fetch.
 */
export function verifyCheckoutSignature(
  orderId: string,
  paymentId: string,
  signature: string | null | undefined,
  secret: string,
): boolean {
  if (typeof signature !== 'string' || signature.length === 0 || secret.length === 0) {
    return false;
  }
  if (orderId.length === 0 || paymentId.length === 0) {
    return false;
  }
  const expected = createHmac('sha256', secret)
    .update(`${orderId}|${paymentId}`, 'utf8')
    .digest('hex');
  return safeHexEqual(expected, signature.trim());
}
