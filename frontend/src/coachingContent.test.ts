import { describe, expect, it } from 'vitest';
import type { Project } from './api';
import {
  applyScaffoldDraft,
  isStudentWork,
  practiceContribution,
  practiceExercise,
  verbatimExcerpt,
} from './coachingContent';

function projectWithWork(text: string): Project {
  return {
    owner_id: 'a', thread_id: 't', current_stage: 'problem_identification',
    stages: [{
      id: 'problem_identification', label: 'Problem identification', completed: true, selectable: true,
      artifact_label: 'Working problem statement', student_work: [{ message_id: 'm1', text }],
      feedback: [], coach_summary: '', decision: 'confirmed', next_action: '', criteria: [],
    }],
    pending: null,
    review: { summary: '', strengths: [], improvements: [], facione_scores: [] },
  };
}

describe('scaffold drafting', () => {
  it('appends below typed text and repeats without erasing the earlier draft', () => {
    const first = applyScaffoldDraft('My own draft', 'Practice prompt', null);
    expect(first.text).toBe('My own draft\n\nPractice prompt');
    const second = applyScaffoldDraft(first.text, 'Practice prompt', first.state);
    expect(second.text).toBe(first.text);
    const different = applyScaffoldDraft(first.text, 'Another practice', first.state);
    expect(different.text).toBe('My own draft\n\nAnother practice');
  });

  it('appends after the student edits the inserted scaffold', () => {
    const first = applyScaffoldDraft('My own draft', 'Practice prompt', null);
    const edited = `${first.text}\nMy answer`;
    const second = applyScaffoldDraft(edited, 'Another practice', first.state);
    expect(second.text).toBe(`${edited}\n\nAnother practice`);
  });
});

describe('saved practice contribution', () => {
  it('excludes controls and bare practice starters', () => {
    expect(isStudentWork('Evaluate my HMW.')).toBe(false);
    expect(isStudentWork('I want to practise Analysis.\nHere is one part…')).toBe(false);
    expect(isStudentWork('From my saved work:\n“I think…”\n\nPractise Analysis: What evidence…\n\nMy response: ')).toBe(false);
    expect(isStudentWork('I observed people hurrying at the school crossing.')).toBe(true);
  });

  it('uses the current stage and keeps the quote verbatim', () => {
    const project = projectWithWork('I **observed** people hurrying. We did not time the signal.');
    const contribution = practiceContribution(project);
    expect(contribution?.messageId).toBe('m1');
    expect(contribution?.quote).toContain('**observed**');
    expect(verbatimExcerpt('I **observed** people hurrying. More.')).toBe('I **observed** people hurrying.');
  });

  it('phrases Analysis without assuming a priority was chosen', () => {
    const text = practiceExercise('Analysis', 'I observed people hurrying.');
    expect(text).toContain('I observed people hurrying.');
    expect(text).toContain('What evidence would make you reconsider the direction');
    expect(text).not.toContain('You picked a priority');
  });
});
