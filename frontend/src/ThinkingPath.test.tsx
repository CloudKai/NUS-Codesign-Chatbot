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

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); sessionStorage.clear(); localStorage.clear(); document.head.querySelectorAll('meta[name="course-code"]').forEach(node => node.remove()); });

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

function renderReview(insertScaffold = vi.fn()) {
  return render(<ThinkingPath project={project} title="Crossing" disabled={false}
    act={async () => {}} onClose={() => {}} status=""
    insertScaffold={insertScaffold} onTabChange={() => {}} bookmarks={[]} bookmarkError="" bookmarksReady
    refreshBookmarks={() => {}} removeStar={() => {}} jumpToMessage={() => {}}>
    {null}
  </ThinkingPath>);
}

/** Preserve generic-layout coverage independently of the runtime CDE2300 fallback. */
function useGenericCourse() {
  const meta = document.createElement('meta');
  meta.name = 'course-code'; meta.content = 'CDE5311'; document.head.append(meta);
}

it('shows the current stage criteria next to its next action once expanded', () => {
  useGenericCourse();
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
    act={async () => {}} onClose={() => {}} status=""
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
    act={async () => {}} onClose={() => {}} status=""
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
  useGenericCourse();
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

it('keeps one saved excerpt beside the next step and links the practice question to it', () => {
  useGenericCourse();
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
    act={async () => {}} onClose={() => {}} status=""
    insertScaffold={insertScaffold} onTabChange={() => {}} bookmarks={[]} bookmarkError="" bookmarksReady
    refreshBookmarks={() => {}} removeStar={() => {}} jumpToMessage={jumpToMessage}>
    {null}
  </ThinkingPath>);
  fireEvent.click(screen.getByRole('tab', { name: 'Summary' }));
  const summary = screen.getByRole('tabpanel', { name: 'Summary' });
  const nextStep = within(summary).getByRole('region', { name: 'Your next step' });
  // One excerpt, one link, and the assessed skill's question in the same quiet group.
  expect(nextStep.querySelectorAll('blockquote')).toHaveLength(1);
  expect(nextStep.textContent).toContain('I observed people hurrying');
  expect(nextStep.textContent).toContain('Practise');
  expect(nextStep.textContent).toContain('Analysis');
  expect(nextStep.textContent).toContain('Which part of what you saved matters most, and why?');
  fireEvent.click(within(nextStep).getByRole('button', { name: 'Find this message' }));
  expect(jumpToMessage).toHaveBeenCalledWith('m1');
  fireEvent.click(within(nextStep).getByRole('button', { name: 'Practice this' }));
  expect(insertScaffold).toHaveBeenCalledTimes(1);
  const [exercise, mode] = insertScaffold.mock.calls[0];
  expect(mode).toBe('project');
  expect(exercise).toContain('I observed people hurrying');
  expect(exercise).toContain('Which part of what you saved matters most, and why?');
});

it('shows the saved excerpt and its link even when no skill is assessed', () => {
  useGenericCourse();
  const jumpToMessage = vi.fn();
  const savedProject: Project = {
    ...project,
    stages: [{ ...project.stages[0], student_work: [{ message_id: 'm7', text: 'People wait at the curb, then hurry across.' }] }, project.stages[1]],
  };
  render(<ThinkingPath project={savedProject} title="Crossing" disabled={false}
    act={async () => {}} onClose={() => {}} status=""
    insertScaffold={() => {}} onTabChange={() => {}} bookmarks={[]} bookmarkError="" bookmarksReady
    refreshBookmarks={() => {}} removeStar={() => {}} jumpToMessage={jumpToMessage}>
    {null}
  </ThinkingPath>);
  fireEvent.click(screen.getByRole('tab', { name: 'Summary' }));
  const nextStep = within(screen.getByRole('tabpanel', { name: 'Summary' })).getByRole('region', { name: 'Your next step' });
  expect(nextStep.querySelectorAll('blockquote')).toHaveLength(1);
  expect(nextStep.textContent).toContain('People wait at the curb');
  expect(nextStep.textContent).not.toContain('Practise');
  expect(within(nextStep).queryByRole('button', { name: 'Practice this' })).toBeNull();
  fireEvent.click(within(nextStep).getByRole('button', { name: 'Find this message' }));
  expect(jumpToMessage).toHaveBeenCalledWith('m7');
});

it('falls back to an attributed earlier excerpt only when an assessed skill can practise on it', () => {
  useGenericCourse();
  const savedProject: Project = {
    ...project,
    current_stage: 'concept_generation',
    stages: [
      { ...project.stages[0], completed: true, student_work: [{ message_id: 'm3',
        text: 'Older residents need a safer pause point at the crossing. I did not time the signal, so this is an observation.' }] },
      { ...project.stages[1], student_work: [] },
    ],
    review: { summary: '', strengths: [], improvements: [], facione_scores: [{ dimension: 'Analysis', score: 2 }] },
  };
  render(<ThinkingPath project={savedProject} title="Crossing" disabled={false}
    act={async () => {}} onClose={() => {}} status=""
    insertScaffold={() => {}} onTabChange={() => {}} bookmarks={[]} bookmarkError="" bookmarksReady
    refreshBookmarks={() => {}} removeStar={() => {}} jumpToMessage={() => {}}>
    {null}
  </ThinkingPath>);
  fireEvent.click(screen.getByRole('tab', { name: 'Summary' }));
  const nextStep = within(screen.getByRole('tabpanel', { name: 'Summary' })).getByRole('region', { name: 'Your next step' });
  expect(nextStep.textContent).toContain('safer pause point');
  expect(nextStep.querySelector('blockquote')?.textContent?.endsWith('…')).toBe(true);
  expect(nextStep.textContent).toContain('From Problem identification');
});

it('offers a clearly general exercise that never talks about saved work when no excerpt exists', () => {
  useGenericCourse();
  const insertScaffold = vi.fn();
  const scoredProject: Project = {
    ...project,
    review: { summary: '', strengths: [], improvements: [], facione_scores: [
      { dimension: 'Analysis', score: 2 }, { dimension: 'Evaluation', score: 4 },
    ] },
  };
  render(<ThinkingPath project={scoredProject} title="Crossing" disabled={false}
    act={async () => {}} onClose={() => {}} status=""
    insertScaffold={insertScaffold} onTabChange={() => {}} bookmarks={[]} bookmarkError="" bookmarksReady
    refreshBookmarks={() => {}} removeStar={() => {}} jumpToMessage={() => {}}>
    {null}
  </ThinkingPath>);
  fireEvent.click(screen.getByRole('tab', { name: 'Summary' }));
  const nextStep = within(screen.getByRole('tabpanel', { name: 'Summary' })).getByRole('region', { name: 'Your next step' });
  expect(nextStep.querySelectorAll('blockquote')).toHaveLength(0);
  expect(nextStep.textContent).not.toContain('Find this message');
  expect(nextStep.textContent).toContain('General exercise');
  expect(nextStep.textContent).toContain('Which part of your idea matters most, and why?');
  fireEvent.click(within(nextStep).getByRole('button', { name: 'Practice this' }));
  const [exercise] = insertScaffold.mock.calls[0];
  expect(exercise).toContain('Which part of your idea matters most, and why?');
  expect(exercise).not.toMatch(/saved work|what you wrote/i);
});

const recap = (id: string, stage_label: string, confirmed_at: string, messageId?: string) => ({
  id, stage_id: 'problem_identification', stage_label, transition_id: `t-${id}`,
  next_stage_id: 'concept_generation', next_stage_label: 'Concept generation',
  next_action: 'Describe two different concepts.', accomplishments: '', changes: '', gaps: [],
  relevant_work: messageId ? [{ message_id: messageId, preview: 'Older people cannot cross in time.' }] : [],
  confirmed_at,
});

function renderSummary(extra: Partial<Project> = {}, jumpToMessage = vi.fn()) {
  const savedProject: Project = { ...project, ...extra };
  render(<ThinkingPath project={savedProject} title="Crossing" disabled={false}
    act={async () => {}} onClose={() => {}} status=""
    insertScaffold={() => {}} onTabChange={() => {}} bookmarks={[]} bookmarkError="" bookmarksReady
    refreshBookmarks={() => {}} removeStar={() => {}} jumpToMessage={jumpToMessage}>
    {null}
  </ThinkingPath>);
  fireEvent.click(screen.getByRole('tab', { name: 'Summary' }));
  return screen.getByRole('tabpanel', { name: 'Summary' }) as HTMLElement;
}

const detail = (summary: HTMLElement, label: string) => Array.from(summary.querySelectorAll('details.review-detail'))
  .find(node => node.querySelector(':scope > summary')?.textContent === label) as HTMLDetailsElement | undefined;
const detailLabels = (summary: HTMLElement) => Array.from(summary.querySelectorAll('details.review-detail'))
  .map(node => node.querySelector(':scope > summary')?.textContent ?? '');
const brief = (text: string) => ({ status: 'current' as const, version: 'v1', brief: {
  who_and_why: { text, evidence: [] }, problem: { text: 'Crossing', evidence: [] },
  current_idea: { text: 'Island', evidence: [] }, what_matters: { text: 'Time', evidence: [] },
  still_to_explore: { text: 'Cost', evidence: [] },
} });

it('omits the Confirmed decisions row until a decision is saved', () => {
  const summary = renderSummary();
  expect(detail(summary, 'Confirmed decisions')).toBeUndefined();
  expect(summary.textContent).not.toContain('Confirmed stage decisions will appear here.');
});

it('lists every confirmed decision newest first inside one closed row', () => {
  useGenericCourse();
  const jumpToMessage = vi.fn();
  const summary = renderSummary({ recaps: [
    recap('r1', 'Problem identification', '2026-01-02T10:00:00Z'),
    recap('r2', 'Concept generation', '2026-03-04T10:00:00Z', 'm9'),
    recap('r3', 'Evaluation', '2026-02-03T10:00:00Z', 'm12'),
  ] }, jumpToMessage);
  const row = detail(summary, 'Confirmed decisions')!;
  expect(row).toBeTruthy();
  expect(row.open).toBe(false);
  const entries = Array.from(row.querySelectorAll('.recap-entry')).map(item => item.textContent ?? '');
  expect(entries).toHaveLength(3);
  expect(entries[0]).toContain('Concept generation');
  expect(entries[1]).toContain('Evaluation');
  expect(entries[2]).toContain('Problem identification');
  expect(entries[0]).toContain('2026');
  expect(entries[0]).toContain('Describe two different concepts.');
  expect(row.textContent).not.toMatch(/complete|grade|score/i);
  fireEvent.click(row.querySelector('summary') as HTMLElement);
  expect(row.open).toBe(true);
  const links = within(row).getAllByRole('button', { name: 'Find this message' });
  expect(links).toHaveLength(2);
  fireEvent.click(links[0]);
  expect(jumpToMessage).toHaveBeenCalledWith('m9');
});

it('orders the plain detail rows and starts them all closed', () => {
  useGenericCourse();
  const summary = renderSummary({
    recaps: [recap('r1', 'Problem identification', '2026-03-04T10:00:00Z', 'm9')],
    review: { summary: '', strengths: [{ stage_id: 'problem_identification', items: ['Names the affected people.'] }],
      improvements: [], facione_scores: [{ dimension: 'Analysis', score: 2 }],
      project_brief: brief('Older residents') },
  });
  expect(detailLabels(summary)).toEqual(['Project brief', 'Confirmed decisions', 'Stage feedback', 'Critical-thinking skills']);
  expect(Array.from(summary.querySelectorAll('details')).every(node => !(node as HTMLDetailsElement).open)).toBe(true);
  // The visible face carries no scores, counts, charts or empty placeholders.
  const nextStep = within(summary).getByRole('region', { name: 'Your next step' });
  const faces = [nextStep, ...Array.from(summary.querySelectorAll('details.review-detail > summary'))];
  expect(faces.map(node => node.textContent).join(' ')).not.toMatch(/[1-4]\/4/);
  expect(summary.textContent).not.toContain('No saved feedback yet');
  expect(summary.querySelector('.skill-pips')).toBeNull();
  expect(summary.querySelector('details[open]')).toBeNull();
});

it('omits the detail rows that have nothing real to show', () => {
  useGenericCourse();
  const summary = renderSummary({ review: { summary: '', strengths: [], improvements: [], facione_scores: [
    { dimension: 'Analysis', score: null }], project_brief: { status: 'empty', version: 'v1', brief: null } } });
  expect(detailLabels(summary)).toEqual([]);
  expect((summary.querySelector('.review-details') as HTMLElement).childElementCount).toBe(0);
});

it('keeps the brief generate action for a missing brief and the cached brief when current', () => {
  useGenericCourse();
  const missing = renderSummary({ review: { summary: '', strengths: [], improvements: [], facione_scores: [],
    project_brief: { status: 'missing', version: 'v1', brief: null } } });
  const missingRow = detail(missing, 'Project brief')!;
  expect(missingRow).toBeTruthy();
  expect(within(missingRow).getByRole('button', { name: /Summarise chat/ })).toBeTruthy();
  cleanup();

  const current = renderSummary({ review: { summary: '', strengths: [], improvements: [], facione_scores: [],
    project_brief: brief('Older residents') } });
  const cached = detail(current, 'Project brief')!;
  fireEvent.click(cached.querySelector('summary') as HTMLElement);
  expect(cached.textContent).toContain('Older residents');
  expect(within(cached).getByText('Who and why')).toBeTruthy();
});

it('shows one selected stage and skill at a time, with tips before scores', () => {
  useGenericCourse();
  const summary = renderSummary({ stages: [...project.stages, {
    ...project.stages[1], id: 'design_specification', label: 'Design specification',
  }], review: { summary: '', strengths: [
    { stage_id: 'problem_identification', items: ['Names the affected people.', '   '] },
    { stage_id: 'design_specification', items: ['   '] },
  ], improvements: [{ stage_id: 'concept_generation', items: ['Offer one more concept.'] }],
  facione_scores: [
    { dimension: 'Analysis', score: 2 },
    { dimension: 'Evaluation', score: 4 },
    { dimension: 'Inference', score: null },
  ] } });
  const feedback = detail(summary, 'Stage feedback')!;
  fireEvent.click(feedback.querySelector('summary') as HTMLElement);
  const stagePicker = within(feedback).getByRole('combobox', { name: 'Stage' }) as HTMLSelectElement;
  expect(stagePicker.value).toBe('problem_identification');
  expect(Array.from(stagePicker.options).map(option => option.text)).toEqual(['Problem identification', 'Concept generation']);
  expect(within(feedback).getByRole('region', { name: 'Problem identification' }).textContent).toContain('Names the affected people.');
  fireEvent.change(stagePicker, { target: { value: 'concept_generation' } });
  expect(within(feedback).getByRole('region', { name: 'Concept generation' }).textContent).toContain('Offer one more concept.');
  expect(feedback.querySelectorAll('section.stage-feedback')).toHaveLength(1);

  const skills = detail(summary, 'Critical-thinking skills')!;
  expect(skills.open).toBe(false);
  fireEvent.click(skills.querySelector('summary') as HTMLElement);
  expect(skills.open).toBe(true);
  expect(skills.textContent).toContain('not a grade');
  expect(skills.querySelector('table')).toBeNull();
  expect((within(skills).getByRole('radio', { name: 'Analysis' }) as HTMLInputElement).checked).toBe(true);
  const spans = () => Array.from(skills.querySelectorAll('.review-skill-card dd > span')).map(span => ({
    className: span.className,
    text: span.textContent ?? '',
  }));
  const analysed = spans();
  expect(analysed.map(span => span.className)).toEqual(['review-skill-tip', 'review-skill-score']);
  expect(analysed[0].text.length).toBeGreaterThan(0);
  expect(analysed[1].text).toBe('Developing · 2/4');
  fireEvent.click(within(skills).getByRole('radio', { name: 'Inference' }));
  expect(skills.querySelectorAll('.review-skill-card')).toHaveLength(1);
  expect(skills.querySelector('.review-skill-card dt')?.textContent).toBe('Inference');
  const unassessed = spans();
  expect(unassessed.map(span => span.className)).toEqual(['review-skill-tip', 'review-skill-score']);
  expect(unassessed[0].text.length).toBeGreaterThan(0);
  expect(unassessed[1].text).toBe('Not yet assessed');
});

function renderStageDetail(stage: Project['stages'][number], jumpToMessage = vi.fn(), disabled = false) {
  const savedProject: Project = { ...project, stages: [stage, project.stages[1]] };
  render(<ThinkingPath project={savedProject} title="Crossing" disabled={disabled}
    act={async () => {}} onClose={() => {}} status=""
    insertScaffold={() => {}} onTabChange={() => {}} bookmarks={[]} bookmarkError="" bookmarksReady
    refreshBookmarks={() => {}} removeStar={() => {}} jumpToMessage={jumpToMessage}>
    {null}
  </ThinkingPath>);
  fireEvent.click(screen.getByRole('button', { name: /Problem identification/ }));
  return screen.getByRole('region', { name: 'Problem identification saved work' });
}

it('links the latest saved work for a stage under its criteria', () => {
  useGenericCourse();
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
  useGenericCourse();
  const empty = renderStageDetail({ ...project.stages[0] });
  expect(empty.textContent).not.toContain('Your latest work for this stage');
  cleanup();
  const evaluationOnly = renderStageDetail({ ...project.stages[0],
    student_work: [{ message_id: 'm1', text: 'Evaluate my HMW.' }] });
  expect(evaluationOnly.textContent).not.toContain('Your latest work for this stage');
});

it('uses neutral tool attribution outside the legacy module', () => {
  const meta = document.createElement('meta');
  meta.name = 'course-code';
  meta.content = 'CDE5311';
  document.head.append(meta);
  renderReview();
  fireEvent.click(screen.getByRole('button', { name: /Problem identification/ }));
  expect(screen.getByText('General design tools')).toBeTruthy();
  expect(screen.queryByText('Tools from the course')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /General design tools/ }));
  expect(screen.getByRole('button', { name: 'Share my idea' })).toBeTruthy();
  expect(screen.queryByText(/Week \d/)).toBeNull();
});

