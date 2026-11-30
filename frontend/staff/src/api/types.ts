/**
 * Protected lecturer API shapes, mirrored for the synthetic preview.
 *
 * These interfaces track the backend Pydantic contracts in
 * `backend/professor_analytics/models.py` and `research.py`. The synthetic
 * preview is never pointed at a live staff endpoint and never claims
 * authenticated access; the real client returns the same shapes after
 * validating a live response.
 */

/** The eight read-only staff views the preview renders, each fetched lazily. */
export interface StaffClient {
  overview(): Promise<OverviewResponse>;
  contributors(): Promise<ContributorActivityResponse>;
  followUp(): Promise<FollowUpResponse>;
  /**
   * One bounded page of saved projects.
   *
   * The optional query narrows the read on the server before ordering and
   * pagination, so `ownerId` is an exact public identity and the returned
   * `total` is the full filtered count, not just the loaded page.
   */
  projects(query?: ProjectsQuery): Promise<ProjectsResponse>;
  /**
   * One bounded page of saved notebook folders and standalone chats.
   *
   * The exact public owner, title search and page are applied by the server
   * before paging, so `total` counts the whole filtered group set.
   */
  chatCatalog(query?: ChatCatalogQuery): Promise<LecturerChatCatalogResponse>;
  /** One bounded page of a real notebook folder's selectable chats. */
  notebookChats(query: NotebookChatsQuery): Promise<LecturerChatsResponse>;
  /**
   * One bounded page of the selected chat's saved active-branch transcript.
   *
   * `signal` cancels a superseded read. Attachments arrive as metadata only.
   */
  conversationMessages(query: ConversationMessagesQuery): Promise<ProfessorMessagePage>;
  /** The selected chat's persisted Review projection; never regenerated. */
  conversationReview(query: ConversationReviewQuery): Promise<ProfessorReviewProjection>;
  /**
   * The notebook folder's **own** persisted review.
   *
   * A different route from `conversationReview`, so a folder review can never
   * silently show a child chat's saved review.
   */
  notebookReview(query: NotebookReviewQuery): Promise<ProfessorReviewProjection>;
  students(): Promise<StudentsResponse>;
  criticalThinking(): Promise<CriticalThinkingResponse>;
  engagement(): Promise<EngagementResponse>;
  researchSummary(): Promise<ResearchSummaryResponse>;
}

/** Whether a project owner is a signed-up student or an unclaimed guest. */
export type ProjectOwnerType = 'student' | 'guest';

/** The optional narrowing of one Projects read; all parts are server-side. */
export interface ProjectsQuery {
  /** Exact public owner identity (`id` from the roster); null means the class. */
  ownerId?: string | null;
  /** Title search applied by the server before pagination. */
  search?: string;
  /** 1-based page of the filtered set. */
  page?: number;
  /** Rows per page; the server still caps it. */
  pageSize?: number;
}


export interface AttentionSignal {
  code: string;
  reason: string;
}

export interface StageDistributionItem {
  stage: string;
  count: number;
  percentage: number;
}

export interface ScoreValue {
  value: number | null;
  sample_size: number;
}

/**
 * One stage's count change between two recorded Home snapshots.
 *
 * This is a difference between two saved projections, not a claim that a
 * student moved between stages.
 */
export interface StageCountDelta {
  stage: string;
  previous: number;
  current: number;
  delta: number;
}

/**
 * The staff account's Home visit comparison, as the API returns it.
 *
 * `first_visit` is true when no earlier visit is on record, in which case
 * `previous_captured_at` is null and `changes` is empty: there is no
 * fabricated zero baseline. `unit` names what every count counts.
 */
export interface HomeVisitComparison {
  unit: string;
  first_visit: boolean;
  previous_captured_at?: string | null;
  changes: StageCountDelta[];
}

