import { describe, expect, it } from 'vitest';
import { createHttpStaffClient, createStaffApi } from './httpClient';
import { StaffApiError, type StaffFetch, type StaffResponse } from './errors';
import { createStaffTransport, STAFF_ROUTES } from './transport';
import {
  LECTURER_ME,
  LIVE_CONTRIBUTORS,
  LIVE_CRITICAL_THINKING,
  LIVE_ENGAGEMENT,
  LIVE_FOLLOW_UP,
  LIVE_OVERVIEW,
  LIVE_PROJECTS,
  LIVE_RESEARCH,
  LIVE_RESPONSES,
  LIVE_STUDENTS,
  STUDENT_ME,
} from '../test/payloads';

interface Call {
  url: string;
  init: Parameters<StaffFetch>[1];
}

function json(status: number, body: unknown): StaffResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function stubFetch(handler: (url: string) => StaffResponse | Error): { fetchImpl: StaffFetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl: StaffFetch = async (url, init) => {
    calls.push({ url, init });
    const result = handler(url);
    if (result instanceof Error) throw result;
    return result;
  };
  return { fetchImpl, calls };
}

function liveFetch(): { fetchImpl: StaffFetch; calls: Call[] } {
  return stubFetch((url) => {
    if (url === STAFF_ROUTES.session) return json(200, LECTURER_ME);
    const body = LIVE_RESPONSES[url];
    return body === undefined ? json(404, { detail: 'Not found' }) : json(200, body);
  });
}

const clientFor = (fetchImpl: StaffFetch) => createHttpStaffClient(createStaffTransport({ fetchImpl }));
const apiFor = (fetchImpl: StaffFetch) => createStaffApi({ fetchImpl });

