/**
 * Adapters from live lecturer API payloads to the preview's display shapes.
 *
 * Each adapter reads only the allow-listed fields the dashboard renders, so a
 * field added to the protected API is not forwarded to the browser bundle by
 * accident. Counts the Pydantic models default (`stage_progress`, list fields)
 * accept their documented default; every displayed identifier, label, date and
 * measure must be present in the response or the adapter throws.
 */

import type {
  AttentionSignal,
  ContributorActivityResponse,
  ContributorWeek,
  CriticalThinkingResponse,
  CurrentPartialWeek,
  EngagementResponse,
  FollowUpReason,
  FollowUpResponse,
  FollowUpRow,
  HomePopulations,
  HomeSinceLastVisit,
  HomeVisitComparison,
  OverviewResponse,
  ProjectRow,
  ProjectsResponse,
  PromptIntentWeek,
  ResearchSummaryResponse,
  ScoreValue,
  StageCountDelta,
  StageDistributionItem,
  StudentListItem,
  StudentsResponse,
  WeeklyPromptIntents,
} from './types';
import {
  asArray,
  asBoolean,
  asCount,
  asCountMap,
  asInteger,
  asList,
  asNumber,
  asObject,
  asOptionalNumber,
  asOptionalString,
  asString,
} from './validate';

export function adaptScoreValue(value: unknown, path: string): ScoreValue {
  const row = asObject(value, path);
  return {
    value: asOptionalNumber(row.value, `${path}.value`),
    sample_size: asCount(row.sample_size, `${path}.sample_size`),
  };
}

export function adaptAttentionSignal(value: unknown, path: string): AttentionSignal {
  const row = asObject(value, path);
  return { code: asString(row.code, `${path}.code`), reason: asString(row.reason, `${path}.reason`) };
}

export function adaptStageDistribution(value: unknown, path: string): StageDistributionItem {
  const row = asObject(value, path);
  return {
    stage: asString(row.stage, `${path}.stage`),
    count: asCount(row.count, `${path}.count`),
    percentage: asNumber(row.percentage, `${path}.percentage`),
  };
}

export function adaptStudentListItem(value: unknown, path: string): StudentListItem {
  const row = asObject(value, path);
  return {
    id: asString(row.id, `${path}.id`),
    name: asString(row.name, `${path}.name`),
    email: asOptionalString(row.email, `${path}.email`),
    current_stage: asOptionalString(row.current_stage, `${path}.current_stage`),
    stage_progress: asCount(row.stage_progress, `${path}.stage_progress`),
    facione_overall: asOptionalNumber(row.facione_overall, `${path}.facione_overall`),
    student_messages: asCount(row.student_messages, `${path}.student_messages`),
    active_days: asCount(row.active_days, `${path}.active_days`),
    last_active: asOptionalString(row.last_active, `${path}.last_active`),
    needs_attention: asList(row.needs_attention, `${path}.needs_attention`, adaptAttentionSignal),
  };
}

export function adaptStageCountDelta(value: unknown, path: string): StageCountDelta {
  const row = asObject(value, path);
  return {
    stage: asString(row.stage, `${path}.stage`),
    previous: asInteger(row.previous, `${path}.previous`),
    current: asInteger(row.current, `${path}.current`),
    delta: asInteger(row.delta, `${path}.delta`),
  };
}

/**
 * Adapt the visit comparison, keeping "no record" distinct from "first visit".
 *
 * An absent or null block is returned as `null`; a present block with missing
 * or mistyped fields is a contract error rather than a defaulted visit.
 */
export function adaptHomeVisitComparison(value: unknown): HomeVisitComparison | null {
  if (value === null || value === undefined) return null;
  const row = asObject(value, 'visit_comparison');
  return {
    unit: asString(row.unit, 'visit_comparison.unit'),
    first_visit: asBoolean(row.first_visit, 'visit_comparison.first_visit'),
    previous_captured_at: asOptionalString(
      row.previous_captured_at,
      'visit_comparison.previous_captured_at',
    ),
    changes: asList(row.changes, 'visit_comparison.changes', adaptStageCountDelta),
  };
}

/**
 * Adapt the three Home populations.
 *
 * Every count is required: a missing count would otherwise read as `0`, which
 * claims "nobody", so an absent field is a contract error.
 */
export function adaptHomePopulations(value: unknown): HomePopulations | null {
  if (value === null || value === undefined) return null;
  const row = asObject(value, 'populations');
  return {
    registered_accounts: asInteger(row.registered_accounts, 'populations.registered_accounts'),
    guest_workspaces: asInteger(row.guest_workspaces, 'populations.guest_workspaces'),
    saved_project_notebooks: asInteger(
      row.saved_project_notebooks,
      'populations.saved_project_notebooks',
    ),
    coverage: asString(row.coverage, 'populations.coverage'),
  };
}

