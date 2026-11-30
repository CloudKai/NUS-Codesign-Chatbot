import { describe, expect, it } from 'vitest';
/// <reference types="vite/client" />
import { createHttpStaffClient, createStaffApi } from './httpClient';
import { StaffApiError, type StaffFetch, type StaffResponse } from './errors';
import {
  chatCatalogPath,
  conversationMessagesPath,
  conversationReviewPath,
  createStaffTransport,
  notebookChatsPath,
  notebookReviewPath,
  PRIVATE_STAFF_ROUTE_TEMPLATES,
  STAFF_ROUTES,
} from './transport';
import {
  LECTURER_ME,
  LIVE_CHAT_CATALOG,
  LIVE_CHAT_REVIEW,
  LIVE_CONTRIBUTORS,
  LIVE_CRITICAL_THINKING,
  LIVE_ENGAGEMENT,
  LIVE_FOLLOW_UP,
  LIVE_MESSAGE_PAGE,
  LIVE_NOTEBOOK_CHATS,
  LIVE_NOTEBOOK_REVIEW,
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

describe('projects owner scope and roster counts', () => {
  const bodyFetch = (body: unknown) =>
    stubFetch((url) => (url === STAFF_ROUTES.session ? json(200, LECTURER_ME) : json(200, body)));

  it('builds the whole-class read by default and encodes exact owner, search and page', async () => {
    const { fetchImpl, calls } = bodyFetch(LIVE_PROJECTS);
    const client = clientFor(fetchImpl);

    await client.projects();
    await client.projects({ ownerId: 'guest_0123456789abcdef0123', search: 'night market', page: 2 });
    await client.projects({ ownerId: 's/1?x=2' });

    expect(calls.map((call) => call.url)).toEqual([
      '/api/v1/professor/projects?page=1&page_size=25',
      '/api/v1/professor/projects?page=2&page_size=25&search=night%20market&owner_id=guest_0123456789abcdef0123',
      '/api/v1/professor/projects?page=1&page_size=25&owner_id=s%2F1%3Fx%3D2',
    ]);
  });

  it('parses the staff-safe owner of every project row', async () => {
    const projects = await clientFor(bodyFetch(LIVE_PROJECTS).fetchImpl).projects();

    expect(projects.rows[0].owner_name).toBe('Live Learner One');
    expect(projects.rows[0].owner_type).toBe('student');
  });

  it('refuses a project row with no staff-safe owner instead of guessing one', async () => {
    const { owner_name: _name, ...row } = LIVE_PROJECTS.rows[0];
    const failure = await clientFor(bodyFetch({ ...LIVE_PROJECTS, rows: [row] }).fetchImpl)
      .projects()
      .catch((error: unknown) => error);

    expect((failure as StaffApiError).kind).toBe('contract');
    expect((failure as StaffApiError).path).toBe('rows[0].owner_name');
  });

  it('refuses an owner type outside student and guest', async () => {
    const body = { ...LIVE_PROJECTS, rows: [{ ...LIVE_PROJECTS.rows[0], owner_type: 'lecturer' }] };
    const failure = await clientFor(bodyFetch(body).fetchImpl)
      .projects()
      .catch((error: unknown) => error);

    expect((failure as StaffApiError).kind).toBe('contract');
    expect((failure as StaffApiError).path).toBe('rows[0].owner_type');
  });

  it('refuses a roster row with no project count instead of reading it as zero', async () => {
    const { project_count: _count, ...row } = LIVE_STUDENTS.students[0];
    const failure = await clientFor(bodyFetch({ ...LIVE_STUDENTS, students: [row] }).fetchImpl)
      .students()
      .catch((error: unknown) => error);

    expect((failure as StaffApiError).kind).toBe('contract');
    expect((failure as StaffApiError).path).toBe('students[0].project_count');
  });

  it('refuses a roster row with no chat count instead of reading it as zero', async () => {
    const { chat_count: _count, ...row } = LIVE_STUDENTS.students[0];
    const failure = await clientFor(bodyFetch({ ...LIVE_STUDENTS, students: [row] }).fetchImpl)
      .students()
      .catch((error: unknown) => error);

    expect((failure as StaffApiError).kind).toBe('contract');
    expect((failure as StaffApiError).path).toBe('students[0].chat_count');
  });

  it('keeps a verified zero chat count on the roster', async () => {
    const body = {
      ...LIVE_STUDENTS,
      students: [{ ...LIVE_STUDENTS.students[0], chat_count: 0 }],
    };
    const students = (await clientFor(bodyFetch(body).fetchImpl).students()).students;

    expect(students[0].chat_count).toBe(0);
    expect(students[0].project_count).toBe(1);
  });

  it('keeps a verified zero count and types a guest owner from the public roster id', async () => {
    const { owner_type: _type, ...withoutType } = LIVE_STUDENTS.students[0];
    const guest = {
      ...withoutType,
      id: 'guest_0123456789abcdef0123',
      name: 'Guest 0123',
      email: null,
      project_count: 0,
    };
    const body = { ...LIVE_STUDENTS, students: [LIVE_STUDENTS.students[0], guest], total: 2 };
    const students = (await clientFor(bodyFetch(body).fetchImpl).students()).students;

    expect(students[0].project_count).toBe(1);
    expect(students[0].owner_type).toBe('student');
    expect(students[1].project_count).toBe(0);
    expect(students[1].owner_type).toBe('guest');
    expect(JSON.stringify(students)).not.toMatch(/guest:/);
  });

  it('still adapts an older Home read whose attention rows carry no project count', async () => {
    const { project_count: _count, owner_type: _type, ...row } = LIVE_STUDENTS.students[0];
    const overview = await clientFor(bodyFetch({ ...LIVE_OVERVIEW, attention_students: [row] }).fetchImpl).overview();

    expect(overview.attention_students[0].name).toBe('Live Learner One');
    expect('project_count' in overview.attention_students[0]).toBe(false);
  });
});

describe('chat catalog reads', () => {
  const bodyFor = (url: string, body: unknown) => () =>
    url === STAFF_ROUTES.session ? json(200, LECTURER_ME) : json(200, body);

  const bodyFetch = (body: unknown) => stubFetch(bodyFor('', body));

  it('builds the whole-class catalog read by default and encodes exact owner, search and page', async () => {
    const { fetchImpl, calls } = bodyFetch(LIVE_CHAT_CATALOG);
    const client = clientFor(fetchImpl);

    await client.chatCatalog();
    await client.chatCatalog({
      ownerId: 'guest_0123456789abcdef0123',
      search: 'bus stop & ride',
      page: 2,
      pageSize: 10,
    });
    await client.chatCatalog({ ownerId: 's/1?x=2' });

    expect(calls.map((call) => call.url)).toEqual([
      '/api/v1/professor/chat-catalog?page=1&page_size=25',
      '/api/v1/professor/chat-catalog?page=2&page_size=10&search=bus%20stop%20%26%20ride&owner_id=guest_0123456789abcdef0123',
      '/api/v1/professor/chat-catalog?page=1&page_size=25&owner_id=s%2F1%3Fx%3D2',
    ]);
    for (const call of calls) {
      // The same cookie transport, uncached, for every catalog read.
      expect(call.init.credentials).toBe('include');
      expect(call.init.cache).toBe('no-store');
    }
  });

  it('clamps an out-of-range page and page size to the server bounds', async () => {
    const { fetchImpl, calls } = bodyFetch(LIVE_CHAT_CATALOG);
    const client = clientFor(fetchImpl);

    await client.chatCatalog({ page: 0, pageSize: 999 });
    await client.chatCatalog({ page: 2.9, pageSize: 2.7 });

    expect(calls.map((call) => call.url)).toEqual([
      '/api/v1/professor/chat-catalog?page=1&page_size=50',
      '/api/v1/professor/chat-catalog?page=2&page_size=2',
    ]);
  });

  it('parses every compact catalog field, guest label included', async () => {
    const catalog = await clientFor(bodyFetch(LIVE_CHAT_CATALOG).fetchImpl).chatCatalog();

    expect(catalog.total).toBe(LIVE_CHAT_CATALOG.total);
    expect(catalog.rows[0]).toEqual({
      id: 'live-n1',
      kind: 'notebook',
      title: 'Live project',
      owner_id: 'live-s1',
      owner_name: 'Live Learner One',
      owner_type: 'student',
      last_active: '2026-11-17T01:00:00+00:00',
      chat_count: 2,
      current_stage: null,
    });
    expect(catalog.rows[1].owner_type).toBe('guest');
    expect(catalog.rows[1].current_stage).toBe('Problem identification');
    expect(catalog.rows[1].last_active).toBeNull();
  });

  it('refuses a catalog row with no counted chat total instead of reading it as zero', async () => {
    const { chat_count: _count, ...row } = LIVE_CHAT_CATALOG.rows[0];
    const failure = await clientFor(bodyFetch({ ...LIVE_CHAT_CATALOG, rows: [row] }).fetchImpl)
      .chatCatalog()
      .catch((error: unknown) => error);

    expect((failure as StaffApiError).kind).toBe('contract');
    expect((failure as StaffApiError).path).toBe('rows[0].chat_count');
  });

  it('refuses a catalog kind outside notebook and standalone', async () => {
    const body = { ...LIVE_CHAT_CATALOG, rows: [{ ...LIVE_CHAT_CATALOG.rows[0], kind: 'folder' }] };
    const failure = await clientFor(bodyFetch(body).fetchImpl)
      .chatCatalog()
      .catch((error: unknown) => error);

    expect((failure as StaffApiError).kind).toBe('contract');
    expect((failure as StaffApiError).path).toBe('rows[0].kind');
  });

  it('refuses a catalog owner type outside student and guest', async () => {
    const body = { ...LIVE_CHAT_CATALOG, rows: [{ ...LIVE_CHAT_CATALOG.rows[0], owner_type: 'lecturer' }] };
    const failure = await clientFor(bodyFetch(body).fetchImpl)
      .chatCatalog()
      .catch((error: unknown) => error);

    expect((failure as StaffApiError).kind).toBe('contract');
    expect((failure as StaffApiError).path).toBe('rows[0].owner_type');
  });

  it('expands a notebook folder with its encoded owner and folder ids', async () => {
    const { fetchImpl, calls } = bodyFetch(LIVE_NOTEBOOK_CHATS);
    const client = clientFor(fetchImpl);

    await client.notebookChats({ ownerId: 'live-s1', notebookId: 'live-n1' });
    await client.notebookChats({ ownerId: 's/1?x=2', notebookId: 'n 1&2', page: 2 });

    expect(calls.map((call) => call.url)).toEqual([
      '/api/v1/professor/students/live-s1/notebooks/live-n1/chats?page=1&page_size=25',
      '/api/v1/professor/students/s%2F1%3Fx%3D2/notebooks/n%201%262/chats?page=2&page_size=25',
    ]);
  });

  it('parses the folder page envelope and the original-chat marker', async () => {
    const chats = await clientFor(bodyFetch(LIVE_NOTEBOOK_CHATS).fetchImpl).notebookChats({
      ownerId: 'live-s1',
      notebookId: 'live-n1',
    });

    expect(chats.total).toBe(2);
    expect(chats.rows[0]).toEqual({
      id: 'live-c1',
      title: 'Clinic calm',
      current_stage: 'Concept generation',
      last_active: '2026-11-17T01:00:00+00:00',
      is_original: false,
    });
    expect(chats.rows[1].is_original).toBe(true);
  });

  it('refuses a folder chat row without its original-chat marker', async () => {
    const { is_original: _original, ...row } = LIVE_NOTEBOOK_CHATS.rows[0];
    const failure = await clientFor(bodyFetch({ ...LIVE_NOTEBOOK_CHATS, rows: [row] }).fetchImpl)
      .notebookChats({ ownerId: 'live-s1', notebookId: 'live-n1' })
      .catch((error: unknown) => error);

    expect((failure as StaffApiError).kind).toBe('contract');
    expect((failure as StaffApiError).path).toBe('rows[0].is_original');
  });

  it('maps a wrong-owner folder to the same typed 404 instead of an empty folder', async () => {
    const { fetchImpl, calls } = stubFetch((url) =>
      url === STAFF_ROUTES.session ? json(200, LECTURER_ME) : json(404, { detail: 'Notebook not found' }),
    );
    const failure = await clientFor(fetchImpl)
      .notebookChats({ ownerId: 'live-s1', notebookId: 'live-n1' })
      .catch((error: unknown) => error);

    expect((failure as StaffApiError).kind).toBe('http');
    expect((failure as StaffApiError).status).toBe(404);
    expect((failure as StaffApiError).path).toBe(
      '/api/v1/professor/students/live-s1/notebooks/live-n1/chats?page=1&page_size=25',
    );
    expect(calls.map((call) => call.url)).toEqual([
      '/api/v1/professor/students/live-s1/notebooks/live-n1/chats?page=1&page_size=25',
    ]);
  });
});

describe('selected chat transcript and review', () => {
  const bodyFetch = (body: unknown) => stubFetch((url) => (url === STAFF_ROUTES.session ? json(200, LECTURER_ME) : json(200, body)));

  it('builds one bounded transcript read with encoded owner, chat and opaque cursor', async () => {
    const { fetchImpl, calls } = bodyFetch(LIVE_MESSAGE_PAGE);
    const client = clientFor(fetchImpl);

    await client.conversationMessages({ ownerId: 'live-s1', chatId: 'live-c1' });
    await client.conversationMessages({
      ownerId: 'live/s 1',
      chatId: 'c&1',
      limit: 5,
      cursor: 'a&b=c',
    });
    await client.conversationMessages({ ownerId: 'live-s1', chatId: 'live-c1', limit: 999 });

    expect(calls.map((call) => call.url)).toEqual([
      '/api/v1/professor/students/live-s1/conversations/live-c1/messages?limit=30',
      '/api/v1/professor/students/live%2Fs%201/conversations/c%261/messages?limit=5&cursor=a%26b%3Dc',
      '/api/v1/professor/students/live-s1/conversations/live-c1/messages?limit=50',
    ]);
    expect(calls[0].init.cache).toBe('no-store');
  });

  it('forwards the abort signal so a superseded transcript cannot populate a new chat', async () => {
    const { fetchImpl, calls } = bodyFetch(LIVE_MESSAGE_PAGE);
    const controller = new AbortController();

    await clientFor(fetchImpl).conversationMessages({
      ownerId: 'live-s1',
      chatId: 'live-c1',
      signal: controller.signal,
    });

    expect(calls[0].init.signal).toBe(controller.signal);
  });

  it('rethrows an aborted read as an abort, not as a network failure', async () => {
    const controller = new AbortController();
    controller.abort();
    const abortError = new DOMException('The read was aborted.', 'AbortError');
    const { fetchImpl } = stubFetch(() => {
      throw abortError;
    });

    const failure = await clientFor(fetchImpl)
      .conversationMessages({ ownerId: 'live-s1', chatId: 'live-c1', signal: controller.signal })
      .catch((error: unknown) => error);

    expect(failure).toBe(abortError);
  });

  it('parses the transcript page with metadata-only attachments and citations', async () => {
    const page = await clientFor(bodyFetch(LIVE_MESSAGE_PAGE).fetchImpl).conversationMessages({
      ownerId: 'live-s1',
      chatId: 'live-c1',
    });

    expect(page.notebook.title).toBe('Clinic calm');
    expect(page.messages.map((message) => message.role)).toEqual(['user', 'assistant', 'user']);
    expect(page.messages[0].content).toBe('Patients wait in silence.');
    expect(page.messages[0].attachments).toEqual([
      { id: 'live-a1', title: 'waiting-room.jpg', mime: 'image/jpeg', kind: 'image', size: 2048 },
    ]);
    expect(page.messages[1].citations).toEqual([
      { id: 'live-s1', label: 'S1', title: 'Waiting room study' },
    ]);
    expect(page.next_cursor).toBe(LIVE_MESSAGE_PAGE.next_cursor);
    // Nothing that could be fetched or downloaded by the page.
    expect(JSON.stringify(page)).not.toMatch(/"(url|href|download|path)"/);
  });

  it('refuses an attachment descriptor with no size instead of inventing one', async () => {
    const attachment: Record<string, unknown> = { ...LIVE_MESSAGE_PAGE.messages[0].attachments[0] };
    delete attachment.size;
    const body = {
      ...LIVE_MESSAGE_PAGE,
      messages: [{ ...LIVE_MESSAGE_PAGE.messages[0], attachments: [attachment] }],
    };
    const failure = await clientFor(bodyFetch(body).fetchImpl)
      .conversationMessages({ ownerId: 'live-s1', chatId: 'live-c1' })
      .catch((error: unknown) => error);

    expect((failure as StaffApiError).kind).toBe('contract');
    expect((failure as StaffApiError).path).toBe('messages[0].attachments[0].size');
  });

  it('keeps the established error mapping for a refused transcript', async () => {
    const failure = await clientFor(stubFetch(() => json(403, { detail: 'Professor access required' })).fetchImpl)
      .conversationMessages({ ownerId: 'live-s1', chatId: 'live-c1' })
      .catch((error: unknown) => error);

    expect((failure as StaffApiError).kind).toBe('forbidden');
    expect((failure as StaffApiError).status).toBe(403);
  });

  it('reads the selected chat review from the chat route only', async () => {
    const { fetchImpl, calls } = bodyFetch(LIVE_CHAT_REVIEW);

    const review = await clientFor(fetchImpl).conversationReview({ ownerId: 'live-s1', chatId: 'live-c1' });

    expect(calls.map((call) => call.url)).toEqual([
      '/api/v1/professor/students/live-s1/conversations/live-c1/review',
    ]);
    expect(review.summary).toBe('The learner mapped waiting-room friction.');
    expect(review.strength_sections).toEqual([
      {
        stage_id: 'problem_identification',
        stage: 'Problem identification',
        items: ['Names the queue as a signal.'],
      },
    ]);
    expect(review.stage_reviews.problem_identification).toEqual({
      stage_id: 'problem_identification',
      stage: 'Problem identification',
      summary: 'Framed the wait as a problem.',
      strengths: ['Clear stakeholder.'],
      areas_to_revisit: ['Evidence from patients.'],
      reasoning_progress: 'Moves from symptom to cause.',
      facione_scores: { analysis: 2 },
    });
    expect(review.facione_scores).toEqual({ analysis: 2, evaluation: 1 });
    expect(review.has_personalized_assessment).toBe(true);
  });

  it('reads a notebook review from the folder route and never falls back to a child chat', async () => {
    const { fetchImpl, calls } = stubFetch((url) => {
      if (url === STAFF_ROUTES.session) return json(200, LECTURER_ME);
      return json(200, url.includes('/notebooks/') ? LIVE_NOTEBOOK_REVIEW : LIVE_CHAT_REVIEW);
    });
    const client = clientFor(fetchImpl);

    const chatReview = await client.conversationReview({ ownerId: 'live-s1', chatId: 'live-n1' });
    const notebookReview = await client.notebookReview({ ownerId: 'live-s1', notebookId: 'live-n1' });

    expect(calls.map((call) => call.url)).toEqual([
      '/api/v1/professor/students/live-s1/conversations/live-n1/review',
      '/api/v1/professor/students/live-s1/notebooks/live-n1/review',
    ]);
    expect(chatReview.summary).toBe('The learner mapped waiting-room friction.');
    expect(notebookReview.summary).toBe('Notebook-level synthesis of two chats.');
    expect(notebookReview.stage_reviews).toEqual({});
  });

  it('encodes the notebook review scope and forwards its abort signal', async () => {
    const { fetchImpl, calls } = bodyFetch(LIVE_NOTEBOOK_REVIEW);
    const controller = new AbortController();

    await clientFor(fetchImpl).notebookReview({
      ownerId: 's/1?x=2',
      notebookId: 'n 1&2',
      signal: controller.signal,
    });

    expect(calls.map((call) => call.url)).toEqual([
      '/api/v1/professor/students/s%2F1%3Fx%3D2/notebooks/n%201%262/review',
    ]);
    expect(calls[0].init.signal).toBe(controller.signal);
  });

  it('refuses a review projection with no summary field', async () => {
    const { summary: _summary, ...review } = LIVE_CHAT_REVIEW;
    const failure = await clientFor(bodyFetch(review).fetchImpl)
      .conversationReview({ ownerId: 'live-s1', chatId: 'live-c1' })
      .catch((error: unknown) => error);

    expect((failure as StaffApiError).kind).toBe('contract');
    expect((failure as StaffApiError).path).toBe('summary');
  });
});

describe('private route templates', () => {
  // Raw source text, so this test pins the declaration's shape as well as its
  // value: the edge contract parses the module statically, not at runtime.
  const sources = import.meta.glob('./transport.ts', {
    query: '?raw',
    import: 'default',
    eager: true,
  }) as Record<string, string>;
  const source = () => sources['./transport.ts'];

  it('declares every unpublished staff read as a flat, parseable template', () => {
    const block = /export const PRIVATE_STAFF_ROUTE_TEMPLATES = \{(.*?)\} as const;/s.exec(source());
    expect(block).not.toBeNull();

    const templates = Object.fromEntries(
      [...block![1].matchAll(/(\w+):\s*'([^']+)'/g)].map((match) => [match[1], match[2]]),
    );

    expect(templates).toEqual({
      chatCatalog: '/api/v1/professor/chat-catalog',
      notebookChats: '/api/v1/professor/students/{student_id}/notebooks/{notebook_id}/chats',
      notebookReview: '/api/v1/professor/students/{student_id}/notebooks/{notebook_id}/review',
      conversationMessages:
        '/api/v1/professor/students/{student_id}/conversations/{notebook_id}/messages',
      conversationReview:
        '/api/v1/professor/students/{student_id}/conversations/{notebook_id}/review',
    });
    expect(templates).toEqual(PRIVATE_STAFF_ROUTE_TEMPLATES);
    for (const template of Object.values(templates)) {
      // No query string, no sibling read, and no escaping placeholder.
      expect(template).toMatch(/^\/api\/v1\/professor\//);
      expect(template).not.toContain('?');
      expect(template).not.toMatch(/workspace|sources|attachments|csv/);
      expect(template.match(/\{[^}]+\}/g) ?? []).toEqual(
        template.includes('students/') ? ['{student_id}', '{notebook_id}'] : [],
      );
    }
  });

  it('builds each request by filling every slot with one encoded segment', () => {
    expect(
      notebookChatsPath({ ownerId: 'owner/1', notebookId: 'folder 1', page: 3 }),
    ).toBe('/api/v1/professor/students/owner%2F1/notebooks/folder%201/chats?page=3&page_size=25');
    expect(conversationMessagesPath({ ownerId: 'o', chatId: 'c?1' })).toBe(
      '/api/v1/professor/students/o/conversations/c%3F1/messages?limit=30',
    );
    expect(conversationReviewPath({ ownerId: 'o', chatId: 'c' })).toBe(
      '/api/v1/professor/students/o/conversations/c/review',
    );
    expect(notebookReviewPath({ ownerId: 'o', notebookId: 'n' })).toBe(
      '/api/v1/professor/students/o/notebooks/n/review',
    );
    expect(chatCatalogPath()).toBe('/api/v1/professor/chat-catalog?page=1&page_size=25');
  });

  it('refuses an empty scope instead of requesting a wildcard route', () => {
    expect(() => notebookChatsPath({ ownerId: '', notebookId: 'n' })).toThrow(StaffApiError);
    expect(() => conversationMessagesPath({ ownerId: 'o', chatId: ' ' })).toThrow(StaffApiError);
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
