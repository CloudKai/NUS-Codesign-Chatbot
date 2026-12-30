/**
 * @vitest-environment jsdom
 */
/** The resume card reuses persisted projections: recent work, saved feedback and truthful empty states. */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HomeView } from './HomeView';
import { browserClient } from './api/client';
import type { ChatSummary, Notebook, Project } from './api';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear(); });

const notebook: Notebook = {
  id: 'nb1', name: 'Design project', kind: 'notebook',
  parent_notebook_id: null, pinned: false,
};
const chat: Notebook = {
  id: 'ch1', name: 'Original chat', kind: 'chat',
  parent_notebook_id: 'nb1', pinned: false,
};
const summaries: Record<string, ChatSummary> = {
  ch1: { preview: 'We discussed the crossing problem.', activity_at: '2026-11-24T09:00:00Z' },
};

const project: Project = {
  owner_id: 'a', thread_id: 'ch1', current_stage: 'problem_identification',
  stages: [{
    id: 'problem_identification', label: 'Problem identification', completed: false,
    selectable: true, artifact_label: 'Working problem statement',
    student_work: [{ message_id: 'm1', text: 'Students cross unsafely at peak hours.' }],
    feedback: [], coach_summary: '', decision: '', next_action: 'Describe the affected people.', criteria: [],
  }],
  pending: null,
  review: {
    project_brief: { status: 'missing', version: '', brief: null },
    summary: '',
    strengths: [],
    improvements: [{ stage_id: 'problem_identification',
      items: ['Name who is affected by the crossing.'] }],
    facione_scores: [],
  },
};

function jsonResponse(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status,
    headers: { 'Content-Type': 'application/json' } }));
}

function stubBackend(handlers?: { project?: Project; artifacts?: unknown[] }) {
  browserClient.setConfig({ baseUrl: 'https://app.test' });
  const urlOf = (input: RequestInfo | URL) => (input instanceof Request ? input.url : String(input));
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes('/reader/session')) return jsonResponse({ owner_id: 'a' });
    if (url.includes('/project') && !url.includes('brief')) {
      return jsonResponse(handlers?.project ?? project);
    }
    if (url.endsWith('/artifacts')) return jsonResponse({ owner_id: 'a', thread_id: 'nb1',
      kinds: [], artifacts: handlers?.artifacts ?? [] });
    return jsonResponse({ detail: 'not found' }, 404);
  }));
}

function renderHome(overrides?: { openArtifact?: (folderId: string, artifactId: string) => void }) {
  return render(<HomeView owner="a" name="Kai" entries={[notebook, chat]} summaries={summaries}
    locked={false} openChat={vi.fn()} startChat={vi.fn()} expired={vi.fn()}
    openArtifact={overrides?.openArtifact}/>);
}

it('shows recently edited saved work that opens the owned resource', async () => {
  stubBackend({
    artifacts: [{ id: 'a1', thread_id: 'nb1', title: 'Field notes', kind: 'notes',
      schema_version: 1, revision: 2, origin: 'editor',
      created_at: '', updated_at: '2026-11-24T10:00:00Z' }],
  });
  const openArtifact = vi.fn();
  renderHome({ openArtifact });
  const work = await screen.findByRole('region', { name: 'Recent work' });
  expect(work.textContent).toContain('Field notes');
    fireEvent.click(screen.getByRole('button', { name: /Field notes/ }));
  await waitFor(() => expect(openArtifact).toHaveBeenCalledWith('nb1', 'a1'));
});

it('shows the saved coach feedback bound to the current stage', async () => {
  stubBackend();
  renderHome();
  expect(await screen.findByText(/Name who is affected by the crossing/)).toBeTruthy();
});

it('states truthfully when there is no saved work yet', async () => {
  stubBackend({ project: { ...project, review: { project_brief: { status: 'missing', version: '', brief: null },
    summary: '', strengths: [], improvements: [], facione_scores: [] } } });
  renderHome();
  await screen.findByText('Describe the affected people.');
  expect(screen.queryByText('Recent documents')).toBeNull();
  expect(screen.queryByText('Project details')).toBeNull();
  expect(screen.queryByText(/Create one from your notebook/)).toBeNull();
  expect(screen.queryByText(/Name who is affected/)).toBeNull();
});

