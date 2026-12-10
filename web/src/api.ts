import type { ApiError, ErrorCode } from '../../server/src/model.ts';

import { state } from './state.ts';
import { ERROR_TEXT } from './strings.ts';

export class ApiFailure extends Error {
  code: ErrorCode | null;
  detail: string;
  status: number;

  constructor(status: number, body: Partial<ApiError>) {
    const code = body.error ?? null;
    super(code ? (ERROR_TEXT[code] ?? code) : `HTTP ${status}`);
    this.status = status;
    this.code = code;
    this.detail = body.detail ?? '';
  }
}

async function request<Body>(
  path: string,
  init: RequestInit = {},
): Promise<Body> {
  const response = await fetch(path, {
    ...init,
    headers: { ...init.headers, 'X-Token': state.token },
  });
  const body: unknown = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new ApiFailure(response.status, body as Partial<ApiError>);
  return body as Body;
}

export const getJson = <Body>(path: string) => request<Body>(path);

export const postJson = <Body>(path: string, body: unknown) =>
  request<Body>(path, {
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  });

/** The message for a failure, with the server's detail when it has one. */
export function failureText(error: unknown): string {
  if (error instanceof ApiFailure)
    return error.detail ? `${error.message}: ${error.detail}` : error.message;
  return error instanceof Error ? error.message : String(error);
}