/**
 * Adapt the event window since the previous visit.
 *
 * `null` means the API returned no window (first visit, damaged record or an
 * unusable clock); the panel then shows current totals instead of deltas. Every
 * count is required, because a defaulted `0` would claim "no activity".
 */
export function adaptHomeSinceLastVisit(value: unknown): HomeSinceLastVisit | null {
  if (value === null || value === undefined) return null;
  const row = asObject(value, 'since_last_visit');
  return {
    since: asString(row.since, 'since_last_visit.since'),
    until: asString(row.until, 'since_last_visit.until'),
    new_registered_accounts: asInteger(
      row.new_registered_accounts,
      'since_last_visit.new_registered_accounts',
    ),
    new_guest_workspaces: asInteger(
      row.new_guest_workspaces,
      'since_last_visit.new_guest_workspaces',
    ),
    registered_project_contributors: asInteger(
      row.registered_project_contributors,
      'since_last_visit.registered_project_contributors',
    ),
    guest_project_contributors: asInteger(
      row.guest_project_contributors,
      'since_last_visit.guest_project_contributors',
    ),
    project_turns_without_timestamp: asInteger(
      row.project_turns_without_timestamp,
      'since_last_visit.project_turns_without_timestamp',
    ),
    coverage: asString(row.coverage, 'since_last_visit.coverage'),
  };
}

export function adaptOverviewResponse(value: unknown): OverviewResponse {
  const row = asObject(value, '/api/v1/professor/overview');
  const profile = asObject(row.facione_profile ?? {}, 'facione_profile');
  return {
    generated_at: asString(row.generated_at, 'generated_at'),
    students: asCount(row.students, 'students'),
    active_students_week: asCount(row.active_students_week, 'active_students_week'),
    total_conversations: asCount(row.total_conversations, 'total_conversations'),
    median_facione: adaptScoreValue(row.median_facione, 'median_facione'),
    median_stage: asOptionalString(row.median_stage, 'median_stage'),
    median_active_days: asOptionalNumber(row.median_active_days, 'median_active_days'),
    stage_distribution: asList(row.stage_distribution, 'stage_distribution', adaptStageDistribution),
    facione_profile: Object.fromEntries(
      Object.entries(profile).map(([key, entry]) => [key, adaptScoreValue(entry, `facione_profile.${key}`)]),
    ),
    weekly_activity: asList(row.weekly_activity, 'weekly_activity', (entry, path) => asObject(entry, path)),
    attention_students: asList(row.attention_students, 'attention_students', adaptStudentListItem),
    attention_students_count: asCount(row.attention_students_count, 'attention_students_count'),
    summary: asString(row.summary, 'summary'),
    visit_comparison: adaptHomeVisitComparison(row.visit_comparison),
    populations: adaptHomePopulations(row.populations),
    since_last_visit: adaptHomeSinceLastVisit(row.since_last_visit),
  };
}

function adaptContributorWeek(value: unknown, path: string): ContributorWeek {
  const row = asObject(value, path);
  return {
    week_start: asString(row.week_start, `${path}.week_start`),
    week_end: asString(row.week_end, `${path}.week_end`),
    distinct_contributors: asCount(row.distinct_contributors, `${path}.distinct_contributors`),
    saved_contributions: asCount(row.saved_contributions, `${path}.saved_contributions`),
  };
}

function adaptPartialWeek(value: unknown, path: string): CurrentPartialWeek {
  const row = asObject(value, path);
  return {
    week_start: asString(row.week_start, `${path}.week_start`),
    distinct_contributors: asCount(row.distinct_contributors, `${path}.distinct_contributors`),
    saved_contributions: asCount(row.saved_contributions, `${path}.saved_contributions`),
  };
}

function adaptPromptIntentWeek(value: unknown, path: string): PromptIntentWeek {
  const row = asObject(value, path);
  const counts = asObject(row.counts, `${path}.counts`);
  return {
    week_start: asString(row.week_start, `${path}.week_start`),
    week_end: asString(row.week_end, `${path}.week_end`),
    counts: Object.fromEntries(
      Object.entries(counts).map(([intent, count]) => [intent, asInteger(count, `${path}.counts.${intent}`)]),
    ),
    total: asInteger(row.total, `${path}.total`),
  };
}

