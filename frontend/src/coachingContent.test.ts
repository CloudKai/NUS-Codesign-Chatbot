import { describe, expect, it } from 'vitest';
import type { Project } from './api';
import {
  applyScaffoldDraft,
  isStudentWork,
  practiceContribution,
  practiceExercise,
  practiceGeneralExercise,
  practiceQuestion,
  courseTools,
  cde2300Suggestion,
  hintScaffold,
  starterChips,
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

describe('stage tools', () => {
  it('preserves the CDE2300 lecture templates and week attributions', () => {
    expect(starterChips('problem_identification', 'CDE2300').map(tool => tool.label)).toEqual([
      'Job statement', 'Empathy map', 'How Might We',
    ]);
    expect(courseTools('problem_identification', 'CDE2300')[0]).toMatchObject({
      label: 'Job statement', week: 'Week 2',
    });
    expect(courseTools('concept_generation', 'CDE2300')[0]).toMatchObject({
      label: 'Crazy 8', week: 'Week 4',
    });
    expect(hintScaffold('Problem identification', 'CDE2300')).toContain('If a tool from our lectures fits');
  });

  it('keeps the remaining concept tools without a primary suggestion', () => {
    expect(courseTools('concept_generation', 'CDE2300').map(tool => tool.label)).toEqual([
      'Crazy 8', 'Powers of Ten', 'Combine old elements', 'Metaphor or analogy',
    ]);
    expect(cde2300Suggestion('concept_generation')).toBeUndefined();
  });

  it('uses neutral general tools for any non-CDE2300 module', () => {
    for (const stageId of ['problem_identification', 'concept_generation', 'design_specification', 'deep_analysis', 'reflection']) {
      const tools = courseTools(stageId, 'CDE5311');
      expect(tools.map(tool => tool.label)).toEqual(['Share my idea', 'Test an assumption', 'What next?']);
      expect(tools.every(tool => tool.week === '')).toBe(true);
    }
    expect(starterChips('problem_identification', 'CDE5311').map(tool => tool.label)).toEqual([
      'Share my idea', 'Test an assumption', 'What next?',
    ]);
    expect(hintScaffold('Problem identification', 'CDE5311')).not.toMatch(/lectures/);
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
    expect(contribution?.truncated).toBe(true);
    expect(verbatimExcerpt('I **observed** people hurrying. More.')).toBe('I **observed** people hurrying.');
  });

  it('skips a stage when the caller excludes it, and flags an untruncated quote', () => {
    const project = projectWithWork('One clean sentence.');
    expect(practiceContribution(project)?.truncated).toBe(false);
    expect(practiceContribution(project, { excludeStageId: 'problem_identification' })).toBeNull();
  });

  it('phrases the saved Analysis question without assuming a priority was chosen', () => {
    const text = practiceExercise('Analysis', 'I observed people hurrying.');
    expect(text).toContain('I observed people hurrying.');
    expect(text).toContain('Which part of what you saved matters most, and why?');
    expect(text).not.toMatch(/evidence|\bchoice\b/i);
    expect(text).not.toContain('You picked a priority');
  });

  it('keeps the general question free of saved-work references and reuses it exactly', () => {
    const text = practiceGeneralExercise('Analysis');
    expect(text).toContain(practiceQuestion('Analysis', 'general'));
    expect(text).not.toMatch(/saved work|what you wrote/i);
    expect(practiceExercise('Interpretation', 'How might we help older people cross?')).toContain(
      'Practise Interpretation: What does this suggest your users need? What else could it mean?',
    );
    expect(practiceQuestion('Interpretation', 'general')).toBe(
      'What might this problem suggest your users need? What else could it mean?',
    );
  });

  it('treats an unchanged general practice starter as a control, not student work', () => {
    expect(isStudentWork(practiceGeneralExercise('Analysis'))).toBe(false);
    expect(isStudentWork('From my saved work:\n“I observed…”\n\nPractise Analysis: Which part matters?\n\nMy response: ')).toBe(false);
  });
});