it('shows only CDE2300 Facione and independent stage feedback with empty saved work', () => {
  const stages = [...project.stages, ...['concept_selection', 'development', 'evaluation'].map(id => ({ ...project.stages[1], id, label: id }))];
  const summary = renderSummary({ stages });
  expect(summary.children).toHaveLength(2);
  expect(summary.querySelector('.review-next, .field-notes, .review-details, .skill-practice-preview')).toBeNull();
  expect(summary.textContent).not.toMatch(/Your next step|Field notes|Confirmed decisions|Preview practice/);
  const skills = within(summary).getByRole('region', { name: 'Facione critical-thinking skills' });
  expect(summary.firstElementChild).toBe(skills);
  expect(skills.textContent).toContain('Not yet assessed');
  expect(skills.textContent).not.toContain('0/4');
  expect(skills.querySelectorAll('.skill-row')).toHaveLength(6);
  expect(skills.nextElementSibling?.textContent).toContain('Stage feedback');
  expect(summary.textContent).not.toContain('Explore your project');
  expect(summary.textContent).not.toContain('Project details');
  const feedback = summary.querySelector('.summary-feedback-list') as HTMLElement;
  const buttons = feedback.querySelectorAll('h4 button');
  expect(buttons).toHaveLength(5);
  fireEvent.click(buttons[0]); fireEvent.click(buttons[1]);
  expect(buttons[0].getAttribute('aria-expanded')).toBe('true');
  expect(buttons[1].getAttribute('aria-expanded')).toBe('true');
  expect(feedback.textContent).toContain('No saved feedback yet');
});