it('shows the persisted recap of the most recently confirmed milestone', async () => {
  stubBackend({ project: { ...project, recaps: [
    { id: 'recap-1', stage_id: 'problem_identification', stage_label: 'Problem identification',
      transition_id: 'tr-1', next_stage_id: 'concept_generation',
      next_stage_label: 'Concept generation',
      next_action: 'Describe two different concepts.',
      accomplishments: 'Named the unsafe peak-hour crossing.',
      changes: 'Moved from a vague complaint to a specific need.',
      gaps: ['Who else is affected?'], relevant_work: [],
      confirmed_at: '2026-11-25T01:00:00Z' },
  ] } });
  renderHome();
  const recap = await screen.findByRole('region', { name: 'Milestone recap' });
  expect(recap.textContent).toContain('Problem identification');
  expect(recap.textContent).toContain('Named the unsafe peak-hour crossing.');
  expect(recap.textContent).not.toContain('Describe two different concepts.');
});

it('shows To Work on with the AI rationale and a single Continue, without stage buttons on Home', async () => {
  const pendingProject: Project = {
    ...project,
    pending: { id: 'tr-1', from_stage: 'problem_identification',
      to_stage: 'concept_generation',
      rationale: 'Your problem statement is clear — generate concepts next.' },
  };
  const openChat = vi.fn();
  const calls: string[] = [];
  stubBackend();
  browserClient.setConfig({ baseUrl: 'https://app.test' });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    calls.push(url);
    if (url.includes('/reader/session')) return jsonResponse({ owner_id: 'a' });
    if (url.includes('/project') && !url.includes('brief')) return jsonResponse(pendingProject);
    if (url.endsWith('/artifacts')) return jsonResponse({ owner_id: 'a', thread_id: 'nb1',
      kinds: [], artifacts: [] });
    return jsonResponse({ detail: 'not found' }, 404);
  }));
  render(<HomeView owner="a" name="Kai" entries={[notebook, chat]} summaries={summaries}
    locked={false} openChat={openChat} startChat={vi.fn()} expired={vi.fn()}/>);
  await screen.findByText(/Your problem statement is clear/);
  expect(screen.getByText(/To work on/i)).toBeTruthy();
  expect(screen.getByRole('button', { name: /Continue/ })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Move on' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Stay here' })).toBeNull();
  // Continue opens the project chat; Home itself never writes a stage decision.
  fireEvent.click(screen.getByRole('button', { name: /Continue/ }));
  expect(openChat).toHaveBeenCalledWith('ch1');
  expect(calls.some(url => url.includes('/resolve'))).toBe(false);
});

