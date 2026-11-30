/**
 * Chats and notebooks: a read-only catalog of saved chats, grouped by the
 * notebook folder they were saved in, or listed on their own.
 *
 * Presentation only. The shell owns the catalog read (owner scope, title
 * search, pagination) and passes the exact page it loaded; this component
 * never calls production code. Notebook chats are loaded lazily through an
 * injected callback, and opening a chat or a notebook review is reported
 * through callbacks so the shell can mount the reader.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { Panel } from '../components/Panel';
import { formatDay } from '../lib/derive';
import './panels.css';
import './lecturerChatCatalog.css';

/** Whether the catalog row belongs to a signed-up student or an unclaimed guest. */
export type CatalogOwnerType = 'student' | 'guest';

/** A top-level catalog row is either a real notebook folder or a standalone chat. */
export type CatalogRowKind = 'notebook' | 'standalone';

/**
 * One top-level row of `GET /api/v1/professor/chat-catalog`.
 *
 * `current_stage` is sent for standalone chats only; a notebook folder has no
 * single stage. `chat_count` is the number of selectable chats the folder
 * contains, or one for a standalone chat.
 */
export interface ChatCatalogRow {
  id: string;
  kind: CatalogRowKind;
  title: string;
  owner_id: string;
  owner_name: string;
  owner_type: CatalogOwnerType;
  last_active: string | null;
  chat_count: number;
  current_stage: string | null;
}

/** One chat inside a notebook, from the lazy notebook-chats read. */
export interface NotebookChatRow {
  id: string;
  title: string;
  current_stage: string | null;
  last_active: string | null;
  is_original: boolean;
}

/** The page envelope both catalog reads share. */
export interface NotebookChatsResponse {
  rows: NotebookChatRow[];
  total: number;
  page: number;
  page_size: number;
  page_count: number;
}

/** The exact scope of a lazy notebook-chats request. */
export interface NotebookChatsRequest {
  ownerId: string;
  notebookId: string;
  page: number;
}

/** Injected lazy read; the shell adapts it to the same-origin staff client. */
export type LoadNotebookChats = (request: NotebookChatsRequest) => Promise<NotebookChatsResponse>;

/** The single owner the catalog can be narrowed to; `id` is the public person id. */
export interface CatalogOwnerFilter {
  id: string;
  name: string;
  type: CatalogOwnerType;
}

/** The exact chat the shell should open in the read-only reader. */
export interface CatalogChatSelection {
  ownerId: string;
  chatId: string;
  title: string;
  /** Safe owner display name, carried so the reader header never re-guesses it. */
  ownerName: string;
  ownerType: CatalogOwnerType;
  /** Parent notebook title; null for a standalone chat. */
  notebookTitle: string | null;
  /** The chat's current stage at open time; null means not recorded. */
  currentStage: string | null;
}

/** The notebook whose own saved review the shell should open. */
export interface CatalogNotebookReviewSelection {
  ownerId: string;
  notebookId: string;
  title: string;
}

/** The catalog scope the shell actually loaded, used to keep stale rows out. */
export interface CatalogDataScope {
  owner_id: string | null;
  search: string;
  page: number;
}

export type CatalogStatus = 'ready' | 'loading' | 'error';

export interface LecturerChatCatalogProps {
  rows: ChatCatalogRow[];
  total: number;
  page: number;
  pageCount: number;
  hidden: boolean;
  /** Controlled server title search. */
  search: string;
  onSearchChange: (search: string) => void;
  onPageChange: (page: number) => void;
  /** Active owner scope; absent or null means the whole class. */
  ownerFilter?: CatalogOwnerFilter | null;
  onClearOwnerFilter?: () => void;
  /** Lifecycle of the catalog read; the toolbar stays mounted in every state. */
  status?: CatalogStatus;
  /** When supplied, rows whose scope differs from the current one are hidden. */
  dataScope?: CatalogDataScope | null;
  onRetryCatalog?: () => void;
  loadNotebookChats: LoadNotebookChats;
  onOpenChat: (selection: CatalogChatSelection) => void;
  onOpenNotebookReview: (selection: CatalogNotebookReviewSelection) => void;
}

