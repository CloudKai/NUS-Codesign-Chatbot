/**
 * @vitest-environment jsdom
 */
/** Only one Move control competes for the same pending decision at a time. */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { StageRecommendation } from './StageRecommendation';
import type { Project, Stage } from './api';

afterEach(() => { cleanup(); });

function stage(id: string, label: string, work: Stage['student_work'] = []): Stage {
  return { id, label, completed: false, selectable: true, artifact_label: label, student_work: work,
    feedback: [], coach_summary: '', decision: '', next_action: 'Describe the affected people.',
    criteria: ['Names the affected people.', 'Stays open to more than one solution.'] };
}

const project: Project = {
  owner_id: 'a',
  thread_id: 'ch1',
  current_stage: 'problem_identification',
  stages: [stage('problem_identification', 'Problem identification'), stage('concept_generation', 'Concept generation')],
  pending: { id: 'p1', from_stage: 'problem_identification', to_stage: 'concept_generation',
    rationale: 'Your problem statement now names who is affected.' },
  review: { summary: '', strengths: [], improvements: [], facione_scores: [] },
};

it('keeps the Move and Stay controls in the transcript when Review cannot show them', () => {
  const act = vi.fn(async () => {});
  render(<StageRecommendation project={project} disabled={false} act={act}/>);
  const card = screen.getByRole('region', { name: 'Coach recommendation' });
  fireEvent.click(screen.getByRole('button', { name: 'Move to Concept generation' }));
  expect(act).toHaveBeenCalledWith('resolve/p1', { accepted: true });
  expect(screen.getByRole('button', { name: 'Stay here' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Decide in Review' })).toBeNull();
  expect(card.textContent).toContain('Your problem statement now names who is affected.');
});

it('shows the work being confirmed and the stage criteria alongside the recommendation', () => {
  const withWork: Project = {
    ...project,
    stages: [{ ...project.stages[0], student_work: [{ message_id: 'm1', text: 'How might we help older people cross the road safely?' }] },
      project.stages[1]],
  };
  render(<StageRecommendation project={withWork} disabled={false} act={async () => {}}/>);
  const card = screen.getByRole('region', { name: 'Coach recommendation' });
  expect(card.textContent).toContain('Your work: How might we help older people cross the road safely?');
  expect(card.textContent).toContain('What you\'re confirming');
  expect(within(card).getByText('Names the affected people.')).toBeTruthy();
  expect(within(card).getByText('Stays open to more than one solution.')).toBeTruthy();
  // Stay here carries the same button weight as the Move control; it is never a text link.
  const stay = within(card).getByRole('button', { name: 'Stay here' });
  expect(stay.tagName).toBe('BUTTON');
  expect(stay.className).toBe('');
});

it('keeps the confirmation criteria in a closed disclosure while Move and Stay stay in reach', () => {
  const threeCriteria: Project = {
    ...project,
    stages: [{ ...project.stages[0], criteria: [
      'Names the affected people.',
      'Stays open to more than one solution.',
      'Points to evidence from interviews.',
    ] }, project.stages[1]],
  };
  render(<StageRecommendation project={threeCriteria} disabled={false} act={async () => {}}/>);
  const card = screen.getByRole('region', { name: 'Coach recommendation' });
  const details = card.querySelector('details.stage-card-criteria') as HTMLDetailsElement | null;
  expect(details).toBeTruthy();
  expect(details!.open).toBe(false);
  expect(details!.querySelector('summary')?.textContent).toBe("What you're confirming (3)");
  expect(within(card).getByRole('button', { name: 'Move to Concept generation' })).toBeTruthy();
  expect(within(card).getByRole('button', { name: 'Stay here' })).toBeTruthy();
  fireEvent.click(details!.querySelector('summary') as HTMLElement);
  expect(details!.open).toBe(true);
  expect(within(details as HTMLElement).getAllByRole('listitem').map(item => item.textContent)).toEqual([
    'Names the affected people.',
    'Stays open to more than one solution.',
    'Points to evidence from interviews.',
  ]);
});

it('puts the decision controls before the work excerpt and criteria', () => {
  const withWork: Project = {
    ...project,
    stages: [{ ...project.stages[0], student_work: [{ message_id: 'm1', text: 'How might we help older people cross the road safely?' }] },
      project.stages[1]],
  };
  render(<StageRecommendation project={withWork} disabled={false} act={async () => {}}/>);
  const card = screen.getByRole('region', { name: 'Coach recommendation' });
  const move = within(card).getByRole('button', { name: 'Move to Concept generation' });
  const work = card.querySelector('.stage-card-work') as HTMLElement;
  const criteria = card.querySelector('details.stage-card-criteria') as HTMLElement;
  const following = (a: Node, b: Node) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  expect(following(move, work)).toBe(true);
  expect(following(move, criteria)).toBe(true);
});

it('shows no work excerpt when the stage history is only an evaluation request', () => {
  const evaluationOnly: Project = {
    ...project,
    stages: [{ ...project.stages[0], student_work: [{ message_id: 'm1', text: 'Evaluate my HMW.' }] },
      project.stages[1]],
  };
  render(<StageRecommendation project={evaluationOnly} disabled={false} act={async () => {}}/>);
  const card = screen.getByRole('region', { name: 'Coach recommendation' });
  expect(card.textContent).not.toContain('Your work:');
  expect(card.textContent).toContain('What you\'re confirming');
});

it('points to Review for the decision when Review is docked and open', () => {
  const act = vi.fn(async () => {});
  const decideInReview = vi.fn();
  render(<StageRecommendation project={project} disabled={false} act={act} decideInReview={decideInReview}/>);
  const card = screen.getByRole('region', { name: 'Coach recommendation' });
  expect(card.textContent).toContain('Your coach suggests moving to Concept generation.');
  fireEvent.click(screen.getByRole('button', { name: 'Decide in Review' }));
  expect(decideInReview).toHaveBeenCalledTimes(1);
  // The same pending decision must not offer a second set of Move/Stay controls.
  expect(screen.queryByRole('button', { name: 'Move to Concept generation' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Stay here' })).toBeNull();
  expect(act).not.toHaveBeenCalled();
});
