/**
 * Live staff client for the real preview.
 *
 * One method per section, each an ordinary same-origin GET through the shared
 * transport, adapted to the preview's verified shapes. Nothing here falls back
 * to the synthetic fixture: a refused or unavailable read is an error the shell
 * renders, so a lecturer never mistakes stale demo numbers for their cohort.
 */

import {
  adaptContributorActivity,
  adaptCriticalThinking,
  adaptEngagement,
  adaptFollowUp,
  adaptOverviewResponse,
  adaptProjects,
  adaptResearchSummary,
  adaptStudents,
} from './adapters';
import { createStaffTransport, STAFF_ROUTES, type StaffTransportOptions } from './transport';
import { loadStaffSession, type SessionState } from './session';
import type { StaffClient } from './types';

/** Build the read-only staff client bound to one same-origin transport. */
export function createHttpStaffClient(request: (path: string) => Promise<unknown>): StaffClient {
  return {
    overview: async () => adaptOverviewResponse(await request(STAFF_ROUTES.overview)),
    contributors: async () => adaptContributorActivity(await request(STAFF_ROUTES.contributors)),
    followUp: async () => adaptFollowUp(await request(STAFF_ROUTES.followUp)),
    projects: async () => adaptProjects(await request(STAFF_ROUTES.projects)),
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
