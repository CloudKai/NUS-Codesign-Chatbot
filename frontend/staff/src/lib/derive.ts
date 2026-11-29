/**
 * Pure projections from protected lecturer API shapes to display values.
 *
 * Nothing here reads a clock or a network response: week labels, bar widths
 * and the chart geometry are deterministic so the preview and its tests agree.
 */
import type {
  ContributorWeek,
  FollowUpRow,
  ProjectRow,
  StageDistributionItem,
  StudentListItem,
} from '../api/types';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface LinePoint {
  value: number;
  weekLabel: string;
  dateLabel: string;
  weekStart: string;
  weekEnd: string;
}

export interface ChartPoint {
  x: number;
  y: number;
  value: number;
  index: number;
}

export interface ChartTick {
  x: number;
  weekLabel: string;
  dateLabel: string;
}

export interface LineGeometry {
  path: string;
  points: ChartPoint[];
  xTicks: ChartTick[];
  yTicks: Array<{ value: number; y: number }>;
  plot: { left: number; right: number; top: number; bottom: number };
}

function isoDay(iso: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!match) return null;
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

/** Render an ISO date as `17 Aug` without letting the local timezone shift the day. */
export function formatDay(iso: string | null | undefined): string {
  if (!iso) return '—';
  const parts = isoDay(iso);
  if (!parts) return '—';
  return `${parts.day} ${MONTHS[parts.month - 1]}`;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Build the four completed-week series; an in-progress week is never appended. */
export function contributorSeries(weeks: ContributorWeek[]): LinePoint[] {
  return weeks.map((week, index) => ({
    value: week.distinct_contributors,
    weekLabel: `W${index + 1}`,
    dateLabel: formatDay(week.week_start),
    weekStart: week.week_start,
    weekEnd: week.week_end,
  }));
}

/** Build the saved-turn series for the Participation view on the completed-week calendar. */
export function participationSeriesForWeeks(
  weeks: ContributorWeek[],
  messages: Array<{ week: string; student_messages: number }>,
): LinePoint[] {
  const byWeek = new Map(messages.map((item) => [item.week, item.student_messages]));
  return weeks.map((week, index) => ({
    value: byWeek.get(week.week_start) ?? 0,
    weekLabel: `W${index + 1}`,
    dateLabel: formatDay(week.week_start),
    weekStart: week.week_start,
    weekEnd: week.week_end,
  }));
}

/** Scale values into an SVG line chart with exact tick values and no smoothing. */
export function lineGeometry(
  values: number[],
  options: { width: number; height: number; compact: boolean },
): LineGeometry {
  const margins = options.compact
    ? { left: 26, right: 12, top: 26, bottom: 46 }
    : { left: 36, right: 24, top: 30, bottom: 42 };
  const left = margins.left;
  const right = options.width - margins.right;
  const top = margins.top;
  const bottom = options.height - margins.bottom;
  const maxValue = Math.max(0, ...values);
  const yMax = Math.max(4, Math.ceil(maxValue / 2) * 2);
  const step = values.length > 1 ? (right - left) / (values.length - 1) : 0;
  const yFor = (value: number) => bottom - (value / yMax) * (bottom - top);
  const points = values.map((value, index) => ({
    x: round2(left + index * step),
    y: round2(yFor(value)),
    value,
    index,
  }));
  const path = points
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x} ${point.y}`)
    .join(' ');
  const yTicks: Array<{ value: number; y: number }> = [];
  for (let value = yMax; value >= 0; value -= 2) {
    yTicks.push({ value, y: round2(yFor(value)) });
  }
  const xTicks: ChartTick[] = points.map((point, index) => ({
    x: point.x,
    weekLabel: `W${index + 1}`,
    dateLabel: '',
  }));
  return { path, points, xTicks, yTicks, plot: { left, right, top, bottom } };
}

/** Bar lengths compare stages with each other; counts stay exact and visible. */
export function stageRows(distribution: StageDistributionItem[]) {
  const maxCount = Math.max(0, ...distribution.map((item) => item.count));
  return distribution.map((item) => ({
    label: item.stage === 'Not started' ? 'No recorded stage' : item.stage,
    count: item.count,
    width: percentWidth(item.count, maxCount),
  }));
}

/** A share of the largest bucket, rounded to one decimal for a CSS width. */
export function percentWidth(count: number, maximum: number): number {
  return maximum === 0 ? 0 : Math.round((count / maximum) * 1000) / 10;
}

/** One label for the cohort period, built from the protected week range. */
export function weekRangeLabel(weeks: ContributorWeek[]): string {
  if (weeks.length === 0) return 'No completed weeks';
  const first = weeks[0];
  const last = weeks[weeks.length - 1];
  return `${formatDay(first.week_start)} – ${formatDay(last.week_end)} ${last.week_end.slice(0, 4)}`;
}

/** Default staff sort: most recent saved activity first, unknown activity last. */
export function sortStudents(
  students: StudentListItem[],
  mode: 'recent' | 'name',
): StudentListItem[] {
  const sorted = [...students];
  if (mode === 'name') {
    sorted.sort((a, b) => a.name.localeCompare(b.name));
    return sorted;
  }
  sorted.sort((a, b) => {
    if (!a.last_active && !b.last_active) return a.name.localeCompare(b.name);
    if (!a.last_active) return 1;
    if (!b.last_active) return -1;
    return b.last_active.localeCompare(a.last_active);
  });
  return sorted;
}

/** Reverse the follow-up worklist lookup so a roster row can carry its flag. */
export function followUpIds(rows: FollowUpRow[]): Set<string> {
  return new Set(rows.map((row) => row.id));
}

export function isFollowUp(student: StudentListItem, rows: FollowUpRow[]): boolean {
  return followUpIds(rows).has(student.id);
}

/**
 * Narrow the roster by the authorisation-scoped follow-up list and then by a
 * typed query. The query is matched locally against the rows the API returned;
 * it never implies a cohort-wide search.
 */
export function filterStudents(
  students: StudentListItem[],
  followUp: FollowUpRow[],
  onlyFollowUp: boolean,
  query = '',
): StudentListItem[] {
  const scoped = onlyFollowUp
    ? (() => {
        const ids = followUpIds(followUp);
        return students.filter((student) => ids.has(student.id));
      })()
    : students;
  const needle = query.trim().toLowerCase();
  if (!needle) return scoped;
  return scoped.filter((student) =>
    [student.name, student.current_stage ?? ''].some((value) => value.toLowerCase().includes(needle)),
  );
}

/** Keep the badge factual: the number of days since the last saved contribution. */
export function followUpRow(row: FollowUpRow) {
  return {
    name: row.name,
    daysLabel:
      row.days_since_saved > 0
        ? `${row.days_since_saved}d idle`
        : row.last_saved_contribution
          ? 'Saved today'
          : 'No saved date',
    lastSaved: formatDay(row.last_saved_contribution),
    project: row.latest_project ?? null,
    reasons: row.reasons.map((reason) => reason.reason),
  };
}

/** Active-day buckets are counts of accounts, not sessions or scores. */
export function activeDayRows(buckets: Array<{ days: number; students: number }>) {
  const maxCount = Math.max(0, ...buckets.map((bucket) => bucket.students));
  return buckets.map((bucket) => ({
    days: bucket.days,
    label: `${bucket.days} day${bucket.days === 1 ? '' : 's'}`,
    count: bucket.students,
    width: percentWidth(bucket.students, maxCount),
  }));
}

export const STAGE_ORDER = [
  'Problem identification',
  'Concept generation',
  'Design specification',
  'Ethics & Critical Thinking',
  'Reflection',
] as const;

/** Map an authoritative stage label to its one-based position in the Thinking Path. */
export function stagePosition(stage: string | null | undefined): number {
  if (!stage) return 0;
  const index = STAGE_ORDER.indexOf(stage as (typeof STAGE_ORDER)[number]);
  return index === -1 ? 0 : index + 1;
}

/** A project row's stage is authoritative; never infer it from activity. */
export function projectStage(row: ProjectRow): { label: string; position: number } {
  return { label: row.current_stage || 'Not recorded', position: stagePosition(row.current_stage) };
}

/** Stored intent ids the prompt chart labels; anything else is `unknown`. */
export const PROMPT_INTENT_LABELS: Record<string, string> = {
  lecture_help: 'Lecture help',
  improve_design: 'Improve design',
  project_coaching: 'Project coaching',
  unknown: 'Unknown',
};

export interface PromptIntentSegment {
  intent: string;
  label: string;
  count: number;
}

export interface PromptIntentWeekRow {
  weekStart: string;
  weekEnd: string;
  total: number;
  segments: PromptIntentSegment[];
}

/**
 * Project the payload's weekly stack for the chart, in payload order.
 *
 * Counts are read from `counts` only: every listed intent is present, so a zero
 * is a recorded zero. The stacked widths use those counts, never a re-derived
 * total, and a zero week produces no segments.
 */
export function promptIntentRows(
  intents: string[],
  weeks: Array<{ week_start: string; week_end: string; counts: Record<string, number>; total: number }>,
): PromptIntentWeekRow[] {
  return weeks.map((week) => ({
    weekStart: week.week_start,
    weekEnd: week.week_end,
    total: week.total,
    segments: intents.map((intent) => ({
      intent,
      label: PROMPT_INTENT_LABELS[intent] ?? 'Unknown',
      count: week.counts[intent],
    })),
  }));
}