it('preserves exact CDE2300 saved pros and cons in independent groups', () => {
  const saved = { ...project, review: { summary: '', facione_scores: [],
    strengths: [{ stage_id: project.stages[0].id, items: ['Names affected people.'] }],
    improvements: [{ stage_id: project.stages[0].id, items: ['Check the assumption.'] }] } };
  const summary = renderSummary(saved);
  const feedback = summary.querySelector('.summary-feedback-list') as HTMLElement;
  fireEvent.click(within(feedback).getByRole('button', { name: project.stages[0].label }));
  expect(feedback.textContent).toContain('1 going well');
  expect(within(feedback).getByText('Names affected people.')).toBeTruthy();
  expect(within(feedback).getByText('Check the assumption.')).toBeTruthy();
  fireEvent.click(within(feedback).getByRole('button', { name: 'Going well' }));
  expect(within(feedback).getByRole('button', { name: 'To work on' }).getAttribute('aria-expanded')).toBe('true');
});

it.each(['missing', 'failed', 'current'] as const)('omits CDE2300 generated summaries for %s briefs', status => {
  const summary = renderSummary({ review: { ...project.review!, summary: 'Generated overall summary',
    project_brief: { ...brief('Older residents'), status } } });
  expect(summary.querySelector('[data-detail="project-brief"]')).toBeNull();
  expect(summary.textContent).not.toMatch(/Project brief|Summarise chat|Your project so far|Generated overall summary/);
});

