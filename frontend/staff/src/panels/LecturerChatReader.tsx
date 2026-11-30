/**
 * Read-only lecturer chat reader.
 *
 * Renders one selected chat's saved active-branch transcript with its stored
 * Summary and Review behind dismissible overlays. Everything is injected:
 * the component never calls a transport, reads route state or mutates a chat.
 * Owner and chat identity travel together as one scope key, so a response for
 * a previous person or chat can never populate the current reader.
 */
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { useMediaQuery } from '../lib/useMediaQuery';
import './lecturerChatReader.css';

/** One allow-listed attachment descriptor, metadata only. */
export interface LecturerChatAttachment {
  id: string;
  title: string;
  mime: string;
  kind: string;
  size: number;
}

/** One stored transcript row as the professor transcript read returns it. */
export interface LecturerChatMessage {
  id: string;
  role: string;
  content: string;
  created_at: string | null;
  attachments?: LecturerChatAttachment[] | null;
}

/** One cursor page of stored transcript rows, oldest first. */
export interface LecturerChatMessagePage {
  messages: LecturerChatMessage[];
  next_cursor: string | null;
}

/** One named group of stored review copy. */
export interface LecturerReviewSection {
  title?: string;
  items?: string[];
}

/** One stored Thinking Path checkpoint. */
export interface LecturerStageReview {
  stage_id: string;
  stage: string;
  summary?: string;
  strengths?: string[];
  areas_to_revisit?: string[];
  reasoning_progress?: string;
  facione_scores?: Record<string, number>;
}

/** The persisted Review projection for one chat, as the API sends it. */
export interface LecturerChatReview {
  summary: string;
  conclusion?: string;
  strength_sections?: LecturerReviewSection[] | null;
  improvement_sections?: LecturerReviewSection[] | null;
  stage_reviews?: Record<string, LecturerStageReview> | null;
  has_personalized_assessment?: boolean;
}

/** The exact owner/chat scope plus abort signal for one transcript read. */
export interface LecturerMessagesQuery {
  ownerId: string;
  chatId: string;
  cursor: string | null;
  limit: number;
  signal: AbortSignal;
}

/** The exact owner/chat scope plus abort signal for one review read. */
export interface LecturerReviewQuery {
  ownerId: string;
  chatId: string;
  signal: AbortSignal;
}

/** Injected transcript loader; the shell supplies the typed client call. */
export type LoadLecturerChatMessages = (
  query: LecturerMessagesQuery,
) => Promise<LecturerChatMessagePage>;

/** Injected review loader; it must read the selected chat's saved projection. */
export type LoadLecturerChatReview = (
  query: LecturerReviewQuery,
) => Promise<LecturerChatReview | null>;

export interface LecturerChatReaderProps {
  /** Stable public owner identity; never a raw guest or internal id. */
  ownerId: string;
  /** Safe display name already resolved by the API. */
  ownerName: string;
  /** Owner kind shown next to the name. */
  ownerType?: 'student' | 'guest';
  /** Selected chat thread id; the route's notebook slot for a chat read. */
  chatId: string;
  /** Chat or Original-chat title. */
  chatTitle: string;
  /** Parent notebook title; null or absent means a standalone chat. */
  notebookTitle?: string | null;
  /** The chat's current stage, not a per-turn historical label. */
  currentStage: string | null;
  loadMessages: LoadLecturerChatMessages;
  loadReview: LoadLecturerChatReview;
  hidden?: boolean;
  pageSize?: number;
}

type OverlayView = 'summary' | 'review';

type ReviewState =
  | { status: 'idle' | 'loading' | 'error'; review: null }
  | { status: 'ready'; review: LecturerChatReview | null };

type TranscriptStatus = 'loading' | 'ready' | 'error';

const MOBILE_QUERY = '(max-width: 760px)';

const TIME_FORMAT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** Render one stored ISO timestamp; an unparseable value falls back verbatim. */
function formatTimestamp(iso: string): string {
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? iso : TIME_FORMAT.format(parsed);
}

/** Render an attachment size compactly without implying a download. */
function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return '0 B';
  if (size < 1024) return `${Math.round(size)} B`;
  return `${(size / 1024).toFixed(1)} KB`;
}

