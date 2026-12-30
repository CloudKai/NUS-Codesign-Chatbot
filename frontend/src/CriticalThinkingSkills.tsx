/** CDE2300’s six saved Facione critical-thinking ratings and optional guidance. */
import { useState } from 'react';
import type { Project } from './api';
import { Icon } from './Icon';
import { skillExplanation, skillLevel, skillTip } from './coachingContent';

/** Canonical order and labels from backend/learning/journey.py FACIONE_DIMENSIONS. */
export const criticalThinkingDimensions = ['Analysis', 'Interpretation', 'Inference', 'Evaluation', 'Explanation', 'Self-Regulation'] as const;

/** Show all saved skill ratings immediately, with optional tips and no invented scores. */
export function CriticalThinkingSkills({ scores }: {
  scores: NonNullable<Project['review']>['facione_scores'];
}) {
  const [showTips, setShowTips] = useState(false);
  return <section className="review-card cde2300-skills" aria-labelledby="review-facione">
    <header className="card-head"><span className="card-icon" aria-hidden="true"><Icon name="spark"/></span><h3 id="review-facione">Facione critical-thinking skills</h3></header>
    <ul className="skill-list">{criticalThinkingDimensions.map(dimension => {
      const score = scores.find(item => item.dimension === dimension)?.score;
      return <li key={dimension} className="skill-row" data-unassessed={score == null || undefined}>
        <div className="skill-head"><strong>{dimension}</strong><span className="skill-value">{score == null ? 'Not yet assessed' : <>{score}/4 <span className="skill-level">· {skillLevel(score)}</span></>}</span></div>
        <div className="skill-pips" aria-hidden="true">{[1, 2, 3, 4].map(step => <span key={step} data-on={(score ?? 0) >= step || undefined}/>)}</div>
        {showTips ? <p className="skill-note" title={skillExplanation(dimension)}>{score == null ? skillExplanation(dimension) : skillTip(dimension, score)}</p> : null}
      </li>;
    })}</ul>
    <button type="button" className="card-link" aria-pressed={showTips} onClick={() => setShowTips(show => !show)}>{showTips ? 'Hide tips' : 'Show tips'}</button>
    <p className="supporting">These ratings don’t affect your grade.</p>
  </section>;
}