describe('same-origin staff transport', () => {
  it('sends every read as a cookie GET with no cache, against allow-listed paths only', async () => {
    const { fetchImpl, calls } = liveFetch();
    const client = clientFor(fetchImpl);

    await Promise.all([
      client.overview(),
      client.contributors(),
      client.followUp(),
      client.projects(),
      client.students(),
      client.criticalThinking(),
      client.engagement(),
      client.researchSummary(),
    ]);

    const readRoutes = Object.values(STAFF_ROUTES).filter((path) => path !== STAFF_ROUTES.session);
    expect(calls.map((call) => call.url).sort()).toEqual([...readRoutes].sort());
    for (const call of calls) {
      expect(call.init.credentials).toBe('include');
      expect(call.init.cache).toBe('no-store');
      expect(call.init.method).toBe('GET');
      expect(call.init.headers.Accept).toBe('application/json');
      // No token material, no CORS mode and no forged request headers.
      expect(JSON.stringify(call.init)).not.toMatch(/authorization|bearer|origin/i);
    }
  });

  it('adapts live payloads to the display shapes the panels render', async () => {
    const client = clientFor(liveFetch().fetchImpl);

    const overview = await client.overview();
    const contributors = await client.contributors();

    expect(overview.students).toBe(LIVE_OVERVIEW.students);
    expect(overview.stage_distribution[0].stage).toBe('Problem identification');
    expect(contributors.weeks.map((week) => week.distinct_contributors)).toEqual([4, 0, 2, 5]);
    expect(contributors.current_partial_week.saved_contributions).toBe(2);
    expect(contributors.coverage).toBe(LIVE_CONTRIBUTORS.coverage);
  });

  it('maps 401, 403 and 503 to typed errors instead of data', async () => {
    const cases: Array<[number, string, string]> = [
      [401, 'unauthorized', 'Not authenticated'],
      [403, 'forbidden', 'Professor access required'],
      [503, 'unavailable', 'Professor analytics is temporarily unavailable'],
    ];
    for (const [status, kind, detail] of cases) {
      const client = clientFor(stubFetch(() => json(status, { detail })).fetchImpl);
      const failure = await client.overview().catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(StaffApiError);
      expect((failure as StaffApiError).kind).toBe(kind);
      expect((failure as StaffApiError).status).toBe(status);
      expect((failure as StaffApiError).message).toBe(detail);
    }
  });

  it('never substitutes a fixture payload when the API is unreachable', async () => {
    const client = clientFor(stubFetch(() => new Error('offline')).fetchImpl);

    const failure = await client.students().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(StaffApiError);
    expect((failure as StaffApiError).kind).toBe('network');
  });

  it('rejects a malformed or empty payload as a contract error', async () => {
    const malformedClient = clientFor(
      stubFetch(() => json(200, { generated_at: 'x', timezone: 'Asia/Singapore', weeks: 'not-a-list' })).fetchImpl,
    );
    const malformed = await malformedClient.contributors().catch((error: unknown) => error);
    expect((malformed as StaffApiError).kind).toBe('contract');
    expect((malformed as StaffApiError).path).toBe('weeks');

    const emptyClient = clientFor(stubFetch(() => json(200, null)).fetchImpl);
    const empty = await emptyClient.overview().catch((error: unknown) => error);
    expect((empty as StaffApiError).kind).toBe('contract');
  });

  it('keeps the visit comparison, the event window and populations as separate aggregates', async () => {
    const client = clientFor(liveFetch().fetchImpl);
    const overview = await client.overview();

    const problem = overview.visit_comparison?.changes.find(
      (change) => change.stage === 'Problem identification',
    );
    expect(problem).toEqual({ stage: 'Problem identification', previous: 3, current: 1, delta: -2 });
    expect(overview.visit_comparison?.unit).toBe('workspace accounts');
    expect(overview.visit_comparison?.previous_captured_at).toBe('2026-11-13T01:00:00+00:00');
    expect(overview.since_last_visit).toMatchObject({
      since: '2026-11-13T01:00:00+00:00',
      until: '2026-11-20T09:00:00+08:00',
      new_registered_accounts: 1,
      registered_project_contributors: 1,
      guest_project_contributors: 0,
      project_turns_without_timestamp: 2,
    });
    expect(overview.populations).toEqual({
      registered_accounts: 2,
      guest_workspaces: 1,
      saved_project_notebooks: 1,
      coverage: 'Three separate populations, not a total.',
    });
    // The API has no guest saved-work metric, and the client must not add one.
    expect(Object.keys(overview.populations ?? {})).not.toContain('guest_saved_project_notebooks');
  });

  it('refuses an event window with a missing count instead of reading it as zero', async () => {
    const { project_turns_without_timestamp: _dropped, ...window } = LIVE_OVERVIEW.since_last_visit!;
    const body = { ...LIVE_OVERVIEW, since_last_visit: window };
    const failure = await clientFor(stubFetch(() => json(200, body)).fetchImpl)
      .overview()
      .catch((error: unknown) => error);

    expect((failure as StaffApiError).kind).toBe('contract');
    expect((failure as StaffApiError).path).toBe('since_last_visit.project_turns_without_timestamp');
  });

  it('refuses a population with a missing count instead of reading it as zero', async () => {
    const body = {
      ...LIVE_OVERVIEW,
      populations: { registered_accounts: 2, guest_workspaces: 1, coverage: 'x' },
    };
    const failure = await clientFor(stubFetch(() => json(200, body)).fetchImpl)
      .overview()
      .catch((error: unknown) => error);

    expect((failure as StaffApiError).kind).toBe('contract');
    expect((failure as StaffApiError).path).toBe('populations.saved_project_notebooks');
  });

  it('treats a missing visit record as absent rather than as a first visit', async () => {
    const body: Record<string, unknown> = { ...LIVE_OVERVIEW };
    delete body.visit_comparison;
    const overview = await clientFor(stubFetch(() => json(200, body)).fetchImpl).overview();

    expect(overview.visit_comparison).toBeNull();
  });

  it('validates the fields the panels display on every section', async () => {
    const client = clientFor(liveFetch().fetchImpl);

    expect((await client.followUp()).threshold_days).toBe(LIVE_FOLLOW_UP.threshold_days);
    expect((await client.projects()).rows[0].notebook_id).toBe('live-n1');
    expect((await client.students()).students[0].name).toBe('Live Learner One');
    expect((await client.criticalThinking()).distribution).toEqual(LIVE_CRITICAL_THINKING.distribution);
    expect((await client.engagement()).weekly_messages).toEqual(LIVE_ENGAGEMENT.weekly_messages);
    expect((await client.researchSummary()).co_occurrence_note).toBe(LIVE_RESEARCH.co_occurrence_note);
    expect((await client.students()).total).toBe(LIVE_STUDENTS.total);
    expect((await client.projects()).total).toBe(LIVE_PROJECTS.total);
  });
});

describe('session bootstrap', () => {
  it('treats a 401 as signed out and asks only /auth/me', async () => {
    const { fetchImpl, calls } = stubFetch(() => json(401, { authenticated: false, detail: 'Not authenticated' }));

    expect(await apiFor(fetchImpl).session()).toEqual({ kind: 'signed-out' });
    expect(calls.map((call) => call.url)).toEqual([STAFF_ROUTES.session]);
  });

  it('gates on the persisted profile role, never on streamlit_access', async () => {
    const lecturer = await apiFor(stubFetch(() => json(200, LECTURER_ME)).fetchImpl).session();
    expect(lecturer.kind).toBe('signed-in');
    expect(lecturer.kind === 'signed-in' && lecturer.account.role).toBe('lecturer');

    const student = await apiFor(stubFetch(() => json(200, STUDENT_ME)).fetchImpl).session();
    expect(student.kind).toBe('forbidden');

    const admin = await apiFor(
      stubFetch(() =>
        json(200, { authenticated: true, user: { ...LECTURER_ME.user, role: 'admin', streamlit_access: false } }),
      ).fetchImpl,
    ).session();
    expect(admin.kind).toBe('signed-in');
  });

  it('reports an outage rather than a signed-out state', async () => {
    const failure = await apiFor(stubFetch(() => json(503, { detail: 'temporarily unavailable' })).fetchImpl)
      .session()
      .catch((error: unknown) => error);

    expect((failure as StaffApiError).kind).toBe('unavailable');
  });
});
