/**
 * Injected local client for the synthetic staff preview.
 *
 * It returns synthetic fixtures behind the same async method names and payload
 * shapes as the protected lecturer API. It performs no network request and is
 * not an authentication boundary; the shell labels it as synthetic throughout.
 * The live client lives in `httpClient.ts` and never imports this module.
 *
 * The catalog and folder reads apply the same narrowing the server applies —
 * exact public owner, title search over the folder and its children, newest
 * activity first, then one clamped page — so the preview can never show a count
 * that disagrees with the list it opens. Transcript and review reads are scoped
 * to the exact owner and selected chat, and a folder review is read only from
 * the folder's own saved projection.
 */
import {
  SYNTHETIC_CHAT_CATALOG,
  SYNTHETIC_CONTRIBUTORS,
  SYNTHETIC_CONVERSATIONS,
  SYNTHETIC_CONVERSATION_OWNERS,
  SYNTHETIC_CRITICAL_THINKING,
  SYNTHETIC_ENGAGEMENT,
  SYNTHETIC_FOLLOW_UP,
  SYNTHETIC_NOTEBOOK_CHATS,
  SYNTHETIC_NOTEBOOK_REVIEWS,
  SYNTHETIC_OVERVIEW,
  SYNTHETIC_PROJECTS,
  SYNTHETIC_RESEARCH,
  SYNTHETIC_STUDENTS,
} from './fixture';
import { StaffApiError } from './errors';
import {
  CATALOG_PAGE_MAX,
  CATALOG_PAGE_SIZE,
  MESSAGE_LIMIT_MAX,
  MESSAGE_PAGE_SIZE,
  notebookChatsPath,
  PROJECT_PAGE_SIZE,
} from './transport';
import type {
  ChatCatalogQuery,
  ConversationMessagesQuery,
  ConversationReviewQuery,
  LecturerChatCatalogResponse,
  LecturerChatsResponse,
  NotebookChatsQuery,
  NotebookReviewQuery,
  ProfessorMessagePage,
  ProfessorReviewProjection,
  ProfessorTranscriptMessage,
  ProjectsQuery,
  ProjectsResponse,
  StaffClient,
  StaffProjectRow,
} from './types';

const resolved = <T,>(value: T): Promise<T> => Promise.resolve(structuredClone(value));

/** Parse a saved timestamp for ordering; unknown or unparsable values sort last. */
function savedTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/** Newest first, undated last, ties by title then notebook id: the server rule. */
function compareProjects(a: StaffProjectRow, b: StaffProjectRow): number {
  const aTime = savedTime(a.last_saved_contribution);
  const bTime = savedTime(b.last_saved_contribution);
  if (aTime !== null && bTime !== null && aTime !== bTime) return bTime - aTime;
  if (aTime === null && bTime !== null) return 1;
  if (aTime !== null && bTime === null) return -1;
  const byTitle = a.title.toLowerCase().localeCompare(b.title.toLowerCase());
  return byTitle !== 0 ? byTitle : a.notebook_id.localeCompare(b.notebook_id);
}

/** One ordered, filtered page of the synthetic projects, mirroring the API. */
function projectPage(query: ProjectsQuery = {}): ProjectsResponse {
  const ownerId = query.ownerId ?? null;
  const search = (query.search ?? '').trim().toLowerCase();
  const pageSize =
    Number.isFinite(query.pageSize) && (query.pageSize ?? 0) > 0
      ? Math.min(Math.trunc(query.pageSize as number), 50)
      : PROJECT_PAGE_SIZE;

  const matching = SYNTHETIC_PROJECTS.rows.filter(
    (row) =>
      (ownerId === null || row.owner_student_id === ownerId) &&
      (search === '' || row.title.toLowerCase().includes(search)),
  ).sort(compareProjects);
  const total = matching.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(
    Math.max(1, Number.isFinite(query.page) ? Math.trunc(query.page as number) : 1),
    pageCount,
  );

  return {
    rows: matching.slice((page - 1) * pageSize, page * pageSize),
    total,
    page,
    page_size: pageSize,
    page_count: pageCount,
  };
}

