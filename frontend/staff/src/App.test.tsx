import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import App from './App';
import { createSyntheticStaffClient } from './api/syntheticClient';
import { StaffApiError } from './api/errors';
import { SYNTHETIC_OVERVIEW } from './api/fixture';
import type {
  ChatCatalogQuery,
  ConversationMessagesQuery,
  ConversationReviewQuery,
  LecturerChatCatalogResponse,
  LecturerChatCatalogRow,
  NotebookChatsQuery,
  NotebookReviewQuery,
  ProfessorMessagePage,
  ProfessorReviewProjection,
  ProfessorTranscriptMessage,
  StaffClient,
  StaffRosterRow,
} from './api/types';

const renderApp = () => render(<App client={createSyntheticStaffClient()} />);

const openPanel = async (name: RegExp) => {
  const tab = await screen.findByRole('tab', { name });
  fireEvent.click(tab);
  return tab;
};

afterEach(() => {
  document.documentElement.dataset.theme = 'light';
});

describe('staff preview shell', () => {
  it('offers six staff views and shows class progress first', async () => {
    renderApp();

    const tabs = await screen.findAllByRole('tab');
    expect(tabs).toHaveLength(6);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById('panel-progress')?.hidden).toBe(false);
    expect(document.getElementById('panel-students')?.hidden).toBe(true);
  });

  it('moves between views with the arrow keys', async () => {
    renderApp();

    const tabs = await screen.findAllByRole('tab');
    fireEvent.keyDown(tabs[0], { key: 'ArrowDown' });

    expect(tabs[1].getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById('panel-students')?.hidden).toBe(false);
    expect(document.getElementById('panel-progress')?.hidden).toBe(true);
    expect(document.activeElement).toBe(tabs[1]);
  });

  it('collapses and restores the staff navigation', async () => {
    renderApp();

    const toggle = await screen.findByRole('button', { name: 'Hide navigation' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(toggle);

    expect(screen.queryByRole('navigation', { name: 'Staff views' })).toBeNull();
    const restore = screen.getByRole('button', { name: 'Show navigation' });
    expect(restore.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(restore);
    expect(screen.getByRole('navigation', { name: 'Staff views' })).toBeTruthy();
  });

  it('switches the theme and keeps the mock disclosure visible', async () => {
    renderApp();

    expect(await screen.findByText('Synthetic data')).toBeTruthy();
    const toggle = screen.getByRole('button', { name: 'Switch to dark theme' });
    fireEvent.click(toggle);

    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Switch to light theme' })).toBeTruthy();
  });
});

describe('class progress', () => {
  it('plots exactly 3, 0, 4, 6 and keeps the partial week outside the line', async () => {
    renderApp();

    const chart = await screen.findByRole('img', { name: /Distinct registered contributors/ });
    expect(chart.querySelector('.chart-solid')?.getAttribute('d')).toBe(
      'M36 96 L176 162 L316 74 L456 30',
    );
    expect(Array.from(chart.querySelectorAll('.chart-value')).map((node) => node.textContent)).toEqual([
      '3',
      '0',
      '4',
      '6',
    ]);
    expect(document.querySelector('.partial')?.textContent).toContain('2 contributors · 3 saved turns');
  });
});

describe('since your last visit', () => {
  const panel = () => document.getElementById('panel-progress') as HTMLElement;

  it('renders the four event-window counts, each since the recorded cutoff', async () => {
    renderApp();

    const cards = await screen.findByRole('list', { name: 'Since your last visit' });
    const items = within(cards).getAllByRole('listitem');
    expect(items).toHaveLength(4);
    expect(within(items[0]).getByText('New registered accounts')).toBeTruthy();
    expect(within(items[0]).getByText('3')).toBeTruthy();
    expect(within(items[1]).getByText('New guest workspaces')).toBeTruthy();
    expect(within(items[1]).getByText('1')).toBeTruthy();
    expect(within(items[2]).getByText('Registered project contributors')).toBeTruthy();
    expect(within(items[2]).getByText('2')).toBeTruthy();
    expect(within(items[3]).getByText('Guest project contributors')).toBeTruthy();
    expect(within(items[3]).getByText('1')).toBeTruthy();
    for (const item of items) expect(item.textContent).toContain('since 6 Sep');

    expect(panel().textContent).toContain('Since Sun 6 Sep, 08:40');
    // The window counts guest project work, so the suppression note is gone.
    expect(panel().textContent).not.toContain('Guest saved work is not counted yet');
    expect(within(cards).queryByText(/^[+−]0$/)).toBeNull();
  });

  it('counts a verified zero instead of hiding the card', async () => {
    const base = createSyntheticStaffClient();
    const zero = {
      ...SYNTHETIC_OVERVIEW.since_last_visit!,
      registered_project_contributors: 0,
      guest_project_contributors: 0,
    };
    const client = { ...base, overview: async () => ({ ...SYNTHETIC_OVERVIEW, since_last_visit: zero }) };
    render(<App client={client} />);

    const cards = await screen.findByRole('list', { name: 'Since your last visit' });
    expect(within(cards).getAllByRole('listitem')).toHaveLength(4);
    expect(within(cards).getAllByText('0')).toHaveLength(2);
  });

  it('reports an empty window and unchanged stages without inventing movement', async () => {
    const base = createSyntheticStaffClient();
    const empty = {
      ...SYNTHETIC_OVERVIEW.since_last_visit!,
      new_registered_accounts: 0,
      new_guest_workspaces: 0,
      registered_project_contributors: 0,
      guest_project_contributors: 0,
    };
    const flat = SYNTHETIC_OVERVIEW.visit_comparison!.changes.map((change) => ({
      ...change,
      previous: change.current,
      delta: 0,
    }));
    const client = {
      ...base,
      overview: async () => ({
        ...SYNTHETIC_OVERVIEW,
        since_last_visit: empty,
        visit_comparison: { ...SYNTHETIC_OVERVIEW.visit_comparison!, changes: flat },
      }),
    };
    render(<App client={client} />);

    await screen.findByRole('list', { name: 'Since your last visit' });
    expect(panel().textContent).toContain('No new activity since 6 Sep. Stage progress is unchanged.');
  });

  it('renders signed stage deltas against the recorded baseline', async () => {
    renderApp();

    const stages = await screen.findByRole('list', { name: 'Current stages' });
    const chips = within(stages).getAllByRole('listitem');
    expect(chips).toHaveLength(6);

    const byName = (label: string) => chips.find((chip) => chip.textContent?.includes(label))!;
    expect(byName('Problem identification').textContent).toContain('−2 net');
    expect(byName('Problem identification').textContent).toContain('6');
    expect(byName('Design specification').textContent).toContain('+2 net');
    expect(byName('Concept generation').textContent).toContain('0 net');
    expect(byName('No recorded stage').textContent).toContain('−1 net');

    expect(panel().textContent).toContain('Since Sun 6 Sep, 08:40');
    expect(panel().textContent).toContain('Stage moves and enrolments are not inferred.');
  });

  it('renders a first visit as current totals with no net line and no error styling', async () => {
    const base = createSyntheticStaffClient();
    const client = {
      ...base,
      overview: async () => ({
        ...SYNTHETIC_OVERVIEW,
        visit_comparison: { unit: 'workspace accounts', first_visit: true, changes: [] },
        since_last_visit: null,
      }),
    };
    render(<App client={client} />);

    const stages = await screen.findByRole('list', { name: 'Current stages' });
    expect(within(stages).queryByText(/net$/)).toBeNull();
    expect(within(stages).getAllByText('now')).toHaveLength(6);

    const cards = screen.getByRole('list', { name: 'Current populations' });
    const items = within(cards).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(within(items[0]).getByText('Registered accounts')).toBeTruthy();
    expect(within(items[0]).getByText('20')).toBeTruthy();
    expect(within(items[2]).getByText('Saved project notebooks')).toBeTruthy();
    for (const item of items) expect(item.textContent).toContain('now');

    expect(panel().textContent).toContain('First visit — no earlier baseline. Showing current totals.');
    expect(panel().textContent).toContain('Guest saved work is not counted yet');
    expect(panel().textContent).toContain('No earlier visit to compare with.');
    expect(panel().querySelector('[role="status"]')).toBeNull();
  });

  it('does not claim a first visit when the API returns no visit record', async () => {
    const base = createSyntheticStaffClient();
    const client = {
      ...base,
      overview: async () => {
        const { visit_comparison: _visit, since_last_visit: _window, ...rest } = SYNTHETIC_OVERVIEW;
        return rest;
      },
    };
    render(<App client={client} />);

    await screen.findByRole('list', { name: 'Current stages' });
    expect(screen.getByRole('list', { name: 'Current populations' })).toBeTruthy();
    expect(panel().textContent).toContain('Showing current totals.');
    expect(panel().textContent).not.toContain('First visit');
  });

  it('opens the Students view from the footer link without filtering it', async () => {
    renderApp();

    const link = await screen.findByRole('button', { name: 'See who → Students' });
    fireEvent.click(link);

    expect(document.getElementById('panel-students')?.hidden).toBe(false);
    expect(document.getElementById('panel-progress')?.hidden).toBe(true);
    expect(screen.getByRole('tab', { name: /Students/ }).getAttribute('aria-selected')).toBe('true');
  });
});

describe('students and follow-up', () => {
  it('filters the roster to the follow-up worklist', async () => {
    renderApp();
    await openPanel(/Students/);

    const table = await screen.findByRole('table', { name: 'Students' });
    expect(within(table).getAllByRole('row')).toHaveLength(13);

    fireEvent.click(screen.getByRole('button', { name: /Follow-up only · 4/ }));
    expect(within(table).getAllByRole('row')).toHaveLength(5);
    expect(screen.getByText(/4 of 12 loaded · 24 in cohort/)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('4 students shown');
  });

  it('sorts the roster by name when asked', async () => {
    renderApp();
    await openPanel(/Students/);

    const table = await screen.findByRole('table', { name: 'Students' });
    fireEvent.click(screen.getByRole('button', { name: 'Sort students by name' }));

    const rows = within(table).getAllByRole('row');
    expect(within(rows[1]).getByText('Aiko Tan')).toBeTruthy();
    expect(within(rows[2]).getByText('Ben Okafor')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sort students by last active' })).toBeTruthy();
  });

  it('searches the loaded roster by name and by stage', async () => {
    renderApp();
    await openPanel(/Students/);

    const table = await screen.findByRole('table', { name: 'Students' });
    const search = screen.getByRole('searchbox', { name: 'Search students' });

    fireEvent.change(search, { target: { value: 'aiko' } });
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    expect(within(table).getByText('Aiko Tan')).toBeTruthy();
    expect(screen.getByText(/1 of 12 loaded · 24 in cohort/)).toBeTruthy();

    fireEvent.change(search, { target: { value: 'concept generation' } });
    const stages = within(table).queryAllByText('Concept generation');
    expect(stages.length).toBeGreaterThan(0);
    for (const row of within(table).getAllByRole('row').slice(1)) {
      expect(row.textContent).toContain('Concept generation');
    }

    fireEvent.change(search, { target: { value: 'zzz' } });
    expect(within(table).getByText('No students match this search.')).toBeTruthy();

    fireEvent.change(search, { target: { value: '' } });
    expect(within(table).getAllByRole('row')).toHaveLength(13);
  });

  it('keeps the roster search inside the loaded rows and one filter state', async () => {
    renderApp();
    await openPanel(/Students/);

    const table = await screen.findByRole('table', { name: 'Students' });
    fireEvent.click(screen.getByRole('button', { name: /Follow-up only · 4/ }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search students' }), {
      target: { value: 'dara' },
    });

    expect(within(table).getAllByRole('row')).toHaveLength(2);
    expect(within(table).getByText('Dara Silva')).toBeTruthy();
  });
});

const rosterRow = (
  overrides: Partial<StaffRosterRow> & Pick<StaffRosterRow, 'id' | 'name'>,
): StaffRosterRow => ({
  email: null,
  current_stage: 'Concept generation',
  stage_progress: 0.4,
  facione_overall: null,
  student_messages: 12,
  active_days: 3,
  last_active: '2026-09-13T09:00:00+08:00',
  needs_attention: [],
  chat_count: 0,
  project_count: 0,
  owner_type: 'student',
  ...overrides,
});

const GUEST_ID = 'guest_8c41f0a92d5e7b36c104';

const ROSTER: StaffRosterRow[] = [
  rosterRow({ id: 's-01', name: 'Aiko Tan', chat_count: 2 }),
  rosterRow({ id: 's-04', name: 'Dara Silva', chat_count: 1 }),
  rosterRow({ id: 's-07', name: 'Grace Lim', chat_count: 0 }),
  rosterRow({
    id: GUEST_ID,
    name: 'Guest 5E7B36C104',
    chat_count: 1,
    owner_type: 'guest',
    current_stage: null,
  }),
];

const NOTEBOOK: LecturerChatCatalogRow = {
  id: 'n-1',
  kind: 'notebook',
  title: 'Bus stop',
  owner_id: 's-01',
  owner_name: 'Aiko Tan',
  owner_type: 'student',
  last_active: '2026-09-13T09:20:00+00:00',
  chat_count: 2,
  current_stage: null,
};

const STANDALONE: LecturerChatCatalogRow = {
  id: 'c-9',
  kind: 'standalone',
  title: 'Clinic waiting room',
  owner_id: 's-04',
  owner_name: 'Dara Silva',
  owner_type: 'student',
  last_active: '2026-09-12T06:00:00+00:00',
  chat_count: 1,
  current_stage: 'Concept generation',
};

const GUEST_STANDALONE: LecturerChatCatalogRow = {
  id: 'c-guest-1',
  kind: 'standalone',
  title: 'Guest night-market study',
  owner_id: GUEST_ID,
  owner_name: 'Guest 5E7B36C104',
  owner_type: 'guest',
  last_active: '2026-09-13T06:00:00+00:00',
  chat_count: 1,
  current_stage: 'Reflection',
};

const ALL_ROWS: LecturerChatCatalogRow[] = [NOTEBOOK, STANDALONE, GUEST_STANDALONE];

const ORIGINAL_CHAT = {
  id: 'n-1',
  title: 'Bus stop',
  current_stage: 'Design specification',
  last_active: '2026-09-13T09:20:00+00:00',
  is_original: true,
};

const LINKED_CHAT = {
  id: 'c-1',
  title: 'Shelter layout',
  current_stage: 'Concept generation',
  last_active: '2026-09-12T08:00:00+00:00',
  is_original: false,
};

const NOTEBOOK_PAGE = {
  rows: [ORIGINAL_CHAT, LINKED_CHAT],
  total: 2,
  page: 1,
  page_size: 25,
  page_count: 1,
};

const message = (id: string, role: 'user' | 'assistant', content: string): ProfessorTranscriptMessage => ({
  id,
  role,
  content,
  created_at: '2026-09-13T09:05:00+00:00',
  attachments: [],
  citations: [],
});

/** One transcript per chat id, so a sibling body can be caught leaking. */
const TRANSCRIPTS: Record<string, ProfessorTranscriptMessage[]> = {
  'n-1': [message('n1-m1', 'user', 'Original bus stop question')],
  'c-1': [
    message('c1-m1', 'user', 'Shelter layout question'),
    message('c1-m2', 'assistant', 'Shelter layout coach reply'),
  ],
  'c-9': [
    message('c9-m1', 'user', 'Clinic queue question'),
    message('c9-m2', 'assistant', 'Clinic queue coach reply'),
  ],
  'c-guest-1': [message('g1-m1', 'user', 'Guest night-market question')],
};

const review = (summary: string): ProfessorReviewProjection => ({
  notebook: {
    id: 'n-1',
    title: 'Bus stop',
    current_stage: 'Design specification',
    last_active: '2026-09-13T09:20:00+00:00',
    student_messages: 2,
    coach_messages: 2,
    assistant_messages: 2,
    completed_stage_count: 1,
  },
  summary,
  facione_scores: {},
  strength_sections: [],
  improvement_sections: [],
  conclusion: '',
  stage_reviews: {},
  has_personalized_assessment: false,
});

const CHAT_REVIEW_SUMMARY: Record<string, string> = {
  'c-1': 'Saved chat review for Shelter layout',
  'c-9': 'Saved chat review for Clinic waiting room',
};

const NOTEBOOK_REVIEW_SUMMARY = 'Saved notebook review for Bus stop';

/** Emulate the server's exact-owner, title-search and paging rules. */
const catalogPage = (query: ChatCatalogQuery = {}): LecturerChatCatalogResponse => {
  const search = (query.search ?? '').trim().toLowerCase();
  const matching = ALL_ROWS.filter(
    (row) =>
      (query.ownerId ? row.owner_id === query.ownerId : true) &&
      (search === '' || row.title.toLowerCase().includes(search)),
  );
  const pageSize = query.pageSize ?? 25;
  const page = Math.max(1, query.page ?? 1);
  const pageCount = Math.max(1, Math.ceil(matching.length / pageSize));
  return {
    rows: matching.slice((page - 1) * pageSize, page * pageSize),
    total: matching.length,
    page,
    page_size: pageSize,
    page_count: pageCount,
  };
};

interface ChatCalls {
  catalog: ChatCatalogQuery[];
  notebook: NotebookChatsQuery[];
  messages: ConversationMessagesQuery[];
  review: ConversationReviewQuery[];
  notebookReview: NotebookReviewQuery[];
}

interface TrackedOptions {
  catalog?: (query: ChatCatalogQuery) => Promise<LecturerChatCatalogResponse>;
  notebook?: (query: NotebookChatsQuery) => Promise<typeof NOTEBOOK_PAGE>;
  messages?: (query: ConversationMessagesQuery) => Promise<ProfessorMessagePage>;
  review?: (query: ConversationReviewQuery) => Promise<ProfessorReviewProjection>;
  notebookReview?: (query: NotebookReviewQuery) => Promise<ProfessorReviewProjection>;
}

/** Synthetic shell client whose chat reads are recorded and overridable. */
const trackedClient = (options: TrackedOptions = {}) => {
  const base = createSyntheticStaffClient();
  const calls: ChatCalls = { catalog: [], notebook: [], messages: [], review: [], notebookReview: [] };
  const client: StaffClient = {
    ...base,
    students: async () => ({ total: ROSTER.length, students: ROSTER }),
    followUp: async () => ({
      generated_at: '2026-09-13T08:40:00+08:00',
      threshold_days: 14,
      rows: [],
    }),
    chatCatalog: (query = {}) => {
      calls.catalog.push(query);
      return options.catalog ? options.catalog(query) : Promise.resolve(catalogPage(query));
    },
    notebookChats: (query) => {
      calls.notebook.push(query);
      return options.notebook ? options.notebook(query) : Promise.resolve(NOTEBOOK_PAGE);
    },
    conversationMessages: (query) => {
      calls.messages.push(query);
      return options.messages
        ? options.messages(query)
        : Promise.resolve({
            notebook: review('').notebook,
            messages: TRANSCRIPTS[query.chatId] ?? [],
            next_cursor: null,
          });
    },
    conversationReview: (query) => {
      calls.review.push(query);
      return options.review
        ? options.review(query)
        : Promise.resolve(review(CHAT_REVIEW_SUMMARY[query.chatId] ?? ''));
    },
    notebookReview: (query) => {
      calls.notebookReview.push(query);
      return options.notebookReview
        ? options.notebookReview(query)
        : Promise.resolve(review(NOTEBOOK_REVIEW_SUMMARY));
    },
  };
  return { client, calls };
};

const chatsTab = () => screen.getByRole('tab', { name: /Chats & notebooks/ });
const studentsTab = () => screen.getByRole('tab', { name: /Students/ });
const catalogList = () => screen.findByRole('list', { name: 'Chats and notebooks' });
const catalogPanel = () => document.getElementById('panel-projects') as HTMLElement;
const navChatCount = () => chatsTab().querySelector('.tab-count')?.textContent ?? null;
const catalogHeading = () => catalogPanel().querySelector('h2') as HTMLElement;

/** Focus and activate a catalog button the way a keyboard user would. */
const activate = async (name: RegExp | string) => {
  const button = await screen.findByRole('button', { name });
  button.focus();
  fireEvent.click(button);
  return button;
};

describe('roster counts and the chats owner scope', () => {
  it('opens the whole catalog unfiltered from the navigation and counts whole-class groups', async () => {
    const { client, calls } = trackedClient();
    render(<App client={client} />);
    await openPanel(/Chats & notebooks/);

    const list = await catalogList();
    expect(within(list).getAllByRole('listitem')).toHaveLength(ALL_ROWS.length);
    expect(screen.queryByRole('group', { name: 'Active user filter' })).toBeNull();
    expect(calls.catalog.at(-1)).toMatchObject({ ownerId: null, search: '', page: 1 });
    expect(navChatCount()).toBe(String(ALL_ROWS.length));
  });

  it('opens scoped to the exact roster owner whose chat count was activated', async () => {
    const { client, calls } = trackedClient();
    render(<App client={client} />);
    await openPanel(/Students/);

    await activate('View 2 chats for Aiko Tan');

    expect(chatsTab().getAttribute('aria-selected')).toBe('true');
    const chip = await screen.findByRole('group', { name: 'Active user filter' });
    expect(chip.textContent).toContain('Aiko Tan');
    expect(chip.textContent).toContain('Student');

    const list = await catalogList();
    expect(within(list).getByText('Bus stop')).toBeTruthy();
    expect(within(list).queryByText('Clinic waiting room')).toBeNull();
    expect(within(list).queryByText('Guest night-market study')).toBeNull();
    expect(calls.catalog).toContainEqual(expect.objectContaining({ ownerId: 's-01', search: '', page: 1 }));

    // Keyboard activation lands on the catalog heading, not the document body.
    await waitFor(() => expect(document.activeElement).toBe(catalogHeading()));
    // The navigation badge still counts the whole class, not this owner's scope.
    await waitFor(() => expect(navChatCount()).toBe(String(ALL_ROWS.length)));
  });

  it('never shows the previous owner rows when a second count replaces the scope late', async () => {
    let resolveFirst!: (value: LecturerChatCatalogResponse) => void;
    let resolveSecond!: (value: LecturerChatCatalogResponse) => void;
    const firstRead = new Promise<LecturerChatCatalogResponse>((resolve) => {
      resolveFirst = resolve;
    });
    const secondRead = new Promise<LecturerChatCatalogResponse>((resolve) => {
      resolveSecond = resolve;
    });
    const { client, calls } = trackedClient({
      catalog: (query) => {
        if (query.ownerId === 's-01') return firstRead;
        if (query.ownerId === 's-04') return secondRead;
        return Promise.resolve(catalogPage(query));
      },
    });
    render(<App client={client} />);
    await openPanel(/Students/);
    fireEvent.click(await screen.findByRole('button', { name: 'View 2 chats for Aiko Tan' }));

    expect((await screen.findByRole('group', { name: 'Active user filter' })).textContent).toContain('Aiko Tan');
    fireEvent.click(studentsTab());
    fireEvent.click(await screen.findByRole('button', { name: 'View 1 chats for Dara Silva' }));

    const chip = await screen.findByRole('group', { name: 'Active user filter' });
    expect(chip.textContent).toContain('Dara Silva');
    expect(chip.textContent).not.toContain('Aiko Tan');
    // The new scope is loading, so neither owner's rows are on screen.
    expect(within(catalogPanel()).getByRole('status').textContent).toContain('Loading chats');
    expect(within(catalogPanel()).queryByText('Bus stop')).toBeNull();
    // Clearing has to stay possible while the new scope is still in flight.
    expect(screen.getByRole('button', { name: 'Clear user filter' })).toBeTruthy();

    // The superseded owner answer lands late and must not fill this scope.
    await act(async () => {
      resolveFirst(catalogPage({ ownerId: 's-01' }));
      await firstRead;
    });
    expect(within(catalogPanel()).queryByText('Bus stop')).toBeNull();
    expect(within(catalogPanel()).getByRole('status').textContent).toContain('Loading chats');

    await act(async () => {
      resolveSecond(catalogPage({ ownerId: 's-04' }));
      await secondRead;
    });
    const list = await catalogList();
    expect(within(list).getByText('Clinic waiting room')).toBeTruthy();
    expect(within(list).queryByText('Bus stop')).toBeNull();
    expect(calls.catalog.filter((call) => call.ownerId === 's-01')).toHaveLength(1);
    expect(calls.catalog.filter((call) => call.ownerId === 's-04')).toHaveLength(1);
  });

  it('shows a guest under the API pseudonym with no raw guest identifier anywhere', async () => {
    const { client, calls } = trackedClient();
    render(<App client={client} />);
    await openPanel(/Students/);

    fireEvent.click(await screen.findByRole('button', { name: 'View 1 chats for Guest 5E7B36C104' }));

    const chip = await screen.findByRole('group', { name: 'Active user filter' });
    expect(chip.textContent).toContain('Guest 5E7B36C104');
    expect(chip.textContent).toContain('Guest');
    const list = await catalogList();
    expect(within(list).getByText('Guest night-market study')).toBeTruthy();
    expect(document.body.textContent).not.toContain(GUEST_ID);
    expect(document.body.textContent).not.toMatch(/guest:/i);
    // The exact public id is the read's scope, never rendered copy.
    expect(calls.catalog).toContainEqual(expect.objectContaining({ ownerId: GUEST_ID }));
  });

  it('clears the owner filter back to page one of the complete list, closing folders', async () => {
    const { client, calls } = trackedClient();
    render(<App client={client} />);
    await openPanel(/Students/);
    fireEvent.click(await screen.findByRole('button', { name: 'View 2 chats for Aiko Tan' }));
    await catalogList();

    fireEvent.click(screen.getByRole('button', { name: 'Notebook: Bus stop' }));
    expect(await screen.findByText('Shelter layout')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Clear user filter' }));

    expect(screen.queryByRole('group', { name: 'Active user filter' })).toBeNull();
    expect((screen.getByRole('searchbox', { name: 'Search chats and notebooks' }) as HTMLInputElement).value).toBe(
      '',
    );
    expect(screen.getByRole('button', { name: 'Notebook: Bus stop' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Shelter layout')).toBeNull();
    const list = await catalogList();
    expect(within(list).getAllByRole('listitem')).toHaveLength(ALL_ROWS.length);
    expect(calls.catalog.at(-1)).toMatchObject({ ownerId: null, search: '', page: 1 });
  });

  it('keeps a scope across a tab switch without reading it twice', async () => {
    const { client, calls } = trackedClient();
    render(<App client={client} />);
    await openPanel(/Students/);
    fireEvent.click(await screen.findByRole('button', { name: 'View 2 chats for Aiko Tan' }));
    await catalogList();
    const scopedReads = calls.catalog.filter((call) => call.ownerId === 's-01').length;

    fireEvent.click(studentsTab());
    fireEvent.click(chatsTab());

    expect(await screen.findByRole('group', { name: 'Active user filter' })).toBeTruthy();
    expect(within(await catalogList()).getByText('Bus stop')).toBeTruthy();
    expect(calls.catalog.filter((call) => call.ownerId === 's-01')).toHaveLength(scopedReads);
  });

  it('drills from a zero count into an explicit empty scope', async () => {
    const { client, calls } = trackedClient();
    render(<App client={client} />);
    await openPanel(/Students/);

    fireEvent.click(await screen.findByRole('button', { name: 'View 0 chats for Grace Lim' }));

    expect(await screen.findByText('No chats or notebooks for Grace Lim.')).toBeTruthy();
    expect(calls.catalog).toContainEqual(expect.objectContaining({ ownerId: 's-07', page: 1 }));
  });

  it('offers a retry for a failed scoped read and reloads only that scope', async () => {
    let failed = false;
    const { client, calls } = trackedClient({
      catalog: (query) => {
        if (query.ownerId === 's-01' && !failed) {
          failed = true;
          return Promise.reject(
            new StaffApiError('unavailable', 'The scoped catalog read failed.', {
              status: 503,
              path: '/api/v1/professor/chat-catalog',
            }),
          );
        }
        return Promise.resolve(catalogPage(query));
      },
    });
    render(<App client={client} />);
    await openPanel(/Students/);
    fireEvent.click(await screen.findByRole('button', { name: 'View 2 chats for Aiko Tan' }));

    expect(await screen.findByText('Chats didn’t load.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading chats' }));

    const list = await catalogList();
    expect(within(list).getByText('Bus stop')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Active user filter' }).textContent).toContain('Aiko Tan');
    expect(calls.catalog.filter((call) => call.ownerId === 's-01')).toHaveLength(2);
  });

  it('keeps the search input focused while the narrowed read is pending', async () => {
    let resolveBus!: (value: LecturerChatCatalogResponse) => void;
    const busRead = new Promise<LecturerChatCatalogResponse>((resolve) => {
      resolveBus = resolve;
    });
    const { client } = trackedClient({
      catalog: (query) => (query.search === 'bus' ? busRead : Promise.resolve(catalogPage(query))),
    });
    render(<App client={client} />);
    await openPanel(/Chats & notebooks/);
    await catalogList();

    const search = screen.getByRole('searchbox', { name: 'Search chats and notebooks' }) as HTMLInputElement;
    search.focus();
    fireEvent.change(search, { target: { value: 'bus' } });

    expect(document.activeElement).toBe(search);
    expect(search.value).toBe('bus');
    expect(within(catalogPanel()).getByRole('status').textContent).toContain('Loading chats');
    expect(within(catalogPanel()).queryByText('Clinic waiting room')).toBeNull();

    await act(async () => {
      resolveBus(catalogPage({ search: 'bus' }));
      await busRead;
    });
    const list = await catalogList();
    expect(within(list).getByText('Bus stop')).toBeTruthy();
    expect(within(list).queryByText('Clinic waiting room')).toBeNull();
    expect(document.activeElement).toBe(search);
  });

  it('restores the unfiltered class list from cache when the title search is cleared', async () => {
    const { client, calls } = trackedClient();
    render(<App client={client} />);
    await openPanel(/Chats & notebooks/);
    await catalogList();

    const search = screen.getByRole('searchbox', { name: 'Search chats and notebooks' });
    fireEvent.change(search, { target: { value: 'bus' } });
    const searched = await catalogList();
    expect(within(searched).getAllByRole('listitem')).toHaveLength(1);
    expect(calls.catalog.at(-1)).toMatchObject({ ownerId: null, search: 'bus', page: 1 });

    const reads = calls.catalog.length;
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));

    const restored = await catalogList();
    expect(within(restored).getAllByRole('listitem')).toHaveLength(ALL_ROWS.length);
    expect((search as HTMLInputElement).value).toBe('');
    expect(calls.catalog).toHaveLength(reads);
  });

  it('pages groups with the server envelope and reuses a page it already loaded', async () => {
    const many: LecturerChatCatalogRow[] = Array.from({ length: 30 }, (_, index) => ({
      ...STANDALONE,
      id: `c-page-${index}`,
      title: `Chat ${String(index + 1).padStart(2, '0')}`,
    }));
    const { client, calls } = trackedClient({
      catalog: (query = {}) => {
        const page = query.page ?? 1;
        return Promise.resolve({
          rows: many.slice((page - 1) * 25, page * 25),
          total: many.length,
          page,
          page_size: 25,
          page_count: 2,
        });
      },
    });
    render(<App client={client} />);
    await openPanel(/Chats & notebooks/);
    expect(await screen.findByText('Page 1 of 2')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(await screen.findByText('Page 2 of 2')).toBeTruthy();
    expect(calls.catalog.at(-1)).toMatchObject({ page: 2 });

    fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
    expect(await screen.findByText('Page 1 of 2')).toBeTruthy();
    expect(calls.catalog.filter((call) => (call.page ?? 1) === 1)).toHaveLength(1);
    expect(calls.catalog).toHaveLength(2);
  });
});

describe('synthetic preview integration', () => {
  it('walks from the catalog through a saved chat and its notebook review', async () => {
    render(<App client={createSyntheticStaffClient()} />);
    await openPanel(/Chats & notebooks/);
    await catalogList();

    fireEvent.click(screen.getByRole('button', { name: 'Notebook: Night-market wayfinding' }));
    await activate(/Open chat: Interview synthesis, stage Concept generation/);

    const heading = await screen.findByRole('heading', { level: 2, name: 'Interview synthesis' });
    const reader = heading.closest('section') as HTMLElement;
    expect(reader.textContent).toContain('We interviewed six night-market vendors.');
    expect(reader.textContent).toContain('Coach');
    expect(reader.textContent).toContain('Notebook · Night-market wayfinding');

    fireEvent.click(screen.getByRole('button', { name: 'Summary' }));
    expect(
      await screen.findByText('The learner compared vendor interviews and found a lighting theme.'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close Summary' }));

    fireEvent.click(screen.getByRole('button', { name: 'Back to chats and notebooks' }));
    await screen.findByRole('button', { name: 'Notebook: Night-market wayfinding' });

    await activate('Notebook review: Night-market wayfinding');
    expect(await screen.findByText('Notebook review: three chats on night-market wayfinding.')).toBeTruthy();
    expect(document.querySelector('[data-scope="notebook"]')).toBeTruthy();
  });
});

describe('read-only chat reader wiring', () => {
  it('opens a standalone chat with its owner and stage context and focuses its heading', async () => {
    const { client, calls } = trackedClient();
    render(<App client={client} />);
    await openPanel(/Chats & notebooks/);
    await catalogList();

    const row = await activate('Open chat: Clinic waiting room');

    const heading = await screen.findByRole('heading', { level: 2, name: 'Clinic waiting room' });
    await waitFor(() => expect(document.activeElement).toBe(heading));

    const reader = heading.closest('section') as HTMLElement;
    expect(reader.textContent).toContain('Dara Silva');
    expect(reader.textContent).toContain('Student');
    expect(reader.textContent).toContain('Stage:');
    expect(reader.textContent).toContain('Concept generation');
    expect(reader.textContent).toContain('Standalone chat');
    expect(reader.textContent).toContain('Clinic queue question');
    expect(reader.textContent).toContain('Coach');

    // The catalog keeps its state but leaves the accessibility tree.
    expect(catalogPanel().hidden).toBe(true);
    expect(calls.messages).toHaveLength(1);
    expect(calls.messages[0]).toMatchObject({ ownerId: 's-04', chatId: 'c-9', cursor: null, limit: 30 });
    // No review read happens before Summary or Review is opened.
    expect(calls.review).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Back to chats and notebooks' }));

    await waitFor(() => expect(catalogPanel().hidden).toBe(false));
    expect(document.activeElement).toBe(row);
  });

  it('falls back to the catalog heading when the triggering row no longer exists', async () => {
    const { client } = trackedClient();
    render(<App client={client} />);
    await openPanel(/Chats & notebooks/);
    await catalogList();

    const row = await activate('Open chat: Clinic waiting room');
    await screen.findByRole('heading', { level: 2, name: 'Clinic waiting room' });
    row.remove();

    fireEvent.click(screen.getByRole('button', { name: 'Back to chats and notebooks' }));

    await waitFor(() => expect(document.activeElement).toBe(catalogHeading()));
  });

  it('reads only the selected linked chat, never a sibling or the notebook body', async () => {
    const { client, calls } = trackedClient();
    render(<App client={client} />);
    await openPanel(/Chats & notebooks/);
    await catalogList();

    fireEvent.click(screen.getByRole('button', { name: 'Notebook: Bus stop' }));
    await activate(/Open chat: Shelter layout, stage Concept generation/);

    const heading = await screen.findByRole('heading', { level: 2, name: 'Shelter layout' });
    const reader = heading.closest('section') as HTMLElement;
    expect(reader.textContent).toContain('Notebook · Bus stop');
    expect(reader.textContent).toContain('Shelter layout question');
    expect(reader.textContent).toContain('Shelter layout coach reply');
    expect(reader.textContent).not.toContain('Original bus stop question');
    expect(calls.messages).toHaveLength(1);
    expect(calls.messages[0]).toMatchObject({ ownerId: 's-01', chatId: 'c-1' });

    // The catalog kept its open folder while the reader was up, so Back lands
    // on the child that was opened rather than collapsing the list.
    fireEvent.click(screen.getByRole('button', { name: 'Back to chats and notebooks' }));
    expect(screen.getByRole('button', { name: 'Notebook: Bus stop' }).getAttribute('aria-expanded')).toBe('true');
    const child = screen.getByRole('button', { name: /Open chat: Shelter layout, stage Concept generation/ });
    await waitFor(() => expect(document.activeElement).toBe(child));
    expect(calls.notebook).toHaveLength(1);
  });

  it('fetches the chat review once, and only when Summary or Review is opened', async () => {
    const { client, calls } = trackedClient();
    render(<App client={client} />);
    await openPanel(/Chats & notebooks/);
    await catalogList();
    await activate('Open chat: Clinic waiting room');
    await screen.findByRole('heading', { level: 2, name: 'Clinic waiting room' });
    expect(calls.review).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Summary' }));
    expect(await screen.findByText('Saved chat review for Clinic waiting room')).toBeTruthy();
    expect(calls.review).toHaveLength(1);
    expect(calls.review[0]).toMatchObject({ ownerId: 's-04', chatId: 'c-9' });

    fireEvent.click(screen.getByRole('button', { name: 'Close Summary' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(await screen.findByText('No review saved for this chat.')).toBeTruthy();
    expect(calls.review).toHaveLength(1);
  });

  it('reads the notebook review from its own folder route and returns focus on close', async () => {
    const { client, calls } = trackedClient();
    render(<App client={client} />);
    await openPanel(/Chats & notebooks/);
    await catalogList();

    const trigger = await activate('Notebook review: Bus stop');

    const dialog = await screen.findByRole('dialog', { name: 'Notebook review' });
    expect(dialog.textContent).toContain('Notebook · Bus stop');
    expect(await screen.findByText(NOTEBOOK_REVIEW_SUMMARY)).toBeTruthy();
    expect(calls.notebookReview).toHaveLength(1);
    expect(calls.notebookReview[0]).toMatchObject({ ownerId: 's-01', notebookId: 'n-1' });
    // A notebook review is not a chat read and never falls back to a child.
    expect(calls.messages).toHaveLength(0);
    expect(calls.review).toHaveLength(0);
    expect(dialog.textContent).not.toContain('Saved chat review for Shelter layout');

    fireEvent.click(screen.getByRole('button', { name: 'Close notebook review' }));

    expect(screen.queryByRole('dialog', { name: 'Notebook review' })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('aborts an in-flight notebook review when the overlay closes', async () => {
    let resolveReview!: (value: ProfessorReviewProjection) => void;
    const pending = new Promise<ProfessorReviewProjection>((resolve) => {
      resolveReview = resolve;
    });
    const { client, calls } = trackedClient({ notebookReview: () => pending });
    render(<App client={client} />);
    await openPanel(/Chats & notebooks/);
    await catalogList();

    await activate('Notebook review: Bus stop');
    await screen.findByRole('dialog', { name: 'Notebook review' });
    const signal = calls.notebookReview[0].signal as AbortSignal;
    expect(signal.aborted).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Close notebook review' }));
    expect(signal.aborted).toBe(true);

    await act(async () => {
      resolveReview(review(NOTEBOOK_REVIEW_SUMMARY));
      await pending;
    });
    expect(screen.queryByRole('dialog', { name: 'Notebook review' })).toBeNull();
  });

  it('offers a retry for a failed notebook review without leaking a child review', async () => {
    let failed = false;
    const { client, calls } = trackedClient({
      notebookReview: (query) => {
        if (!failed) {
          failed = true;
          return Promise.reject(
            new StaffApiError('unavailable', 'Review unavailable', {
              status: 503,
              path: '/api/v1/professor/students/s-01/notebooks/n-1/review',
            }),
          );
        }
        return Promise.resolve(review(NOTEBOOK_REVIEW_SUMMARY));
      },
    });
    render(<App client={client} />);
    await openPanel(/Chats & notebooks/);
    await catalogList();

    await activate('Notebook review: Bus stop');
    expect(await screen.findByText("Couldn't load the saved notebook review.")).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Retry notebook review' }));
    expect(await screen.findByText(NOTEBOOK_REVIEW_SUMMARY)).toBeTruthy();
    expect(calls.notebookReview).toHaveLength(2);
    expect(calls.notebookReview[1]).toMatchObject({ ownerId: 's-01', notebookId: 'n-1' });
  });
});
