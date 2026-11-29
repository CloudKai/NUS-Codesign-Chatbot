/**
 * Display projections for the "Since your last visit" Home panel.
 *
 * Every value here comes from the staff API: the visit comparison carries the
 * only recorded history (stage counts) and the populations block carries three
 * current totals with no delta. Nothing is counted, estimated or inferred in
 * the browser, and nothing reads a clock except the freshness check, which is
 * given `now` by the caller.
 */
import type {
  HomePopulations,
  HomeSinceLastVisit,
  HomeVisitComparison,
  StageDistributionItem,
} from '../api/types';

export interface StageChip {
  label: string;
  count: number;
  /** `null` when the API returned no comparable earlier snapshot. */
  delta: number | null;
}

export interface PopulationCard {
  key: 'registered' | 'guest' | 'saved';
  label: string;
  value: number;
  unit: string;
}

export interface WindowCard {
  key: 'new-registered' | 'new-guest' | 'registered-project' | 'guest-project';
  label: string;
  value: number;
  unit: string;
}

/** Minutes after which the snapshot is named explicitly rather than assumed fresh. */
const STALE_AFTER_MINUTES = 15;

const MINUS = '\u2212';

/** Month names match `formatDay` in `derive.ts`, so one panel never mixes styles. */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Render one server timestamp as `Wed 18 Nov, 09:12` in the cohort timezone.
 *
 * Args:
 *   iso: Server ISO-8601 timestamp, usually UTC with an offset.
 *   timeZone: IANA zone from the API payload, so every viewer sees the same
 *     clock time for the same recorded moment.
 *
 * Returns:
 *   The label, or `null` when the value is missing or cannot be formatted. A
 *   missing timestamp is never replaced by the client clock.
 */
export function formatStamp(iso: string | null | undefined, timeZone: string): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = stampParts(date, timeZone);
  if (!parts) return null;
  const weekday = parts.find((part) => part.type === 'weekday')?.value ?? '';
  const day = Number(parts.find((part) => part.type === 'day')?.value ?? '');
  const month = Number(parts.find((part) => part.type === 'month')?.value ?? '');
  const hour = parts.find((part) => part.type === 'hour')?.value ?? '';
  const minute = parts.find((part) => part.type === 'minute')?.value ?? '';
  if (!weekday || !day || !MONTHS[month - 1] || !hour || !minute) return null;
  return `${weekday} ${day} ${MONTHS[month - 1]}, ${hour}:${minute}`;
}

function stampParts(date: Date, timeZone: string): Intl.DateTimeFormatPart[] | null {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone,
      weekday: 'short',
      day: 'numeric',
      month: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
  } catch {
    // An unusable zone from the payload yields no label: a silent UTC fallback
    // would print a real instant under the wrong clock time.
    return null;
  }
}

/**
 * Name the snapshot time only when it is no longer fresh.
 *
 * Args:
 *   generatedAt: `generated_at` from the same response as the visit record.
 *   timeZone: Cohort timezone for the label.
 *   now: Current epoch milliseconds, supplied by the caller.
 *
 * Returns:
 *   `snapshot Wed 18 Nov, 09:12` past the freshness window, otherwise `null`.
 */
export function snapshotLabel(
  generatedAt: string,
  timeZone: string,
  now: number,
): string | null {
  const stamp = Date.parse(generatedAt);
  if (Number.isNaN(stamp)) return null;
  if (now - stamp < STALE_AFTER_MINUTES * 60_000) return null;
  const label = formatStamp(generatedAt, timeZone);
  return label ? `snapshot ${label}` : null;
}

/** Render an integer change with an explicit sign; the sign is the signal. */
export function signed(delta: number): string {
  if (delta > 0) return `+${delta}`;
  if (delta < 0) return `${MINUS}${Math.abs(delta)}`;
  return '0';
}

/** Colour class for a change; the glyph stays in the text, never colour alone. */
export function stageDirection(delta: number): 'slv-up' | 'slv-down' | 'slv-flat' {
  if (delta > 0) return 'slv-up';
  if (delta < 0) return 'slv-down';
  return 'slv-flat';
}

/** Direction as a word, for the visually hidden sentence on each chip. */
export function spokenDirection(delta: number): string {
  if (delta > 0) return 'up';
  if (delta < 0) return 'down';
  return 'no change';
}

/** The API's own stage label, with the one label that reads as an absence. */
export function stageLabel(stage: string): string {
  return stage === 'Not started' ? 'No recorded stage' : stage;
}

/**
 * Build the stage row in workflow order.
 *
 * A returning visit uses the comparison rows so each chip carries the server's
 * current count and net change. A first visit, or a response with no visit
 * record, uses the current distribution with `delta: null` — never a zero.
 */
export function stageChips(
  comparison: HomeVisitComparison | null,
  distribution: StageDistributionItem[],
): StageChip[] {
  if (comparison && !comparison.first_visit && comparison.changes.length > 0) {
    return comparison.changes.map((change) => ({
      label: stageLabel(change.stage),
      count: change.current,
      delta: change.delta,
    }));
  }
  return distribution.map((item) => ({
    label: stageLabel(item.stage),
    count: item.count,
    delta: null,
  }));
}

/**
 * Build the three population cards the API can support.
 *
 * There is no verified guest saved-work metric in the contract, so that card is
 * absent rather than zero: `0` would claim nobody saved, absence claims it is
 * not counted.
 */
export function populationCards(populations: HomePopulations | null): PopulationCard[] {
  if (!populations) return [];
  return [
    { key: 'registered', label: 'Registered accounts', value: populations.registered_accounts, unit: 'accounts' },
    { key: 'guest', label: 'Guest workspaces', value: populations.guest_workspaces, unit: 'workspaces' },
    { key: 'saved', label: 'Saved project notebooks', value: populations.saved_project_notebooks, unit: 'notebooks' },
  ];
}

/** Capitalise the API's unit name for a row label: `workspace accounts`. */
export function unitLabel(unit: string): string {
  const cleaned = unit.trim();
  if (!cleaned) return '';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

/**
 * Build the four event-window cards the API returns for a returning visit.
 *
 * Each count is a distinct event in the half-open window since the previous
 * visit, in its own unit; they are separate questions and never a total. A
 * verified zero is a real answer ("no such event in the window"), so unlike a
 * missing metric it is rendered.
 */
export function windowCards(window: HomeSinceLastVisit): WindowCard[] {
  return [
    {
      key: 'new-registered',
      label: 'New registered accounts',
      value: window.new_registered_accounts,
      unit: 'accounts',
    },
    {
      key: 'new-guest',
      label: 'New guest workspaces',
      value: window.new_guest_workspaces,
      unit: 'workspaces',
    },
    {
      key: 'registered-project',
      label: 'Registered project contributors',
      value: window.registered_project_contributors,
      unit: 'accounts',
    },
    {
      key: 'guest-project',
      label: 'Guest project contributors',
      value: window.guest_project_contributors,
      unit: 'workspaces',
    },
  ];
}

/** True when the window recorded no event of any of its four kinds. */
export function windowIsEmpty(window: HomeSinceLastVisit): boolean {
  return windowCards(window).every((card) => card.value === 0);
}
