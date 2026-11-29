import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import App from './App';
import { createSyntheticStaffClient } from './api/syntheticClient';
import { SYNTHETIC_OVERVIEW } from './api/fixture';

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

describe('projects', () => {
  it('searches project titles without a network round trip', async () => {
    renderApp();
    await openPanel(/Projects/);

    const table = await screen.findByRole('table', { name: 'Projects' });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search projects' }), {
      target: { value: 'cup' },
    });

    expect(within(table).getAllByRole('row')).toHaveLength(2);
    expect(within(table).getByText('Reusable cup return loop')).toBeTruthy();
  });
});

describe('research', () => {
  it('shows a compact empty state with no export or inferred disclosure', async () => {
    renderApp();
    await openPanel(/Research/);

    expect(await screen.findByText(/No active research observations/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /CSV|export/i })).toBeNull();
    expect(screen.queryByText(/co-occurrence/i)).toBeNull();
  });
});
