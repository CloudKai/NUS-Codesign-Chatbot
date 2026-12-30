/** Local presentation of the three legacy mock checkpoint phrases in CDE2300 Summary. */
import type { Stage } from './api';
import { latestStageWork } from './stageWork';
import { isFieldbookSample } from './FieldNotes';

const stages: Record<string, { short: string; work: string; next: string }> = {
  problem_identification: { short: 'Problem', work: 'problem statement', next: 'Ask someone affected by the problem what makes the task difficult. Compare their answer with your own explanation.' },
  concept_generation: { short: 'Concepts', work: 'concept ideas', next: 'Compare two of your concepts against the same user need. Explain which trade-off you would accept and why.' },
  design_specification: { short: 'Specification', work: 'design requirements', next: 'Choose one requirement and define how you will test it. State what result would count as success.' },
  deep_analysis: { short: 'Ethics & CT', work: 'critical analysis', next: 'Choose one assumption in your analysis. Look for evidence that could challenge it and explain whose interests are at stake.' },
  reflection: { short: 'Reflection', work: 'reflection', next: 'Identify one decision you would revise. Explain what changed your thinking and what you still need to check.' },
};

/** Accept only a personal display name; account labels and email addresses are not salutations. */
export function feedbackStudentName(value?: string): string {
  const name = value?.trim() ?? '';
  return !name || /@|[\r\n]/.test(name) || /^(guest(?:\b|[_-])|user(?:\b|[_-])|student(?:\b|[_-])|account(?:\b|[_-])|anonymous(?:\b|[_-])|demo(?:\b|[_-]))/i.test(name) ? '' : name;
}

/** Adapt exact mock phrases and locally address one action; never alter persisted feedback. */
export function summaryFeedback(stage: Stage, items: string[], field: 'strengths' | 'improvements', studentName?: string): string[] {
  const copy = stages[stage.id];
  if (!copy) return items;
  const work = latestStageWork(stage);
  const hmw = stage.id === 'problem_identification' && !!work && /how might we/i.test(work.text);
  const sample = stage.id === 'problem_identification' && stage.student_work.some(item => isFieldbookSample(item.text));
  const adapted = items.map(item => {
    if (field === 'strengths' && item === `Produced a usable ${copy.short} contribution.`) return hmw ? 'You framed the problem as a How Might We question.' : `You’ve saved your ${copy.work} for this stage.`;
    if (field === 'strengths' && item === 'Connected the work to earlier Thinking Path context.') return sample ? 'You noticed people waiting with 12 seconds left.' : `You’ve connected this stage with your earlier Thinking Path work.`;
    if (field !== 'improvements' || item !== 'One assumption or limitation still needs a later revisit.') return item;
    const next = sample && hmw ? 'Ask someone why they waited for the next green light. Was it because they needed more time to cross?' : hmw
      ? 'Ask the person in your How Might We question what makes the task difficult. Compare their answer with your own explanation.' : copy.next;
    return next;
  });
  const name = feedbackStudentName(studentName);
  if (field !== 'improvements' || !name || !adapted.length || adapted.some(item => item.toLocaleLowerCase().startsWith(`${name.toLocaleLowerCase()},`))) return adapted;
  const first = adapted[0];
  const action = /^(Ask|Compare|Name|Test|Choose|Identify|Explain|Check|Describe|Consider|Look|State|Define|List|Try|Review|Reflect|Revise)\b/.test(first);
  return [`${name}${action ? ', ' : ' — '}${action ? first[0].toLowerCase() + first.slice(1) : first}`, ...adapted.slice(1)];
}
