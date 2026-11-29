import { describe, expect, it } from 'vitest';
import {
  activeDayRows,
  contributorSeries,
  filterStudents,
  followUpRow,
  isFollowUp,
  lineGeometry,
  participationSeriesForWeeks,
  sortStudents,
  stageRows,
  weekRangeLabel,
} from './derive';
import type { ContributorWeek, FollowUpRow, StudentListItem } from '../api/types';

const WEEKS: ContributorWeek[] = [
  { week_start: '2026-08-17', week_end: '2026-08-23', distinct_contributors: 3, saved_contributions: 3 },
  { week_start: '2026-08-24', week_end: '2026-08-30', distinct_contributors: 0, saved_contributions: 0 },
  { week_start: '2026-08-31', week_end: '2026-09-06', distinct_contributors: 4, saved_contributions: 5 },
  { week_start: '2026-09-07', week_end: '2026-09-13', distinct_contributors: 6, saved_contributions: 9 },
];

const FOLLOW_UP: FollowUpRow[] = [
  {
    id: 's-04',
    name: 'Dara Silva',
    last_saved_contribution: '2026-08-23T04:10:00+00:00',
    days_since_saved: 21,
    latest_project: 'Campus food waste audit',
    reasons: [{ code: 'inactive', reason: 'Last saved contribution 21 days ago.' }],
  },
];

const STUDENTS: StudentListItem[] = [
  {
    id: 's-01',
    name: 'Aiko Tan',
    current_stage: 'Design specification',
    stage_progress: 3,
    facione_overall: 2.9,
    student_messages: 4,
    active_days: 3,
    last_active: '2026-09-13T06:00:00+00:00',
    needs_attention: [],
  },
  {
    id: 's-04',
    name: 'Dara Silva',
    current_stage: 'Concept generation',
    stage_progress: 2,
    facione_overall: 2.1,
    student_messages: 1,
    active_days: 1,
    last_active: '2026-08-23T04:10:00+00:00',
    needs_attention: [{ code: 'inactive', reason: 'Last saved contribution 21 days ago.' }],
  },
];

describe('contributor series', () => {
  it('keeps the four completed weekly counts separate and labels them', () => {
    const series = contributorSeries(WEEKS);

    expect(series.map((point) => point.value)).toEqual([3, 0, 4, 6]);
    expect(series.map((point) => point.weekLabel)).toEqual(['W1', 'W2', 'W3', 'W4']);
    expect(series.map((point) => point.dateLabel)).toEqual(['17 Aug', '24 Aug', '31 Aug', '7 Sep']);
  });

  it('plots the approved counts at the approved coordinates', () => {
    const geometry = lineGeometry([3, 0, 4, 6], { width: 480, height: 204, compact: false });

    expect(geometry.path).toBe('M36 96 L176 162 L316 74 L456 30');
    expect(geometry.yTicks).toEqual([
      { value: 6, y: 30 },
      { value: 4, y: 74 },
      { value: 2, y: 118 },
      { value: 0, y: 162 },
    ]);
  });

  it('reports the partial week without adding it to the line', () => {
    const series = contributorSeries(WEEKS);

    expect(series).toHaveLength(4);
    expect(series.some((point) => point.value === 2)).toBe(false);
  });
});

describe('stage snapshot', () => {
  it('scales each bar against the largest stage while keeping exact counts', () => {
    const rows = stageRows([
      { stage: 'Problem identification', count: 6, percentage: 25 },
      { stage: 'Concept generation', count: 5, percentage: 20.8 },
      { stage: 'Design specification', count: 7, percentage: 29.2 },
      { stage: 'Ethics & Critical Thinking', count: 3, percentage: 12.5 },
      { stage: 'Reflection', count: 3, percentage: 12.5 },
      { stage: 'Not started', count: 0, percentage: 0 },
    ]);

    expect(rows[0].width).toBeCloseTo(85.7, 1);
    expect(rows[2].width).toBe(100);
    expect(rows[5].width).toBe(0);
    expect(rows.map((row) => row.count)).toEqual([6, 5, 7, 3, 3, 0]);
    expect(rows[5].label).toBe('No recorded stage');
  });
});

