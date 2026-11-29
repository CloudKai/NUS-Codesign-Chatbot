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
}

const actionClass =
  'inline-flex items-center rounded-[7px] border border-line bg-surface px-2.5 py-[6px] text-[12.5px] font-[550] text-ink hover:bg-tint';

export function SectionStatus({ id, hidden, state, onRetry }: SectionStatusProps) {
  const meta = SECTION_META[id];

  if (!state || state.status === 'loading') {
    return (
      <Panel id={id} title={meta.title} subtitle={meta.subtitle} hidden={hidden}>
        <p role="status" aria-live="polite" className="text-[13px] text-ink-2">
          Loading staff data…
        </p>
      </Panel>
    );
  }

  if (state.status !== 'error') return null;

  const error = state.error instanceof StaffApiError ? state.error : null;
  const kind = error?.kind ?? 'network';

  if (kind === 'unauthorized') {
    return (
      <Panel id={id} title={meta.title} subtitle={meta.subtitle} hidden={hidden}>
        <StatusBody
          heading="Session ended"
          detail="Your staff session is no longer valid. Sign in again to load this view."
          note="No preview fixtures are substituted for live data."
        >
          <a className={actionClass} href="/api/v1/auth/login">
            Sign in
          </a>
        </StatusBody>
      </Panel>
    );
  }

  if (kind === 'forbidden') {
    return (
      <Panel id={id} title={meta.title} subtitle={meta.subtitle} hidden={hidden}>
        <StatusBody
          heading="Staff access required"
          detail="This account is not a lecturer or admin account, so the staff API refuses the read."
          note="No preview fixtures are substituted for live data."
        >
          <a className={actionClass} href="/api/v1/auth/logout">
            Sign out
          </a>
        </StatusBody>
      </Panel>
    );
  }

  if (kind === 'unavailable') {
    return (
      <Panel id={id} title={meta.title} subtitle={meta.subtitle} hidden={hidden}>
        <StatusBody
          heading="Staff data is temporarily unavailable"
          detail={error?.message ?? 'The staff API could not complete the read.'}
          note="No preview fixtures are substituted for live data."
        >
          <RetryButton onRetry={onRetry} />
        </StatusBody>
      </Panel>
    );
  }

  return (
    <Panel id={id} title={meta.title} subtitle={meta.subtitle} hidden={hidden}>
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
    </Panel>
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
