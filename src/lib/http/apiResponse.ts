import { NextResponse } from 'next/server';
import type { ApiErrorDetail, ApiErrorResponse, ApiMeta, ApiSuccessResponse } from '@/types/api';

export function buildApiMeta(requestId: string): ApiMeta {
  return {
    requestId: requestId || 'unknown',
    timestamp: new Date().toISOString(),
  };
}

export function nextSuccess<T>(
  requestId: string,
  statusCode: number,
  data: T,
  headers?: HeadersInit,
): NextResponse<ApiSuccessResponse<T>> {
  const payload: ApiSuccessResponse<T> = {
    success: true,
    data,
    meta: buildApiMeta(requestId),
  };
  const res = NextResponse.json(payload, { status: statusCode, headers });
  res.headers.set('X-Request-Id', requestId);
  return res;
}

export function nextError(
  requestId: string,
  statusCode: number,
  error: ApiErrorDetail,
  headers?: HeadersInit,
): NextResponse<ApiErrorResponse> {
  const payload: ApiErrorResponse = {
    success: false,
    error,
    meta: buildApiMeta(requestId),
  };
  const res = NextResponse.json(payload, { status: statusCode, headers });
  res.headers.set('X-Request-Id', requestId);
  return res;
}
