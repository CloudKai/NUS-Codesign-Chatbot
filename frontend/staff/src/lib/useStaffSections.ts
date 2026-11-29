/**
 * Lazy, per-section loading of the staff client.
 *
 * Only the active section is fetched, so a lecturer opens Overview without
 * triggering every identifiable roster, project and research read (each of
 * which writes an access-audit row on the server). A section keeps its result
 * until an explicit retry; a tab switch never refetches and never re-audits.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ContributorActivityResponse,
  CriticalThinkingResponse,
  EngagementResponse,
  FollowUpResponse,
  OverviewResponse,
  ProjectsResponse,
  ResearchSummaryResponse,
  StaffClient,
  StudentsResponse,
} from '../api/types';
import type { ViewId } from './views';

export interface SectionDataMap {
  progress: { overview: OverviewResponse; contributors: ContributorActivityResponse };
  students: { students: StudentsResponse; followUp: FollowUpResponse };
  projects: { projects: ProjectsResponse };
  thinking: { thinking: CriticalThinkingResponse };
  participation: { engagement: EngagementResponse; contributors: ContributorActivityResponse };
  research: { research: ResearchSummaryResponse };
}

export type SectionState<K extends ViewId> =
  | { status: 'loading' }
  | { status: 'ready'; data: SectionDataMap[K] }
  | { status: 'error'; error: unknown };

export type StaffSections = { [K in ViewId]?: SectionState<K> };

async function loadSection(client: StaffClient, id: ViewId): Promise<SectionDataMap[ViewId]> {
  switch (id) {
    case 'progress':
      return { overview: await client.overview(), contributors: await client.contributors() };
    case 'students':
      return { students: await client.students(), followUp: await client.followUp() };
    case 'projects':
      return { projects: await client.projects() };
    case 'thinking':
      return { thinking: await client.criticalThinking() };
    case 'participation':
      // The prompt stack rides on the same audited contributors read, so this
      // view loads its own copy instead of depending on Home being visited.
      return { engagement: await client.engagement(), contributors: await client.contributors() };
    case 'research':
      return { research: await client.researchSummary() };
  }
}

/** Track one request per section and ignore any response a retry superseded. */
export function useStaffSections(client: StaffClient, activeId: ViewId) {
  const [sections, setSections] = useState<StaffSections>({});
  const sectionsRef = useRef<StaffSections>(sections);
  sectionsRef.current = sections;
  const tokens = useRef<Partial<Record<ViewId, number>>>({});
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    if (sectionsRef.current[activeId]) return;
    const token = (tokens.current[activeId] ?? 0) + 1;
    tokens.current[activeId] = token;
    setSections((prev) => ({ ...prev, [activeId]: { status: 'loading' } }));
    loadSection(client, activeId)
      .then((data) => {
        if (tokens.current[activeId] !== token) return;
        setSections((prev) => ({ ...prev, [activeId]: { status: 'ready', data } } as StaffSections));
      })
      .catch((error: unknown) => {
        if (tokens.current[activeId] !== token) return;
        setSections((prev) => ({ ...prev, [activeId]: { status: 'error', error } }));
      });
  }, [client, activeId, retryCount]);

  const retry = useCallback((id: ViewId) => {
    setSections((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setRetryCount((count) => count + 1);
  }, []);

  return { sections, retry };
}
