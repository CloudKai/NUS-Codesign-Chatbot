/**
 * @vitest-environment jsdom
 */
/** Review stage detail makes each stage's deliverable criteria actionable without awarding completion. */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { ThinkingPath } from './ThinkingPath';
import { Conversation } from './Conversation';
import { createReaderQueryClient } from './api/queryClient';
import { WorkspaceLayoutContext, useWorkspaceLayout } from './workspaceLayout';
import type { Bookmarks, Page, Project } from './api';

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); sessionStorage.clear(); localStorage.clear(); });

const project: Project = {
  owner_id: 'a', thread_id: 'ch1', current_stage: 'problem_identification',
  stages: [{
    id: 'problem_identification', label: 'Problem identification', completed: false,
    selectable: true, artifact_label: 'Working problem statement',
    student_work: [], feedback: [], coach_summary: '', decision: '',
    next_action: 'Describe the affected people.',
    criteria: [
      'Names the affected people and their context.',
      'Describes the outcome they need without fixing one solution.',
      'Points to evidence from interviews or fieldwork.',
    ],
  }, {
    id: 'concept_generation', label: 'Concept generation', completed: false,
    selectable: false, artifact_label: 'Alternatives and reasons',
    student_work: [], feedback: [], coach_summary: '', decision: '',
    next_action: 'Describe two different concepts.',
    criteria: ['Describes at least two distinct concepts.'],
  }],
  pending: null,
  review: {
    summary: '', strengths: [], improvements: [], facione_scores: [],
  },
};

function renderReview() {
  return render(<ThinkingPath project={project} title="Crossing" disabled={false}
    act={async () => {}} startInChat={() => {}} onClose={() => {}} status=""
    insertScaffold={() => {}} onTabChange={() => {}} bookmarks={[]} bookmarkError="" bookmarksReady
    refreshBookmarks={() => {}} removeStar={() => {}} jumpToMessage={() => {}}>
    {null}
  </ThinkingPath>);
}

it('shows the current stage criteria next to its next action once expanded', () => {
  renderReview();
  fireEvent.click(screen.getByRole('button', { name: /Problem identification/ }));
  const detail = screen.getByRole('region', { name: 'Problem identification saved work' });
  expect(detail.textContent).toContain('What a useful deliverable looks like');
  expect(detail.textContent).toContain('Names the affected people and their context.');
  expect(detail.textContent).toContain('Describe the affected people.');
});

it('shows the saved work and criteria for the pending decision in Review', () => {
  const pendingProject: Project = {
    ...project,
    stages: [{ ...project.stages[0], student_work: [{ message_id: 'm1',
      text: 'Older people cannot cross before the signal changes.' }] }, project.stages[1]],
    pending: { id: 'p1', from_stage: 'problem_identification', to_stage: 'concept_generation',
      rationale: 'Your problem statement now names who is affected.' },
  };
  render(<ThinkingPath project={pendingProject} title="Crossing" disabled={false}
    act={async () => {}} startInChat={() => {}} onClose={() => {}} status=""
    insertScaffold={() => {}} onTabChange={() => {}} bookmarks={[]} bookmarkError="" bookmarksReady
    refreshBookmarks={() => {}} removeStar={() => {}} jumpToMessage={() => {}}>
    {null}
  </ThinkingPath>);
  const card = within(screen.getByRole('region', { name: 'Ready for Concept generation?' }));
  expect(card.getByText('Your work:')).toBeTruthy();
  expect(card.getByText('Older people cannot cross before the signal changes.')).toBeTruthy();
  const details = card.getByText("What you're confirming (3)").closest('details') as HTMLDetailsElement;
  expect(details).toBeTruthy();
  expect(details.open).toBe(false);
  expect(within(details).getAllByRole('listitem')).toHaveLength(3);
  fireEvent.click(details.querySelector('summary') as HTMLElement);
  expect(details.open).toBe(true);
  expect(card.getByText('Names the affected people and their context.')).toBeTruthy();
  expect(card.getByText('Describes the outcome they need without fixing one solution.')).toBeTruthy();
  // Stay here is a button of the same weight as Move to; only the move is primary-coloured.
  const stay = card.getByRole('button', { name: 'Stay here' });
  expect(stay.tagName).toBe('BUTTON');
  expect(stay.className).toBe('');
  expect(card.getByRole('button', { name: 'Move to Concept generation' }).className).toBe('primary');
});