it('shows To Work on with the saved next action when no stage decision is pending', async () => {
  stubBackend();
  render(<HomeView owner="a" name="Kai" entries={[notebook, chat]} summaries={summaries}
    locked={false} openChat={vi.fn()} startChat={vi.fn()} expired={vi.fn()}/>);
  await screen.findByText(/Describe the affected people./);
  expect(screen.queryByRole('button', { name: 'Move on' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Stay here' })).toBeNull();
});

it('starts a lecture question from Home', () => {
  const startChat = vi.fn();
  render(<HomeView owner="a" name="Kai" entries={[]} summaries={{}}
    locked={false} openChat={vi.fn()} startChat={startChat} expired={vi.fn()}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Ask a lecture question' }));
  expect(startChat).toHaveBeenCalledWith('lecture');
  expect(screen.getByText('Get an answer from your course materials.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Improve my design' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Start my design project' })).toBeTruthy();
});

it('keeps the Not graded notice at the top of the Home pane, outside the reading column', () => {
  render(<HomeView owner="a" name="Kai" entries={[]} summaries={{}}
    locked={false} openChat={vi.fn()} startChat={vi.fn()} expired={vi.fn()}/>);
  const notice = screen.getByText(/Not graded\./).closest('.home-notice');
  const home = document.querySelector('section.home');
  // The notice is a direct child of Home, so it can sit at the pane's top-right
  // instead of floating beside the greeting inside the 680 px column.
  expect(notice?.parentElement).toBe(home);
  expect(notice?.closest('.home-column')).toBeNull();
  const heading = screen.getByRole('heading', { name: /Good (morning|afternoon|evening)/ });
  expect(notice!.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('offers all three start intents and keeps the five-stage guide folded', () => {
  const startChat = vi.fn();
  render(<HomeView owner="a" name="Kai" entries={[]} summaries={{}} locked={false}
    openChat={vi.fn()} startChat={startChat}/>);
  for (const [label, intent] of [['Start my design project', 'project'], ['Improve an idea', 'improve'], ['Ask a lecture question', 'lecture']]) {
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(startChat).toHaveBeenLastCalledWith(intent);
  }
  expect(screen.getByText('What would you like to work on?')).toBeTruthy();
  expect(document.querySelector('details')?.open).toBe(false);
});

it('always reopens the latest lecture chat even without saved project work', async () => {
  stubBackend({ project: { ...project, stages: [] } });
  const openChat = vi.fn();
  render(<HomeView owner="a" name="Kai" entries={[chat]} summaries={summaries} locked={false}
    openChat={openChat} startChat={vi.fn()}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect(openChat).toHaveBeenCalledWith('ch1');
  expect(screen.queryByRole('img', { name: /Thinking Path/ })).toBeNull();
});

it('keeps Continue available when the saved project cannot be read', async () => {
  browserClient.setConfig({ baseUrl: 'https://app.test' });
  vi.stubGlobal('fetch', vi.fn(() => jsonResponse({ detail: 'unavailable' }, 503)));
  const openChat = vi.fn();
  render(<HomeView owner="a" name="Kai" entries={[chat]} summaries={summaries} locked={false}
    openChat={openChat} startChat={vi.fn()}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect(openChat).toHaveBeenCalledWith('ch1');
});

it('switches horizontal tabs with arrow keys and shows recent previews', () => {
  stubBackend();
  renderHome();
  const resume = screen.getByRole('tab', { name: 'Resume' });
  fireEvent.keyDown(resume, { key: 'ArrowRight' });
  expect(screen.getByRole('tab', { name: 'Recent chats' }).getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Recent chats' }));
  expect(screen.getByText(summaries.ch1.preview!)).toBeTruthy();
  fireEvent.keyDown(document.activeElement!, { key: 'End' });
  expect(screen.getByRole('button', { name: 'Improve an idea' })).toBeTruthy();
});

it('routes pending decisions without offering a competing tool', async () => {
  stubBackend({ project: { ...project, pending: { id: 'tr', from_stage: project.current_stage,
    to_stage: 'concept_generation', rationale: 'Consider moving on.' } } });
  const onProjectAction = vi.fn();
  render(<HomeView owner="a" name="Kai" entries={[chat]} summaries={summaries} locked={false}
    openChat={vi.fn()} startChat={vi.fn()} onProjectAction={onProjectAction}/>);
  fireEvent.click(await screen.findByRole('button', { name: 'Review decision' }));
  expect(onProjectAction).toHaveBeenCalledWith('ch1', 'decision', 'problem_identification');
  expect(screen.queryByRole('button', { name: /Try a/ })).toBeNull();
});

it('ignores project data belonging to another owner or chat', async () => {
  stubBackend({ project: { ...project, owner_id: 'other' } });
  renderHome();
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  expect(screen.queryByText(/Students cross unsafely/)).toBeNull();
  expect(screen.queryByRole('img', { name: /Thinking Path/ })).toBeNull();
});

it('preserves the existing Home layout for CDE5311', () => {
  const meta = document.createElement('meta');
  meta.name = 'course-code'; meta.content = 'CDE5311'; document.head.append(meta);
  try {
    render(<HomeView owner="a" name="Kai" entries={[]} summaries={{}} locked={false}
      openChat={vi.fn()} startChat={vi.fn()}/>);
    expect(screen.getByText('Your Thinking Path has five stages')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Improve an idea' })).toBeNull();
    expect(document.querySelector('.home2300')).toBeNull();
  } finally { meta.remove(); }
});

it('opens Summary feedback and the shared tool for another stage', async () => {
  stubBackend({ project: { ...project, current_stage: 'design_specification', stages: [{
    ...project.stages[0], id: 'design_specification', label: 'Design specification',
  }] } });
  const onProjectAction = vi.fn();
  render(<HomeView owner="a" name="Kai" entries={[chat]} summaries={summaries} locked={false}
    openChat={vi.fn()} startChat={vi.fn()} onProjectAction={onProjectAction}/>);
  fireEvent.click(await screen.findByRole('button', { name: 'Review feedback' }));
  expect(onProjectAction).toHaveBeenLastCalledWith('ch1', 'feedback', 'design_specification');
  fireEvent.click(screen.getByRole('button', { name: 'Set selection criteria' }));
  expect(onProjectAction).toHaveBeenLastCalledWith('ch1', 'tool', 'design_specification');
  expect(screen.queryByText(/Strongest skill|Next to grow/)).toBeNull();
});

it('keeps milestone history folded and opens its original saved message', async () => {
  stubBackend({ project: { ...project, recaps: [{ id: 'recap', stage_id: 'problem_identification',
    stage_label: 'Problem identification', transition_id: 'tr', next_stage_id: 'concept_generation',
    next_stage_label: 'Concept generation', next_action: 'Explore alternatives.', accomplishments: 'Defined the need.',
    changes: '', gaps: [], relevant_work: [{ message_id: 'm1', preview: 'The need.' }],
    confirmed_at: '2026-12-01T00:00:00Z' }] } });
  const openChat = vi.fn();
  render(<HomeView owner="a" name="Kai" entries={[chat]} summaries={summaries} locked={false}
    openChat={openChat} startChat={vi.fn()}/>);
  await screen.findByText('Defined the need.');
  const details = screen.getByText('Project details').closest('details')!;
  expect(details.open).toBe(false);
  fireEvent.click(screen.getByText('Project details'));
  expect(screen.getByRole('combobox', { name: 'Saved milestone' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Find original message' }));
  expect(openChat).toHaveBeenCalledWith('ch1', 'm1');
});

it('uses the latest milestone evidence when the current stage has no contribution', async () => {
  stubBackend({ project: { ...project, current_stage: 'design_specification', stages: [project.stages[0], {
    ...project.stages[0], id: 'design_specification', student_work: [],
  }], recaps: [{ id: 'latest', stage_id: 'concept_generation', stage_label: 'Concept generation',
    transition_id: 'tr', next_stage_id: 'design_specification', next_stage_label: 'Design specification',
    next_action: '', accomplishments: '', changes: '', gaps: [], confirmed_at: '2026-12-01T00:00:00Z',
    relevant_work: [{ message_id: 'recent', preview: 'A recent concept for safer crossings.' }] }] } });
  renderHome();
  expect(await screen.findByText('“A recent concept for safer crossings.”')).toBeTruthy();
  expect(screen.queryByText(/Students cross unsafely/)).toBeNull();
});

it.each([['other', 'nb1'], ['a', 'other-notebook']])('hides artifacts with mismatched response scope %s/%s', async (ownerId, threadId) => {
  browserClient.setConfig({ baseUrl: 'https://app.test' });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes('/reader/session')) return jsonResponse({ owner_id: 'a' });
    if (url.endsWith('/artifacts')) return jsonResponse({ owner_id: ownerId, thread_id: threadId,
      kinds: [], artifacts: [{ id: 'private', thread_id: threadId, title: 'Private document', kind: 'notes',
        schema_version: 1, revision: 1, origin: 'editor', created_at: '', updated_at: '' }] });
    if (url.includes('/project')) return jsonResponse(project);
    return jsonResponse({}, 404);
  }));
  renderHome();
  await screen.findByText('Describe the affected people.');
  await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([input]) => (input instanceof Request ? input.url : String(input)).endsWith('/artifacts'))).toBe(true));
  expect(screen.queryByText('Private document')).toBeNull();
});

it('offers Continue and Review feedback without a concept generation tool', async () => {
  stubBackend({ project: { ...project, current_stage: 'concept_generation', stages: [{
    ...project.stages[0], id: 'concept_generation', label: 'Concept generation',
  }] } });
  const openChat = vi.fn();
  const onProjectAction = vi.fn();
  render(<HomeView owner="a" name="Kai" entries={[chat]} summaries={summaries} locked={false}
    openChat={openChat} startChat={vi.fn()} onProjectAction={onProjectAction}/>);
  fireEvent.click(await screen.findByRole('button', { name: 'Review feedback' }));
  expect(onProjectAction).toHaveBeenCalledWith('ch1', 'feedback', 'concept_generation');
  expect(Array.from(document.querySelectorAll('.fieldbook-resume-actions button')).map(button => button.textContent?.trim())).toEqual(['Continue', 'Review feedback']);
  expect(screen.queryByText(/creative matrix/i)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect(openChat).toHaveBeenCalledWith('ch1');
});