/**
 * The three separate Home populations, each with its own denominator.
 *
 * They are never summed: a registered account may have no saved work, a guest
 * workspace is not a person, and saved project work counts registered
 * notebooks only. No population delta is returned.
 */
export interface HomePopulations {
  registered_accounts: number;
  guest_workspaces: number;
  saved_project_notebooks: number;
  coverage: string;
}

/**
 * Distinct events observed in the half-open window `(since, until]`.
 *
 * `since` is the server time recorded on the previous visit's last successful
 * Home read and `until` is this response's `generated_at`. Four counts with four
 * units, never a total. Absent on a first visit, on a damaged record, or when
 * the window is unusable — never zero-filled.
 */
export interface HomeSinceLastVisit {
  since: string;
  until: string;
  new_registered_accounts: number;
  new_guest_workspaces: number;
  registered_project_contributors: number;
  guest_project_contributors: number;
  project_turns_without_timestamp: number;
  coverage: string;
}

export interface StudentListItem {
  id: string;
  name: string;
  email?: string | null;
  current_stage?: string | null;
  stage_progress: number;
  facione_overall?: number | null;
  student_messages: number;
  active_days: number;
  last_active?: string | null;
  needs_attention: AttentionSignal[];
}

/**
 * A roster row as the professor students route returns it.
 *
 * `project_count` and `chat_count` are required verified integers: zero means
 * "no qualifying project notebooks" or "no selectable saved chats", and an
 * absent field is a contract error rather than a fabricated zero. `chat_count`
 * is the sum of the owner's chat-catalog `chat_count` values, so folder shells
 * are not chats. `owner_type` is explicit so a drill-down never has to infer
 * whether the person is a student or a guest. Only the roster carries these
 * fields; the Home and engagement student lists do not.
 */
export type StaffRosterRow = StudentListItem & {
  project_count: number;
  chat_count: number;
  owner_type: ProjectOwnerType;
};

export interface OverviewResponse {
  generated_at: string;
  students: number;
  active_students_week: number;
  total_conversations: number;
  median_facione: ScoreValue;
  median_stage?: string | null;
  median_active_days?: number | null;
  stage_distribution: StageDistributionItem[];
  facione_profile: Record<string, ScoreValue>;
  weekly_activity: Array<Record<string, unknown>>;
  attention_students: StudentListItem[];
  attention_students_count: number;
  summary: string;
  /**
   * Present on the staff Home read. Absent or null means the API returned no
   * visit record, which is not the same as a first visit.
   */
  visit_comparison?: HomeVisitComparison | null;
  /** Present on the staff Home read; the three current populations only. */
  populations?: HomePopulations | null;
  /** Event window since the previous visit; absent on a first visit. */
  since_last_visit?: HomeSinceLastVisit | null;
}

export interface StudentsResponse {
  students: StaffRosterRow[];
  total: number;
}

export interface ContributorWeek {
  week_start: string;
  week_end: string;
  distinct_contributors: number;
  saved_contributions: number;
}

export interface CurrentPartialWeek {
  week_start: string;
  distinct_contributors: number;
  saved_contributions: number;
}

/**
 * One complete week's saved student turns by stored intent.
 *
 * `counts` carries every intent the block lists, zero weeks included, and
 * `total` equals the same week's `saved_contributions`.
 */
export interface PromptIntentWeek {
  week_start: string;
  week_end: string;
  counts: Record<string, number>;
  total: number;
}

/**
 * The additive, chart-ready prompt-intent block on the contributors read.
 *
 * Counts are saved student turns, not accounts; `unknown` is a real bucket for
 * stored intent that is absent or unrecognised. The block carries no prompt
 * text, names, ids or titles, so nothing here may imply access to them.
 */
export interface WeeklyPromptIntents {
  unit: string;
  timezone: string;
  intents: string[];
  weeks: PromptIntentWeek[];
  coverage: string;
}

