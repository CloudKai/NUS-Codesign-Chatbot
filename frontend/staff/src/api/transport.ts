/**
 * The one same-origin HTTP transport for the real staff preview.
 *
 * Requests are cookie-authenticated (`credentials: "include"`), never cached,
 * and limited to the staff routes the dashboard reads. The Cognito tokens are
 * HttpOnly, so this module reads no token material: `/auth/me` is the only
 * session source, exactly as the backend handoff describes.
 */

import { StaffApiError, type StaffFetch, type StaffResponse } from './errors';
import type {
  ChatCatalogQuery,
  ConversationMessagesQuery,
  ConversationReviewQuery,
  NotebookChatsQuery,
  NotebookReviewQuery,
  ProjectsQuery,
} from './types';

/** Rows per Projects read; the server still caps its own page size. */
export const PROJECT_PAGE_SIZE = 25;

/** Base path of the one bounded, searchable Projects read. */
const PROJECTS_PATH = '/api/v1/professor/projects';

/** Default rows per catalog page, matching the server's own default. */
export const CATALOG_PAGE_SIZE = 25;

/** Hard cap on one catalog page; the server clamps to this too. */
export const CATALOG_PAGE_MAX = 50;

/** Default transcript rows per page, matching the professor messages route. */
export const MESSAGE_PAGE_SIZE = 30;

/** Hard cap on one transcript page; the server clamps to this too. */
export const MESSAGE_LIMIT_MAX = 50;

/**
 * Private route templates for the lecturer chat reads.
 *
 * These paths are **not** published by the pilot edge yet; the edge owner adds
 * exactly these anchored alternatives, so this declaration is the single source
 * of truth for them. Each is one flat `'…'` literal with `{param}` slots — the
 * same shape `STAFF_ROUTES` uses — so the edge contract can read it, substitute
 * each slot with a non-empty segment, and compare the result to the registered
 * FastAPI route. Parameter names mirror the backend routes: the
 * `conversations/{notebook_id}` slot carries the **selected chat** thread ID.
 */
export const PRIVATE_STAFF_ROUTE_TEMPLATES = {
  chatCatalog: '/api/v1/professor/chat-catalog',
  notebookChats: '/api/v1/professor/students/{student_id}/notebooks/{notebook_id}/chats',
  notebookReview: '/api/v1/professor/students/{student_id}/notebooks/{notebook_id}/review',
  conversationMessages:
    '/api/v1/professor/students/{student_id}/conversations/{notebook_id}/messages',
  conversationReview: '/api/v1/professor/students/{student_id}/conversations/{notebook_id}/review',
} as const;

/** The allow-listed lecturer routes this preview reads. Writes are out of scope. */
export const STAFF_ROUTES = {
  session: '/api/v1/auth/me',
  overview: '/api/v1/professor/overview',
  contributors: '/api/v1/professor/contributors',
  followUp: '/api/v1/professor/follow-up',
  projects: `${PROJECTS_PATH}?page=1&page_size=${PROJECT_PAGE_SIZE}`,
  students: '/api/v1/professor/students',
  criticalThinking: '/api/v1/professor/critical-thinking',
  engagement: '/api/v1/professor/engagement',
  researchSummary: '/api/v1/professor/research/summary',
} as const;

/**
 * Build the Projects query string for one read.
 *
 * Every value is encoded with `encodeURIComponent`, so an opaque owner id or a
 * title with a space, slash or question mark can never change the route or add
 * a parameter. The parameter order is fixed, and the default read is byte-for-
 * byte the allow-listed `STAFF_ROUTES.projects` path.
 */
export function projectsPath(query: ProjectsQuery = {}): string {
  const page = Number.isFinite(query.page) && (query.page ?? 0) > 0 ? Math.trunc(query.page as number) : 1;
  const pageSize =
    Number.isFinite(query.pageSize) && (query.pageSize ?? 0) > 0
      ? Math.trunc(query.pageSize as number)
      : PROJECT_PAGE_SIZE;
  const parts = [`page=${encodeURIComponent(String(page))}`, `page_size=${encodeURIComponent(String(pageSize))}`];
  const search = (query.search ?? '').trim();
  if (search) parts.push(`search=${encodeURIComponent(search)}`);
  // Exact public identity only: never a display name or a substring.
  if (query.ownerId) parts.push(`owner_id=${encodeURIComponent(query.ownerId)}`);
  return `${PROJECTS_PATH}?${parts.join('&')}`;
}

/** Truncate a positive finite number, or fall back when it is absent/invalid. */
function positiveInteger(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) && (value ?? 0) > 0 ? Math.trunc(value as number) : fallback;
}

/** One 1-based page plus a page size bounded by the server's own cap. */
function catalogPageQuery(page?: number, pageSize?: number): string[] {
  const size = Math.min(positiveInteger(pageSize, CATALOG_PAGE_SIZE), CATALOG_PAGE_MAX);
  return [`page=${positiveInteger(page, 1)}`, `page_size=${size}`];
}