it('puts the Review decision controls before the work excerpt and criteria', () => {
  const pendingProject: Project = {
    ...project,
    stages: [{ ...project.stages[0], student_work: [{ message_id: 'm1',
      text: 'Older people cannot cross before the signal changes.' }] }, project.stages[1]],
    pending: { id: 'p1', from_stage: 'problem_identification', to_stage: 'concept_generation',
      rationale: 'Your problem statement now names who is affected.' },
  };
  render(<ThinkingPath project={pendingProject} title="Crossing" disabled={false}
    act={async () => {}} startInChat={() => {}} onClose={() => {}} status=""
    insertScaffold={() => {}} onTabChange={() => {}} bookmarks={[]} bookmarkError="" bookmarksReady
    refreshBookmarks={() => {}} removeStar={() => {}} jumpToMessage={() => {}}>
    {null}
  </ThinkingPath>);
  const card = screen.getByRole('region', { name: 'Ready for Concept generation?' });
  const move = within(card).getByRole('button', { name: 'Move to Concept generation' });
  const work = card.querySelector('.decision-work') as HTMLElement;
  const criteria = card.querySelector('details.stage-card-criteria') as HTMLElement;
  const following = (a: Node, b: Node) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  expect(following(move, work)).toBe(true);
  expect(following(move, criteria)).toBe(true);
});

