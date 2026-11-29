/**
 * Research: the aggregate state of saved research coding, with one active
 * denominator and no identity, prompt, ranking or export controls. The audited
 * review workflow stays in the existing staff surface.
 */
import type { ResearchSummaryResponse } from '../api/types';
import { Panel } from '../components/Panel';
import './panels.css';

interface ResearchPanelProps {
  research: ResearchSummaryResponse;
  hidden: boolean;
}

const STATUS_ORDER = [
  { key: 'coded', label: 'Coded' },
  { key: 'partial', label: 'Partial' },
  { key: 'uncoded', label: 'Uncoded' },
] as const;

export function ResearchPanel({ research, hidden }: ResearchPanelProps) {
  const active = research.active_observations;
  const recorded = research.total_observations;
  const confidence = research.mean_confidence;
  const statuses = STATUS_ORDER.map((status) => ({
    ...status,
    count: research.coding_status[status.key] ?? null,
  }));
  const hasActive = active > 0;

  return (
    <Panel
      id="research"
      title="Research"
      subtitle="Aggregate coding status for saved research observations."
      hidden={hidden}
      bodyClassName="flex flex-col gap-5 max-[900px]:gap-4"
    >
      <div className="flex flex-col gap-[5px]">
        <span className="lp-label">Active observations by coding status</span>

        {hasActive ? (
          <>
            <p className="lp-figure-line">
              <strong>{active} active</strong>
              {recorded > active ? ` of ${recorded} recorded observations` : ' observations recorded'}
            </p>
            <span className="lp-stack" aria-hidden="true">
              {statuses.map((status) => (
                <span
                  key={status.key}
                  className={`lp-seg lp-seg-${status.key}`}
                  style={{ width: `${status.count === null ? 0 : (status.count / active) * 100}%` }}
                />
              ))}
            </span>
            <ul className="lp-status-list" aria-label="Active observations by coding status">
              {statuses.map((status) => (
                <li key={status.key} className="lp-status-row">
                  <span className={`lp-swatch lp-seg-${status.key}`} aria-hidden="true" />
                  <span>{status.label}</span>
                  <span className="lp-status-count">
                    {status.count === null ? 'Unknown' : status.count}
                  </span>
                </li>
              ))}
            </ul>
            {recorded > active ? (
              <p className="lp-note">
                Only active observations are counted above; inactive recorded observations are not
                included.
              </p>
            ) : null}
          </>
        ) : (
          <>
            <p className="lp-empty">No active research observations.</p>
            {recorded > 0 ? (
              <p className="lp-note">
                {recorded} recorded observations are inactive and are not counted here.
              </p>
            ) : null}
          </>
        )}
      </div>

      <div className="flex flex-col gap-[5px] border-t border-line-soft pt-5 max-[900px]:pt-4">
        <span className="lp-label">Mean evidence confidence</span>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-[5px]">
          {confidence === null ? (
            <span className="lp-unknown">Not recorded</span>
          ) : (
            <span className="lp-figure-value">{confidence.toFixed(2)}</span>
          )}
        </div>
        <p className="lp-note">
          {hasActive
            ? 'Averaged across active observations that carry a confidence value; observations without one are excluded. The number with a value and the scale are not returned.'
            : 'No active observations to average.'}
        </p>
      </div>

      <div className="border-t border-line-soft pt-5 max-[900px]:pt-4">
        <p className="lp-note">
          Coding, review, adjudication and CSV export stay in the existing audited staff workflow.
        </p>
      </div>
    </Panel>
  );
}
