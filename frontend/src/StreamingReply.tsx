/** The coach reply while it is still arriving: unvalidated text that the saved message replaces. */
import { useEffect, useState } from 'react';
import { CoachText } from './CoachText';

/** After this long without new text, the reply is written and the coach is finishing its assessment. */
const QUIET_MS = 1200;

/** Render streamed reply text under a quiet "writing" or "finishing" marker.
 *
 * The visible reply streams first; the model then completes its structured
 * assessment and the turn is saved, which can take several seconds. Once text
 * stops arriving the marker reads "finishing" so the pause reads as progress.
 * The text is unsaved and can still be rewritten or discarded by validation,
 * so the heading says so to assistive technology.
 *
 * @param text - Streamed reply text painted so far.
 */
export function StreamingReply({ text }: { text: string }) {
  // Remember which text length went quiet, so new text returns to "writing".
  const [quietAt, setQuietAt] = useState(-1);
  useEffect(() => {
    const timer = window.setTimeout(() => setQuietAt(text.length), QUIET_MS);
    return () => window.clearTimeout(timer);
  }, [text]);
  const state = quietAt === text.length ? 'finishing' : 'writing';
  return <article className="message preview">
    <h3 aria-label={`Coach ${state}, not saved yet`}>Coach <span className="writing-marker" aria-hidden="true">{state}<span className="writing-pulse"/></span></h3>
    <CoachText text={text}/>
  </article>;
}
