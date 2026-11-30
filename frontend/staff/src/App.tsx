/** Staff shell. Six navigable views over an injected staff client, one lazy read per section. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { StaffClient } from './api/types';
import type { SessionAccount } from './api/session';
import { isStaffApiError } from './api/errors';
import { SideNav } from './components/SideNav';
import type { NavItem } from './components/SideNav';
import { TopBar } from './components/TopBar';
import {
  ParticipationIcon,
  ProgressIcon,
  ProjectsIcon,
  ResearchIcon,
  StudentsIcon,
  ThinkingIcon,
} from './components/Icons';
import { ClassProgressPanel } from './panels/ClassProgressPanel';
import { CriticalThinkingPanel } from './panels/CriticalThinkingPanel';
import { ParticipationPanel } from './panels/ParticipationPanel';
import { LecturerChatCatalog } from './panels/LecturerChatCatalog';
import type {
  CatalogChatSelection,
  CatalogNotebookReviewSelection,
  CatalogOwnerFilter,
} from './panels/LecturerChatCatalog';
import { LecturerChatReader, NotebookReviewOverlay } from './panels/LecturerChatReader';
import type {
  LecturerChatMessagePage,
  LecturerChatReview,
  LoadLecturerChatMessages,
  LoadLecturerChatReview,
  NotebookReviewState,
} from './panels/LecturerChatReader';
import { ResearchPanel } from './panels/ResearchPanel';
import { StudentsPanel } from './panels/StudentsPanel';
import type { ChatsOwner } from './panels/StudentsPanel';
import { SectionStatus } from './components/SectionStatus';
import { weekRangeLabel } from './lib/derive';
import { VIEW_ORDER } from './lib/views';
import type { ViewId } from './lib/views';
import { useStaffSections, type ChatCatalogQueryState } from './lib/useStaffSections';

export type StaffDataSource = 'synthetic' | 'live';

interface AppProps {
  client: StaffClient;
  /** Which client is wired in; controls the disclosure chrome, not the routing. */
  source?: StaffDataSource;
  /** Verified `/auth/me` account for the live entry; null for the synthetic preview. */
  account?: SessionAccount | null;
  /** Called when a staff read reports an expired session, so the shell re-bootstraps. */
  onSignedOut?: () => void;
}

type Theme = 'light' | 'dark';

/** The notebook whose own saved review is open, plus the read's lifecycle. */
interface OpenNotebookReview {
  selection: CatalogNotebookReviewSelection;
  state: NotebookReviewState;
}

/** Where focus belongs once the reader closes. */
type ChatFocusReturn = 'trigger' | 'heading';

/** True only for an element a lecturer could still see and focus. */
function isVisible(element: HTMLElement | null): element is HTMLElement {
  return Boolean(element && element.isConnected && element.closest('[hidden]') === null);
}

/**
 * Focus the first heading inside a shell-owned container.
 *
 * The catalog and the reader are presentation-only components, so the shell
 * makes their heading programmatically focusable at the moment it moves the
 * lecturer into them, instead of asking those panels to grow a focus API.
 */
function focusFirstHeading(container: HTMLElement | null): boolean {
  const heading = container?.querySelector<HTMLElement>('h2');
  if (!heading) return false;
  heading.tabIndex = -1;
  heading.focus();
  return document.activeElement === heading;
}