/** One clamped 1-based page and page size, exactly as the server computes it. */
function pageBounds(
  count: number,
  page: number | undefined,
  pageSize: number | undefined,
): { page: number; pageSize: number; pageCount: number } {
  const size = Math.min(
    Number.isFinite(pageSize) && (pageSize ?? 0) > 0
      ? Math.trunc(pageSize as number)
      : CATALOG_PAGE_SIZE,
    CATALOG_PAGE_MAX,
  );
  const pageCount = Math.max(1, Math.ceil(count / size));
  const number = Math.min(
    Math.max(1, Number.isFinite(page) ? Math.trunc(page as number) : 1),
    pageCount,
  );
  return { page: number, pageSize: size, pageCount };
}

/** Every chat title inside a folder, used by the server-side title search. */
function childTitles(notebookId: string): string[] {
  return (SYNTHETIC_NOTEBOOK_CHATS[notebookId] ?? []).map((chat) => chat.title.toLowerCase());
}

/** One filtered, ordered page of top-level catalog rows, mirroring the API. */
function catalogPage(query: ChatCatalogQuery = {}): LecturerChatCatalogResponse {
  const ownerId = (query.ownerId ?? '').trim();
  const needle = (query.search ?? '').trim().toLowerCase();
  const matching = SYNTHETIC_CHAT_CATALOG.rows.filter(
    (row) =>
      (ownerId === '' || row.owner_id === ownerId) &&
      (needle === '' ||
        row.title.toLowerCase().includes(needle) ||
        childTitles(row.id).some((title) => title.includes(needle))),
  );
  const { page, pageSize, pageCount } = pageBounds(matching.length, query.page, query.pageSize);
  return {
    rows: matching.slice((page - 1) * pageSize, page * pageSize),
    total: matching.length,
    page,
    page_size: pageSize,
    page_count: pageCount,
  };
}

/** The typed 404 the routes answer for a wrong owner, stranger or bad id. */
function notFound(path: string): StaffApiError {
  return new StaffApiError('http', 'Staff request failed with status 404.', { status: 404, path });
}

/** The transcript route's answer to an unusable keyset cursor. */
function badCursor(path: string): StaffApiError {
  return new StaffApiError('http', 'Staff request failed with status 400.', { status: 400, path });
}

/** Fail an abandoned read the way a real aborted fetch does. */
function assertNotAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException('The read was aborted.', 'AbortError');
}

/** Encode one transcript keyset cursor exactly as the backend does. */
function encodeCursor(message: ProfessorTranscriptMessage): string {
  const payload = JSON.stringify({ t: message.created_at ?? '', i: message.id });
  return btoa(payload).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Decode one transcript cursor; an unusable value is the route's 400. */
function decodeCursor(cursor: string, path: string): { createdAt: string; id: string } {
  try {
    const padded = cursor.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(cursor.length / 4) * 4, '=');
    const payload = JSON.parse(atob(padded)) as { t?: unknown; i?: unknown };
    if (typeof payload.t !== 'string' || typeof payload.i !== 'string' || !payload.t || !payload.i) {
      throw new Error('invalid cursor');
    }
    return { createdAt: payload.t, id: payload.i };
  } catch {
    throw badCursor(path);
  }
}

/** One folder's chats when this owner really has that folder, else a 404. */
function folderRows(query: NotebookChatsQuery): LecturerChatsResponse {
  const folder = SYNTHETIC_CHAT_CATALOG.rows.find(
    (row) => row.id === query.notebookId && row.kind === 'notebook',
  );
  if (!folder || folder.owner_id !== query.ownerId) throw notFound(notebookChatsPath(query));

  const rows = SYNTHETIC_NOTEBOOK_CHATS[query.notebookId] ?? [];
  const { page, pageSize, pageCount } = pageBounds(rows.length, query.page, query.pageSize);
  return {
    rows: rows.slice((page - 1) * pageSize, page * pageSize),
    total: rows.length,
    page,
    page_size: pageSize,
    page_count: pageCount,
  };
}

