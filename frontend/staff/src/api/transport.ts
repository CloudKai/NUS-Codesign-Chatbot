/**
 * The one same-origin HTTP transport for the real staff preview.
 *
 * Requests are cookie-authenticated (`credentials: "include"`), never cached,
 * and limited to the staff routes the dashboard reads. The Cognito tokens are
 * HttpOnly, so this module reads no token material: `/auth/me` is the only
 * session source, exactly as the backend handoff describes.
 */

import { StaffApiError, type StaffFetch, type StaffResponse } from './errors';

/** The allow-listed lecturer routes this preview reads. Writes are out of scope. */
export const STAFF_ROUTES = {
  session: '/api/v1/auth/me',
  overview: '/api/v1/professor/overview',
  contributors: '/api/v1/professor/contributors',
  followUp: '/api/v1/professor/follow-up',
  projects: '/api/v1/professor/projects?page=1&page_size=25',
  students: '/api/v1/professor/students',
  criticalThinking: '/api/v1/professor/critical-thinking',
  engagement: '/api/v1/professor/engagement',
  researchSummary: '/api/v1/professor/research/summary',
} as const;

/** The message detail a JSON error body carries, if it is a safe short string. */
function detailOf(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const detail = (body as Record<string, unknown>).detail;
  return typeof detail === 'string' && detail.length <= 200 ? detail : null;
}

function errorForStatus(status: number, path: string, body: unknown): StaffApiError {
  const detail = detailOf(body);
  if (status === 401) {
    return new StaffApiError('unauthorized', detail ?? 'Not authenticated', { status, path });
  }
  if (status === 403) {
    return new StaffApiError('forbidden', detail ?? 'Staff access required', { status, path });
  }
  if (status === 503) {
    return new StaffApiError('unavailable', detail ?? 'Staff data is temporarily unavailable', {
      status,
      path,
    });
  }
  return new StaffApiError('http', `Staff request failed with status ${status}.`, { status, path });
}

async function readBody(response: StaffResponse): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export interface StaffTransportOptions {
  fetchImpl?: StaffFetch;
  basePath?: string;
}

/**
 * Build a request function bound to one origin.
 *
 * `basePath` stays empty for a same-origin deployment and for the loopback dev
 * proxy; the browser therefore never needs CORS, a token query parameter or a
 * stored credential.
 */
export function createStaffTransport(options: StaffTransportOptions = {}) {
  const fetchImpl: StaffFetch =
    options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init) as unknown as Promise<StaffResponse>);
  const basePath = (options.basePath ?? '').replace(/\/+$/, '');

  return async function request(path: string): Promise<unknown> {
    let response: StaffResponse;
    try {
      response = await fetchImpl(`${basePath}${path}`, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
    } catch {
      throw new StaffApiError('network', 'The staff API could not be reached.', { path });
    }

    const body = await readBody(response);
    if (!response.ok) throw errorForStatus(response.status, path, body);
    if (body === null) {
      throw new StaffApiError('contract', 'The staff API returned no JSON payload.', { path });
    }
    return body;
  };
}