/** One open folder's lazy read, tagged with the request that produced it. */
type ChildrenState =
  | { status: 'loading'; page: number }
  | { status: 'error'; page: number }
  | { status: 'ready'; page: number; response: NotebookChatsResponse };

interface OpenNotebook {
  id: string;
  ownerId: string;
  scopeKey: string;
}

const OWNER_TYPE_LABELS: Record<CatalogOwnerType, string> = {
  student: 'Student',
  guest: 'Guest',
};

/** Readable tag for a known owner type; an unknown type gets no tag. */
function ownerTypeLabel(type: CatalogOwnerType | null | undefined): string | null {
  if (type === 'student' || type === 'guest') return OWNER_TYPE_LABELS[type];
  return null;
}

/** Saved activity as a short day, with an explicit absence instead of a dash. */
function lastActiveLabel(value: string | null): string {
  return value ? formatDay(value) : 'No saved date';
}

/** Chat-count wording for one notebook folder. */
function chatCountLabel(count: number): string {
  return count === 1 ? '1 chat' : `${count} chats`;
}

export function LecturerChatCatalog({
  rows,
  total,
  page,
  pageCount,
  hidden,
  search,
  onSearchChange,
  onPageChange,
  ownerFilter = null,
  onClearOwnerFilter,
  status = 'ready',
  dataScope = null,
  onRetryCatalog,
  loadNotebookChats,
  onOpenChat,
  onOpenNotebookReview,
}: LecturerChatCatalogProps) {
  const baseId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [open, setOpen] = useState<OpenNotebook | null>(null);
  const [children, setChildren] = useState<ChildrenState | null>(null);
  const requestSeq = useRef(0);
  // A new owner, title search or page is a different list: the previously
  // opened folder and its chats must not survive into the new scope.
  const scopeKey = JSON.stringify([ownerFilter?.id ?? null, search.trim(), page]);

  useEffect(() => {
    requestSeq.current += 1;
    setOpen(null);
    setChildren(null);
  }, [scopeKey]);

  const visibleChildren = open && open.scopeKey === scopeKey ? children : null;

  // The shell reports the exact scope the loaded rows answer. Rows from a
  // different person, search or page are never rendered under this toolbar.
  const stale =
    dataScope !== null &&
    (dataScope.owner_id !== (ownerFilter?.id ?? null) ||
      dataScope.search.trim() !== search.trim() ||
      dataScope.page !== page);
  const showRows = status === 'ready' && !stale;
  const currentPage = Math.max(1, Math.trunc(page));
  const lastPage = Math.max(1, Math.trunc(pageCount));

  const loadChildren = (row: ChatCatalogRow, pageNumber: number) => {
    const seq = ++requestSeq.current;
    setChildren({ status: 'loading', page: pageNumber });
    loadNotebookChats({ ownerId: row.owner_id, notebookId: row.id, page: pageNumber })
      .then((response) => {
        if (seq !== requestSeq.current) return;
        setChildren({ status: 'ready', page: pageNumber, response });
      })
      .catch(() => {
        if (seq !== requestSeq.current) return;
        setChildren({ status: 'error', page: pageNumber });
      });
  };

  const toggleFolder = (row: ChatCatalogRow) => {
    const alreadyOpen = open !== null && open.id === row.id && open.ownerId === row.owner_id;
    if (alreadyOpen) {
      requestSeq.current += 1;
      setOpen(null);
      setChildren(null);
      return;
    }
    requestSeq.current += 1;
    setOpen({ id: row.id, ownerId: row.owner_id, scopeKey });
    setChildren(null);
    loadChildren(row, 1);
  };

  const folderBody = (row: ChatCatalogRow) => {
    const state = visibleChildren;
    if (!state) return null;
    if (state.status === 'loading') {
      return (
        <p role="status" className="lcc-status">
          Loading chats…
        </p>
      );
    }
    if (state.status === 'error') {
      return (
        <div className="lcc-folder-status">
          <p className="lcc-status">Chats didn’t load.</p>
          <button
            type="button"
            className="lcc-retry"
            aria-label={`Retry loading chats in ${row.title}`}
            onClick={() => loadChildren(row, state.page)}
          >
            Retry
          </button>
        </div>
      );
    }
    const response = state.response;
    if (response.rows.length === 0) {
      return <p className="lcc-status">No chats yet</p>;
    }
    return (
      <>
        <ul className="lcc-chats" aria-label={`Chats in ${row.title}`}>
          {response.rows.map((chat) => (
            <li key={chat.id}>
              <button
                type="button"
                className="lcc-chat"
                aria-label={`Open chat: ${chat.title}, stage ${chat.current_stage ?? 'not recorded'}`}
                onClick={() =>
                  onOpenChat({
                    ownerId: row.owner_id,
                    chatId: chat.id,
                    title: chat.title,
                    ownerName: row.owner_name,
                    ownerType: row.owner_type,
                    notebookTitle: row.title,
                    currentStage: chat.current_stage,
                  })
                }
              >
                <span className="lcc-chat-title">{chat.title}</span>
                {chat.is_original ? <span className="lcc-tag">Original chat</span> : null}
                <span className="lcc-chat-stage">
                  {chat.current_stage ?? <span className="lcc-muted">Not recorded</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {response.page_count > 1 ? (
          <div className="lcc-child-pager">
            <span className="lcc-page">
              Page {response.page} of {response.page_count}
            </span>
            <div className="lcc-page-actions">
              <button
                type="button"
                className="lcc-page-button"
                aria-label={`Previous chats page in ${row.title}`}
                disabled={response.page <= 1}
                onClick={() => loadChildren(row, response.page - 1)}
              >
                Previous
              </button>
              <button
                type="button"
                className="lcc-page-button"
                aria-label={`Next chats page in ${row.title}`}
                disabled={response.page >= response.page_count}
                onClick={() => loadChildren(row, response.page + 1)}
              >
                Next
              </button>
            </div>
          </div>
        ) : null}
      </>
    );
  };

  const emptyCopy = search.trim()
    ? `No chats or notebooks match “${search.trim()}”.`
    : ownerFilter
      ? `No chats or notebooks for ${ownerFilter.name}.`
      : 'No chats or notebooks yet.';

  const rowList = (
    <ul className="lcc-list" aria-label="Chats and notebooks">
        {rows.map((row, index) => {
          const typeTag = ownerTypeLabel(row.owner_type);
          const isNotebook = row.kind === 'notebook';
          const isOpen = Boolean(open && open.id === row.id && open.ownerId === row.owner_id);
          const panelId = `${baseId}-folder-${index}`;
          const cells = (
            <>
              <span className="lcc-title">{row.title}</span>
              <span className="lcc-cell" data-label="User">
                <span className="sr-only">User: </span>
                <span className="lcc-owner-name">{row.owner_name}</span>
                {typeTag ? <span className="lcc-tag">{typeTag}</span> : null}
              </span>
              <span className="lcc-cell" data-label={isNotebook ? 'Chats' : 'Stage'}>
                <span className="sr-only">{isNotebook ? '' : 'Stage: '}</span>
                {isNotebook ? (
                  <span className="lcc-count">{chatCountLabel(row.chat_count)}</span>
                ) : row.current_stage ? (
                  <span className="lcc-stage">{row.current_stage}</span>
                ) : (
                  <span className="lcc-muted">Not recorded</span>
                )}
              </span>
              <span className="lcc-cell lcc-date" data-label="Last active">
                <span className="sr-only">Last active: </span>
                {lastActiveLabel(row.last_active)}
              </span>
            </>
          );
          return (
            <li key={`${row.owner_id}:${row.id}`} className="lcc-item">
              <div className={`lcc-row ${isNotebook ? 'lcc-row--notebook' : 'lcc-row--standalone'}`}>
                <button
                  type="button"
                  className="lcc-toggle"
                  aria-label={isNotebook ? `Notebook: ${row.title}` : `Open chat: ${row.title}`}
                  aria-expanded={isNotebook ? isOpen : undefined}
                  aria-controls={isNotebook ? panelId : undefined}
                  onClick={() =>
                    isNotebook
                      ? toggleFolder(row)
                      : onOpenChat({
                          ownerId: row.owner_id,
                          chatId: row.id,
                          title: row.title,
                          ownerName: row.owner_name,
                          ownerType: row.owner_type,
                          notebookTitle: null,
                          currentStage: row.current_stage,
                        })
                  }
                >
                  <span
                    className={`lcc-chev${isOpen ? ' lcc-chev--open' : ''}${isNotebook ? '' : ' lcc-chev--none'}`}
                    aria-hidden="true"
                  />
                  {cells}
                </button>
                {isNotebook ? (
                  <button
                    type="button"
                    className="lcc-review"
                    aria-label={`Notebook review: ${row.title}`}
                    onClick={() =>
                      onOpenNotebookReview({
                        ownerId: row.owner_id,
                        notebookId: row.id,
                        title: row.title,
                      })
                    }
                  >
                    Notebook review
                  </button>
                ) : null}
              </div>
              {isNotebook ? (
                <div
                  id={panelId}
                  role="group"
                  aria-label={`Chats in ${row.title}`}
                  hidden={!isOpen}
                  className="lcc-folder"
                >
                  {isOpen ? folderBody(row) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
  );

  return (
    <Panel
      id="projects"
      title="Chats and notebooks"
      subtitle="Saved chats by notebook, or on their own."
      meta={showRows ? `${total} ${total === 1 ? 'notebook or chat' : 'notebooks and chats'}` : undefined}
      hidden={hidden}
      bodyClassName="flex flex-col gap-5 max-[900px]:gap-4"
    >
      {ownerFilter ? (
        <div className="lcc-filter" role="group" aria-label="Active user filter">
          <span className="lcc-chip" aria-live="polite">
            <span className="lcc-chip-name">{ownerFilter.name}</span>
            {ownerTypeLabel(ownerFilter.type) ? (
              <>
                <span className="lcc-chip-sep" aria-hidden="true">
                  ·
                </span>
                <span className="lcc-chip-type">{ownerTypeLabel(ownerFilter.type)}</span>
              </>
            ) : null}
          </span>
          {onClearOwnerFilter ? (
            <button type="button" className="lcc-clear" onClick={onClearOwnerFilter}>
              Clear user filter
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="lcc-toolbar">
        <label className="lcc-search">
          <span className="sr-only">Search chats and notebooks</span>
          <input
            type="search"
            role="searchbox"
            aria-label="Search chats and notebooks"
            placeholder="Search chats and notebooks"
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            className="lp-search"
          />
        </label>
        <div className="lcc-toolbar-meta">
          {search.trim() && showRows ? (
            <span className="lp-count">{total === 1 ? '1 match' : `${total} matches`}</span>
          ) : null}
          {search.trim() ? (
            <button type="button" className="lp-link" onClick={() => onSearchChange('')}>
              Clear search
            </button>
          ) : null}
        </div>
      </div>

      {status === 'error' ? (
        <div className="lcc-catalog-status" role="alert">
          <p className="lcc-status">Chats didn’t load.</p>
          {onRetryCatalog ? (
            <button
              type="button"
              className="lcc-retry"
              aria-label="Retry loading chats"
              onClick={onRetryCatalog}
            >
              Retry
            </button>
          ) : null}
        </div>
      ) : !showRows ? (
        <p role="status" className="lcc-status">
          Loading chats…
        </p>
      ) : rows.length === 0 ? (
        <p className="lcc-status">{emptyCopy}</p>
      ) : (
        rowList
      )}

      {lastPage > 1 ? (
        <div className="lcc-pager">
          <span className="lcc-page">
            Page {currentPage} of {lastPage}
          </span>
          <div className="lcc-page-actions">
            <button
              type="button"
              className="lcc-page-button"
              aria-label="Previous page"
              disabled={currentPage <= 1}
              onClick={() => onPageChange(currentPage - 1)}
            >
              Previous
            </button>
            <button
              type="button"
              className="lcc-page-button"
              aria-label="Next page"
              disabled={currentPage >= lastPage}
              onClick={() => onPageChange(currentPage + 1)}
            >
              Next
            </button>
          </div>
        </div>
      ) : null}
    </Panel>
  );
}