it('omits the entire CDE2300 Summary tail even when saved work, decisions and ratings exist', () => {
  const saved = { ...project, stages: [{ ...project.stages[0], student_work: [{ message_id: 'm-practice', text: 'Saved observation for practice.' }] }, project.stages[1]],
    recaps: [recap('r1', 'Problem identification', '2026-01-02T10:00:00Z', 'm-practice')],
    review: { ...project.review!, summary: 'Generated overall summary', project_brief: brief('Older residents'),
      facione_scores: [{ dimension: 'Analysis', score: 2 }],
      strengths: [{ stage_id: project.stages[0].id, items: ['Names affected people.'] }] } };
  const summary = renderSummary(saved);
  expect(summary.children).toHaveLength(2);
  expect(summary.querySelector('.review-next, .field-notes, .review-details, .skill-practice-preview')).toBeNull();
  expect(summary.textContent).not.toMatch(/Your next step|Field notes|Confirmed decisions|Preview practice|Generated overall summary|Saved observation for practice/);
  expect(within(summary).queryByRole('button', { name: 'Practice this' })).toBeNull();
  expect(summary.querySelectorAll('.skill-row')).toHaveLength(6);
  expect(summary.querySelector('.skill-row[data-unassessed]')).toBeTruthy();
  fireEvent.click(within(summary).getByRole('button', { name: project.stages[0].label }));
  expect(within(summary).getByText('Names affected people.')).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: 'Progression' }));
  expect(screen.getByRole('heading', { name: 'All stages' })).toBeTruthy();
  expect(saved.stages[0].student_work[0].message_id).toBe('m-practice');
  expect(saved.recaps).toHaveLength(1);
});

it('encloses each independent CDE2300 feedback disclosure in its own tinted border', () => {
  const summary = renderSummary({ review: { ...project.review!,
    strengths: [{ stage_id: project.stages[0].id, items: ['Names affected people.'] }],
    improvements: [{ stage_id: project.stages[0].id, items: ['Ask another person what made the task difficult.'] }] } });
  fireEvent.click(within(summary).getByRole('button', { name: project.stages[0].label }));
  const good = within(summary).getByRole('button', { name: 'Going well' });
  const improve = within(summary).getByRole('button', { name: 'To work on' });
  expect(good.closest('.feedback-group-bordered')?.classList.contains('tone-strength')).toBe(true);
  expect(improve.closest('.feedback-group-bordered')?.classList.contains('tone-improve')).toBe(true);
  expect(good.closest('.feedback-group-bordered')?.querySelector('section')).toBeTruthy();
  fireEvent.click(good);
  expect(good.getAttribute('aria-expanded')).toBe('false');
  expect(improve.getAttribute('aria-expanded')).toBe('true');
});
