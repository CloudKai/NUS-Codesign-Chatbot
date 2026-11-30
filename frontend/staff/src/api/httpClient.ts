/**
 * Live staff client for the real preview.
 *
 * One method per section, each an ordinary same-origin GET through the shared
 * transport, adapted to the preview's verified shapes. Nothing here falls back
 * to the synthetic fixture: a refused or unavailable read is an error the shell
 * renders, so a lecturer never mistakes stale demo numbers for their cohort.
 */

import {
  adaptChatCatalog,
  adaptContributorActivity,
  adaptCriticalThinking,
  adaptEngagement,
  adaptFollowUp,
  adaptMessagePage,
  adaptNotebookChats,
  adaptOverviewResponse,
  adaptProjects,
  adaptResearchSummary,
  adaptReviewProjection,
  adaptStudents,
} from './adapters';
import {
  chatCatalogPath,
  conversationMessagesPath,
  conversationReviewPath,
  createStaffTransport,
  notebookChatsPath,
  notebookReviewPath,
  projectsPath,
  STAFF_ROUTES,
  type StaffRequest,
  type StaffTransportOptions,
} from './transport';
import { loadStaffSession, type SessionState } from './session';
import type {
  ChatCatalogQuery,
  ConversationMessagesQuery,
  ConversationReviewQuery,
  NotebookChatsQuery,
  NotebookReviewQuery,
  ProjectsQuery,
  StaffClient,
} from './types';

/** Build the read-only staff client bound to one same-origin transport. */
export function createHttpStaffClient(request: StaffRequest): StaffClient {
  return {
    overview: async () => adaptOverviewResponse(await request(STAFF_ROUTES.overview)),
    contributors: async () => adaptContributorActivity(await request(STAFF_ROUTES.contributors)),
    followUp: async () => adaptFollowUp(await request(STAFF_ROUTES.followUp)),
    // One audited read per distinct owner, search and page; the query is built
    // here so the route allow-list stays explicit.
    projects: async (query?: ProjectsQuery) => adaptProjects(await request(projectsPath(query))),
    chatCatalog: async (query?: ChatCatalogQuery) =>
      adaptChatCatalog(await request(chatCatalogPath(query))),
    notebookChats: async (query: NotebookChatsQuery) =>
      adaptNotebookChats(await request(notebookChatsPath(query))),
    // Selected-chat reads forward the caller's signal, so switching person or
    // chat abandons the previous read instead of letting it land late.
    conversationMessages: async (query: ConversationMessagesQuery) =>
      adaptMessagePage(
        await request(conversationMessagesPath(query), { signal: query.signal }),
      ),
    conversationReview: async (query: ConversationReviewQuery) =>
      adaptReviewProjection(
        await request(conversationReviewPath(query), { signal: query.signal }),
      ),
    notebookReview: async (query: NotebookReviewQuery) =>
      adaptReviewProjection(await request(notebookReviewPath(query), { signal: query.signal })),
    students: async () => adaptStudents(await request(STAFF_ROUTES.students)),
    criticalThinking: async () => adaptCriticalThinking(await request(STAFF_ROUTES.criticalThinking)),
    engagement: async () => adaptEngagement(await request(STAFF_ROUTES.engagement)),
    researchSummary: async () => adaptResearchSummary(await request(STAFF_ROUTES.researchSummary)),
  };
}

export interface StaffApi {
  session(): Promise<SessionState>;
  client: StaffClient;
}

/** Compose the cookie transport, the `/auth/me` bootstrap and the read client. */
export function createStaffApi(options: StaffTransportOptions = {}): StaffApi {
  const request = createStaffTransport(options);
  return {
    session: () => loadStaffSession(request),
    client: createHttpStaffClient(request),
  };
}