/**
 * Adapt the additive prompt-intent block, or `null` when this read has none.
 *
 * Unlike the required contributor weeks, a damaged block disables only the
 * prompt chart: an absent block, a missing field, a non-integer count or a
 * count key the `intents` list does not name all return `null`. Nothing is
 * defaulted, rebucketed or backfilled from `saved_contributions`.
 */
export function adaptPromptIntents(value: unknown): WeeklyPromptIntents | null {
  if (value === null || value === undefined) return null;
  try {
    const row = asObject(value, 'prompt_intents');
    const intents = asArray(row.intents, 'prompt_intents.intents').map((intent, index) =>
      asString(intent, `prompt_intents.intents[${index}]`),
    );
    const weeks = asList(row.weeks, 'prompt_intents.weeks', adaptPromptIntentWeek);
    for (const week of weeks) {
      const countsNamed = Object.keys(week.counts).every((intent) => intents.includes(intent));
      const everyIntentCounted = intents.every((intent) => intent in week.counts);
      if (!countsNamed || !everyIntentCounted) return null;
    }
    return {
      unit: asString(row.unit, 'prompt_intents.unit'),
      timezone: asString(row.timezone, 'prompt_intents.timezone'),
      intents,
      weeks,
      coverage: asString(row.coverage, 'prompt_intents.coverage'),
    };
  } catch {
    return null;
  }
}

export function adaptContributorActivity(value: unknown): ContributorActivityResponse {
  const row = asObject(value, '/api/v1/professor/contributors');
  return {
    generated_at: asString(row.generated_at, 'generated_at'),
    timezone: asString(row.timezone, 'timezone'),
    weeks: asList(row.weeks, 'weeks', adaptContributorWeek),
    current_partial_week: adaptPartialWeek(row.current_partial_week, 'current_partial_week'),
    contributions_without_timestamp: asCount(
      row.contributions_without_timestamp,
      'contributions_without_timestamp',
    ),
    coverage: asString(row.coverage, 'coverage'),
    prompt_intents: adaptPromptIntents(row.prompt_intents),
  };
}

function adaptFollowUpReason(value: unknown, path: string): FollowUpReason {
  const row = asObject(value, path);
  return { code: asString(row.code, `${path}.code`), reason: asString(row.reason, `${path}.reason`) };
}

function adaptFollowUpRow(value: unknown, path: string): FollowUpRow {
  const row = asObject(value, path);
  return {
    id: asString(row.id, `${path}.id`),
    name: asString(row.name, `${path}.name`),
    last_saved_contribution: asOptionalString(row.last_saved_contribution, `${path}.last_saved_contribution`),
    days_since_saved: asCount(row.days_since_saved, `${path}.days_since_saved`),
    latest_project: asOptionalString(row.latest_project, `${path}.latest_project`),
    reasons: asList(row.reasons, `${path}.reasons`, adaptFollowUpReason),
  };
}

export function adaptFollowUp(value: unknown): FollowUpResponse {
  const row = asObject(value, '/api/v1/professor/follow-up');
  return {
    generated_at: asString(row.generated_at, 'generated_at'),
    threshold_days: asCount(row.threshold_days, 'threshold_days'),
    rows: asList(row.rows, 'rows', adaptFollowUpRow),
  };
}

function adaptProjectRow(value: unknown, path: string): ProjectRow {
  const row = asObject(value, path);
  return {
    notebook_id: asString(row.notebook_id, `${path}.notebook_id`),
    title: asString(row.title, `${path}.title`),
    current_stage: asString(row.current_stage, `${path}.current_stage`),
    last_saved_contribution: asOptionalString(row.last_saved_contribution, `${path}.last_saved_contribution`),
    owner_student_id: asString(row.owner_student_id, `${path}.owner_student_id`),
  };
}

export function adaptProjects(value: unknown): ProjectsResponse {
  const row = asObject(value, '/api/v1/professor/projects');
  return {
    rows: asList(row.rows, 'rows', adaptProjectRow),
    total: asCount(row.total, 'total'),
    page: asCount(row.page, 'page'),
    page_size: asCount(row.page_size, 'page_size'),
    page_count: asCount(row.page_count, 'page_count'),
  };
}

export function adaptStudents(value: unknown): StudentsResponse {
  const row = asObject(value, '/api/v1/professor/students');
  return {
    students: asList(row.students, 'students', adaptStudentListItem),
    total: asCount(row.total, 'total'),
  };
}

function adaptBandCount(value: unknown, path: string): { band: string; count: number } {
  const row = asObject(value, path);
  return { band: asString(row.band, `${path}.band`), count: asCount(row.count, `${path}.count`) };
}

