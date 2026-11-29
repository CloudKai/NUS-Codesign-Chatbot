/**
 * Home: what changed since this lecturer's previous visit, then the class trend.
 *
 * Bands, in fixed order: the recorded window, the change cards, the current
 * stage counts with their recorded net change, the completed contributor weeks,
 * and the handoff to named Students. Every number is a server aggregate;
 * nothing is counted, attributed or inferred in the browser.
 *
 * Two data states share the card band and never mix:
 *   - returning, `since_last_visit` present: the four event-window counts, each
 *     "since {D Mon}", with no invented total;
 *   - first visit (or no window): three current population totals, each "now".
 */
import { LineChart } from '../components/LineChart';
import { Panel } from '../components/Panel';
import type { ContributorActivityResponse, OverviewResponse } from '../api/types';
import { contributorSeries, formatDay, weekRangeLabel } from '../lib/derive';
import {
  formatStamp,
  populationCards,
  signed,
  snapshotLabel,
  spokenDirection,
  stageChips,
  stageDirection,
  unitLabel,
  windowCards,
  windowIsEmpty,
} from '../lib/visit';

interface ClassProgressPanelProps {
  overview: OverviewResponse;
  contributors: ContributorActivityResponse;
  hidden: boolean;
  /** Switches to the Students view; omitted when that view is not available. */
  onOpenStudents?: () => void;
  /** Current epoch milliseconds, injected by tests; defaults to the clock. */
  now?: number;
}