/**
 * Encode one opaque route or query value without letting it change the request.
 *
 * An empty identity is a programming error rather than a wildcard: requesting
 * `/students//notebooks//chats` would be a different, unintended route.
 */
function encodedValue(value: string, name: string): string {
  if (!value || !value.trim()) {
    throw new StaffApiError('contract', `A staff read needs a ${name}.`, { path: name });
  }
  return encodeURIComponent(value);
}

/** Fill one private route template, encoding every slot as a single segment. */
function fillTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_match, name: string) => encodedValue(values[name] ?? '', name));
}

/**
 * Build one chat-catalog read.
 *
 * The default read is byte-for-byte the declared template plus the same
 * `page` / `page_size` pair the Projects read uses. `owner_id` is an exact
 * public identity, never a display name, and every value is encoded.
 */
export function chatCatalogPath(query: ChatCatalogQuery = {}): string {
  const parts = catalogPageQuery(query.page, query.pageSize);
  const search = (query.search ?? '').trim();
  if (search) parts.push(`search=${encodeURIComponent(search)}`);
  if (query.ownerId) parts.push(`owner_id=${encodeURIComponent(query.ownerId)}`);
  return `${PRIVATE_STAFF_ROUTE_TEMPLATES.chatCatalog}?${parts.join('&')}`;
}

/** Build one lazy notebook-folder read: owner and immutable folder ids only. */
export function notebookChatsPath(query: NotebookChatsQuery): string {
  const path = fillTemplate(PRIVATE_STAFF_ROUTE_TEMPLATES.notebookChats, {
    student_id: query.ownerId,
    notebook_id: query.notebookId,
  });
  return `${path}?${catalogPageQuery(query.page, query.pageSize).join('&')}`;
}

/**
 * Build one selected-chat transcript read.
 *
 * The route's `notebook_id` slot carries the selected chat thread ID, exactly
 * as the professor messages route documents. The cursor stays opaque and is
 * only ever encoded.
 */
export function conversationMessagesPath(query: ConversationMessagesQuery): string {
  const path = fillTemplate(PRIVATE_STAFF_ROUTE_TEMPLATES.conversationMessages, {
    student_id: query.ownerId,
    notebook_id: query.chatId,
  });
  const limit = Math.min(positiveInteger(query.limit, MESSAGE_PAGE_SIZE), MESSAGE_LIMIT_MAX);
  const parts = [`limit=${limit}`];
  if (query.cursor) parts.push(`cursor=${encodeURIComponent(query.cursor)}`);
  return `${path}?${parts.join('&')}`;
}

/** Build one selected-chat review read. */
export function conversationReviewPath(query: ConversationReviewQuery): string {
  return fillTemplate(PRIVATE_STAFF_ROUTE_TEMPLATES.conversationReview, {
    student_id: query.ownerId,
    notebook_id: query.chatId,
  });
}

/**
 * Build one notebook-scoped review read.
 *
 * This is the folder's own review route; it is deliberately a different path
 * from a child chat's review so the two projections can never be confused.
 */
export function notebookReviewPath(query: NotebookReviewQuery): string {
  return fillTemplate(PRIVATE_STAFF_ROUTE_TEMPLATES.notebookReview, {
    student_id: query.ownerId,
    notebook_id: query.notebookId,
  });
}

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

/** One request option: a signal that cancels a read the caller abandoned. */
export interface StaffRequestOptions {
  signal?: AbortSignal;
}

/** The one read function the client and the session bootstrap share. */
export type StaffRequest = (path: string, options?: StaffRequestOptions) => Promise<unknown>;

/**
 * Build a request function bound to one origin.
 *
 * `basePath` stays empty for a same-origin deployment and for the loopback dev
 * proxy; the browser therefore never needs CORS, a token query parameter or a
 * stored credential. A supplied `AbortSignal` is forwarded unchanged, so an
 * abandoned reader cannot keep a superseded person's read alive.
 */
export function createStaffTransport(options: StaffTransportOptions = {}) {
  const fetchImpl: StaffFetch =
    options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init) as unknown as Promise<StaffResponse>);
  const basePath = (options.basePath ?? '').replace(/\/+$/, '');

  return async function requestRead(path: string, requestOptions: StaffRequestOptions = {}): Promise<unknown> {
    let response: StaffResponse;
    try {
      response = await fetchImpl(`${basePath}${path}`, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        ...(requestOptions.signal ? { signal: requestOptions.signal } : {}),
      });
    } catch (error) {
      // A cancelled read is not an outage: keep the abort observable so the
      // caller can tell its own cancellation from a real transport failure.
      const name = typeof error === 'object' && error !== null ? (error as { name?: string }).name : '';
      if (requestOptions.signal?.aborted || name === 'AbortError') throw error;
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
