/** @vitest-environment jsdom */
/** Exact mock compatibility and local personal address regressions. */
import { expect, it } from 'vitest';
import type { Stage } from './api';
import { feedbackStudentName, summaryFeedback } from './summaryFeedback';
const stage = { id: 'problem_identification', student_work: [{ message_id: 'hmw', text: 'How might we help residents find the bus stop?' }] } as Stage;
const canned = 'One assumption or limitation still needs a later revisit.';
it('uses saved HMW context and addresses only one adapted improvement per stage', () => {
  const items = summaryFeedback(stage, [canned, canned], 'improvements', 'Kai');
  expect(items[0]).toBe('Kai, ask the person in your How Might We question what makes the task difficult. Compare their answer with your own explanation.');
  expect(items[1]).toMatch(/^Ask the person/);
});
it('preserves real saved comments verbatim and matches only exact boilerplate', () => {
  const real = 'Kai, compare the interview accounts before revising your explanation.';
  expect(summaryFeedback(stage, [real, `${canned} Extra saved context.`], 'improvements', 'Kai')).toEqual([real, `${canned} Extra saved context.`]);
});
it('adapts only the two exact mock strengths', () => {
  expect(summaryFeedback(stage, ['Produced a usable Problem contribution.', 'Connected the work to earlier Thinking Path context.', 'Keep this saved comment.'], 'strengths')).toEqual([
    'You framed the problem as a How Might We question.', 'You’ve connected this stage with your earlier Thinking Path work.', 'Keep this saved comment.',
  ]);
});
it('uses stage-specific actions and never invents a saved HMW', () => {
  for (const id of ['concept_generation', 'design_specification', 'deep_analysis', 'reflection']) {
    const result = summaryFeedback({ ...stage, id }, [canned], 'improvements')[0];
    expect(result).not.toContain('How Might We');
    expect(result).not.toBe(canned);
  }
  expect(summaryFeedback({ ...stage, student_work: [] }, [canned], 'improvements')[0]).toMatch(/^Ask someone affected/);
});
it('rejects guest defaults, generic labels and email while accepting a personal name', () => {
  for (const name of [undefined, '', 'Guest', 'Guest-123', 'Student', 'User 12', 'Account', 'Anonymous', 'Demo', 'kai@example.com']) {
    expect(feedbackStudentName(name)).toBe('');
    expect(summaryFeedback(stage, [canned], 'improvements', name)[0]).toMatch(/^Ask /);
  }
  expect(feedbackStudentName(' Kai ')).toBe('Kai');
});
it('uses the exact saved market sample without applying it to other observations', () => {
  const saved = { ...stage, student_work: [{ message_id: 'sample', text: 'I saw two older people wait for another green light even though there were 12 seconds left. I think they need a longer crossing time.' }, ...stage.student_work] };
  expect(summaryFeedback(saved, [canned], 'improvements', 'Kai')[0]).toBe('Kai, ask someone why they waited for the next green light. Was it because they needed more time to cross?');
  expect(summaryFeedback(saved, ['Connected the work to earlier Thinking Path context.'], 'strengths')[0]).toBe('You noticed people waiting with 12 seconds left.');
});
it('addresses the first real action naturally without confusing name substrings', () => {
  expect(summaryFeedback(stage, ['Ask why planning stalled.', 'Check the limit.'], 'improvements', 'Ann')).toEqual(['Ann, ask why planning stalled.', 'Check the limit.']);
  expect(summaryFeedback(stage, ['Check the limit.'], 'improvements', 'Li')).toEqual(['Li, check the limit.']);
  expect(summaryFeedback(stage, ['Kai, check the evidence.', canned], 'improvements', 'Kai')[1]).toMatch(/^Ask /);
});