it('the Review Summary tab does not render the Deep Review container', () => {
  renderReview();
  fireEvent.click(screen.getByRole('tab', { name: 'Summary' }));
  expect(screen.queryByText(/Deep Review/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Start Deep Review' })).toBeNull();
});

it('the Summary tab is open from the first turn with no lock or turn count', () => {
  renderReview();
  const summary = screen.getByRole('tab', { name: 'Summary' });
  expect(summary.textContent).toBe('Summary');
  expect(summary.getAttribute('aria-description')).toBeNull();
  expect(screen.queryByText(/to unlock/)).toBeNull();
});

it('never presents criteria as completion or unlocks a stage', () => {
  renderReview();
  fireEvent.click(screen.getByRole('button', { name: /Concept generation/ }));
  const detail = screen.getByRole('region', { name: 'Concept generation saved work' });
  expect(detail.textContent).toContain('Not available yet.');
  expect(detail.textContent).not.toContain('Complete');
});

it('shows only saved work in Lecture help Review and restores the pending decision in Design coaching', () => {
  class ResizeObserverStub { observe() {} disconnect() {} }
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  vi.stubGlobal('innerWidth', 1600);
  Object.defineProperties(HTMLDialogElement.prototype, {
    show: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
  });
  const pendingProject = { ...project, pending: { id: 'decision-1', from_stage: 'problem_identification',
    to_stage: 'concept_generation', rationale: 'The problem is ready.' } };
  const page: Page = { owner_id: 'a', notebook: { id: 'ch1', name: 'Crossing', kind: 'chat',
    parent_notebook_id: null, pinned: false }, messages: [], total_count: 0, next_cursor: null,
    conversation_revision: 0 };
  const bookmarks: Bookmarks = { owner_id: 'a', thread_id: 'ch1', conversation_revision: 0, messages: [
    { id: 'm1', role: 'assistant', stage_id: null, interaction_intent: 'improve_design', preview: 'Try a larger sign.' },
    { id: 'm2', role: 'user', stage_id: 'problem_identification', interaction_intent: 'project_coaching', preview: 'People cannot see the crossing.' },
  ] };
  function Chat() {
    const layout = useWorkspaceLayout();
    return <WorkspaceLayoutContext.Provider value={layout}><Conversation page={page} project={pendingProject}
      owner="a" preferredIntent="project" startIntent="lecture" seededBookmarks={bookmarks} refresh={async () => {}}
      expired={() => {}} onHelp={() => {}} showStarters externalBlocked={false} activity={() => {}}
      locateMessage={async () => true} busy={false} loadEarlier={async () => {}}
      onArtifactSelectionConsumed={() => {}}/></WorkspaceLayoutContext.Provider>;
  }
  render(<QueryClientProvider client={createReaderQueryClient()}><Chat/></QueryClientProvider>);

  expect(screen.queryByRole('button', { name: 'Move to Concept generation' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Review' }));
  const review = within(screen.getByRole('dialog', { name: 'Review' }));
  expect(review.getByRole('heading', { name: 'My work' })).toBeTruthy();
  expect(review.getByText('Try a larger sign.')).toBeTruthy();
  expect(review.getByText('People cannot see the crossing.')).toBeTruthy();
  expect(review.queryByRole('tab')).toBeNull();
  expect(review.queryByRole('button', { name: 'Download project summary' })).toBeNull();

  fireEvent.click(screen.getByRole('radio', { name: 'Design coaching' }));
  const recommendation = within(screen.getByRole('region', { name: 'Coach recommendation' }));
  // Review is docked and open: the decision lives there and the transcript only points to it.
  expect(recommendation.getByRole('button', { name: 'Decide in Review' })).toBeTruthy();
  expect(recommendation.queryByRole('button', { name: 'Move to Concept generation' })).toBeNull();
  expect(recommendation.queryByRole('button', { name: 'Stay here' })).toBeNull();
  expect(review.getByRole('tab', { name: 'Progression', selected: true })).toBeTruthy();
  expect(review.getByRole('tab', { name: 'Summary' })).toBeTruthy();
  expect(screen.getAllByRole('button', { name: 'Move to Concept generation' })).toHaveLength(1);
});

it('links Grow next practice to saved work and preserves the exercise for the composer', () => {
  const insertScaffold = vi.fn();
  const jumpToMessage = vi.fn();
  const savedProject: Project = {
    ...project,
    stages: [{ ...project.stages[0], student_work: [{
      message_id: 'm1', text: 'I observed people hurrying at the school crossing, but I did not time the signal.',
    }] }, project.stages[1]],
    review: { summary: '', strengths: [], improvements: [], facione_scores: [
      { dimension: 'Analysis', score: 2 }, { dimension: 'Evaluation', score: 4 },
    ] },
  };
  render(<ThinkingPath project={savedProject} title="Crossing" disabled={false}
    act={async () => {}} startInChat={() => {}} onClose={() => {}} status=""
    insertScaffold={insertScaffold} onTabChange={() => {}} bookmarks={[]} bookmarkError="" bookmarksReady
    refreshBookmarks={() => {}} removeStar={() => {}} jumpToMessage={jumpToMessage}>
    {null}
  </ThinkingPath>);
  fireEvent.click(screen.getByRole('tab', { name: 'Summary' }));
  expect(screen.getByText('From Problem identification')).toBeTruthy();
  expect(screen.getByText(/What evidence would make you reconsider the direction in your saved work\?/)).toBeTruthy();
  const practiceSource = within(screen.getByLabelText('Saved work for practice'));
  expect(practiceSource.getByText(/observed people hurrying/)).toBeTruthy();
  fireEvent.click(practiceSource.getByRole('button', { name: 'Find this message' }));
  expect(jumpToMessage).toHaveBeenCalledWith('m1');
  fireEvent.click(screen.getByRole('button', { name: 'Practice this' }));
  expect(insertScaffold).toHaveBeenCalledWith(expect.stringContaining('What evidence would make you reconsider the direction in your saved work?'), 'project');
  expect(insertScaffold).toHaveBeenCalledWith(expect.stringContaining('observed people hurrying'), 'project');
});

it('uses a clearly labelled general tip when no saved contribution is suitable', () => {
  const insertScaffold = vi.fn();
  const scoredProject: Project = {
    ...project,
    review: { summary: '', strengths: [], improvements: [], facione_scores: [
      { dimension: 'Analysis', score: 2 }, { dimension: 'Evaluation', score: 4 },
    ] },
  };
  render(<ThinkingPath project={scoredProject} title="Crossing" disabled={false}
    act={async () => {}} startInChat={() => {}} onClose={() => {}} status=""
    insertScaffold={insertScaffold} onTabChange={() => {}} bookmarks={[]} bookmarkError="" bookmarksReady
    refreshBookmarks={() => {}} removeStar={() => {}} jumpToMessage={() => {}}>
    {null}
  </ThinkingPath>);
  fireEvent.click(screen.getByRole('tab', { name: 'Summary' }));
  expect(screen.getByText('General tip:')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Practice this' }));
  expect(insertScaffold).toHaveBeenCalledWith(expect.stringContaining('I want to practise Analysis.'), 'project');
});

const recap = (id: string, stage_label: string, confirmed_at: string, messageId?: string) => ({
  id, stage_id: 'problem_identification', stage_label, transition_id: `t-${id}`,
  next_stage_id: 'concept_generation', next_stage_label: 'Concept generation',
  next_action: 'Describe two different concepts.', accomplishments: '', changes: '', gaps: [],
  relevant_work: messageId ? [{ message_id: messageId, preview: 'Older people cannot cross in time.' }] : [],
  confirmed_at,
});

function renderSummary(recaps: ReturnType<typeof recap>[], jumpToMessage = vi.fn()) {
  const savedProject: Project = { ...project, recaps };
  render(<ThinkingPath project={savedProject} title="Crossing" disabled={false}
    act={async () => {}} startInChat={() => {}} onClose={() => {}} status=""
    insertScaffold={() => {}} onTabChange={() => {}} bookmarks={[]} bookmarkError="" bookmarksReady
    refreshBookmarks={() => {}} removeStar={() => {}} jumpToMessage={jumpToMessage}>
    {null}
  </ThinkingPath>);
  fireEvent.click(screen.getByRole('tab', { name: 'Summary' }));
  return screen.getByRole('region', { name: 'Decisions you confirmed' });
}

it('explains the confirmed decisions section when no decision is saved yet', () => {
  const section = renderSummary([]);
  expect(section.textContent).toContain('Confirmed stage decisions will appear here.');
});

it('lists a confirmed decision with its next action, date and message link', () => {
  const jumpToMessage = vi.fn();
  const section = renderSummary([recap('r1', 'Problem identification', '2026-03-04T10:00:00Z', 'm9')], jumpToMessage);
  expect(section.textContent).toContain('Problem identification');
  expect(section.textContent).toContain('Describe two different concepts.');
  expect(section.textContent).toContain('2026');
  fireEvent.click(within(section).getByRole('button', { name: 'Find this message' }));
  expect(jumpToMessage).toHaveBeenCalledWith('m9');
});

it('lists three confirmed decisions newest first and links only the ones with a saved message', () => {
  const section = renderSummary([
    recap('r1', 'Problem identification', '2026-01-02T10:00:00Z'),
    recap('r2', 'Concept generation', '2026-03-04T10:00:00Z', 'm9'),
    recap('r3', 'Evaluation', '2026-02-03T10:00:00Z', 'm12'),
  ]);
  const entries = within(section).getAllByRole('listitem').map(item => item.textContent ?? '');
  expect(entries).toHaveLength(3);
  expect(entries[0]).toContain('Concept generation');
  expect(entries[1]).toContain('Evaluation');
  expect(entries[2]).toContain('Problem identification');
  const links = within(section).getAllByRole('button', { name: 'Find this message' });
  expect(links).toHaveLength(2);
  // Read-only history: no completion, grade or progress wording beyond "confirmed".
  expect(section.textContent).not.toMatch(/complete|grade|score/i);
});

it('keeps only the newest confirmed decision visible and discloses the older ones', () => {
  const section = renderSummary([
    recap('r1', 'Problem identification', '2026-01-02T10:00:00Z'),
    recap('r2', 'Concept generation', '2026-03-04T10:00:00Z', 'm9'),
    recap('r3', 'Evaluation', '2026-02-03T10:00:00Z', 'm12'),
  ]);
  const direct = Array.from(section.querySelectorAll(':scope > ol.recap-list > li.recap-entry'));
  expect(direct).toHaveLength(1);
  expect(direct[0].textContent).toContain('Concept generation');
  const disclosure = within(section).getByText('Earlier decisions (2)').closest('details') as HTMLDetailsElement;
  expect(disclosure).toBeTruthy();
  expect(disclosure.open).toBe(false);
  expect(direct[0].textContent).not.toContain('Evaluation');
  const older = within(disclosure).getAllByRole('listitem').map(item => item.textContent ?? '');
  expect(older).toHaveLength(2);
  expect(older[0]).toContain('Evaluation');
  expect(older[1]).toContain('Problem identification');
  fireEvent.click(disclosure.querySelector('summary') as HTMLElement);
  expect(disclosure.open).toBe(true);
});

it('shows no earlier-decisions disclosure when only one decision is confirmed', () => {
  const section = renderSummary([recap('r1', 'Problem identification', '2026-03-04T10:00:00Z', 'm9')]);
  expect(within(section).queryByText(/Earlier decisions/)).toBeNull();
  expect(section.querySelector('details')).toBeNull();
  expect(within(section).getAllByRole('listitem')).toHaveLength(1);
});

function renderStageDetail(stage: Project['stages'][number], jumpToMessage = vi.fn(), disabled = false) {
  const savedProject: Project = { ...project, stages: [stage, project.stages[1]] };
  render(<ThinkingPath project={savedProject} title="Crossing" disabled={disabled}
    act={async () => {}} startInChat={() => {}} onClose={() => {}} status=""
    insertScaffold={() => {}} onTabChange={() => {}} bookmarks={[]} bookmarkError="" bookmarksReady
    refreshBookmarks={() => {}} removeStar={() => {}} jumpToMessage={jumpToMessage}>
    {null}
  </ThinkingPath>);
  fireEvent.click(screen.getByRole('button', { name: /Problem identification/ }));
  return screen.getByRole('region', { name: 'Problem identification saved work' });
}

it('links the latest saved work for a stage under its criteria', () => {
  const jumpToMessage = vi.fn();
  const detail = renderStageDetail({ ...project.stages[0], student_work: [
    { message_id: 'm1', text: 'Older people cannot cross before the signal changes.' },
    { message_id: 'm2', text: 'How might we help older people cross the road safely?' },
  ] }, jumpToMessage);
  expect(detail.textContent).toContain('Your latest work for this stage');
  expect(within(detail).getByText(/How might we help older people cross the road safely\?/)).toBeTruthy();
  fireEvent.click(within(detail).getByRole('button', { name: 'Find this message' }));
  expect(jumpToMessage).toHaveBeenCalledWith('m2');
});

it('hides the latest-work link when the stage has no saved work or only an evaluation request', () => {
  const empty = renderStageDetail({ ...project.stages[0] });
  expect(empty.textContent).not.toContain('Your latest work for this stage');
  cleanup();
  const evaluationOnly = renderStageDetail({ ...project.stages[0],
    student_work: [{ message_id: 'm1', text: 'Evaluate my HMW.' }] });
  expect(evaluationOnly.textContent).not.toContain('Your latest work for this stage');
});