export default function App({ client, source = 'synthetic', account = null, onSignedOut }: AppProps) {
  const [activeId, setActiveId] = useState<ViewId>('progress');
  const [navOpen, setNavOpen] = useState(true);
  const [theme, setTheme] = useState<Theme>(() =>
    typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  );
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  // One owner scope, one title search and one page; a drill-down replaces the
  // scope rather than stacking a second filter. Shell state, so a reload starts
  // unfiltered and a tab switch keeps the scope.
  const [chatOwner, setChatOwner] = useState<CatalogOwnerFilter | null>(null);
  const [chatSearch, setChatSearch] = useState('');
  const [chatPage, setChatPage] = useState(1);
  const chatQuery = useMemo<ChatCatalogQueryState>(
    () => ({ ownerId: chatOwner?.id ?? null, search: chatSearch, page: chatPage }),
    [chatOwner, chatSearch, chatPage],
  );
  const { sections, retry, wholeClassChatCatalogTotal } = useStaffSections(client, activeId, chatQuery);

  // The selected chat and the notebook review are shell state: the catalog
  // stays mounted (and keeps its open folder) while the reader replaces it.
  const [openChat, setOpenChat] = useState<CatalogChatSelection | null>(null);
  const [notebookReview, setNotebookReview] = useState<OpenNotebookReview | null>(null);
  const catalogRef = useRef<HTMLDivElement>(null);
  const readerRef = useRef<HTMLDivElement>(null);
  const chatTriggerRef = useRef<HTMLElement | null>(null);
  const chatFocusReturnRef = useRef<ChatFocusReturn | null>(null);
  const focusCatalogOnOpenRef = useRef(false);
  const notebookTriggerRef = useRef<HTMLElement | null>(null);
  const notebookControllerRef = useRef<AbortController | null>(null);

  const activeError = sections[activeId]?.status === 'error' ? sections[activeId].error : null;

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem('cdesk-staff-theme', theme);
    } catch {
      // A blocked storage API must not break the preview.
    }
  }, [theme]);

  useEffect(() => {
    if (!activeError || !onSignedOut) return;
    if (isStaffApiError(activeError) && activeError.kind === 'unauthorized') onSignedOut();
  }, [activeError, onSignedOut]);

  /** A notebook review read in flight is cancelled when the shell goes away. */
  useEffect(
    () => () => {
      notebookControllerRef.current?.abort();
      notebookControllerRef.current = null;
    },
    [],
  );

  const progress = sections.progress?.status === 'ready' ? sections.progress.data : null;
  const students = sections.students?.status === 'ready' ? sections.students.data : null;
  const catalogSection = sections.projects;
  const catalog = catalogSection?.status === 'ready' ? catalogSection.data.chatCatalog : null;
  const research = sections.research?.status === 'ready' ? sections.research.data.research : null;

  /** Drill down: replace the scope, drop the search and start at page one. */
  const openChatsForUser = (owner: ChatsOwner) => {
    setChatOwner({ id: owner.id, name: owner.name, type: owner.type });
    setChatSearch('');
    setChatPage(1);
    setOpenChat(null);
    setActiveId('projects');
    focusCatalogOnOpenRef.current = true;
  };

  /** Clear the scope and the typed search, returning to the first full page. */
  const clearChatOwner = () => {
    setChatOwner(null);
    setChatSearch('');
    setChatPage(1);
    setOpenChat(null);
  };

  const changeChatSearch = (value: string) => {
    setChatSearch(value);
    setChatPage(1);
    setOpenChat(null);
  };

  const changeChatPage = (next: number) => {
    setChatPage(Number.isFinite(next) ? Math.max(1, Math.trunc(next)) : 1);
    setOpenChat(null);
  };

  /** Open one saved chat and take the lecturer into the read-only reader. */
  const openChatReader = (selection: CatalogChatSelection) => {
    const active = typeof document === 'undefined' ? null : document.activeElement;
    chatTriggerRef.current = active instanceof HTMLElement ? active : null;
    chatFocusReturnRef.current = null;
    setOpenChat(selection);
  };

  /** Leave the reader, returning focus to the row that opened it when it exists. */
  const closeChatReader = () => {
    chatFocusReturnRef.current = 'trigger';
    setOpenChat(null);
  };

  // A roster drill-down moves focus into the catalog it just opened, so a
  // keyboard user lands on the new scope instead of the roster button.
  useEffect(() => {
    if (!focusCatalogOnOpenRef.current || activeId !== 'projects') return;
    focusCatalogOnOpenRef.current = false;
    focusFirstHeading(catalogRef.current);
  }, [activeId, chatQuery.ownerId]);

  // Opening a chat moves focus to the reader heading, not to the document body.
  useEffect(() => {
    if (!openChat) return;
    focusFirstHeading(readerRef.current);
  }, [openChat]);

  // Closing a chat returns focus to the triggering row, or to the catalog
  // heading when that row is gone.
  useEffect(() => {
    if (openChat) return;
    const target = chatFocusReturnRef.current;
    if (!target) return;
    chatFocusReturnRef.current = null;
    const trigger = chatTriggerRef.current;
    chatTriggerRef.current = null;
    if (target === 'trigger' && isVisible(trigger)) {
      trigger.focus();
      if (document.activeElement === trigger) return;
    }
    focusFirstHeading(catalogRef.current);
  }, [openChat]);

  /**
   * Read the notebook-scoped saved review exactly once per open action.
   *
   * There is no fallback to a child chat's review: an absent notebook review is
   * the overlay's explicit empty state.
   */
  const fetchNotebookReview = (selection: CatalogNotebookReviewSelection) => {
    notebookControllerRef.current?.abort();
    const controller = new AbortController();
    notebookControllerRef.current = controller;
    setNotebookReview({ selection, state: { status: 'loading', review: null } });

    void client
      .notebookReview({
        ownerId: selection.ownerId,
        notebookId: selection.notebookId,
        signal: controller.signal,
      })
      .then((review) => {
        if (controller.signal.aborted) return;
        notebookControllerRef.current = null;
        setNotebookReview({ selection, state: { status: 'ready', review: review ?? null } });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        notebookControllerRef.current = null;
        setNotebookReview({ selection, state: { status: 'error', review: null } });
      });
  };

  const openNotebookReview = (selection: CatalogNotebookReviewSelection) => {
    const active = typeof document === 'undefined' ? null : document.activeElement;
    notebookTriggerRef.current = active instanceof HTMLElement ? active : null;
    fetchNotebookReview(selection);
  };

  const closeNotebookReview = () => {
    notebookControllerRef.current?.abort();
    notebookControllerRef.current = null;
    setNotebookReview(null);
  };

  // Closing the overlay returns focus to its own trigger, never to the page top.
  useEffect(() => {
    if (notebookReview) return;
    const trigger = notebookTriggerRef.current;
    notebookTriggerRef.current = null;
    if (isVisible(trigger)) trigger.focus();
  }, [notebookReview]);

  const loadMessages = useCallback<LoadLecturerChatMessages>(
    (query): Promise<LecturerChatMessagePage> => client.conversationMessages(query),
    [client],
  );
  const loadReview = useCallback<LoadLecturerChatReview>(
    (query): Promise<LecturerChatReview | null> => client.conversationReview(query),
    [client],
  );

  const items: NavItem[] = [
    { id: 'progress', label: 'Class progress', icon: <ProgressIcon /> },
    {
      id: 'students',
      label: 'Students',
      icon: <StudentsIcon />,
      count: students ? String(students.students.total) : undefined,
    },
    {
      id: 'projects',
      label: 'Chats & notebooks',
      icon: <ProjectsIcon />,
      count: wholeClassChatCatalogTotal === null ? undefined : String(wholeClassChatCatalogTotal),
    },
    { id: 'thinking', label: 'Critical thinking', icon: <ThinkingIcon /> },
    { id: 'participation', label: 'Participation', icon: <ParticipationIcon /> },
    {
      id: 'research',
      label: 'Research',
      icon: <ResearchIcon />,
      count: research ? String(research.active_observations) : undefined,
    },
  ];

  const cohortRange = progress
    ? weekRangeLabel(progress.contributors.weeks)
    : sections.progress?.status === 'error'
      ? 'Contributor weeks unavailable'
      : 'Loading weeks…';

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const focusedIndex = tabRefs.current.findIndex((node) => node === document.activeElement);
    const current = focusedIndex === -1 ? VIEW_ORDER.indexOf(activeId) : focusedIndex;
    let next = current;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (current + 1) % VIEW_ORDER.length;
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (current - 1 + VIEW_ORDER.length) % VIEW_ORDER.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = VIEW_ORDER.length - 1;
    else return;
    event.preventDefault();
    setActiveId(VIEW_ORDER[next]);
    tabRefs.current[next]?.focus();
  };

  const isHidden = (id: ViewId) => activeId !== id;

  const catalogStatus = catalogSection?.status === 'error' ? 'error' : catalog ? 'ready' : 'loading';
  const readerOpen = openChat !== null;

  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <TopBar
        source={source}
        account={account}
        navOpen={navOpen}
        onToggleNav={() => setNavOpen((value) => !value)}
        theme={theme}
        onToggleTheme={() => setTheme((value) => (value === 'dark' ? 'light' : 'dark'))}
      />
      <div
        className={`grid min-h-[calc(100vh-var(--header-height))] min-w-0 ${
          navOpen ? 'grid-cols-[236px_minmax(0,1fr)] max-[900px]:block' : 'grid-cols-[minmax(0,1fr)]'
        }`}
      >
        {navOpen ? (
          <SideNav
            items={items}
            activeId={activeId}
            onSelect={(id) => setActiveId(id)}
            tabRefs={tabRefs}
            onKeyDown={onTabKeyDown}
            cohortSize={progress ? progress.overview.students : null}
            cohortRange={cohortRange}
          />
        ) : null}

        <main
          id="main"
          tabIndex={-1}
          className="flex min-w-0 flex-col gap-6 p-5 focus:outline-none max-[900px]:gap-4 max-[900px]:p-4"
        >
          {progress ? (
            <ClassProgressPanel
              overview={progress.overview}
              contributors={progress.contributors}
              hidden={isHidden('progress')}
              onOpenStudents={() => setActiveId('students')}
            />
          ) : (
            <SectionStatus
              id="progress"
              hidden={isHidden('progress')}
              state={sections.progress}
              onRetry={() => retry('progress')}
            />
          )}

          {students ? (
            <StudentsPanel
              students={students.students.students}
              total={students.students.total}
              followUp={students.followUp.rows}
              thresholdDays={students.followUp.threshold_days}
              hidden={isHidden('students')}
              onOpenChatsForUser={openChatsForUser}
            />
          ) : (
            <SectionStatus
              id="students"
              hidden={isHidden('students')}
              state={sections.students}
              onRetry={() => retry('students')}
            />
          )}

          <div ref={catalogRef} className="min-w-0">
            <LecturerChatCatalog
              rows={catalog?.rows ?? []}
              total={catalog?.total ?? 0}
              page={catalog?.page ?? chatPage}
              pageCount={catalog?.page_count ?? 1}
              hidden={isHidden('projects') || readerOpen}
              search={chatSearch}
              onSearchChange={changeChatSearch}
              onPageChange={changeChatPage}
              ownerFilter={chatOwner}
              onClearOwnerFilter={chatOwner ? clearChatOwner : undefined}
              status={catalogStatus}
              onRetryCatalog={() => retry('projects')}
              loadNotebookChats={(request) =>
                client.notebookChats({
                  ownerId: request.ownerId,
                  notebookId: request.notebookId,
                  page: request.page,
                })
              }
              onOpenChat={openChatReader}
              onOpenNotebookReview={openNotebookReview}
            />
          </div>

          {openChat ? (
            <div ref={readerRef} className="flex min-w-0 flex-col gap-4">
              <div className="flex flex-wrap items-center gap-[5px]">
                <button
                  type="button"
                  className="inline-flex items-center rounded-[7px] border border-line bg-surface px-2.5 py-[6px] text-[12.5px] font-[550] text-ink hover:bg-tint"
                  onClick={closeChatReader}
                >
                  Back to chats and notebooks
                </button>
              </div>
              <LecturerChatReader
                ownerId={openChat.ownerId}
                ownerName={openChat.ownerName}
                ownerType={openChat.ownerType}
                chatId={openChat.chatId}
                chatTitle={openChat.title}
                notebookTitle={openChat.notebookTitle}
                currentStage={openChat.currentStage}
                hidden={isHidden('projects')}
                loadMessages={loadMessages}
                loadReview={loadReview}
              />
            </div>
          ) : null}

          {sections.thinking?.status === 'ready' ? (
            <CriticalThinkingPanel thinking={sections.thinking.data.thinking} hidden={isHidden('thinking')} />
          ) : (
            <SectionStatus
              id="thinking"
              hidden={isHidden('thinking')}
              state={sections.thinking}
              onRetry={() => retry('thinking')}
            />
          )}

          {sections.participation?.status === 'ready' ? (
            <ParticipationPanel
              engagement={sections.participation.data.engagement}
              weeks={sections.participation.data.contributors.weeks}
              promptIntents={sections.participation.data.contributors.prompt_intents ?? null}
              hidden={isHidden('participation')}
            />
          ) : (
            <SectionStatus
              id="participation"
              hidden={isHidden('participation')}
              state={sections.participation}
              onRetry={() => retry('participation')}
            />
          )}

          {sections.research?.status === 'ready' ? (
            <ResearchPanel research={sections.research.data.research} hidden={isHidden('research')} />
          ) : (
            <SectionStatus
              id="research"
              hidden={isHidden('research')}
              state={sections.research}
              onRetry={() => retry('research')}
            />
          )}
        </main>
      </div>

      {notebookReview ? (
        <NotebookReviewOverlay
          open
          notebookTitle={notebookReview.selection.title}
          state={notebookReview.state}
          onClose={closeNotebookReview}
          onRetry={() => fetchNotebookReview(notebookReview.selection)}
        />
      ) : null}
    </>
  );
}
