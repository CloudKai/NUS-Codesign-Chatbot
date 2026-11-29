/**
 * Tab-local rendering tests for the four redesigned lecturer views.
 *
 * Each panel is rendered directly with the synthetic API shapes, so these tests
 * cover the view's one question, exact units and its unknown/partial states
 * without going through the staff shell.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  SYNTHETIC_CONTRIBUTORS,
  SYNTHETIC_CRITICAL_THINKING,
  SYNTHETIC_ENGAGEMENT,
  SYNTHETIC_PROJECTS,
  SYNTHETIC_RESEARCH,
} from '../api/fixture';
import { ProjectsPanel } from './ProjectsPanel';
import { ParticipationPanel } from './ParticipationPanel';
import { CriticalThinkingPanel } from './CriticalThinkingPanel';
import { ResearchPanel } from './ResearchPanel';

describe('projects tab', () => {
  it('lists each project with its recorded stage and exact last-saved day', () => {
    render(<ProjectsPanel projects={SYNTHETIC_PROJECTS.rows} total={SYNTHETIC_PROJECTS.total} hidden={false} />);

    const table = screen.getByRole('table', { name: 'Projects' });
    expect(within(table).getAllByRole('row')).toHaveLength(7);
    expect(within(table).getByText('Night-market wayfinding')).toBeTruthy();
    expect(within(table).getByText('Design specification')).toBeTruthy();
    expect(within(table).getAllByText('13 Sep')).toHaveLength(2);
    expect(within(table).getByText('Library quiet-zone study')).toBeTruthy();
    expect(within(table).getByText('26 Aug')).toBeTruthy();
  });

  it('filters titles and reports only the loaded match count', () => {
    render(<ProjectsPanel projects={SYNTHETIC_PROJECTS.rows} total={SYNTHETIC_PROJECTS.total} hidden={false} />);

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search projects' }), {
      target: { value: 'cup' },
    });
    const table = screen.getByRole('table', { name: 'Projects' });
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    expect(screen.getByText('1 match')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(within(table).getAllByRole('row')).toHaveLength(7);
    expect(screen.queryByText('1 match')).toBeNull();
  });

  it('orders the loaded page newest first', () => {
    render(<ProjectsPanel projects={SYNTHETIC_PROJECTS.rows} total={SYNTHETIC_PROJECTS.total} hidden={false} />);

    const table = screen.getByRole('table', { name: 'Projects' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(within(rows[0]).getByText('Clinic waiting room calm')).toBeTruthy();
    expect(within(rows[1]).getByText('Night-market wayfinding')).toBeTruthy();
    expect(within(rows[3]).getByText('Accessible bus boarding')).toBeTruthy();
    expect(within(rows[5]).getByText('Campus food waste audit')).toBeTruthy();
  });

  it('discloses a partially loaded first page instead of implying the full list', () => {
    render(<ProjectsPanel projects={SYNTHETIC_PROJECTS.rows.slice(0, 2)} total={30} hidden={false} />);

    expect(screen.getByText(/showing 2 of 30 · search covers these rows/i)).toBeTruthy();
  });

  it('keeps an unknown stage unknown and retains the stage-change limitation', () => {
    const rows = [{ ...SYNTHETIC_PROJECTS.rows[0], current_stage: '' }];
    render(<ProjectsPanel projects={rows} total={1} hidden={false} />);

    expect(screen.getByText('Not recorded')).toBeTruthy();
    expect(screen.getByText(/stage changes only after the team confirms it/i)).toBeTruthy();
  });
});

describe('participation tab', () => {
  const renderPanel = () =>
    render(
      <ParticipationPanel
        engagement={SYNTHETIC_ENGAGEMENT}
        weeks={SYNTHETIC_CONTRIBUTORS.weeks}
        hidden={false}
      />,
    );

  it('prints every complete week with exact student and saved-turn counts', () => {
    renderPanel();

    const weeks = screen.getByRole('table', { name: 'Complete weeks' });
    const rows = within(weeks).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(4);

    expect(within(rows[0]).getByText('17–23 Aug')).toBeTruthy();
    expect(within(rows[0]).getAllByText('3')).toHaveLength(2);

    expect(within(rows[1]).getByText('24–30 Aug')).toBeTruthy();
    expect(within(rows[1]).getAllByText('0')).toHaveLength(2);

    expect(within(rows[2]).getByText('31 Aug – 6 Sep')).toBeTruthy();
    expect(within(rows[2]).getByText('5')).toBeTruthy();
    expect(within(rows[2]).getByText('4')).toBeTruthy();
    expect(within(rows[3]).getByText('9')).toBeTruthy();
    expect(within(rows[3]).getByText('6')).toBeTruthy();
  });

  it('separates the in-progress week from completed-week totals', () => {
    renderPanel();

    expect(screen.getByText(/current week 14–20 Sep/i)).toBeTruthy();
    expect(screen.getByText(/in progress/i)).toBeTruthy();
    expect(screen.getByText(/not counted until it ends/i)).toBeTruthy();
    expect(screen.queryByText(/Accounts by active days/)).toBeNull();
    expect(screen.queryByText(/Four complete/)).toBeNull();
  });

  it('states the unavailable dependency instead of showing an empty trend', () => {
    render(
      <ParticipationPanel engagement={SYNTHETIC_ENGAGEMENT} weeks={[]} hidden={false} />,
    );

    expect(screen.getByText(/no complete weeks are available/i)).toBeTruthy();
    expect(screen.getByText(/contributor-weeks read/i)).toBeTruthy();
  });

  it('explains the units and the limitation once', () => {
    renderPanel();

    expect(screen.getByText(/a student counts once per week/i)).toBeTruthy();
    expect(screen.getByText(/weekly counts are never added into a class total/i)).toBeTruthy();
    expect(screen.getByText(/not a measure of learning quality/i)).toBeTruthy();
  });

  it('stacks each week by recorded intent and prints the exact counts, Unknown included', () => {
    render(
      <ParticipationPanel
        engagement={SYNTHETIC_ENGAGEMENT}
        weeks={SYNTHETIC_CONTRIBUTORS.weeks}
        promptIntents={SYNTHETIC_CONTRIBUTORS.prompt_intents}
        hidden={false}
      />,
    );

    const stack = screen.getByRole('list', { name: 'Prompt intents by week' });
    const rows = within(stack).getAllByRole('listitem');
    expect(rows).toHaveLength(4);
    expect(screen.getByText('saved student turns')).toBeTruthy();
    expect(screen.getByText('Lecture help', { selector: '.pi-legend li' })).toBeTruthy();

    const value = (row: HTMLElement, intent: string) =>
      row.querySelector(`[data-intent="${intent}"]`)?.textContent;

    expect(value(rows[0], 'lecture_help')).toBe('Lecture help 2');
    expect(value(rows[0], 'improve_design')).toBe('Improve design 1');
    expect(value(rows[0], 'project_coaching')).toBe('Project coaching 0');
    expect(value(rows[0], 'unknown')).toBe('Unknown 0');
    expect(rows[0].textContent).toContain('3 saved turns');

    // A recorded zero week keeps its row and its zeros instead of disappearing.
    expect(value(rows[1], 'lecture_help')).toBe('Lecture help 0');
    expect(value(rows[1], 'unknown')).toBe('Unknown 0');
    expect(rows[1].textContent).toContain('0 saved turns');
    expect(rows[1].querySelectorAll('.pi-segment')).toHaveLength(0);

    // A populated Unknown bucket is a real segment, keyed to its own count.
    expect(value(rows[3], 'unknown')).toBe('Unknown 1');
    expect(rows[3].textContent).toContain('9 saved turns');
    const segments = Array.from(rows[3].querySelectorAll<HTMLElement>('.pi-segment'));
    expect(segments.map((segment) => segment.style.flexGrow)).toEqual(['4', '2', '2', '1']);
  });

  it('marks the prompt stack unavailable instead of inventing a series', () => {
    render(
      <ParticipationPanel
        engagement={SYNTHETIC_ENGAGEMENT}
        weeks={SYNTHETIC_CONTRIBUTORS.weeks}
        promptIntents={null}
        hidden={false}
      />,
    );

    expect(screen.getByText(/prompt intents are unavailable for this read/i)).toBeTruthy();
    expect(screen.getByText(/not estimated from saved turns/i)).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Prompt intents by week' })).toBeNull();
    // The saved-turn table is unaffected by the missing block.
    expect(screen.getByRole('table', { name: 'Complete weeks' })).toBeTruthy();
  });
});

describe('critical thinking tab', () => {
  it('shows descriptive cohort means with their own sample sizes', () => {
    render(<CriticalThinkingPanel thinking={SYNTHETIC_CRITICAL_THINKING} hidden={false} />);

    const dimensions = screen.getByRole('list', { name: 'Reasoning dimensions' });
    const rows = within(dimensions).getAllByRole('listitem');
    expect(rows).toHaveLength(6);
    expect(within(rows[0]).getByText('Analysis')).toBeTruthy();
    expect(within(rows[0]).getByText('2.7')).toBeTruthy();
    expect(within(rows[0]).getByText(/n=20/)).toBeTruthy();

    expect(screen.getByText('Descriptive')).toBeTruthy();
    expect(screen.getByText('Provisional')).toBeTruthy();
  });

  it('labels an unscored dimension as unknown rather than zero', () => {
    const thinking = {
      ...SYNTHETIC_CRITICAL_THINKING,
      dimensions: {
        ...SYNTHETIC_CRITICAL_THINKING.dimensions,
        Evaluation: { value: null, sample_size: 0 },
      },
    };
    render(<CriticalThinkingPanel thinking={thinking} hidden={false} />);

    const dimensions = screen.getByRole('list', { name: 'Reasoning dimensions' });
    const evaluation = within(dimensions)
      .getAllByRole('listitem')
      .find((row) => row.textContent?.includes('Evaluation'))!;
    expect(within(evaluation).getByText('Unknown')).toBeTruthy();
    expect(within(evaluation).getByText(/n=0/)).toBeTruthy();
    expect(within(evaluation).queryByText('0.0')).toBeNull();
  });

  it('keeps recorded zero bands visible and omits the duplicate stage chart', () => {
    render(<CriticalThinkingPanel thinking={SYNTHETIC_CRITICAL_THINKING} hidden={false} />);

    const bands = screen.getByRole('list', { name: 'Accounts by mean band' });
    const last = within(bands).getAllByRole('listitem').at(-1)!;
    expect(last.textContent).toContain('3.5–4.0');
    expect(last.textContent).toContain('0');
    expect(screen.queryByText('Problem identification')).toBeNull();
  });

  it('shows an honest empty state when no assessment is saved', () => {
    render(
      <CriticalThinkingPanel
        thinking={{
          ...SYNTHETIC_CRITICAL_THINKING,
          dimensions: {},
          distribution: [],
        }}
        hidden={false}
      />,
    );

    expect(screen.getByText(/no saved critical-thinking assessments yet/i)).toBeTruthy();
    expect(screen.getByText(/not a grade/i)).toBeTruthy();
  });
});

describe('research tab', () => {
  const summary = {
    ...SYNTHETIC_RESEARCH,
    total_observations: 5,
    active_observations: 3,
    coding_status: { coded: 1, partial: 1, uncoded: 1 },
    mean_confidence: 0.62,
  };

  it('shows one active total with its coding breakdown and confidence', () => {
    render(<ResearchPanel research={summary} hidden={false} />);

    expect(screen.getAllByText(/3 active/)).toHaveLength(1);
    expect(screen.getByText(/of 5 recorded observations/i)).toBeTruthy();

    const statuses = screen.getByRole('list', { name: 'Active observations by coding status' });
    const rows = within(statuses).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByText('Coded')).toBeTruthy();
    expect(within(rows[0]).getByText('1')).toBeTruthy();
    expect(within(rows[1]).getByText('Partial')).toBeTruthy();
    expect(within(rows[2]).getByText('Uncoded')).toBeTruthy();

    expect(screen.getByText('0.62')).toBeTruthy();
    expect(screen.queryByText(/co-occurrence/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /csv|export/i })).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('keeps the audited workflow note without inventing a destination', () => {
    render(<ResearchPanel research={summary} hidden={false} />);

    expect(screen.getByText(/existing audited staff workflow/i)).toBeTruthy();
  });

  it('renders a verified empty state and an unknown confidence', () => {
    render(<ResearchPanel research={SYNTHETIC_RESEARCH} hidden={false} />);

    expect(screen.getByText(/no active research observations/i)).toBeTruthy();
    expect(screen.getByText('Not recorded')).toBeTruthy();
    expect(screen.queryByText(/0\.00/)).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('does not turn a missing status count into zero', () => {
    render(
      <ResearchPanel
        research={{ ...summary, coding_status: { coded: 3 } }}
        hidden={false}
      />,
    );

    const statuses = screen.getByRole('list', { name: 'Active observations by coding status' });
    const rows = within(statuses).getAllByRole('listitem');
    expect(within(rows[1]).getByText('Unknown')).toBeTruthy();
    expect(within(rows[2]).getByText('Unknown')).toBeTruthy();
  });
});
