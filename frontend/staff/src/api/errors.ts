/**
 * Typed transport errors for the real staff client.
 *
 * Every non-2xx or malformed response becomes one of these errors. The client
 * never substitutes a local fixture, so the shell can render an honest
 * signed-out, forbidden, unavailable or retry state instead of stale numbers.
 */

export type StaffApiErrorKind =
  | 'unauthorized'
  | 'forbidden'
  | 'unavailable'
  | 'http'
  | 'contract'
  | 'network';

export class StaffApiError extends Error {
  readonly kind: StaffApiErrorKind;
  readonly status: number | null;
  readonly path: string;

  constructor(kind: StaffApiErrorKind, message: string, options: { status?: number | null; path: string }) {
    super(message);
    this.name = 'StaffApiError';
    this.kind = kind;
    this.status = options.status ?? null;
    this.path = options.path;
  }
}

/** True when an unknown thrown value is the typed transport error. */
export function isStaffApiError(value: unknown): value is StaffApiError {
  return value instanceof StaffApiError;
}

/**
 * Normalise any thrown value into the typed error so the UI has one branch.
 * Unknown failures stay generic: no driver, proxy or stack detail reaches the page.
 */
export function toStaffApiError(value: unknown, path = 'unknown'): StaffApiError {
  if (isStaffApiError(value)) return value;
  return new StaffApiError('network', 'The staff API could not be reached.', { path });
}

/** Minimal response surface the client needs; a real `Response` satisfies it. */
export interface StaffResponse {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

/** Minimal fetch surface, injectable in tests without a live network. */
export type StaffFetch = (
  url: string,
  init: {
    method: 'GET';
    credentials: 'include';
    cache: 'no-store';
    headers: Record<string, string>;
    /** Present only for a read the caller may abandon. */
    signal?: AbortSignal;
  },
) => Promise<StaffResponse>;
