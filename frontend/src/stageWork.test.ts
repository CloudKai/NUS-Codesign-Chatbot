/** One shared rule for which saved contribution represents a stage's current work. */
import { expect, it } from 'vitest';
import { latestStageWork, workExcerpt } from './stageWork';
import type { Stage } from './api';

const work = (message_id: string, text: string) => ({ message_id, text });

it('returns null when the stage has no saved student work', () => {
  expect(latestStageWork({ student_work: [] })).toBeNull();
  // A one-word reply and an evaluation request are not student work.
  expect(latestStageWork({ student_work: [work('m1', 'Yes')] })).toBeNull();
  expect(latestStageWork({ student_work: [work('m1', 'Evaluate my HMW.')] })).toBeNull();
});

it('prefers the student\'s How Might We statement over newer other work', () => {
  const stage = { student_work: [
    work('m1', 'Older people cannot cross before the signal changes.'),
    work('m2', 'How might we help older people cross the road safely?'),
    work('m3', 'I timed the crossing at 18 seconds.'),
  ] };
  expect(latestStageWork(stage)?.message_id).toBe('m2');
});

it('uses the newest plain contribution when no How Might We statement exists', () => {
  const stage = { student_work: [
    work('m1', 'Older people cannot cross before the signal changes.'),
    work('m2', 'I timed the crossing at 18 seconds.'),
  ] };
  expect(latestStageWork(stage)?.message_id).toBe('m2');
});

it('skips an evaluation-only history and keeps the earlier real contribution', () => {
  const stage: Pick<Stage, 'student_work'> = { student_work: [
    work('m1', 'Older people cannot cross before the signal changes.'),
    work('m2', 'Evaluate my HMW.'),
    work('m3', 'Evaluate my HMW!'),
  ] };
  expect(latestStageWork(stage)?.message_id).toBe('m1');
});

it('trims a long excerpt to about 200 characters with an ellipsis', () => {
  const long = `Older people cannot cross in time. ${'They wait at the kerb for a gap. '.repeat(12)}`;
  const excerpt = workExcerpt(long);
  expect(excerpt.length).toBeLessThanOrEqual(201);
  expect(excerpt.endsWith('…')).toBe(true);
  expect(workExcerpt('Short statement to confirm.')).toBe('Short statement to confirm.');
});
