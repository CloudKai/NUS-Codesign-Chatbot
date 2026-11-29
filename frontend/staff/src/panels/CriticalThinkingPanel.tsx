/**
 * Critical thinking: what saved assessments say about the cohort, stated as a
 * descriptive and provisional teaching signal. A dimension with no saved score
 * is unknown, never zero.
 */
import type { CriticalThinkingResponse } from '../api/types';
import { Panel } from '../components/Panel';
import './panels.css';

interface CriticalThinkingPanelProps {
  thinking: CriticalThinkingResponse;
  hidden: boolean;
}

const DIMENSION_ORDER = [
  'Analysis',
  'Interpretation',
  'Inference',
  'Evaluation',
  'Explanation',
  'Self-Regulation',
];

export function CriticalThinkingPanel({ thinking, hidden }: CriticalThinkingPanelProps) {
  const dimensions = DIMENSION_ORDER.map((label) => {
    const score = thinking.dimensions[label];
    const value = score?.value ?? null;
    const sample = score?.sample_size ?? 0;
    return { label, value, sample, unknown: value === null || sample === 0 };
  });
  const scored = thinking.distribution.reduce((sum, band) => sum + band.count, 0);
  const hasScores = scored > 0 || dimensions.some((dimension) => !dimension.unknown);

  return (
    <Panel
      id="thinking"
      title="Critical thinking"
      subtitle="Saved assessments, on the 0–4 scale."
      meta={scored > 0 ? `${scored} ${scored === 1 ? 'account' : 'accounts'} with a saved overall score` : hasScores ? 'Descriptive cohort means' : 'No saved scores'}
      hidden={hidden}
      bodyClassName="flex flex-col gap-5 max-[900px]:gap-4"
    >
      <p className="lp-sub">
        <span>Descriptive</span>
        <span aria-hidden="true"> · </span>
        <span>Provisional</span>
        <span aria-hidden="true"> · </span>
        <span>Not a grade</span>
      </p>

      {hasScores ? (
        <>
          <div className="flex flex-col gap-[5px]">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-[5px]">
              <span className="lp-label">Reasoning dimensions</span>
              <span className="lp-sub">Mean score · sample size (n)</span>
            </div>
            <ul className="lp-metrics" aria-label="Reasoning dimensions">
              {dimensions.map((dimension) => (
                <li key={dimension.label} className="lp-metric">
                  <span className="sr">
                    {dimension.unknown
                      ? `${dimension.label}: no saved score, ${dimension.sample} saved assessments.`
                      : `${dimension.label}: mean ${dimension.value?.toFixed(1)} out of 4, ${dimension.sample} saved assessments.`}
                  </span>
                  <span className="lp-metric-name" aria-hidden="true">
                    {dimension.label}
                  </span>
                  {dimension.unknown ? (
                    <span className="lp-missing" aria-hidden="true" />
                  ) : (
                    <span className="lp-track" aria-hidden="true">
                      <span
                        className="lp-fill"
                        style={{
                          width:
                            dimension.value === null
                              ? 0
                              : `${Math.min(100, Math.max(0, (dimension.value / 4) * 100))}%`,
                        }}
                      />
                    </span>
                  )}
                  <span className="lp-metric-value" aria-hidden="true">
                    {dimension.unknown ? (
                      <span className="lp-unknown">Unknown</span>
                    ) : (
                      <span>{dimension.value?.toFixed(1)}</span>
                    )}{' '}
                    <span className="lp-n">(n={dimension.sample})</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>

          {thinking.distribution.length ? (
            <div className="flex flex-col gap-[5px]">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-[5px]">
                <span className="lp-label">Overall score bands</span>
                <span className="lp-sub">Count</span>
              </div>
              <ul className="lp-bands" aria-label="Accounts by mean band">
                {thinking.distribution.map((band) => (
                  <li key={band.band} className="lp-band-row">
                    <span className="lp-band-label">{band.band}</span>
                    <span className="lp-band-count">{band.count}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <p className="lp-note">
            0–4 scale from saved assessments. Each dimension uses its own saved sample (n). Bands are
            half-open and begin at 1.0, as returned by the API; the final band includes 4.0. Accounts
            without a saved overall score are not counted.
          </p>
        </>
      ) : (
        <div className="flex flex-col gap-[5px]">
          <p className="lp-empty">No saved critical-thinking assessments yet.</p>
          <p className="lp-note">
            Cohort means appear after an assessment is saved. Missing scores stay unknown, not zero.
          </p>
        </div>
      )}
    </Panel>
  );
}