/** Treat an abort-shaped rejection as expected cancellation, never an error. */
function isAbortError(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === 'AbortError'
    : typeof error === 'object' && error !== null && (error as { name?: string }).name === 'AbortError';
}

/** Merge an older page before the loaded suffix, dropping overlapping ids. */
function mergeOlderPage(
  older: LecturerChatMessage[],
  current: LecturerChatMessage[],
): LecturerChatMessage[] {
  const seen = new Set(current.map((message) => message.id));
  const fresh = older.filter((message) => {
    if (seen.has(message.id)) return false;
    seen.add(message.id);
    return true;
  });
  return [...fresh, ...current];
}

/** Keep keyboard focus inside a modal sheet while it is open. */
function trapTabKey(event: ReactKeyboardEvent<HTMLElement>, container: HTMLElement | null): void {
  if (event.key !== 'Tab' || !container) return;
  const focusable = Array.from(
    container.querySelectorAll<HTMLElement>(
      'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  );
  if (focusable.length === 0) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

/** One stacked transcript turn: role label, optional time, stored body. */
function TranscriptTurn({
  message,
  showNoReply,
}: {
  message: LecturerChatMessage;
  showNoReply: boolean;
}) {
  const roleLabel = message.role === 'assistant' ? 'Coach' : message.role === 'user' ? 'Learner' : 'Record';
  const roleClass = message.role === 'assistant' ? 'coach' : message.role === 'user' ? 'learner' : 'other';
  const attachments = message.attachments ?? [];

  return (
    <li className={`lcr-turn lcr-turn--${roleClass}`}>
      <p className="lcr-turn-head">
        <span className="lcr-role">{roleLabel}</span>
        {message.created_at ? (
          <time className="lcr-time" dateTime={message.created_at}>
            {formatTimestamp(message.created_at)}
          </time>
        ) : null}
      </p>
      <p className="lcr-content">{message.content}</p>
      {attachments.length > 0 ? (
        <ul className="lcr-attachments" aria-label="Attachments">
          {attachments.map((attachment) => (
            <li key={attachment.id} className="lcr-attachment">
              <span className="lcr-attachment-name">{attachment.title}</span>
              <span className="lcr-attachment-meta">{attachment.mime}</span>
              <span className="lcr-attachment-meta">{formatBytes(attachment.size)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {showNoReply ? <p className="lcr-no-reply">No reply saved</p> : null}
    </li>
  );
}

/** Named review group as a heading plus its stored bullets. */
function ReviewSectionList({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <section className="lcr-review-group">
      <h4 className="lcr-review-heading">{title}</h4>
      <ul className="lcr-review-list">
        {items.map((item, index) => (
          <li key={`${title}-${index}`}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

/** Stored summary view; absence is explicit, never a synthesized score. */
function SummaryBody({ review }: { review: LecturerChatReview }) {
  const summary = review.summary.trim();
  const conclusion = (review.conclusion ?? '').trim();
  return (
    <div className="lcr-review">
      {summary ? (
        <p className="lcr-review-text">{review.summary}</p>
      ) : (
        <p className="lcr-empty">No summary saved for this chat.</p>
      )}
      {conclusion ? (
        <section className="lcr-review-group">
          <h4 className="lcr-review-heading">Conclusion</h4>
          <p className="lcr-review-text">{review.conclusion}</p>
        </section>
      ) : null}
    </div>
  );
}

/** Stored Review sections and checkpoints; no fabricated content on absence. */
function ReviewBody({ review }: { review: LecturerChatReview }) {
  const strengthSections = review.strength_sections ?? [];
  const improvementSections = review.improvement_sections ?? [];
  const stageReviews = Object.values(review.stage_reviews ?? {});
  const hasSections = [...strengthSections, ...improvementSections].some(
    (section) => (section.title ?? '').trim().length > 0 || (section.items ?? []).length > 0,
  );

  if (!hasSections && stageReviews.length === 0) {
    return <p className="lcr-empty">No review saved for this chat.</p>;
  }

  return (
    <div className="lcr-review">
      {strengthSections.map((section, index) => (
        <ReviewSectionList
          key={`strength-${index}`}
          title={section.title || 'Strengths'}
          items={section.items ?? []}
        />
      ))}
      {improvementSections.map((section, index) => (
        <ReviewSectionList
          key={`improve-${index}`}
          title={section.title || 'Areas to revisit'}
          items={section.items ?? []}
        />
      ))}
      {stageReviews.map((stage) => (
        <section key={stage.stage_id} className="lcr-review-stage">
          <h4 className="lcr-review-heading">{stage.stage}</h4>
          {(stage.summary ?? '').trim() ? <p className="lcr-review-text">{stage.summary}</p> : null}
          <ReviewSectionList title="Strengths" items={stage.strengths ?? []} />
          <ReviewSectionList title="Areas to revisit" items={stage.areas_to_revisit ?? []} />
          {(stage.reasoning_progress ?? '').trim() ? (
            <>
              <h5 className="lcr-review-subheading">Reasoning progress</h5>
              <p className="lcr-review-text">{stage.reasoning_progress}</p>
            </>
          ) : null}
        </section>
      ))}
    </div>
  );
}

/** Notebook-scoped review body; reused by the exported overlay only. */
function NotebookReviewBody({ review }: { review: LecturerChatReview }) {
  const summary = review.summary.trim();
  const conclusion = (review.conclusion ?? '').trim();
  const strengthSections = review.strength_sections ?? [];
  const improvementSections = review.improvement_sections ?? [];
  const stageReviews = Object.values(review.stage_reviews ?? {});
  const hasSections = [...strengthSections, ...improvementSections].some(
    (section) => (section.title ?? '').trim().length > 0 || (section.items ?? []).length > 0,
  );

  if (!summary && !conclusion && !hasSections && stageReviews.length === 0) {
    return <p className="lcr-empty">No notebook review saved.</p>;
  }

  return (
    <div className="lcr-review">
      {summary ? (
        <section className="lcr-review-group">
          <h4 className="lcr-review-heading">Summary</h4>
          <p className="lcr-review-text">{review.summary}</p>
        </section>
      ) : null}
      {conclusion ? (
        <section className="lcr-review-group">
          <h4 className="lcr-review-heading">Conclusion</h4>
          <p className="lcr-review-text">{review.conclusion}</p>
        </section>
      ) : null}
      {strengthSections.map((section, index) => (
        <ReviewSectionList
          key={`strength-${index}`}
          title={section.title || 'Strengths'}
          items={section.items ?? []}
        />
      ))}
      {improvementSections.map((section, index) => (
        <ReviewSectionList
          key={`improve-${index}`}
          title={section.title || 'Areas to revisit'}
          items={section.items ?? []}
        />
      ))}
      {stageReviews.map((stage) => (
        <section key={stage.stage_id} className="lcr-review-stage">
          <h4 className="lcr-review-heading">{stage.stage}</h4>
          {(stage.summary ?? '').trim() ? <p className="lcr-review-text">{stage.summary}</p> : null}
          <ReviewSectionList title="Strengths" items={stage.strengths ?? []} />
          <ReviewSectionList title="Areas to revisit" items={stage.areas_to_revisit ?? []} />
        </section>
      ))}
    </div>
  );
}

/**
 * Render the read-only lecturer reader for one owner and chat.
 *
 * All reads are injected through `loadMessages`/`loadReview`; the component
 * owns pagination, de-duplication, scroll position, the review overlays and
 * their focus handling. Changing `ownerId` or `chatId` mounts a fresh reader.
 */
export function LecturerChatReader(props: LecturerChatReaderProps) {
  // One instance per owner+chat scope: switching scope unmounts the previous
  // reader, which aborts its reads before the new scope can render anything.
  return <ReaderBody key={JSON.stringify([props.ownerId, props.chatId])} {...props} />;
}

function ReaderBody({
  ownerId,
  ownerName,
  ownerType = 'student',
  chatId,
  chatTitle,
  notebookTitle = null,
  currentStage,
  loadMessages,
  loadReview,
  hidden = false,
  pageSize = 30,
}: LecturerChatReaderProps) {
  const headingId = useId();
  const overlayTitleId = useId();
  const overlayId = useId();

  // Loaders keep their identity out of the effect dependencies: one scope
  // change is one read, even if the parent re-creates its callbacks.
  const loadersRef = useRef({ loadMessages, loadReview });
  loadersRef.current = { loadMessages, loadReview };

  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<TranscriptStatus>('loading');
  const [messages, setMessages] = useState<LecturerChatMessage[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);
  const [overlay, setOverlay] = useState<OverlayView | null>(null);
  const [reviewState, setReviewState] = useState<ReviewState>({ status: 'idle', review: null });

  const viewportRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const olderControllerRef = useRef<AbortController | null>(null);
  const reviewControllerRef = useRef<AbortController | null>(null);
  const pendingScrollRef = useRef<{ height: number; top: number } | null>(null);

  const isSheet = useMediaQuery(MOBILE_QUERY);

  // Unmounting (including a scope change in the keyed wrapper) cancels reads.
  useEffect(
    () => () => {
      olderControllerRef.current?.abort();
      reviewControllerRef.current?.abort();
    },
    [],
  );

  // First page: the newest page is the load operation, displayed oldest first.
  useEffect(() => {
    const controller = new AbortController();
    setStatus('loading');
    setMessages([]);
    setNextCursor(null);
    setLoadingOlder(false);
    setOlderError(null);
    let alive = true;

    void loadersRef.current
      .loadMessages({
        ownerId,
        chatId,
        cursor: null,
        limit: pageSize,
        signal: controller.signal,
      })
      .then((page) => {
        if (!alive || controller.signal.aborted) return;
        setMessages(page.messages ?? []);
        setNextCursor(page.next_cursor ?? null);
        setStatus('ready');
      })
      .catch((error: unknown) => {
        if (!alive || controller.signal.aborted || isAbortError(error)) return;
        setStatus('error');
      });

    return () => {
      alive = false;
      controller.abort();
      olderControllerRef.current?.abort();
      olderControllerRef.current = null;
    };
  }, [ownerId, chatId, attempt, pageSize]);

  // Prepending older rows must not snap the lecturer away from their reading position.
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const pending = pendingScrollRef.current;
    if (!viewport || !pending) return;
    pendingScrollRef.current = null;
    viewport.scrollTop = pending.top + (viewport.scrollHeight - pending.height);
  }, [messages]);

  const loadOlder = useCallback(async () => {
    const cursor = nextCursor;
    if (!cursor || loadingOlder || olderControllerRef.current) return;

    const controller = new AbortController();
    olderControllerRef.current = controller;

    const viewport = viewportRef.current;
    pendingScrollRef.current = viewport
      ? { height: viewport.scrollHeight, top: viewport.scrollTop }
      : null;
    setLoadingOlder(true);
    setOlderError(null);

    try {
      const page = await loadersRef.current.loadMessages({
        ownerId,
        chatId,
        cursor,
        limit: pageSize,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      olderControllerRef.current = null;
      setMessages((current) => mergeOlderPage(page.messages ?? [], current));
      setNextCursor(page.next_cursor ?? null);
      setLoadingOlder(false);
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) return;
      olderControllerRef.current = null;
      pendingScrollRef.current = null;
      setOlderError("Couldn't load earlier messages.");
      setLoadingOlder(false);
    }
  }, [ownerId, chatId, nextCursor, loadingOlder, pageSize]);

  const loadReviewNow = useCallback(async () => {
    reviewControllerRef.current?.abort();
    const controller = new AbortController();
    reviewControllerRef.current = controller;
    setReviewState({ status: 'loading', review: null });

    try {
      const review = await loadersRef.current.loadReview({
        ownerId,
        chatId,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setReviewState({ status: 'ready', review: review ?? null });
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) return;
      setReviewState({ status: 'error', review: null });
    }
  }, [ownerId, chatId]);

  const openOverlay = (view: OverlayView, trigger: HTMLButtonElement) => {
    triggerRef.current = trigger;
    setOverlay(view);
    if (reviewState.status === 'idle') void loadReviewNow();
  };

  const closeOverlay = () => {
    setOverlay(null);
    triggerRef.current?.focus();
    triggerRef.current = null;
  };

  useEffect(() => {
    if (overlay) closeButtonRef.current?.focus();
  }, [overlay]);

  // Live-region friendly "no reply" marker: known only inside the contiguous
  // loaded suffix because the newest page is always loaded first.
  const noReplyFlags = useMemo(
    () =>
      messages.map(
        (message, index) => message.role === 'user' && messages[index + 1]?.role !== 'assistant',
      ),
    [messages],
  );

  const onDialogKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      closeOverlay();
      return;
    }
    if (isSheet) trapTabKey(event, dialogRef.current);
  };

  const overlayLabel = overlay === 'summary' ? 'Summary' : 'Review';

  const reviewBody = (() => {
    if (reviewState.status === 'loading' || reviewState.status === 'idle') {
      return (
        <p className="lcr-status" role="status">
          Loading saved review…
        </p>
      );
    }
    if (reviewState.status === 'error') {
      return (
        <div className="lcr-status" role="alert">
          <p>Couldn&apos;t load the saved review.</p>
          <button type="button" className="lcr-secondary" onClick={() => void loadReviewNow()}>
            Retry review
          </button>
        </div>
      );
    }
    if (overlay === 'summary') {
      return reviewState.review ? (
        <SummaryBody review={reviewState.review} />
      ) : (
        <p className="lcr-empty">No summary saved for this chat.</p>
      );
    }
    return reviewState.review ? (
      <ReviewBody review={reviewState.review} />
    ) : (
      <p className="lcr-empty">No review saved for this chat.</p>
    );
  })();

  return (
    <section
      className="lcr"
      aria-labelledby={headingId}
      hidden={hidden}
    >
      <header className="lcr-header" role="banner" aria-label="Chat header">
        <div className="lcr-head-main">
          <p className="lcr-owner">
            <span className={`lcr-tag lcr-tag--${ownerType}`}>
              {ownerType === 'guest' ? 'Guest' : 'Student'}
            </span>
            <span className="lcr-owner-name">{ownerName}</span>
          </p>
          <h2 id={headingId} className="lcr-title">
            {chatTitle}
          </h2>
          <p className="lcr-context">
            <span className="lcr-context-item">
              Stage: <strong>{currentStage ?? 'Not recorded'}</strong>
            </span>
            <span className="lcr-context-item">
              {notebookTitle ? `Notebook · ${notebookTitle}` : 'Standalone chat'}
            </span>
          </p>
        </div>
        <div className="lcr-actions" role="group" aria-label="Saved review views">
          <button
            type="button"
            className="lcr-action"
            aria-expanded={overlay === 'summary'}
            aria-controls={overlay === 'summary' ? overlayId : undefined}
            onClick={(event) => openOverlay('summary', event.currentTarget)}
          >
            Summary
          </button>
          <button
            type="button"
            className="lcr-action"
            aria-expanded={overlay === 'review'}
            aria-controls={overlay === 'review' ? overlayId : undefined}
            onClick={(event) => openOverlay('review', event.currentTarget)}
          >
            Review
          </button>
        </div>
      </header>

      <div className="lcr-body">
        {status === 'loading' ? (
          <p className="lcr-status" role="status">
            Loading saved messages…
          </p>
        ) : null}

        {status === 'error' ? (
          <div className="lcr-status lcr-status--error" role="alert">
            <p>Couldn&apos;t load this chat.</p>
            <button type="button" className="lcr-secondary" onClick={() => setAttempt((value) => value + 1)}>
              Retry messages
            </button>
          </div>
        ) : null}

        {status === 'ready' ? (
          <>
            {nextCursor ? (
              <div className="lcr-earlier">
                <button
                  type="button"
                  className="lcr-secondary"
                  onClick={() => void loadOlder()}
                  disabled={loadingOlder}
                >
                  {loadingOlder ? 'Loading earlier messages…' : 'Load earlier messages'}
                </button>
                {olderError ? (
                  <span className="lcr-older-error" role="alert">
                    {olderError}{' '}
                    <button type="button" className="lcr-link" onClick={() => void loadOlder()}>
                      Retry earlier messages
                    </button>
                  </span>
                ) : null}
              </div>
            ) : null}

            <div
              ref={viewportRef}
              className="lcr-transcript"
              role="log"
              aria-label="Transcript"
              tabIndex={0}
            >
              {messages.length === 0 ? (
                <p className="lcr-empty">No saved messages in this chat.</p>
              ) : (
                <ol className="lcr-turns" aria-label="Saved messages">
                  {messages.map((message, index) => (
                    <TranscriptTurn
                      key={message.id}
                      message={message}
                      showNoReply={noReplyFlags[index]}
                    />
                  ))}
                </ol>
              )}
            </div>
          </>
        ) : null}
      </div>

      {overlay ? (
        <div
          className={`lcr-overlay-scrim${isSheet ? ' lcr-overlay-scrim--sheet' : ''}`}
          onClick={(event) => {
            if (event.target === event.currentTarget) closeOverlay();
          }}
        >
          <aside
            ref={dialogRef}
            id={overlayId}
            role="dialog"
            aria-modal={isSheet ? 'true' : 'false'}
            aria-labelledby={overlayTitleId}
            className="lcr-overlay"
            data-variant={isSheet ? 'sheet' : 'panel'}
            data-view={overlay}
            tabIndex={-1}
            onKeyDown={onDialogKeyDown}
          >
            <header className="lcr-overlay-head">
              <h3 id={overlayTitleId} className="lcr-overlay-title">
                {overlayLabel}
              </h3>
              <button
                ref={closeButtonRef}
                type="button"
                className="lcr-secondary"
                aria-label={`Close ${overlayLabel}`}
                onClick={closeOverlay}
              >
                Close
              </button>
            </header>
            <div className="lcr-overlay-body">{reviewBody}</div>
          </aside>
        </div>
      ) : null}
    </section>
  );
}

/** One readable notebook review state for the exported overlay. */
export interface NotebookReviewState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  review: LecturerChatReview | null;
}

export interface NotebookReviewOverlayProps {
  open: boolean;
  notebookTitle: string;
  state: NotebookReviewState;
  onClose: () => void;
  onRetry?: () => void;
}

/**
 * Presentational notebook-review overlay for the parent shell.
 *
 * It renders only the notebook-scoped review it is given: unlike the chat
 * reader there is no loader and no fallback to a child chat's review, so a
 * missing notebook review is always the explicit empty state. The parent
 * supplies the saved projection and restores focus to its own trigger when
 * the overlay closes.
 */
export function NotebookReviewOverlay({
  open,
  notebookTitle,
  state,
  onClose,
  onRetry,
}: NotebookReviewOverlayProps) {
  const titleId = useId();
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const isSheet = useMediaQuery(MOBILE_QUERY);

  useEffect(() => {
    if (open) closeButtonRef.current?.focus();
  }, [open]);

  if (!open) return null;

  const body = (() => {
    if (state.status === 'loading' || state.status === 'idle') {
      return (
        <p className="lcr-status" role="status">
          Loading saved notebook review…
        </p>
      );
    }
    if (state.status === 'error') {
      return (
        <div className="lcr-status" role="alert">
          <p>Couldn&apos;t load the saved notebook review.</p>
          {onRetry ? (
            <button type="button" className="lcr-secondary" onClick={onRetry}>
              Retry notebook review
            </button>
          ) : null}
        </div>
      );
    }
    return state.review ? (
      <NotebookReviewBody review={state.review} />
    ) : (
      <p className="lcr-empty">No notebook review saved.</p>
    );
  })();

  return (
    <div
      className={`lcr-overlay-scrim${isSheet ? ' lcr-overlay-scrim--sheet' : ''}`}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside
        ref={dialogRef}
        role="dialog"
        aria-modal={isSheet ? 'true' : 'false'}
        aria-labelledby={titleId}
        className="lcr-overlay"
        data-variant={isSheet ? 'sheet' : 'panel'}
        data-scope="notebook"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            onClose();
            return;
          }
          if (isSheet) trapTabKey(event, dialogRef.current);
        }}
      >
        <header className="lcr-overlay-head">
          <h3 id={titleId} className="lcr-overlay-title">
            Notebook review
          </h3>
          <button
            ref={closeButtonRef}
            type="button"
            className="lcr-secondary"
            aria-label="Close notebook review"
            onClick={onClose}
          >
            Close
          </button>
        </header>
        <div className="lcr-overlay-body">
          <p className="lcr-scope">Notebook · {notebookTitle}</p>
          <p className="lcr-scope-note">Notebook-scoped saved review</p>
          {body}
        </div>
      </aside>
    </div>
  );
}
