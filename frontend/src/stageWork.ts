/** Which saved contribution represents a stage's current work, and how Review quotes it. */
import type { Stage } from './api';
import { isStudentWork } from './coachingContent';

/** One saved contribution as the API projects it. */
export type StageWork = Stage['student_work'][number];

const EVALUATE_ONLY = /^evaluate my hmw[.!?]*$/i;
const HMW = /how might we/i;
const EXCERPT_LIMIT = 200;

/**
 * Newest saved contribution that counts as the student's own work for this stage.
 *
 * Returns a student_work item, or null when the stage has none. Evaluation requests
 * and non-work fragments are skipped; a saved How Might We statement wins even when
 * a later plain contribution exists, because it is the stage's deliverable.
 */
export function latestStageWork(stage: Pick<Stage, 'student_work'>): StageWork | null {
  const candidates = stage.student_work.filter(item =>
    isStudentWork(item.text) && !EVALUATE_ONLY.test(item.text.trim()));
  return candidates.filter(item => HMW.test(item.text)).at(-1) ?? candidates.at(-1) ?? null;
}

/** Shorten quoted student work to about 200 characters, ending in an ellipsis only when trimmed. */
export function workExcerpt(text: string, limit = EXCERPT_LIMIT): string {
  const cleaned = text.trim();
  return cleaned.length <= limit ? cleaned : `${cleaned.slice(0, limit).trimEnd()}…`;
}