export function ClassProgressPanel({
  overview,
  contributors,
  hidden,
  onOpenStudents,
  now = Date.now(),
}: ClassProgressPanelProps) {
  const timeZone = contributors.timezone;
  const visit = overview.visit_comparison ?? null;
  const window = overview.since_last_visit ?? null;
  const firstVisit = visit?.first_visit === true;
  const returning = visit !== null && !firstVisit;
  const baseline = formatStamp(visit?.previous_captured_at, timeZone);
  const sinceLabel = window ? formatStamp(window.since, timeZone) : null;
  const sinceDay = window && formatDay(window.since) !== '—' ? formatDay(window.since) : null;
  const snapshot = snapshotLabel(overview.generated_at, timeZone, now);
  const chips = stageChips(visit, overview.stage_distribution);
  const changed = returning && visit.changes.some((change) => change.delta !== 0);

  // The window counts events; the populations are current totals. A window that
  // the API refused to build is not replaced with zeros.
  const cards = window
    ? windowCards(window).map((card) => ({ key: card.key, label: card.label, value: card.value, unit: card.unit }))
    : populationCards(overview.populations ?? null).map((card) => ({
        key: card.key,
        label: card.label,
        value: card.value,
        unit: card.unit,
      }));
  const foot = window ? (sinceDay ? `since ${sinceDay}` : 'since your last visit') : 'now';

  const series = contributorSeries(contributors.weeks);
  const range = weekRangeLabel(contributors.weeks);
  const partial = contributors.current_partial_week;
  const description = [
    `Distinct registered contributors across ${series.length} complete Singapore weeks.`,
    ...series.map((point) => `${point.dateLabel}–${formatDay(point.weekEnd)}: ${point.value}`),
    'Current partial week not plotted.',
  ].join(' ');

  const cutoff = window
    ? sinceLabel
      ? `Since ${sinceLabel}`
      : 'Showing this visit’s recorded activity window.'
    : firstVisit
      ? 'First visit — no earlier baseline. Showing current totals.'
      : returning && baseline
        ? `Stage counts compared with ${baseline}`
        : 'Showing current totals.';
  const cutoffParts = [
    cutoff,
    window ? null : 'Guest saved work is not counted yet',
    snapshot,
  ].filter((part): part is string => Boolean(part));

  const stageNote = returning
    ? window && windowIsEmpty(window) && !changed
      ? `No new activity ${sinceDay ? `since ${sinceDay}` : 'since your last visit'}. Stage progress is unchanged.`
      : changed
        ? 'Stage moves and enrolments are not inferred.'
        : `No stage-count change ${sinceDay ? `since ${sinceDay}` : 'since your last visit'}.`
    : firstVisit
      ? 'No earlier visit to compare with.'
      : 'No earlier visit was returned with this snapshot.';

  return (
    <Panel
      id="progress"
      title="Since your last visit"
      subtitle="What changed since you last opened this, and where the class sits now."
      meta={
        <span data-testid="slv-cutoff" className="flex flex-wrap items-baseline gap-x-[5px] gap-y-0">
          {cutoffParts.map((part, index) => (
            <span key={part} className="whitespace-nowrap max-[640px]:whitespace-normal">
              {index > 0 ? <span aria-hidden="true">· </span> : null}
              {part}
            </span>
          ))}
        </span>
      }
      hidden={hidden}
      bodyClassName="flex flex-col gap-4"
    >
      {cards.length > 0 ? (
        <>
          <ul className="slv-cards" data-count={cards.length} aria-label={window ? 'Since your last visit' : 'Current populations'}>
            {cards.map((card) => (
              <li key={card.key} className="slv-card">
                <span className="slv-card-label">{card.label}</span>
                <span className="slv-card-value">{card.value}</span>
                <span className="slv-card-foot">{foot}</span>
                <span className="sr">
                  {card.label}: {card.value} {foot}.
                </span>
              </li>
            ))}
          </ul>
          {window && window.project_turns_without_timestamp > 0 ? (
            <p className="micro">
              {window.project_turns_without_timestamp} saved project turns have no usable timestamp and
              are not counted here.
            </p>
          ) : null}
        </>
      ) : null}

      <section className="min-w-0" aria-labelledby="stage-band">
        <div className="flex flex-wrap items-baseline justify-between gap-x-[15px] gap-y-[5px]">
          <h3 id="stage-band" className="label mb-0">
            Current stages
          </h3>
          {visit?.unit ? <span className="hint">{unitLabel(visit.unit)}</span> : null}
        </div>
        <ul className="slv-stages" aria-label="Current stages">
          {chips.map((chip) => (
            <li key={chip.label} className="slv-chip">
              <span className="slv-chip-name">{chip.label}</span>
              <span className="slv-chip-now">{chip.count}</span>
              {chip.delta === null ? (
                <span className="slv-chip-net slv-flat">now</span>
              ) : (
                <span className={`slv-chip-net ${stageDirection(chip.delta)}`}>
                  {signed(chip.delta)} net
                </span>
              )}
              <span className="sr">
                {chip.label}: {chip.count} now
                {chip.delta === null
                  ? ', no earlier snapshot to compare.'
                  : `, ${spokenDirection(chip.delta)} since the previous visit.`}
              </span>
            </li>
          ))}
        </ul>
        <p className="micro">{stageNote}</p>
      </section>

      <section className="min-w-0 border-t border-line-soft pt-4" aria-labelledby="week-band">
        <div className="flex flex-wrap items-baseline justify-between gap-x-[15px] gap-y-[5px]">
          <h3 id="week-band" className="label mb-0">
            Contributors by week
          </h3>
          <span className="legend" aria-hidden="true">
            <span>
              <i className="lg" />
              Full week
            </span>
            <span>
              <i className="lg open" />
              Partial week, not plotted
            </span>
          </span>
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)_300px] gap-5 max-[1080px]:grid-cols-1 max-[1080px]:gap-3">
          <div className="min-w-0">
            <LineChart
              title="Distinct registered contributors by week"
              description={description}
              series={series}
            />
            <p className="micro">
              {series.length ? `${range}. ` : ''}
              {contributors.coverage}
            </p>
          </div>
          <div className="flex min-w-0 flex-col gap-[5px]">
            <div className="partial">
              <span className="open-mark" aria-hidden="true" />
              <p>
                <strong>Current partial week · from {formatDay(partial.week_start)}.</strong>{' '}
                {partial.distinct_contributors} contributors · {partial.saved_contributions} saved turns.
                Not plotted.
              </p>
            </div>
            {contributors.contributions_without_timestamp > 0 ? (
              <p className="micro">
                {contributors.contributions_without_timestamp} saved contributions have no usable
                timestamp and are not plotted.
              </p>
            ) : null}
            {onOpenStudents ? (
              <div className="mt-auto flex justify-start pt-[5px]">
                <button type="button" className="slv-link" onClick={onOpenStudents}>
                  See who → Students
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </section>
    </Panel>
  );
}
