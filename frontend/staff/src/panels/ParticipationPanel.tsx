/**
 * Participation: saved turns and the students behind them, one complete week at
 * a time, with the recorded intent of those saved turns.
 *
 * The completed-week source excludes guests and is never summed into a class
 * total; the current week stays visibly separate until it ends. The prompt stack
 * renders only the payload's own `prompt_intents` block: when that block is
 * absent or malformed the chart says so and the saved-turn table still renders.
 */
import type { ContributorWeek, EngagementResponse, WeeklyPromptIntents } from '../api/types';
import { PROMPT_INTENT_LABELS, formatDay, promptIntentRows } from '../lib/derive';
import { Panel } from '../components/Panel';
import './panels.css';

interface ParticipationPanelProps {
  /** Accepted from the shell; this view reads the registered-only contributor weeks. */
  engagement: EngagementResponse;
  weeks: ContributorWeek[];
  /** The additive prompt-intent block, or null when this read has none. */
  promptIntents?: WeeklyPromptIntents | null;
  hidden: boolean;
}

/** Move a plain ISO day by a whole number of days without a timezone shift. */
function dayOffset(iso: string, days: number): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days));
  return date.toISOString().slice(0, 10);
}

/** A compact week span: 17–23 Aug, or 31 Aug – 6 Sep across a month. */
function weekSpan(startIso: string, endIso: string): string {
  const start = formatDay(startIso);
  const end = formatDay(endIso);
  const startMonth = startIso.slice(0, 7);
  const endMonth = endIso.slice(0, 7);
  if (startMonth === endMonth) {
    return `${start.split(' ')[0]}–${end}`;
  }
  return `${start} – ${end}`;
}

export function ParticipationPanel({ weeks, promptIntents = null, hidden }: ParticipationPanelProps) {
  const maxSaved = Math.max(0, ...weeks.map((week) => week.saved_contributions));
  const partialStart = weeks.length ? dayOffset(weeks[weeks.length - 1].week_end, 1) : null;
  const partialEnd = partialStart ? dayOffset(partialStart, 6) : null;
  const promptRows = promptIntents ? promptIntentRows(promptIntents.intents, promptIntents.weeks) : [];

  return (
    <Panel
      id="participation"
      title="Participation"
      subtitle="Saved turns and students, week by week."
      meta={weeks.length ? `${weeks.length} ${weeks.length === 1 ? 'complete week' : 'complete weeks'}` : 'No complete weeks'}
      hidden={hidden}
      bodyClassName="flex flex-col gap-5 max-[900px]:gap-4"
    >
      {weeks.length ? (
        <>
          <table className="lp-table lp-weeks-table" aria-label="Complete weeks">
            <colgroup>
              <col className="lp-col-week" />
              <col className="lp-col-turns" />
              <col className="lp-col-students" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Week</th>
                <th scope="col">Saved turns</th>
                <th scope="col">Students</th>
              </tr>
            </thead>
            <tbody>
              {weeks.map((week) => (
                <tr key={week.week_start}>
                  <td>
                    <span className="lp-week-range">
                      {weekSpan(week.week_start, week.week_end)}
                    </span>
                  </td>
                  <td>
                    <span className="lp-turn-cell">
                      <strong>{week.saved_contributions}</strong>
                      <span className="lp-track" aria-hidden="true">
                        <span
                          className={`lp-fill${week.saved_contributions === 0 ? ' lp-fill-empty' : ''}`}
                          style={{
                            width: `${
                              maxSaved === 0
                                ? 0
                                : Math.round((week.saved_contributions / maxSaved) * 1000) / 10
                            }%`,
                          }}
                        />
                      </span>
                    </span>
                  </td>
                  <td>
                    <span className="lp-week-students">{week.distinct_contributors}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <section className="lp-band" aria-labelledby="prompt-intents-band">
            <div className="lp-band-head">
              <h3 id="prompt-intents-band" className="label">
                Prompt intents by week
              </h3>
              {promptIntents ? <span className="lp-count">{promptIntents.unit}</span> : null}
            </div>

            {promptIntents ? (
              <>
                <ul className="pi-legend" aria-hidden="true">
                  {promptIntents.intents.map((intent) => (
                    <li key={intent}>
                      <i className={`pi-swatch pi-${intent}`} />
                      {PROMPT_INTENT_LABELS[intent] ?? 'Unknown'}
                    </li>
                  ))}
                </ul>

                <ul className="pi-weeks" aria-label="Prompt intents by week">
                  {promptRows.map((row) => (
                    <li key={row.weekStart} className="pi-week">
                      <span className="pi-week-head">
                        <span className="lp-week-range">{weekSpan(row.weekStart, row.weekEnd)}</span>
                        <span className="pi-total">
                          {row.total} {row.total === 1 ? 'saved turn' : 'saved turns'}
                        </span>
                      </span>
                      <span className="pi-bar" aria-hidden="true">
                        {row.segments
                          .filter((segment) => segment.count > 0)
                          .map((segment) => (
                            <span
                              key={segment.intent}
                              className={`pi-segment pi-${segment.intent}`}
                              style={{ flexGrow: segment.count, flexBasis: 0 }}
                            />
                          ))}
                      </span>
                      <span className="pi-values">
                        {row.segments.map((segment) => (
                          <span key={segment.intent} className="pi-value" data-intent={segment.intent}>
                            <i className={`pi-dot pi-${segment.intent}`} aria-hidden="true" />
                            {segment.label} <strong>{segment.count}</strong>
                          </span>
                        ))}
                      </span>
                    </li>
                  ))}
                </ul>

                <p className="lp-note">{promptIntents.coverage}</p>
              </>
            ) : (
              <div className="flex flex-col gap-[5px]">
                <p className="lp-empty">Prompt intents are unavailable for this read.</p>
                <p className="lp-note">
                  The prompt chart needs the contributors read’s own prompt-intent block. These counts
                  are not estimated from saved turns, message series or prompt text.
                </p>
              </div>
            )}
          </section>

          {partialStart && partialEnd ? (
            <div className="lp-week-open">
              <span className="lp-week-range">
                Current week {weekSpan(partialStart, partialEnd)}
              </span>
              <span className="lp-week-open-note">In progress · not counted until it ends</span>
            </div>
          ) : null}

          <div className="flex flex-col gap-[5px]">
            <p className="lp-note">
              A student counts once per week, across all of their projects. Saved turns are non-error
              student turns on an active branch; guest workspaces are excluded.
            </p>
            <p className="lp-note">
              Weekly counts are never added into a class total. Saved volume is not a measure of
              learning quality.
            </p>
          </div>
        </>
      ) : (
        <div className="flex flex-col gap-[5px]">
          <p className="lp-empty">No complete weeks are available.</p>
          <p className="lp-note">
            Weekly participation needs the contributor-weeks read. It is not estimated from the
            message series or filled with zeros.
          </p>
        </div>
      )}
    </Panel>
  );
}
