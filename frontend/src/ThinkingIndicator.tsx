/** Animated three-dot indicator shown inside the coach reply area while awaiting the first token. */

/** Visible only while a send is in flight and no streamed text has arrived yet.
 *  Removed from the DOM (not just hidden) once streaming begins, satisfying the
 *  accessibility requirement: aria-hidden alone is insufficient when content
 *  may be read by screen readers before the state change settles.
 */
export function ThinkingIndicator() {
  return (
    <div className="thinking-indicator" role="status" aria-label="Coach is thinking">
      <span className="thinking-dots" aria-hidden="true">
        <i /><i /><i />
      </span>
    </div>
  );
}