export interface ContributorActivityResponse {
  generated_at: string;
  timezone: string;
  weeks: ContributorWeek[];
  current_partial_week: CurrentPartialWeek;
  contributions_without_timestamp: number;
  coverage: string;
  /**
   * Absent or null means this read has no usable prompt-intent block, which
   * disables that one chart; the saved-turn weeks above still render.
   */
  prompt_intents?: WeeklyPromptIntents | null;
}

export interface FollowUpReason {
  code: string;
  reason: string;
}

export interface FollowUpRow {
  id: string;
  name: string;
  last_saved_contribution?: string | null;
  days_since_saved: number;
  latest_project?: string | null;
  reasons: FollowUpReason[];
}

export interface FollowUpResponse {
  generated_at: string;
  threshold_days: number;
  rows: FollowUpRow[];
}

export interface ProjectRow {
  notebook_id: string;
  title: string;
  current_stage: string;
  last_saved_contribution?: string | null;
  /** Lecturer-safe public owner identity; the key the roster drill-down uses. */
  owner_student_id: string;
  /**
   * Staff-safe display name and owner kind.
   *
   * Optional on the shared row type only so a preview or direct panel fixture
   * written before the additive contract still renders; the live adapter
   * requires both fields and refuses a row that omits either.
   */
  owner_name?: string | null;
  owner_type?: ProjectOwnerType | null;
}

/** A project row as the live read parses it: the owner is always explicit. */
export type StaffProjectRow = ProjectRow & {
  owner_name: string;
  owner_type: ProjectOwnerType;
};

export interface ProjectsResponse {
  rows: StaffProjectRow[];
  total: number;
  page: number;
  page_size: number;
  page_count: number;
}

/** A top-level catalog row is a real notebook folder or a standalone chat. */
export type LecturerCatalogKind = 'notebook' | 'standalone';

/**
 * The optional narrowing of one chat-catalog read; all parts are server-side.
 *
 * `ownerId` is the exact public owner identity the roster returns, `search` is
 * a title search applied before paging (a folder matches on its own title or
 * any child title), and `page` is 1-based.
 */
export interface ChatCatalogQuery {
  ownerId?: string | null;
  search?: string;
  page?: number;
  pageSize?: number;
}

/**
 * One compact top-level catalog row.
 *
 * `chat_count` counts selectable saved chats, so a real notebook with no chats
 * is still listed with zero. `current_stage` belongs to a standalone chat only;
 * a folder has no single stage.
 */
export interface LecturerChatCatalogRow {
  id: string;
  kind: LecturerCatalogKind;
  title: string;
  owner_id: string;
  owner_name: string;
  owner_type: ProjectOwnerType;
  last_active: string | null;
  chat_count: number;
  current_stage: string | null;
}

export interface LecturerChatCatalogResponse {
  rows: LecturerChatCatalogRow[];
  total: number;
  page: number;
  page_size: number;
  page_count: number;
}

/** The exact scope of one lazy notebook-folder read. */
export interface NotebookChatsQuery {
  ownerId: string;
  notebookId: string;
  page?: number;
  pageSize?: number;
}

/** One selectable chat inside a notebook folder, including its Original chat. */
export interface LecturerChatRow {
  id: string;
  title: string;
  current_stage: string | null;
  last_active: string | null;
  is_original: boolean;
}

export interface LecturerChatsResponse {
  rows: LecturerChatRow[];
  total: number;
  page: number;
  page_size: number;
  page_count: number;
}

/** Notebook header metadata carried by a transcript or review projection. */
export interface ProfessorNotebookSummary {
  id: string;
  title: string;
  current_stage: string | null;
  last_active: string | null;
  student_messages: number;
  coach_messages: number;
  assistant_messages: number;
  completed_stage_count: number;
}

/** One allow-listed attachment descriptor; metadata only, never a URL. */
export interface ProfessorMessageAttachment {
  id: string;
  title: string;
  mime: string;
  kind: string;
  size: number;
}

