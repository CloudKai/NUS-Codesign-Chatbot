import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { RealStaffShell } from './RealStaffShell';
import { createStaffApi } from './api/httpClient';
import { STAFF_ROUTES } from './api/transport';
import type { StaffFetch, StaffResponse } from './api/errors';
import { LECTURER_ME, LIVE_RESPONSES, STUDENT_ME } from './test/payloads';

interface Call {
  url: string;
}

function json(status: number, body: unknown): StaffResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function fakeFetch(handler: (url: string, call: number) => StaffResponse): { fetchImpl: StaffFetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl: StaffFetch = async (url) => {
    calls.push({ url });
    return handler(url, calls.length);
  };
  return { fetchImpl, calls };
}

const staffRead = (url: string): StaffResponse => {
  const body = LIVE_RESPONSES[url];
  return body === undefined ? json(404, { detail: 'Not found' }) : json(200, body);
};

const renderShell = (fetchImpl: StaffFetch) => render(<RealStaffShell api={createStaffApi({ fetchImpl })} />);

const staffCalls = (calls: Call[]) => calls.map((call) => call.url).filter((url) => url.startsWith('/api/v1/professor'));

afterEach(() => {
  document.documentElement.dataset.theme = 'light';
});

describe('real staff entry', () => {
  it('shows a sign-in gate for a signed-out browser and reads no staff route', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(401, { authenticated: false, detail: 'Not authenticated' }));
    renderShell(fetchImpl);

    expect(await screen.findByText('Staff sign-in required')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/api/v1/auth/login');
    expect(screen.queryByText('Synthetic data')).toBeNull();
    expect(staffCalls(calls)).toEqual([]);
  });

  it('refuses a signed-in non-staff account before any staff read', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(200, STUDENT_ME));
    renderShell(fetchImpl);

    expect(await screen.findByText('Staff access required')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Sign out' }).getAttribute('href')).toBe('/api/v1/auth/logout');
    expect(staffCalls(calls)).toEqual([]);
  });

  it('bootstraps /auth/me, then loads only the active section and fetches the rest on demand', async () => {
    const { fetchImpl, calls } = fakeFetch((url) => (url === STAFF_ROUTES.session ? json(200, LECTURER_ME) : staffRead(url)));
    renderShell(fetchImpl);

    expect(await screen.findByRole('img', { name: /Distinct registered contributors/ })).toBeTruthy();
    expect(screen.getByText('Lecturer')).toBeTruthy();
    expect(screen.queryByText('Synthetic data')).toBeNull();
    expect(calls.map((call) => call.url)).toEqual([
      STAFF_ROUTES.session,
      STAFF_ROUTES.overview,
      STAFF_ROUTES.contributors,
    ]);

    fireEvent.click(screen.getByRole('tab', { name: /Students/ }));
    expect(await screen.findAllByText('Live Learner One')).toHaveLength(2);
    expect(calls.map((call) => call.url)).toEqual([
      STAFF_ROUTES.session,
      STAFF_ROUTES.overview,
      STAFF_ROUTES.contributors,
      STAFF_ROUTES.students,
      STAFF_ROUTES.followUp,
    ]);
  });

  it('renders an outage with a working retry and no fixture numbers', async () => {
    let overviewFailed = true;
    const { fetchImpl } = fakeFetch((url) => {
      if (url === STAFF_ROUTES.session) return json(200, LECTURER_ME);
      if (url === STAFF_ROUTES.overview && overviewFailed) {
        return json(503, { detail: 'Professor analytics is temporarily unavailable' });
      }
      return staffRead(url);
    });
    renderShell(fetchImpl);

    expect(await screen.findByText('Staff data is temporarily unavailable')).toBeTruthy();
    expect(screen.queryByRole('img', { name: /Distinct registered contributors/ })).toBeNull();

    overviewFailed = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('img', { name: /Distinct registered contributors/ })).toBeTruthy();
  });

  it('returns to the sign-in gate when a staff read reports an expired session', async () => {
    const { fetchImpl } = fakeFetch((url, call) => {
      if (url === STAFF_ROUTES.session) return call === 1 ? json(200, LECTURER_ME) : json(401, { detail: 'Not authenticated' });
      return json(401, { detail: 'Not authenticated' });
    });
    renderShell(fetchImpl);

    expect(await screen.findByText('Staff sign-in required')).toBeTruthy();
  });
});
