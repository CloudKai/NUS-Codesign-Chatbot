/**
 * Bootstrap gate for the live staff entry.
 *
 * `/auth/me` is the only session source: it resolves the cookie session, the
 * shell gates on the persisted profile role, and only then does any staff read
 * run. A signed-out or non-staff visitor sees an explicit state; no synthetic
 * fixture is ever substituted for a refused live read.
 */
import { useEffect, useState, type ReactNode } from 'react';
import App from './App';
import type { StaffApi } from './api/httpClient';
import { toStaffApiError } from './api/errors';
import type { SessionAccount } from './api/session';

type BootState =
  | { status: 'checking' }
  | { status: 'signed-out' }
  | { status: 'forbidden' }
  | { status: 'failed'; detail: string }
  | { status: 'ready'; account: SessionAccount };

interface RealStaffShellProps {
  api: StaffApi;
}

export function RealStaffShell({ api }: RealStaffShellProps) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<BootState>({ status: 'checking' });

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'checking' });
    api
      .session()
      .then((session) => {
        if (cancelled) return;
        if (session.kind === 'signed-in') setState({ status: 'ready', account: session.account });
        else if (session.kind === 'forbidden') setState({ status: 'forbidden' });
        else setState({ status: 'signed-out' });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setState({ status: 'failed', detail: toStaffApiError(error).message });
      });
    return () => {
      cancelled = true;
    };
  }, [api, attempt]);

  if (state.status === 'ready') {
    return (
      <App
        client={api.client}
        source="live"
        account={state.account}
        onSignedOut={() => setAttempt((value) => value + 1)}
      />
    );
  }

  return (
    <main className="grid min-h-screen place-items-center bg-bg p-6">
      <div className="w-full max-w-[440px] rounded-xl border border-line bg-surface p-5">
        {state.status === 'checking' ? (
          <p role="status" aria-live="polite" className="text-[13px] text-ink-2">
            Checking your staff session…
          </p>
        ) : null}

        {state.status === 'signed-out' ? (
          <Gate
            heading="Staff sign-in required"
            detail="This dashboard reads the live lecturer API. Sign in with your CDU staff account to continue."
            action={
              <a className={actionClass} href="/api/v1/auth/login">
                Sign in
              </a>
            }
          />
        ) : null}

        {state.status === 'forbidden' ? (
          <Gate
            heading="Staff access required"
            detail="This account is not a lecturer or admin account. The staff API refuses the read, and no preview data is shown in its place."
            action={
              <a className={actionClass} href="/api/v1/auth/logout">
                Sign out
              </a>
            }
          />
        ) : null}

        {state.status === 'failed' ? (
          <Gate
            heading="Staff session unavailable"
            detail={state.detail}
            action={
              <button type="button" className={actionClass} onClick={() => setAttempt((value) => value + 1)}>
                Retry
              </button>
            }
          />
        ) : null}
      </div>
    </main>
  );
}

const actionClass =
  'inline-flex items-center rounded-[7px] border border-line bg-surface px-2.5 py-[6px] text-[12.5px] font-[550] text-ink hover:bg-tint';

function Gate({ heading, detail, action }: { heading: string; detail: string; action: ReactNode }) {
  return (
    <>
      <h1 className="text-[15px] font-semibold text-ink">{heading}</h1>
      <p className="mt-[5px] text-[12.5px] leading-[1.5] text-ink-2">{detail}</p>
      <div className="mt-4 flex items-center gap-2">{action}</div>
    </>
  );
}