function adaptStageComparison(value: unknown, path: string): { stage: string; median: number; sample_size: number } {
  const row = asObject(value, path);
  return {
    stage: asString(row.stage, `${path}.stage`),
    median: asNumber(row.median, `${path}.median`),
    sample_size: asCount(row.sample_size, `${path}.sample_size`),
  };
}

function adaptTrendPoint(value: unknown, path: string): { date: string; median: number; sample_size: number } {
  const row = asObject(value, path);
  return {
    date: asString(row.date, `${path}.date`),
    median: asNumber(row.median, `${path}.median`),
    sample_size: asCount(row.sample_size, `${path}.sample_size`),
  };
}

export function adaptCriticalThinking(value: unknown): CriticalThinkingResponse {
  const row = asObject(value, '/api/v1/professor/critical-thinking');
  const dimensions = asObject(row.dimensions ?? {}, 'dimensions');
  return {
    dimensions: Object.fromEntries(
      Object.entries(dimensions).map(([key, entry]) => [key, adaptScoreValue(entry, `dimensions.${key}`)]),
    ),
    stage_distribution: asList(row.stage_distribution, 'stage_distribution', adaptStageDistribution),
    distribution: asList(row.distribution, 'distribution', adaptBandCount),
    stage_comparison: asList(row.stage_comparison, 'stage_comparison', adaptStageComparison),
    trend: asList(row.trend, 'trend', adaptTrendPoint),
  };
}

export function adaptEngagement(value: unknown): EngagementResponse {
  const row = asObject(value, '/api/v1/professor/engagement');
  return {
    weekly_active_students: asList(row.weekly_active_students, 'weekly_active_students', (entry, path) => {
      const item = asObject(entry, path);
      return {
        week: asString(item.week, `${path}.week`),
        active_students: asCount(item.active_students, `${path}.active_students`),
      };
    }),
    weekly_messages: asList(row.weekly_messages, 'weekly_messages', (entry, path) => {
      const item = asObject(entry, path);
      return {
        week: asString(item.week, `${path}.week`),
        student_messages: asCount(item.student_messages, `${path}.student_messages`),
      };
    }),
    active_day_distribution: asList(row.active_day_distribution, 'active_day_distribution', (entry, path) => {
      const item = asObject(entry, path);
      return {
        days: asInteger(item.days, `${path}.days`),
        students: asCount(item.students, `${path}.students`),
      };
    }),
    estimated_active_time_distribution: asList(
      row.estimated_active_time_distribution,
      'estimated_active_time_distribution',
      (entry, path) => {
        const item = asObject(entry, path);
        return { band: asString(item.band, `${path}.band`), students: asCount(item.students, `${path}.students`) };
      },
    ),
    assessed_coach_responses: asCount(row.assessed_coach_responses, 'assessed_coach_responses'),
    source_grounded_responses: asCount(row.source_grounded_responses, 'source_grounded_responses'),
    source_grounded_percentage: asOptionalNumber(row.source_grounded_percentage, 'source_grounded_percentage'),
    inactive_students: asList(row.inactive_students, 'inactive_students', adaptStudentListItem),
    definition: asString(row.definition, 'definition'),
  };
}

function adaptCoOccurrence(value: unknown, path: string) {
  const row = asObject(value, path);
  return {
    left: asString(row.left, `${path}.left`),
    right: asString(row.right, `${path}.right`),
    count: asCount(row.count, `${path}.count`),
  };
}

function adaptCoAbsence(value: unknown, path: string) {
  const row = asObject(value, path);
  return {
    code: asString(row.code, `${path}.code`),
    family: asString(row.family, `${path}.family`),
    observations_without: asCount(row.observations_without, `${path}.observations_without`),
    active_coded: asCount(row.active_coded, `${path}.active_coded`),
  };
}

export function adaptResearchSummary(value: unknown): ResearchSummaryResponse {
  const row = asObject(value, '/api/v1/professor/research/summary');
  return {
    total_observations: asCount(row.total_observations, 'total_observations'),
    active_observations: asCount(row.active_observations, 'active_observations'),
    coding_status: asCountMap(row.coding_status, 'coding_status'),
    phases: asCountMap(row.phases, 'phases'),
    mean_confidence: asOptionalNumber(row.mean_confidence, 'mean_confidence'),
    co_occurrence: asList(row.co_occurrence, 'co_occurrence', adaptCoOccurrence),
    co_absence: asList(row.co_absence, 'co_absence', adaptCoAbsence),
    co_occurrence_note: asString(row.co_occurrence_note, 'co_occurrence_note'),
  };
}
