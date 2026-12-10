/** One prompt above the composer at a time: the priority order is the whole contract. */
import { expect, it } from 'vitest';
import { composerPrompt, type ComposerPromptInput } from './composerPrompt';

const base: ComposerPromptInput = {
  projectMode: true, empty: false, busy: false, typing: false, decisionPending: false,
  milestone: false, evaluateHmw: false, checkIn: false, starters: false,
  uncertain: false, reviewOverlay: false, phone: false, composerFocused: false,
  enteredStageWithoutWork: false,
};

const prompt = (overrides: Partial<ComposerPromptInput> = {}) => composerPrompt({ ...base, ...overrides });

it('shows no composer prompt outside Design coaching', () => {
  expect(prompt({ projectMode: false, checkIn: true, starters: true, evaluateHmw: true })).toBe('none');
});

it('shows nothing while a turn is busy, the student is typing, or a decision is pending', () => {
  expect(prompt({ busy: true, evaluateHmw: true, checkIn: true, starters: true })).toBe('none');
  expect(prompt({ typing: true, evaluateHmw: true, checkIn: true, starters: true })).toBe('none');
  // The transcript's decision card is the prompt, so nothing competes above the composer.
  expect(prompt({ decisionPending: true, evaluateHmw: true, checkIn: true, starters: true })).toBe('none');
});

it('lets the milestone banner keep the composer clear', () => {
  expect(prompt({ milestone: true, evaluateHmw: true, checkIn: true, starters: true })).toBe('milestone');
});

it('checks the priorities in order: HMW, then check-in, then starters', () => {
  expect(prompt({ evaluateHmw: true, checkIn: true, starters: true })).toBe('hmw');
  expect(prompt({ checkIn: true, starters: true })).toBe('check-in');
  expect(prompt({ starters: true })).toBe('starters');
  expect(prompt()).toBe('none');
});

it('keeps the HMW prompt in a chat without messages but never starters or check-ins', () => {
  expect(prompt({ empty: true, evaluateHmw: true })).toBe('hmw');
  expect(prompt({ empty: true, checkIn: true, starters: true })).toBe('none');
});

it('keeps a check-in out of an uncertain project or a modal Review, and falls back to starters', () => {
  expect(prompt({ uncertain: true, checkIn: true })).toBe('none');
  expect(prompt({ uncertain: true, checkIn: true, starters: true })).toBe('starters');
  expect(prompt({ reviewOverlay: true, checkIn: true })).toBe('none');
});

it('clears the composer while the phone keyboard is up, and restores it on blur', () => {
  expect(prompt({ phone: true, composerFocused: true, checkIn: true, starters: true })).toBe('none');
  expect(prompt({ phone: true, composerFocused: true, evaluateHmw: true })).toBe('none');
  expect(prompt({ phone: true, composerFocused: false, starters: true })).toBe('starters');
  // A wide viewport keeps its prompt even with the field focused.
  expect(prompt({ phone: false, composerFocused: true, starters: true })).toBe('starters');
});

it('waits for the student to share something before welcoming a freshly entered stage', () => {
  expect(prompt({ enteredStageWithoutWork: true, checkIn: true })).toBe('none');
  expect(prompt({ enteredStageWithoutWork: true, checkIn: true, starters: true })).toBe('starters');
  expect(prompt({ enteredStageWithoutWork: true, evaluateHmw: true, checkIn: true })).toBe('hmw');
});
