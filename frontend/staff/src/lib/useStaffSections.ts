/**
 * Lazy, per-section loading of the staff client.
 *
 * Only the active section is fetched, so a lecturer opens Overview without
 * triggering every identifiable roster, chat and research read (each of which
 * writes an access-audit row on the server). A section keeps its result until
 * an explicit retry; a tab switch never refetches and never re-audits.
 *
 * Chats and notebooks is the exception: its result is cached per exact read,
 * keyed by owner scope, title search and page. A different person, a different
 * search or a different page is a different result, so a scope change can never
 * serve the previous person's rows, and returning to a scope already read is a
 * cache hit rather than a second audited read.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  LecturerChatCatalogResponse,
  ContributorActivityResponse,
  CriticalThinkingResponse,
  EngagementResponse,
  FollowUpResponse,
  OverviewResponse,
  ResearchSummaryResponse,
  StaffClient,
  StudentsResponse,
} from '../api/types';
import type { ViewId } from './views';

export interface SectionDataMap {
  progress: { overview: OverviewResponse; contributors: ContributorActivityResponse };
  students: { students: StudentsResponse; followUp: FollowUpResponse };
  projects: { chatCatalog: LecturerChatCatalogResponse };
  thinking: { thinking: CriticalThinkingResponse };
  participation: { engagement: EngagementResponse; contributors: ContributorActivityResponse };
  research: { research: ResearchSummaryResponse };
}

export type SectionState<K extends ViewId> =
  | { status: 'loading' }
  | { status: 'ready'; data: SectionDataMap[K] }
  | { status: 'error'; error: unknown };

export type StaffSections = { [K in ViewId]?: SectionState<K> };

/** The exact Chats and notebooks read the shell has open. */
export interface ChatCatalogQueryState {
  /** Exact public owner identity; null is the whole class. */
  ownerId: string | null;
  /** Server title search; empty is no search. */
  search: string;
  /** 1-based server page of catalog groups. */
  page: number;
}

/** The unfiltered first page: what the navigation opens and the badge counts. */
export const UNFILTERED_CHAT_CATALOG_QUERY: ChatCatalogQueryState = {
  ownerId: null,
  search: '',
  page: 1,
};

/** Stable cache key: one owner scope, search and page per catalog result. */
export function chatCatalogSectionKey(query: ChatCatalogQueryState): string {
  const page = Math.max(1, Math.trunc(query.page) || 1);
  return `chat-catalog|${query.ownerId ?? ''}|${query.search.trim()}|${page}`;
}

function keyFor(id: ViewId, chatQuery: ChatCatalogQueryState): string {
  return id === 'projects' ? chatCatalogSectionKey(chatQuery) : id;
}

async function loadSection(
  client: StaffClient,
  id: ViewId,
  chatQuery: ChatCatalogQueryState,
): Promise<SectionDataMap[ViewId]> {
  switch (id) {
    case 'progress':
      return { overview: await client.overview(), contributors: await client.contributors() };
    case 'students':
      return { students: await client.students(), followUp: await client.followUp() };
    case 'projects':
      return {
        chatCatalog: await client.chatCatalog({
          ownerId: chatQuery.ownerId,
          search: chatQuery.search.trim(),
          page: chatQuery.page,
        }),
      };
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

/** Track one request per cache key and ignore any response a retry superseded. */
export function useStaffSections(
  client: StaffClient,
  activeId: ViewId,
  chatQuery: ChatCatalogQueryState = UNFILTERED_CHAT_CATALOG_QUERY,
) {
  const [results, setResults] = useState<Record<string, SectionState<ViewId>>>({});
  const resultsRef = useRef<Record<string, SectionState<ViewId>>>(results);
  resultsRef.current = results;
  const tokens = useRef<Record<string, number>>({});
  const activeKeys = useRef<Partial<Record<ViewId, string>>>({});
  const [retryCount, setRetryCount] = useState(0);

  const activeKey = keyFor(activeId, chatQuery);
  activeKeys.current[activeId] = activeKey;
  const unfilteredKey = chatCatalogSectionKey(UNFILTERED_CHAT_CATALOG_QUERY);

  useEffect(() => {
    const targets: Array<{ key: string; id: ViewId; query: ChatCatalogQueryState }> = [
      { key: activeKey, id: activeId, query: chatQuery },
    ];
    // A narrowed catalog read still needs the whole-class total for the
    // navigation badge, so the unfiltered first page is fetched once and kept.
    if (activeId === 'projects' && activeKey !== unfilteredKey) {
      targets.push({ key: unfilteredKey, id: 'projects', query: UNFILTERED_CHAT_CATALOG_QUERY });
    }

    for (const target of targets) {
      if (resultsRef.current[target.key]) continue;
      const token = (tokens.current[target.key] ?? 0) + 1;
      tokens.current[target.key] = token;
      setResults((prev) =>
        prev[target.key]?.status === 'loading' ? prev : { ...prev, [target.key]: { status: 'loading' } },
      );
      loadSection(client, target.id, target.query)
        .then((data) => {
          if (tokens.current[target.key] !== token) return;
          setResults((prev) => ({ ...prev, [target.key]: { status: 'ready', data } } as Record<
            string,
            SectionState<ViewId>
          >));
        })
        .catch((error: unknown) => {
          if (tokens.current[target.key] !== token) return;
          setResults((prev) => ({ ...prev, [target.key]: { status: 'error', error } }));
        });
    }
  }, [client, activeId, activeKey, unfilteredKey, chatQuery, retryCount]);

  /** Drop one cached read and let the effect refetch exactly that read. */
  const retry = useCallback((id: ViewId) => {
    const key = activeKeys.current[id] ?? id;
    setResults((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setRetryCount((count) => count + 1);
  }, []);

  const chatCatalogState = results[chatCatalogSectionKey(chatQuery)] as
    | SectionState<'projects'>
    | undefined;
  const unfilteredState = results[unfilteredKey] as SectionState<'projects'> | undefined;

  const sections: StaffSections = {
    progress: results.progress as SectionState<'progress'> | undefined,
    students: results.students as SectionState<'students'> | undefined,
    projects: chatCatalogState,
    thinking: results.thinking as SectionState<'thinking'> | undefined,
    participation: results.participation as SectionState<'participation'> | undefined,
    research: results.research as SectionState<'research'> | undefined,
  };

  // The navigation count answers "how much saved chat work exists in the
  // class", never "how many rows match the filter on screen".
  const wholeClassChatCatalogTotal =
    unfilteredState?.status === 'ready'
      ? unfilteredState.data.chatCatalog.total
      : chatQuery.ownerId === null && chatQuery.search.trim() === '' && chatCatalogState?.status === 'ready'
        ? chatCatalogState.data.chatCatalog.total
        : null;

  return { sections, retry, wholeClassChatCatalogTotal };
}
