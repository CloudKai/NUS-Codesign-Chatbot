/**
 * Honest placeholder for a section that is loading or could not be read.
 *
 * It keeps the real panel id so `aria-controls` on the nav tab always resolves,
 * and it never falls back to synthetic numbers: an expired session offers a
 * sign-in, a refused role offers sign-out, an outage offers a retry.
 */
import { StaffApiError } from '../api/errors';
import type { ReactNode } from 'react';
import { Panel } from './Panel';
import { SECTION_META } from '../lib/sections';
import type { ViewId } from '../lib/views';
import type { StaffSections } from '../lib/useStaffSections';

interface SectionStatusProps {
  id: ViewId;
  hidden: boolean;
  state: StaffSections[ViewId] | undefined;
  onRetry: () => void;
  inline?: boolean;
}

const actionClass =
  'inline-flex items-center rounded-[7px] border border-line bg-surface px-2.5 py-[6px] text-[12.5px] font-[550] text-ink hover:bg-tint';

export function SectionStatus({ id, hidden, state, onRetry, inline = false }: SectionStatusProps) {
  return inline ? <SectionStatusContent id={id} state={state} onRetry={onRetry} /> : (
    <Panel id={id} title={SECTION_META[id].title} subtitle={SECTION_META[id].subtitle} hidden={hidden}>
      <SectionStatusContent id={id} state={state} onRetry={onRetry} />
    </Panel>
  );
}

function SectionStatusContent({ id, state, onRetry }: Pick<SectionStatusProps, 'id' | 'state' | 'onRetry'>) {
  if (!state || state.status === 'loading') {
    return (
      <>
        <p role="status" aria-live="polite" className="text-[13px] text-ink-2">
          {id === 'projects' ? 'Loading projects…' : 'Loading staff data…'}
        </p>
      </>
    );
  }

  if (state.status !== 'error') return null;

  const error = state.error instanceof StaffApiError ? state.error : null;
  const kind = error?.kind ?? 'network';

  if (kind === 'unauthorized') {
    return (
      <>
        <StatusBody
          heading="Session ended"
          detail="Your staff session is no longer valid. Sign in again to load this view."
          note="No preview fixtures are substituted for live data."
        >
          <a className={actionClass} href="/api/v1/auth/login">
            Sign in
          </a>
        </StatusBody>
      </>
    );
  }

  if (kind === 'forbidden') {
    return (
      <>
        <StatusBody
          heading="Staff access required"
          detail="This account is not a lecturer or admin account, so the staff API refuses the read."
          note="No preview fixtures are substituted for live data."
        >
          <a className={actionClass} href="/api/v1/auth/logout">
            Sign out
          </a>
        </StatusBody>
      </>
    );
  }

  if (kind === 'unavailable') {
    return (
      <>
        <StatusBody
          heading="Staff data is temporarily unavailable"
          detail={error?.message ?? 'The staff API could not complete the read.'}
          note="No preview fixtures are substituted for live data."
        >
          <RetryButton onRetry={onRetry} />
        </StatusBody>
      </>
    );
  }

  return (
    <>
      <StatusBody
        heading="Staff data could not be loaded"
        detail={
          kind === 'contract'
            ? 'The staff API returned a payload this preview does not recognise.'
            : 'The staff API request failed before any data arrived.'
        }
        note="No preview fixtures are substituted for live data."
      >
        <RetryButton onRetry={onRetry} />
      </StatusBody>
    </>
  );
}

function StatusBody({
  heading,
  detail,
  note,
  children,
}: {
  heading: string;
  detail: string;
  note: string;
  children: ReactNode;
}) {
  return (
    <div className="max-w-[52ch]">
      <p className="text-[13px] font-semibold text-ink">{heading}</p>
      <p className="mt-[5px] text-[12.5px] leading-[1.5] text-ink-2">{detail}</p>
      <p className="micro">{note}</p>
      <div className="mt-3.5 flex items-center gap-2">{children}</div>
    </div>
  );
}

function RetryButton({ onRetry }: { onRetry: () => void }) {
  return (
    <button type="button" className={actionClass} onClick={onRetry}>
      Retry
    </button>
  );
}
