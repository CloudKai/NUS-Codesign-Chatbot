/** Course field notes retain the student's wording and explicit classifications. */
import { courseCodeFromDocument } from './branding';

export const fieldNotesTemplate = 'What you saw: \n\nWhat you’re assuming: \n\nWhat I will check next: ';

/** Return the authored CDE2300 crossing example. */
export function fieldbookExample() {
  return { observation: 'I saw two older people wait for another green light even though there were 12 seconds left.', assumption: 'I think they need a longer crossing time.', action: 'Ask someone who waited what went through their mind before crossing.' };
}

/** Only CDE2300 uses the Fieldbook presentation. */
export function usesFieldbook(code = courseCodeFromDocument()): boolean {
  return code === 'CDE2300';
}

/** Return an editable authored example, never a saved finding. */
export function fieldbookSample(): string {
  const example = fieldbookExample();
  return `${example.observation} ${example.assumption}`;
}

/** Identify only the complete, known sample; unrelated work stays student work. */
export function isFieldbookSample(text: string, sample = fieldbookSample()): boolean {
  return text.trim() === sample;
}

/** Read explicit template fields independently so incomplete notes never invent an assumption. */
export function labeledFieldNotes(text: string): { label: string; text: string }[] | null {
  const labels = /^What (?:you saw|you observed|you[’']re assuming|I will check next):[ \t]*/gm;
  const matches = [...text.matchAll(labels)];
  if (!matches.length || matches[0].index !== 0) return null;
  const fields = new Map<string, { label: string; text: string }>();
  matches.forEach((match, index) => {
    const label = /assuming/.test(match[0]) ? 'What you’re assuming' : /check next/.test(match[0]) ? 'What I will check next' : 'What you observed';
    const value = text.slice(match.index! + match[0].length, matches[index + 1]?.index ?? text.length).trim();
    if (!value) return;
    // Reinsertion retains the order of the last nonempty occurrence of each field.
    fields.delete(label);
    fields.set(label, { label, text: value });
  });
  return [...fields.values()];
}

/** Recognize field-note text only when supplied as the known sample or explicitly labeled notes. */
export function isFieldNotes(text: string, sample = fieldbookSample()): boolean {
  return isFieldbookSample(text, sample) || Boolean(labeledFieldNotes(text)?.some(field => field.label !== 'What I will check next'));
}

/** Draft a follow-up without silently turning an unverified interpretation into a finding. */
export function fieldFollowUp(kind: 'interview' | 'angle', sample: boolean): string {
  if (sample) return kind === 'interview'
    ? 'Help me plan a short, neutral interview about waiting at the crossing. I observed two older people wait with 12 seconds left. My first question is: “What went through your mind when you reached the kerb?” Help me improve it without assuming they need longer.'
    : 'Another explanation for waiting could be uncertainty about how long the crossing takes. Help me compare this with my longer-crossing-time assumption and choose one observation that could distinguish them.';
  return kind === 'interview'
    ? 'Help me plan a short, neutral interview about my project.\nWhat I observed: \nWhat I want to understand: \nMy first question: '
    : 'Help me consider another explanation for my observation.\nWhat I observed: \nMy current interpretation: \nAn alternative explanation: \nWhat could distinguish them: ';
}