describe('follow-up', () => {
  it('filters the roster to accounts already on the follow-up worklist', () => {
    expect(filterStudents(STUDENTS, FOLLOW_UP, true).map((student) => student.id)).toEqual(['s-04']);
    expect(filterStudents(STUDENTS, FOLLOW_UP, false).map((student) => student.id)).toEqual(['s-01', 's-04']);
  });

  it('names only the observable fact for a flagged row', () => {
    expect(isFollowUp(STUDENTS[0], FOLLOW_UP)).toBe(false);
    expect(followUpRow(FOLLOW_UP[0])?.daysLabel).toBe('21d idle');
    expect(followUpRow(FOLLOW_UP[0])?.reasons).toEqual(['Last saved contribution 21 days ago.']);
  });

  it('does not claim a saved-today contribution without a saved date', () => {
    const row = followUpRow({ ...FOLLOW_UP[0], days_since_saved: 0, last_saved_contribution: null });
    expect(row.daysLabel).toBe('No saved date');
  });
});

describe('roster search', () => {
  it('matches a typed name or stage against the loaded rows only', () => {
    expect(filterStudents(STUDENTS, FOLLOW_UP, false, 'aiko').map((student) => student.id)).toEqual(['s-01']);
    expect(filterStudents(STUDENTS, FOLLOW_UP, false, ' SPEC ').map((student) => student.id)).toEqual(['s-01']);
    expect(filterStudents(STUDENTS, FOLLOW_UP, false, 'nobody')).toEqual([]);
  });

  it('keeps the follow-up filter and the query as one combined narrow', () => {
    expect(filterStudents(STUDENTS, FOLLOW_UP, true, 'dara').map((student) => student.id)).toEqual(['s-04']);
    expect(filterStudents(STUDENTS, FOLLOW_UP, true, 'aiko')).toEqual([]);
    expect(filterStudents(STUDENTS, FOLLOW_UP, false, '').map((student) => student.id)).toEqual(['s-01', 's-04']);
  });
});

describe('student sorting', () => {
  it('orders by last active with unknown activity last, or by name on request', () => {
    expect(sortStudents(STUDENTS, 'recent').map((student) => student.id)).toEqual(['s-01', 's-04']);
    expect(sortStudents([...STUDENTS].reverse(), 'name').map((student) => student.id)).toEqual(['s-01', 's-04']);
    const unknown = { ...STUDENTS[0], id: 's-99', name: 'Zoe', last_active: null };
    expect(sortStudents([unknown, ...STUDENTS], 'recent').at(-1)?.id).toBe('s-99');
  });
});

describe('participation', () => {
  it('orders saved turns by week without changing months', () => {
    const series = participationSeriesForWeeks(WEEKS, [
      { week: '2026-08-17', student_messages: 3 },
      { week: '2026-08-24', student_messages: 0 },
      { week: '2026-08-31', student_messages: 5 },
      { week: '2026-09-07', student_messages: 9 },
    ]);

    expect(series.map((point) => point.value)).toEqual([3, 0, 5, 9]);
  });

  it('fills an absent saved-turn week with zero on the completed-week calendar', () => {
    const series = participationSeriesForWeeks(WEEKS, [
      { week: '2026-08-17', student_messages: 3 },
      { week: '2026-08-31', student_messages: 5 },
    ]);

    expect(series.map((point) => point.value)).toEqual([3, 0, 5, 0]);
    expect(series.map((point) => point.dateLabel)).toEqual(['17 Aug', '24 Aug', '31 Aug', '7 Sep']);
  });

  it('scales active-day rows against the largest bucket', () => {
    const rows = activeDayRows([
      { days: 1, students: 6 },
      { days: 2, students: 9 },
      { days: 4, students: 3 },
    ]);

    expect(rows.map((row) => row.width)).toEqual([66.7, 100, 33.3]);
    expect(rows.map((row) => row.label)).toEqual(['1 day', '2 days', '4 days']);
  });
});

describe('week range', () => {
  it('prints the first start and last end in one label', () => {
    expect(weekRangeLabel(WEEKS)).toBe('17 Aug – 13 Sep 2026');
    expect(weekRangeLabel([])).toBe('No completed weeks');
  });
});
