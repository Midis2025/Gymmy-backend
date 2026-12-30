import { AppError } from '@/lib/utils/AppError';

const FORBIDDEN_QUERY_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Converts URLSearchParams to a validated flat dictionary while blocking:
 * - prototype-pollution key smuggling (`__proto__`, `constructor`, `prototype`)
 * - bracketed operator syntax (`foo[$ne]`)
 * - duplicate keys (HTTP Parameter Pollution)
 */
export function parseSearchParamsStrict(searchParams: URLSearchParams): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of searchParams.entries()) {
    const normalized = key.trim().toLowerCase();
    if (
      FORBIDDEN_QUERY_KEYS.has(normalized) ||
      key.includes('[') ||
      key.includes(']') ||
      key.includes('$')
    ) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Query contains unsupported parameter syntax.', {
        details: [{ field: key, message: 'Unsupported query parameter.' }],
      });
    }
    if (Object.prototype.hasOwnProperty.call(result, key)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Duplicate query parameters are not permitted.', {
        details: [{ field: key, message: 'Duplicate query parameter.' }],
      });
    }
    result[key] = value;
  }
  return result;
}
