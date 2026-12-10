/** Waiting placeholder shown inside the coach reply area until the first streamed words. */
import { useEffect, useState } from 'react';

/** A step that lasts this long gets one calm reassurance; no estimate is ever shown. */
const LONG_WAIT_MS = 10_000;

/** Show the step the server actually reported, with quiet dots.
 *
 *  Visible only while a send is in flight and no streamed text has arrived yet.
 *  Removed from the DOM (not just hidden) once streaming begins, so a screen
 *  reader never reads a stale step. The label changes only when the server
 *  reports a new phase, which keeps polite announcements few.
 *
 * @param status - The lifecycle's current step copy, or empty before the first event.
 */
export function ThinkingIndicator({ status }: { status: string }) {
  const label = status.replace(/…$/, '') || 'Thinking';
  // Remember which step ran long, so a new step starts without the note.
  const [slowStep, setSlowStep] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setSlowStep(label), LONG_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [label]);
  const longWait = slowStep === label;
  return (
    <div className="thinking-indicator" role="status" aria-live="polite">
      <span className="thinking-dots" aria-hidden="true">
        <i /><i /><i />
      </span>
      <span key={label} className="thinking-label">{label}</span>
      {longWait ? <span className="thinking-note">Still working on it. Thoughtful replies can take a little longer.</span> : null}
    </div>
  );
}
