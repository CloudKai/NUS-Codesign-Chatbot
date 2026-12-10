/** Exactly one prompt may sit above the composer, so the priority order lives in one pure function. */

/** Everything the composer area knows about the current turn, project and viewport. */
export interface ComposerPromptInput {
  /** Design coaching owns every prompt; the other two modes are chat-only. */
  projectMode: boolean;
  /** An untouched chat, where only the HMW check belongs above the composer. */
  empty: boolean;
  /** A turn is queuing, streaming, being checked or moving. */
  busy: boolean;
  /** The student is writing a draft. */
  typing: boolean;
  /** A pending stage decision is already showing as the transcript's card. */
  decisionPending: boolean;
  /** The milestone banner is in the transcript. */
  milestone: boolean;
  /** The saved HMW draft is workable, so it can be evaluated. */
  evaluateHmw: boolean;
  /** A saved-data check-in is available and not dismissed. */
  checkIn: boolean;
  /** Stage starters are enabled for this view. */
  starters: boolean;
  /** The saved project cannot be read right now. */
  uncertain: boolean;
  /** Review covers the chat as a drawer or full-screen view. */
  reviewOverlay: boolean;
  /** Viewport is a phone, where the keyboard owns the room above the composer. */
  phone: boolean;
  /** The composer field has focus. */
  composerFocused: boolean;
  /** The student just moved into this stage and has not shared anything in it. */
  enteredStageWithoutWork: boolean;
}

/** Which single prompt, if any, occupies the composer area. */
export type ComposerPromptKind = 'none' | 'milestone' | 'hmw' | 'check-in' | 'starters';

/**
 * Pick the one prompt above the composer.
 *
 * Returns 'milestone' when the banner owns the area, otherwise one of 'hmw',
 * 'check-in', 'starters', or 'none'. Busy turns, typing, a pending decision and a
 * phone keyboard all clear the area first, so nothing competes with the student.
 */
export function composerPrompt(input: ComposerPromptInput): ComposerPromptKind {
  if (!input.projectMode) return 'none';
  if (input.milestone) return 'milestone';
  if (input.busy || input.typing || input.decisionPending) return 'none';
  if (input.phone && input.composerFocused) return 'none';
  if (input.evaluateHmw) return 'hmw';
  if (input.checkIn && !input.empty && !input.uncertain && !input.reviewOverlay
    && !input.enteredStageWithoutWork) return 'check-in';
  if (input.starters && !input.empty) return 'starters';
  return 'none';
}
