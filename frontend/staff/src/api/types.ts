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
  projects(): Promise<ProjectsResponse>;
  students(): Promise<StudentsResponse>;
  criticalThinking(): Promise<CriticalThinkingResponse>;
  engagement(): Promise<EngagementResponse>;
  researchSummary(): Promise<ResearchSummaryResponse>;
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
  students: StudentListItem[];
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
  owner_student_id: string;
}

export interface ProjectsResponse {
  rows: ProjectRow[];
  total: number;
  page: number;
  page_size: number;
  page_count: number;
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
