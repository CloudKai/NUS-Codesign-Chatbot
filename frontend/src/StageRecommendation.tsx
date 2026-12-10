/** Inline stage decision card and milestone banner shown inside the transcript. */
import type { Project } from './api';
import { Icon } from './Icon';
import { latestStageWork, workExcerpt } from './stageWork';

export type Milestone = { kind: 'stage'; completed: number; total: number; next: string; from: string } | { kind: 'finished' };

export function StageRecommendation({ project, disabled, act, decideInReview }: {
  project: Project; disabled: boolean; act: (route: string, body: object) => Promise<void>;
  /** Set while Review is docked and open: one decision belongs in one place, so link there instead. */
  decideInReview?: () => void;
}) {
  const pending = project.pending;
  if (!pending) return null;
  const target = project.stages.find(stage => stage.id === pending.to_stage)?.label ?? 'the next stage';
  const current = project.stages.find(stage => stage.id === project.current_stage);
  const work = current ? latestStageWork(current) : null;
  const route = `resolve/${encodeURIComponent(pending.id)}`;
  if (decideInReview) return <section className="stage-card stage-card-compact" aria-labelledby="stage-card-title">
    <h3 id="stage-card-title"><Icon name="path"/> Coach recommendation</h3>
    <p className="stage-card-target">Your coach suggests moving to {target}.</p>
    <div className="stage-actions">
      <button onClick={decideInReview}>Decide in Review</button>
    </div>
  </section>;
  return <section className="stage-card" aria-labelledby="stage-card-title">
    <h3 id="stage-card-title"><Icon name="path"/> Coach recommendation</h3>
    <p className="stage-card-target">Next stage: {target}</p>
    <p>{pending.rationale}</p>
    <div className="stage-actions">
      <button className="primary" disabled={disabled} onClick={() => void act(route, { accepted: true })}>Move to {target}</button>
      <button disabled={disabled} onClick={() => void act(route, { accepted: false })}>Stay here</button>
    </div>
    {work ? <p className="stage-card-work"><strong>Your work:</strong> {workExcerpt(work.text)}</p> : null}
    {current?.criteria.length ? <details className="stage-block stage-card-criteria">
      <summary>What you're confirming ({current.criteria.length})</summary>
      <ul className="stage-criteria">{current.criteria.map(item => <li key={item}>{item}</li>)}</ul>
    </details> : null}
  </section>;
}

export function MilestoneBanner({ milestone, onDismiss, onReview, onReflect }: {
  milestone: Milestone; onDismiss: () => void; onReview: () => void; onReflect: (stage: string) => void;
}) {
  return <section className="milestone" role="status" aria-label="Milestone">
    <span className="milestone-icon" aria-hidden="true"><Icon name="flag"/></span>
    <div className="milestone-text">
      {milestone.kind === 'stage'
        ? <><strong>Stage {milestone.completed} of {milestone.total} complete</strong><span>Next: {milestone.next}</span></>
      : <><strong>You finished the Thinking Path</strong><span>Open Review to see your summary and feedback on your critical-thinking skills.</span></>}
    </div>
    {milestone.kind === 'finished' ? <button onClick={onReview}>Open Review</button>
      : <button onClick={() => onReflect(milestone.from)}>Add a reflection</button>}
    <button className="icon-button" aria-label="Dismiss milestone" title="Dismiss" onClick={onDismiss}><Icon name="close"/></button>
  </section>;
}