/** True when this public owner really owns the selected chat. */
function ownsChat(ownerId: string, chatId: string): boolean {
  return SYNTHETIC_CONVERSATION_OWNERS[chatId] === ownerId;
}

/** One newest-first transcript page, ascending inside the page, with a cursor. */
function transcriptPage(query: ConversationMessagesQuery): ProfessorMessagePage {
  assertNotAborted(query.signal);
  const conversation = SYNTHETIC_CONVERSATIONS[query.chatId];
  if (!conversation || !ownsChat(query.ownerId, query.chatId)) {
    throw notFound(`/api/v1/professor/students/${query.ownerId}/conversations/${query.chatId}/messages`);
  }
  const limit = Math.min(
    Number.isFinite(query.limit) && (query.limit ?? 0) > 0 ? Math.trunc(query.limit as number) : MESSAGE_PAGE_SIZE,
    MESSAGE_LIMIT_MAX,
  );
  const messages = conversation.messages;
  let end = messages.length;
  if (query.cursor) {
    const cursor = decodeCursor(query.cursor, 'cursor');
    const index = messages.findIndex(
      (message) => message.id === cursor.id && (message.created_at ?? '') === cursor.createdAt,
    );
    // An unknown cursor is a contract break, not a silent restart from the top.
    if (index < 0) throw badCursor('cursor');
    end = index;
  }
  const start = Math.max(0, end - limit);
  return {
    notebook: conversation.review.notebook,
    messages: messages.slice(start, end),
    next_cursor: start > 0 ? encodeCursor(messages[start]) : null,
  };
}

/** The saved review projection for the selected chat, empty when unsaved. */
function chatReview(query: ConversationReviewQuery): ProfessorReviewProjection {
  assertNotAborted(query.signal);
  const conversation = SYNTHETIC_CONVERSATIONS[query.chatId];
  if (!conversation || !ownsChat(query.ownerId, query.chatId)) {
    throw notFound(`/api/v1/professor/students/${query.ownerId}/conversations/${query.chatId}/review`);
  }
  return conversation.review;
}

/** The folder's own saved review; a chat id is never accepted here. */
function notebookReview(query: NotebookReviewQuery): ProfessorReviewProjection {
  assertNotAborted(query.signal);
  const folder = SYNTHETIC_CHAT_CATALOG.rows.find(
    (row) => row.id === query.notebookId && row.kind === 'notebook',
  );
  if (!folder || folder.owner_id !== query.ownerId) throw notFound('notebook review');
  return SYNTHETIC_NOTEBOOK_REVIEWS[query.notebookId];
}

/** Build the local synthetic client used by the preview and its tests. */
export function createSyntheticStaffClient(): StaffClient {
  return {
    overview: () => resolved(SYNTHETIC_OVERVIEW),
    contributors: () => resolved(SYNTHETIC_CONTRIBUTORS),
    followUp: () => resolved(SYNTHETIC_FOLLOW_UP),
    projects: (query) => resolved(projectPage(query)),
    chatCatalog: async (query) => structuredClone(catalogPage(query)),
    notebookChats: async (query) => structuredClone(folderRows(query)),
    conversationMessages: async (query) => structuredClone(transcriptPage(query)),
    conversationReview: async (query) => structuredClone(chatReview(query)),
    notebookReview: async (query) => structuredClone(notebookReview(query)),
    students: () => resolved(SYNTHETIC_STUDENTS),
    criticalThinking: () => resolved(SYNTHETIC_CRITICAL_THINKING),
    engagement: () => resolved(SYNTHETIC_ENGAGEMENT),
    researchSummary: () => resolved(SYNTHETIC_RESEARCH),
  };
}
