/**
 * Contract tests for the Home visit projections.
 *
 * Every number the panel renders is a server aggregate: these tests pin the
 * formatting of the two timestamps the API returns, the sign glyphs, and the
 * rule that a population card carries no delta because the API stores none.
 */
import { describe, expect, it } from 'vitest';
import {
  formatStamp,
  populationCards,
  signed,
  snapshotLabel,
  spokenDirection,
  stageChips,
  stageDirection,
  stageLabel,
  windowCards,
  windowIsEmpty,
} from './visit';
import type { HomePopulations, HomeVisitComparison } from '../api/types';

const TZ = 'Asia/Singapore';

const comparison: HomeVisitComparison = {
  unit: 'workspace accounts',
  first_visit: false,
  previous_captured_at: '2026-11-18T01:12:00+00:00',
  changes: [
    { stage: 'Problem identification', previous: 3, current: 2, delta: -1 },
    { stage: 'Concept generation', previous: 1, current: 2, delta: 1 },
    { stage: 'Design specification', previous: 1, current: 1, delta: 0 },
    { stage: 'Not started', previous: 2, current: 2, delta: 0 },
  ],
};

describe('cutoff labels', () => {
  it('formats the server timestamp in the cohort timezone', () => {
    expect(formatStamp('2026-11-18T01:12:00+00:00', TZ)).toBe('Wed 18 Nov, 09:12');
    expect(formatStamp('2026-11-18T01:12:00+00:00', 'UTC')).toBe('Wed 18 Nov, 01:12');
  });

  it('returns null rather than inventing a label for a missing or unusable stamp', () => {
    expect(formatStamp(null, TZ)).toBeNull();
    expect(formatStamp('', TZ)).toBeNull();
    expect(formatStamp('not-a-date', TZ)).toBeNull();
    expect(formatStamp('2026-11-18T01:12:00+00:00', 'Not/AZone')).toBeNull();
  });

  it('only names a snapshot once it is older than fifteen minutes', () => {
    const generated = '2026-11-18T01:12:00+00:00';
    const tenMinutes = Date.parse(generated) + 10 * 60_000;
    const twentyMinutes = Date.parse(generated) + 20 * 60_000;

    expect(snapshotLabel(generated, TZ, tenMinutes)).toBeNull();
    expect(snapshotLabel(generated, TZ, twentyMinutes)).toBe('snapshot Wed 18 Nov, 09:12');
    expect(snapshotLabel('not-a-date', TZ, twentyMinutes)).toBeNull();
  });
});

describe('signed deltas', () => {
  it('prefixes a real sign, using a true minus for a fall', () => {
    expect(signed(3)).toBe('+3');
    expect(signed(-3)).toBe('−3');
    expect(signed(0)).toBe('0');
  });

  it('names the direction in words for screen readers', () => {
    expect(stageDirection(2)).toBe('slv-up');
    expect(stageDirection(-1)).toBe('slv-down');
    expect(stageDirection(0)).toBe('slv-flat');
    expect(spokenDirection(2)).toBe('up');
    expect(spokenDirection(-1)).toBe('down');
    expect(spokenDirection(0)).toBe('no change');
  });
});

describe('stage chips', () => {
  it('reports the server current count and net change, in response order', () => {
    const chips = stageChips(comparison, []);

    expect(chips).toEqual([
      { label: 'Problem identification', count: 2, delta: -1 },
      { label: 'Concept generation', count: 2, delta: 1 },
      { label: 'Design specification', count: 1, delta: 0 },
      { label: 'No recorded stage', count: 2, delta: 0 },
    ]);
  });

  it('falls back to current counts with no delta on a first visit', () => {
    const first: HomeVisitComparison = { unit: 'workspace accounts', first_visit: true, changes: [] };
    const chips = stageChips(first, [
      { stage: 'Problem identification', count: 4, percentage: 50 },
      { stage: 'Not started', count: 4, percentage: 50 },
    ]);

    expect(chips).toEqual([
      { label: 'Problem identification', count: 4, delta: null },
      { label: 'No recorded stage', count: 4, delta: null },
    ]);
  });

  it('never invents a zero delta when the comparison is absent', () => {
    const chips = stageChips(null, [{ stage: 'Reflection', count: 3, percentage: 100 }]);
    expect(chips).toEqual([{ label: 'Reflection', count: 3, delta: null }]);
  });

  it('names an unrecorded stage without changing the count', () => {
    expect(stageLabel('Not started')).toBe('No recorded stage');
    expect(stageLabel('Reflection')).toBe('Reflection');
  });
});

describe('population cards', () => {
  const populations: HomePopulations = {
    registered_accounts: 20,
    guest_workspaces: 4,
    saved_project_notebooks: 6,
    coverage: 'Three separate populations, not a total.',
  };

  it('renders the three populations the API defines, each with its own unit', () => {
    expect(populationCards(populations)).toEqual([
      { key: 'registered', label: 'Registered accounts', value: 20, unit: 'accounts' },
      { key: 'guest', label: 'Guest workspaces', value: 4, unit: 'workspaces' },
      { key: 'saved', label: 'Saved project notebooks', value: 6, unit: 'notebooks' },
    ]);
  });

  it('renders no guest saved-work card: the API has no verified metric for it', () => {
    expect(populationCards(populations).map((card) => card.key)).not.toContain('guest-saved');
    expect(populationCards(populations)).toHaveLength(3);
  });

  it('renders nothing at all when the population payload is absent', () => {
    expect(populationCards(null)).toEqual([]);
  });
});

describe('event window cards', () => {
  const window = {
    since: '2026-11-18T01:12:00+00:00',
    until: '2026-11-29T01:00:00+00:00',
    new_registered_accounts: 4,
    new_guest_workspaces: 0,
    registered_project_contributors: 2,
    guest_project_contributors: 1,
    project_turns_without_timestamp: 0,
    coverage: 'Four separate counts, never added together.',
  };

  it('renders one card per event, in the API order, with four precise units', () => {
    expect(windowCards(window)).toEqual([
      { key: 'new-registered', label: 'New registered accounts', value: 4, unit: 'accounts' },
      { key: 'new-guest', label: 'New guest workspaces', value: 0, unit: 'workspaces' },
      { key: 'registered-project', label: 'Registered project contributors', value: 2, unit: 'accounts' },
      { key: 'guest-project', label: 'Guest project contributors', value: 1, unit: 'workspaces' },
    ]);
  });

  it('keeps a verified zero visible instead of dropping the card', () => {
    const cards = windowCards(window);
    expect(cards).toHaveLength(4);
    expect(cards[1].value).toBe(0);
  });

  it('reports an empty window only when all four counts are zero', () => {
    expect(windowIsEmpty(window)).toBe(false);
    expect(
      windowIsEmpty({
        ...window,
        new_registered_accounts: 0,
        registered_project_contributors: 0,
        guest_project_contributors: 0,
      }),
    ).toBe(true);
  });
});