/** One allow-listed citation descriptor. */
export interface ProfessorMessageCitation {
  id: string;
  label: string | null;
  title: string | null;
}

/** One active-branch transcript row for a lecturer. */
export interface ProfessorTranscriptMessage {
  id: string;
  role: string;
  content: string;
  created_at: string | null;
  attachments: ProfessorMessageAttachment[];
  citations: ProfessorMessageCitation[];
}

/** One paginated transcript page; messages are oldest first within the page. */
export interface ProfessorMessagePage {
  notebook: ProfessorNotebookSummary;
  messages: ProfessorTranscriptMessage[];
  next_cursor: string | null;
}

/**
 * The exact owner/chat scope of one transcript read.
 *
 * `cursor` is the opaque keyset cursor from the previous page, never parsed by
 * the client. `signal` cancels a superseded read so an abandoned chat cannot
 * populate a newly opened one.
 */
export interface ConversationMessagesQuery {
  ownerId: string;
  chatId: string;
  limit?: number;
  cursor?: string | null;
  signal?: AbortSignal;
}

/** The exact owner/chat scope of one selected-chat review read. */
export interface ConversationReviewQuery {
  ownerId: string;
  chatId: string;
  signal?: AbortSignal;
}

/**
 * The exact owner/folder scope of a notebook-scoped review read.
 *
 * This reads the folder's own saved review only: it never falls back to a
 * child chat's review.
 */
export interface NotebookReviewQuery {
  ownerId: string;
  notebookId: string;
  signal?: AbortSignal;
}

/**
 * One persisted Review section.
 *
 * The backend types these lists as free-form mappings; `stage_id`/`stage` and
 * `items` are the keys it writes today.
 */
export interface ProfessorReviewSection {
  stage_id?: string | null;
  stage?: string | null;
  items: string[];
}

/** One persisted Thinking Path checkpoint in the lecturer Review projection. */
export interface ProfessorReviewStage {
  stage_id: string;
  stage: string;
  summary: string;
  strengths: string[];
  areas_to_revisit: string[];
  reasoning_progress: string;
  facione_scores: Record<string, number>;
}

/**
 * The persisted Review projection for one notebook or chat.
 *
 * The API returns this projection even when nothing is saved; the reader then
 * shows an explicit empty state rather than inventing copy or a score.
 */
export interface ProfessorReviewProjection {
  notebook: ProfessorNotebookSummary;
  summary: string;
  facione_scores: Record<string, number>;
  strength_sections: ProfessorReviewSection[];
  improvement_sections: ProfessorReviewSection[];
  conclusion: string;
  stage_reviews: Record<string, ProfessorReviewStage>;
  has_personalized_assessment: boolean;
}

export interface CriticalThinkingResponse {
  dimensions: Record<string, ScoreValue>;
  stage_distribution: StageDistributionItem[];
  distribution: Array<{ band: string; count: number }>;
  stage_comparison: Array<{ stage: string; median: number; sample_size: number }>;
  trend: Array<{ date: string; median: number; sample_size: number }>;
}

export interface EngagementResponse {
  weekly_active_students: Array<{ week: string; active_students: number }>;
  weekly_messages: Array<{ week: string; student_messages: number }>;
  active_day_distribution: Array<{ days: number; students: number }>;
  estimated_active_time_distribution: Array<{ band: string; students: number }>;
  assessed_coach_responses: number;
  source_grounded_responses: number;
  source_grounded_percentage: number | null;
  inactive_students: StudentListItem[];
  definition: string;
}

export interface ResearchSummaryResponse {
  total_observations: number;
  active_observations: number;
  coding_status: Record<string, number>;
  phases: Record<string, number>;
  mean_confidence: number | null;
  co_occurrence: Array<{ left: string; right: string; count: number }>;
  co_absence: Array<{ code: string; family: string; observations_without: number; active_coded: number }>;
  co_occurrence_note: string;
}
