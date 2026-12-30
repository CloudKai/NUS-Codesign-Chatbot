/**
 * @vitest-environment jsdom
 */
/** A dismissed coach check-in belongs to the stage it was dismissed in. */
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { Conversation, type HomeProjectAction } from './Conversation';
import { WorkspaceLayoutContext, useWorkspaceLayout } from './workspaceLayout';
import { createReaderQueryClient } from './api/queryClient';
import { browserClient } from './api/client';
import type { Page, Project, Stage } from './api';

const page: Page = {
  owner_id: 'a',
  notebook: { id: 'ch1', name: 'Crossing', kind: 'chat', parent_notebook_id: null, pinned: false },
  messages: [
    { id: 'm1', role: 'user', content: 'Older people cannot cross in time.', interaction_intent: 'project_coaching',
      citations: [], starred: false, feedback_available: false, rating: null, artifact_feedback: [] },
    { id: 'm2', role: 'assistant', content: 'Who else is affected?', interaction_intent: 'project_coaching',
      citations: [], starred: false, feedback_available: false, rating: null, artifact_feedback: [] },
  ],
  total_count: 2,
  next_cursor: null,
  conversation_revision: 1,
};

function stage(id: string, label: string, work: Stage['student_work'] = []): Stage {
  return { id, label, completed: false, selectable: true, artifact_label: label, student_work: work,
    feedback: [], coach_summary: '', decision: '', next_action: 'Describe the affected people.', criteria: [] };
}

/** Two stages, neither with saved work, so both stages earn the same "no work" check-in. */
function projectAt(currentStage: string): Project {
  return {
    owner_id: 'a',
    thread_id: 'ch1',
    current_stage: currentStage,
    stages: [stage('problem_identification', 'Problem identification'), stage('concept_generation', 'Concept generation')],
    pending: null,
    review: { summary: '', strengths: [], improvements: [], facione_scores: [] },
  };
}

function Chat({ project, homeAction, consumed, busy = false, mapMessageId }: { mapMessageId?: string; project: Project; homeAction?: HomeProjectAction; consumed?: (n: number) => void; busy?: boolean }) {
  const layout = useWorkspaceLayout();
  return <WorkspaceLayoutContext.Provider value={layout}>
    <Conversation mapMessageId={mapMessageId} homeAction={homeAction} onHomeActionConsumed={consumed} page={page} project={project} owner="a" preferredIntent="project" seededBookmarks={null}
      refresh={async () => {}} expired={() => {}} onHelp={() => {}} showStarters={false} externalBlocked={false}
      activity={() => {}} locateMessage={async () => true} busy={busy} loadEarlier={async () => {}}
      onArtifactSelectionConsumed={() => {}}/>
  </WorkspaceLayoutContext.Provider>;
}

function mount(project: Project) {
  const client = createReaderQueryClient();
  const tree = (next: Project) => <QueryClientProvider client={client}><Chat project={next}/></QueryClientProvider>;
  const view = render(tree(project));
  return { view, show: (next: Project) => view.rerender(tree(next)) };
}

afterEach(() => { cleanup(); sessionStorage.clear(); document.head.querySelectorAll('meta[name="course-code"]').forEach(node => node.remove()); });

class ResizeObserverStub { observe() {} unobserve() {} disconnect() {} }
vi.stubGlobal('ResizeObserver', ResizeObserverStub);
vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));

/** Preserve generic-layout coverage independently of the runtime CDE2300 fallback. */
function useGenericCourse() {
  const meta = document.createElement('meta');
  meta.name = 'course-code'; meta.content = 'CDE9999'; document.head.append(meta);
}

it('shows the new stage check-in after a dismissal in the previous stage', () => {
  const { show } = mount(projectAt('problem_identification'));
  expect(screen.getByLabelText('Coach check-in').textContent)
    .toContain('You haven\'t shared anything for Problem identification yet.');
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss check-in' }));
  expect(screen.queryByLabelText('Coach check-in')).toBeNull();
  // Same mount, new stage: the earlier dismissal must not hide this stage's check-in.
  show(projectAt('concept_generation'));
  expect(screen.getByLabelText('Coach check-in').textContent)
    .toContain('You haven\'t shared anything for Concept generation yet.');
  // Dismissals stay tab-scoped and keyed by stage, never shared across stages.
  expect(JSON.parse(sessionStorage.getItem('codesign-checkin:a:ch1:problem_identification') ?? '[]'))
    .toEqual(['no-work']);
});

it('keeps the stage check-in dismissed when the student returns to that stage', () => {
  const { show } = mount(projectAt('problem_identification'));
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss check-in' }));
  show(projectAt('concept_generation'));
  expect(screen.getByLabelText('Coach check-in').textContent).toContain('Concept generation');
  show(projectAt('problem_identification'));
  expect(screen.queryByLabelText('Coach check-in')).toBeNull();
});

it('shows a sent message in the transcript at once and never twice', async () => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
  const receipt = { key: 'k1', text: 'Who crosses here most often?', intent: 'project' };
  sessionStorage.setItem('codesign-mode:a:ch1', JSON.stringify({ text: '', pending: receipt, intent: 'project', attachments: [] }));
  const { show } = mount(projectAt('problem_identification'));
  const sending = screen.getByRole('article', { name: 'You, sending' });
  expect(sending.textContent).toContain('Who crosses here most often?');
  expect((document.getElementById('lecture-question') as HTMLTextAreaElement).value).toBe('');
  // The saved transcript arrives before the receipt clears: show the message once.
  page.messages.push({ id: 'm3', role: 'user', content: 'Who crosses here most often?', interaction_intent: 'project_coaching',
    citations: [], starred: false, feedback_available: false, rating: null, artifact_feedback: [] });
  try {
    show(projectAt('problem_identification'));
    expect(screen.queryByRole('article', { name: 'You, sending' })).toBeNull();
    expect(screen.getAllByText('Who crosses here most often?')).toHaveLength(1);
  } finally { page.messages.pop(); vi.unstubAllGlobals(); vi.stubGlobal('ResizeObserver', ResizeObserverStub); vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} })); }
});

function LectureChat({ project, showStarters = false, refresh = async () => {},
  page: chatPage = page, preferredIntent = 'project' }: {
  project: Project; showStarters?: boolean; refresh?: () => Promise<void>;
  page?: Page; preferredIntent?: 'project' | 'improve' | 'lecture';
}) {
  const layout = useWorkspaceLayout();
  return <WorkspaceLayoutContext.Provider value={layout}>
    <Conversation page={chatPage} project={project} owner="a" preferredIntent={preferredIntent} seededBookmarks={null}
      refresh={refresh} expired={() => {}} onHelp={() => {}} showStarters={showStarters} externalBlocked={false}
      activity={() => {}} locateMessage={async () => true} busy={false} loadEarlier={async () => {}}
      onArtifactSelectionConsumed={() => {}}/>
  </WorkspaceLayoutContext.Provider>;
}

function mountLecture(project: Project, showStarters = false,
  options: { page?: Page; preferredIntent?: 'project' | 'improve' | 'lecture' } = {}) {
  return render(<QueryClientProvider client={createReaderQueryClient()}>
    <LectureChat project={project} showStarters={showStarters} {...options}/>
  </QueryClientProvider>);
}

/** A current stage with saved work, so no check-in competes with the stage starters. */
function startedProject(overrides: Partial<Project> = {}): Project {
  const base = projectAt('problem_identification');
  return { ...base, ...overrides,
    stages: [{ ...base.stages[0], student_work: [{ message_id: 'm1', text: 'Older people cannot cross in time.' }] },
      base.stages[1]] };
}

function jsonResponse(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status,
    headers: { 'Content-Type': 'application/json' } }));
}

/** The generated client sends Request objects, so read the URL from either shape. */
function urlOf(input: RequestInfo | URL) {
  return input instanceof Request ? input.url : String(input);
}

function ndjson(events: unknown[]) {
  const bytes = new TextEncoder().encode(events.map(event => JSON.stringify(event)).join('\n'));
  return new Response(new ReadableStream({ start(controller) {
    controller.enqueue(bytes);
    controller.close();
  } }), { headers: { 'Content-Type': 'application/x-ndjson' } });
}

it('offers exactly Design coaching and Lecture help in the composer', () => {
  mountLecture(startedProject(), true);
  const group = screen.getByRole('group', { name: 'Conversation mode' });
  const radios = within(group).getAllByRole('radio') as HTMLInputElement[];
  expect(radios.map(radio => radio.value)).toEqual(['project', 'lecture']);
  expect(within(group).getByRole('radio', { name: 'Design coaching', checked: true })).toBeTruthy();
  expect(within(group).getByRole('radio', { name: 'Lecture help' })).toBeTruthy();
  expect(within(group).queryByRole('radio', { name: 'Improve my design' })).toBeNull();
});

it('switches the composer to Lecture help: its placeholder and no stage starters', () => {
  useGenericCourse();
  mountLecture(startedProject(), true);
  const field = () => document.getElementById('lecture-question') as HTMLTextAreaElement;
  expect(screen.getByRole('region', { name: 'Suggestions for this stage' })).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: 'Lecture help' }));
  expect(field().placeholder).toBe('Ask about a lecture, reading or course idea…');
  expect(screen.queryByRole('region', { name: 'Suggestions for this stage' })).toBeNull();
  expect(screen.queryByLabelText('Coach check-in')).toBeNull();
  // Back to Design coaching: the stage's own controls return.
  fireEvent.click(screen.getByRole('radio', { name: 'Design coaching' }));
  expect(field().placeholder).toBe('Share an idea or ask a question…');
  expect(screen.getByRole('region', { name: 'Suggestions for this stage' })).toBeTruthy();
});

it('hides the HMW evaluation button in Lecture help', () => {
  mountLecture(startedProject({ hmw_evaluation_available: true }));
  expect(screen.getByRole('button', { name: 'Evaluate my HMW' })).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: 'Lecture help' }));
  expect(screen.queryByRole('button', { name: 'Evaluate my HMW' })).toBeNull();
  expect(document.getElementById('lecture-question')?.getAttribute('placeholder'))
    .toBe('Ask about a lecture, reading or course idea…');
});

it('sends a Lecture help message to the lecture stream route', async () => {
  const session = { owner_id: 'a', kind: 'registered', display_name: 'Student' };
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    if (url.includes('/reader/session')) return jsonResponse(session);
    if (url.includes('/stream')) return Promise.resolve(ndjson([
      { event: 'started', thread_id: 'ch1', idempotency_key: 'k1', stage: 'problem_identification' },
      { event: 'done', turn: { response_text: 'A How Might We statement starts with a point of view.', assessment: { response_mode: 'lecture', citations: [] } } },
    ]));
    return jsonResponse({});
  });
  browserClient.setConfig({ baseUrl: 'https://app.test' });
  vi.stubGlobal('fetch', fetchMock);
  mountLecture(startedProject(), true);
  fireEvent.click(screen.getByRole('radio', { name: 'Lecture help' }));
  fireEvent.change(document.getElementById('lecture-question') as HTMLTextAreaElement,
    { target: { value: 'What makes a strong How Might We statement?' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/lecture/stream'))).toBe(true), { timeout: 4000 });
  const urls = fetchMock.mock.calls.map(([input]) => String(input));
  expect(urls.some(url => url.includes('/improve/stream') || url.includes('/project/stream'))).toBe(false);
  vi.unstubAllGlobals();
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});

it('restores a Lecture help receipt in Lecture help', () => {
  sessionStorage.setItem('codesign-mode:a:ch1', JSON.stringify({
    text: '', pending: { key: 'k1', text: 'What is a How Might We statement?', legacyLectureRoute: true }, attachments: [],
  }));
  mountLecture(startedProject(), true);
  // Sending the restored question again must stay on the lecture route.
  expect(screen.getByRole('radio', { name: 'Lecture help', checked: true })).toBeTruthy();
  expect(document.getElementById('lecture-question')?.getAttribute('placeholder'))
    .toBe('Ask about a lecture, reading or course idea…');
});

it('does not duplicate a saved message under a restored receipt after a reload', () => {
  const savedText = 'Who crosses here most often?';
  const reloaded: Page = { ...page, messages: [
    { id: 'm1', role: 'user', content: savedText, interaction_intent: 'project_coaching',
      citations: [], starred: false, feedback_available: false, rating: null, artifact_feedback: [] },
    { id: 'm2', role: 'assistant', content: 'Who else is affected?', interaction_intent: 'project_coaching',
      citations: [], starred: false, feedback_available: false, rating: null, artifact_feedback: [] },
  ], total_count: 2 };
  sessionStorage.setItem('codesign-mode:a:ch1', JSON.stringify({
    text: '', pending: { key: 'k1', text: savedText, intent: 'project' }, attachments: [],
  }));
  mountLecture(startedProject(), true, { page: reloaded });
  // The server saved this turn before the reload, so the transcript already shows it once.
  expect(screen.queryByRole('article', { name: 'You, sending' })).toBeNull();
  expect(screen.getAllByText(savedText)).toHaveLength(1);
});

it('sends a Design coaching message to the project stream route', async () => {
  const session = { owner_id: 'a', kind: 'registered', display_name: 'Student' };
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes('/reader/session')) return jsonResponse(session);
    if (url.includes('/stream')) return Promise.resolve(ndjson([
      { event: 'started', thread_id: 'ch1', idempotency_key: 'k1', stage: 'problem_identification' },
      { event: 'done', turn: { response_text: 'Who crosses here at peak times?', assessment: { response_mode: 'coaching', citations: [] } } },
    ]));
    return jsonResponse({});
  });
  browserClient.setConfig({ baseUrl: 'https://app.test' });
  vi.stubGlobal('fetch', fetchMock);
  mountLecture(startedProject(), true);
  fireEvent.change(document.getElementById('lecture-question') as HTMLTextAreaElement,
    { target: { value: 'Older people wait too long at the crossing.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => urlOf(input).includes('/project/stream'))).toBe(true), { timeout: 4000 });
  const urls = fetchMock.mock.calls.map(([input]) => urlOf(input));
  expect(urls.some(url => url.includes('/improve/stream') || url.includes('/lecture/stream'))).toBe(false);
  vi.unstubAllGlobals();
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});

it('describes the selected composer mode in one line, tied to the radio group', () => {
  mountLecture(startedProject());
  const description = () => {
    const id = screen.getByRole('group', { name: 'Conversation mode' }).getAttribute('aria-describedby');
    expect(id).toBeTruthy();
    return document.getElementById(id as string)?.textContent;
  };
  expect(description()).toBe('Work through your project. The coach may suggest moving on.');
  fireEvent.click(screen.getByRole('radio', { name: 'Lecture help' }));
  expect(description()).toBe('Answers from your course materials. Never moves your stages.');
  fireEvent.click(screen.getByRole('radio', { name: 'Design coaching' }));
  expect(description()).toBe('Work through your project. The coach may suggest moving on.');
});

it('opens a chat whose latest turn was Improve my design in Design coaching', () => {
  const improvePage: Page = { ...page, messages: [
    { id: 'm1', role: 'user', content: 'Feedback on my sign please.', interaction_intent: 'improve_design',
      citations: [], starred: false, feedback_available: false, rating: null, artifact_feedback: [] },
    { id: 'm2', role: 'assistant', content: 'Who is the sign for?', interaction_intent: 'improve_design',
      citations: [], starred: false, feedback_available: false, rating: null, artifact_feedback: [] },
  ], total_count: 2 };
  mountLecture(startedProject(), true, { page: improvePage });
  expect(screen.getByRole('radio', { name: 'Design coaching', checked: true })).toBeTruthy();
  expect(document.getElementById('lecture-question')?.getAttribute('placeholder')).toBe('Share an idea or ask a question…');
});

it('opens a saved Improve my design draft in Design coaching', () => {
  sessionStorage.setItem('codesign-mode:a:ch1', JSON.stringify({
    text: 'Feedback on my sign please', pending: null, intent: 'improve', attachments: [],
  }));
  mountLecture(startedProject(), true);
  expect(screen.getByRole('radio', { name: 'Design coaching', checked: true })).toBeTruthy();
  expect((document.getElementById('lecture-question') as HTMLTextAreaElement).value).toBe('Feedback on my sign please');
});

it('opens in Design coaching even when the stored default mode was Improve my design', () => {
  mountLecture(startedProject(), true, { preferredIntent: 'improve' });
  expect(screen.getByRole('radio', { name: 'Design coaching', checked: true })).toBeTruthy();
  expect(screen.queryByRole('radio', { name: 'Improve my design' })).toBeNull();
});

it('keeps a legacy Improve receipt and its route for recovery', () => {
  sessionStorage.setItem('codesign-mode:a:ch1', JSON.stringify({
    text: '', pending: { key: 'k1', text: 'An older improve question', intent: 'improve' }, intent: 'improve', attachments: [],
  }));
  mountLecture(startedProject(), true);
  expect(screen.getByRole('radio', { name: 'Design coaching', checked: true })).toBeTruthy();
  const stored = JSON.parse(sessionStorage.getItem('codesign-mode:a:ch1') ?? 'null');
  // The receipt is never rewritten: retry and recovery stay on the route it was sent to.
  expect(stored?.pending?.intent).toBe('improve');
  expect(stored?.pending?.key).toBe('k1');
});

it('keeps the composer area clear while a stage decision card is showing', () => {
  const decision = startedProject({
    pending: { id: 'p1', from_stage: 'problem_identification', to_stage: 'concept_generation',
      rationale: 'Your problem statement now names who is affected.' },
    hmw_evaluation_available: true,
  });
  mountLecture(decision, true);
  expect(screen.getByRole('region', { name: 'Coach recommendation' })).toBeTruthy();
  // The decision card is the prompt: no check-in and no suggestions compete with it.
  expect(screen.queryByLabelText('Coach check-in')).toBeNull();
  expect(screen.queryByRole('region', { name: 'Suggestions for this stage' })).toBeNull();
  // Evaluating the HMW stays the decision's own action, so it is still reachable.
  expect(screen.getByRole('button', { name: 'Evaluate my HMW' })).toBeTruthy();
});

it('starts a phone composer with the suggestions collapsed into one row', () => {
  useGenericCourse();
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width: 767px'),
    media: query, addEventListener() {}, removeEventListener() {} }));
  try {
    mountLecture(startedProject(), true);
    expect(screen.queryByRole('region', { name: 'Suggestions for this stage' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Show suggestions' })).toBeTruthy();
  } finally {
    vi.unstubAllGlobals();
    vi.stubGlobal('ResizeObserver', ResizeObserverStub);
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  }
});

it('clears the phone composer prompts while the student is typing, and restores them on blur', () => {
  useGenericCourse();
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width: 767px'),
    media: query, addEventListener() {}, removeEventListener() {} }));
  try {
    mountLecture(startedProject(), true);
    const field = document.getElementById('lecture-question') as HTMLTextAreaElement;
    fireEvent.click(screen.getByRole('button', { name: 'Show suggestions' }));
    expect(screen.getByRole('region', { name: 'Suggestions for this stage' })).toBeTruthy();
    fireEvent.focus(field);
    expect(screen.queryByRole('region', { name: 'Suggestions for this stage' })).toBeNull();
    fireEvent.blur(field);
    expect(screen.getByRole('region', { name: 'Suggestions for this stage' })).toBeTruthy();
  } finally {
    vi.unstubAllGlobals();
    vi.stubGlobal('ResizeObserver', ResizeObserverStub);
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  }
});

it('does not welcome a stage the student just moved into until they share something', async () => {
  browserClient.setConfig({ baseUrl: 'https://app.test' });
  const session = { owner_id: 'a', kind: 'registered', display_name: 'Student' };
  const resolved = { owner_id: 'a', thread_id: 'ch1', current_stage: 'concept_generation', stages: [],
    pending: null, review: { project_brief: { status: 'absent', version: '' }, summary: '', strengths: [], improvements: [], facione_scores: [] } };
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (url.includes('/reader/session')) return jsonResponse(session);
    if (url.includes('/resolve')) return jsonResponse(resolved);
    return jsonResponse({});
  });
  vi.stubGlobal('fetch', fetchMock);
  const decision = startedProject({
    pending: { id: 'p1', from_stage: 'problem_identification', to_stage: 'concept_generation',
      rationale: 'Your problem statement now names who is affected.' },
  });
  const client = createReaderQueryClient();
  // The refreshed project arrives through refresh, before the confirmed move is recorded.
  const moved: Project = { ...startedProject(), current_stage: 'concept_generation', pending: null };
  const tree = (next: Project, refresh: () => Promise<void>) =>
    <QueryClientProvider client={client}><LectureChat project={next} refresh={refresh}/></QueryClientProvider>;
  const view = render(tree(decision, async () => {}));
  view.rerender(tree(decision, async () => { view.rerender(tree(moved, async () => {})); }));
  fireEvent.click(screen.getByRole('button', { name: 'Move to Concept generation' }));
  await waitFor(() => expect(screen.getByRole('status', { name: 'Milestone' })).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss milestone' }));
  // The new stage has no work yet, so its no-work check-in waits for the student's first message.
  expect(screen.queryByLabelText('Coach check-in')).toBeNull();
  vi.unstubAllGlobals();
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});

function phoneMatchMedia(query: string) {
  return { matches: query.includes('max-width: 767px'), media: query,
    addEventListener() {}, removeEventListener() {} };
}

it('keeps the mode description out of the actions row while still describing the radios', () => {
  mountLecture(startedProject());
  const description = document.getElementById('mode-description');
  expect(description).toBeTruthy();
  // A flex child of the actions row overlapped the radios and stretched the composer.
  expect(description?.closest('.composer-actions')).toBeNull();
  const id = screen.getByRole('group', { name: 'Conversation mode' }).getAttribute('aria-describedby');
  expect(id).toBe('mode-description');
  expect(document.getElementById(id as string)).toBe(description);
});

it('keeps the focused phone layout through a tap inside the composer', async () => {
  useGenericCourse();
  vi.stubGlobal('matchMedia', phoneMatchMedia);
  try {
    mountLecture(startedProject(), true);
    fireEvent.click(screen.getByRole('button', { name: 'Show suggestions' }));
    const field = document.getElementById('lecture-question') as HTMLTextAreaElement;
    const chips = () => screen.queryByRole('region', { name: 'Suggestions for this stage' });
    fireEvent.focus(field);
    expect(chips()).toBeNull();
    // Tapping a control inside the composer blurs the field first: no layout jump before the tap lands.
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Attach files' }));
    fireEvent.blur(field);
    expect(chips()).toBeNull();
    await new Promise(resolve => setTimeout(resolve, 0));
    // A blur with no tap inside the form is a real dismissal.
    fireEvent.blur(field);
    expect(chips()).toBeTruthy();
  } finally {
    vi.unstubAllGlobals();
    vi.stubGlobal('ResizeObserver', ResizeObserverStub);
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  }
});

it('keeps the focused phone layout through a tap anywhere in the conversation', async () => {
  useGenericCourse();
  vi.stubGlobal('matchMedia', phoneMatchMedia);
  try {
    mountLecture(startedProject(), true);
    fireEvent.click(screen.getByRole('button', { name: 'Show suggestions' }));
    const field = document.getElementById('lecture-question') as HTMLTextAreaElement;
    const chips = () => screen.queryByRole('region', { name: 'Suggestions for this stage' });
    act(() => { field.focus(); });
    expect(chips()).toBeNull();
    // A tap on a transcript control (outside the composer form) blurs the field first.
    fireEvent.pointerDown(screen.getByRole('heading', { name: 'Crossing' }));
    act(() => { field.blur(); });
    expect(chips()).toBeNull();
    // Once that tap has landed and focus is elsewhere, the strip returns.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(chips()).toBeTruthy();
  } finally {
    vi.unstubAllGlobals();
    vi.stubGlobal('ResizeObserver', ResizeObserverStub);
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  }
});

it('hides the HMW chip under a pending decision while the phone keyboard is up', () => {
  vi.stubGlobal('matchMedia', phoneMatchMedia);
  try {
    mountLecture(startedProject({
      pending: { id: 'p1', from_stage: 'problem_identification', to_stage: 'concept_generation',
        rationale: 'Your problem statement now names who is affected.' },
      hmw_evaluation_available: true,
    }), true);
    const hmw = () => screen.queryByRole('button', { name: 'Evaluate my HMW' });
    expect(hmw()).toBeTruthy();
    const field = document.getElementById('lecture-question') as HTMLTextAreaElement;
    fireEvent.focus(field);
    expect(hmw()).toBeNull();
    fireEvent.blur(field);
    expect(hmw()).toBeTruthy();
  } finally {
    vi.unstubAllGlobals();
    vi.stubGlobal('ResizeObserver', ResizeObserverStub);
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  }
});

it('offers the editable CDE2300 sample only in an empty Design coaching chat and keeps typed drafts', () => {
  // Missing metadata uses the runtime CDE2300 fallback.
  const emptyPage = { ...page, messages: [], total_count: 0 };
  mountLecture(projectAt('problem_identification'), true, { page: emptyPage });
  expect(screen.getByText('Explore a pedestrian crossing, or start with your own observation below.')).toBeTruthy();
  const composer = screen.getByRole('textbox', { name: 'Your project contribution' }) as HTMLTextAreaElement;
  fireEvent.click(screen.getByRole('button', { name: 'Try sample project' }));
  expect(composer.value).toBe('I saw two older people wait for another green light even though there were 12 seconds left. I think they need a longer crossing time.');
  fireEvent.change(composer, { target: { value: 'My project notes.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Try sample project' }));
  expect(composer.value).toContain('My project notes.');
  expect(composer.value).toContain('I saw two older people wait for another green light even though there were 12 seconds left. I think they need a longer crossing time.');
  expect(screen.getByRole('region', { name: 'Saved conversation' }).classList.contains('fieldbook')).toBe(true);
  fireEvent.click(screen.getByRole('radio', { name: 'Lecture help' }));
  expect(screen.queryByRole('button', { name: 'Try sample project' })).toBeNull();
});

it('shows the CDE2300 stage format outside an empty composer and only inserts a draft', () => {
  const fetchMock = vi.fn((_url: unknown) => new Promise(() => {}));
  vi.stubGlobal('fetch', fetchMock);
  mountLecture(projectAt('problem_identification'), true, { page: { ...page, messages: [], total_count: 0 } });
  const action = screen.getByRole('button', { name: 'Draft my HMW' });
  expect(action.closest('form')).toBeNull();
  expect(screen.getByText('How might we … for … so that …?')).toBeTruthy();
  expect(screen.queryByLabelText('Coach check-in')).toBeNull();
  fireEvent.click(action);
  expect((document.getElementById('lecture-question') as HTMLTextAreaElement).value).toContain('for … (user)');
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/stream'))).toBe(false);
  expect(screen.queryByRole('button', { name: 'Draft my HMW' })).toBeNull();
});

it('honors the Starter prompts preference in an empty CDE2300 chat', () => {
  mountLecture(projectAt('problem_identification'), false, { page: { ...page, messages: [], total_count: 0 } });
  expect(screen.queryByRole('button', { name: 'Draft my HMW' })).toBeNull();
});

it('uses API eligibility to show evaluation instead of a normal HMW draft prompt', () => {
  mountLecture({ ...projectAt('problem_identification'), hmw_evaluation_available: true }, true,
    { page: { ...page, messages: [], total_count: 0 } });
  expect(screen.getByRole('button', { name: 'Evaluate my HMW' }).closest('.hmw-evaluation')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Draft my HMW' })).toBeNull();
  expect(screen.getByText('How might we … for … so that …?')).toBeTruthy();
});


it('keeps the CDE2300 composer draft when Summary contains only ratings and stage feedback', () => {
  Object.defineProperty(HTMLDialogElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  Object.defineProperties(HTMLDialogElement.prototype, {
    show: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
  });
  mountLecture(startedProject());
  const composer = screen.getByRole('textbox', { name: 'Your project contribution' }) as HTMLTextAreaElement;
  fireEvent.change(composer, { target: { value: 'Keep this project draft.' } });
  fireEvent.click(screen.getByRole('button', { name: /^Review/ }));
  const review = within(screen.getByRole('dialog', { name: /^Review/ }));
  fireEvent.click(review.getByRole('tab', { name: 'Summary' }));
  const summary = review.getByRole('tabpanel', { name: 'Summary' });
  expect(summary.children).toHaveLength(2);
  expect(within(summary).getByRole('region', { name: 'Facione critical-thinking skills' })).toBeTruthy();
  expect(within(summary).getByRole('heading', { name: 'Stage feedback' })).toBeTruthy();
  expect(summary.textContent).not.toMatch(/Your next step|Field notes|Confirmed decisions|Preview practice/);
  fireEvent.click(review.getByRole('tab', { name: 'Progression' }));
  expect(composer.value).toBe('Keep this project draft.');
});


it('delivers a mounted Home tool once, preserving the student draft and rejecting a stale stage', () => {
  sessionStorage.setItem('codesign-mode:a:ch1', JSON.stringify({ text: 'My own draft', pending: null, intent: 'project' }));
  const client = createReaderQueryClient();
  const consumed = vi.fn();
  const action: HomeProjectAction = { owner: 'a', id: 'ch1', action: 'tool', stageId: 'problem_identification', n: 1 };
  const tree = (homeAction?: HomeProjectAction) => <QueryClientProvider client={client}><Chat project={projectAt('problem_identification')} homeAction={homeAction} consumed={consumed}/></QueryClientProvider>;
  const view = render(tree());
  view.rerender(tree(action));
  const draft = screen.getByRole('textbox') as HTMLTextAreaElement;
  expect(draft.value).toContain('My own draft');
  expect(draft.value).toContain('How might we');
  const inserted = draft.value;
  view.rerender(tree({ ...action }));
  expect(draft.value).toBe(inserted);
  expect(consumed).toHaveBeenCalledTimes(1);
  view.rerender(tree({ ...action, n: 2, stageId: 'concept_generation' }));
  expect(draft.value).toBe(inserted);
});

it('delivers Improve on a fresh mount once without sending or losing typed text', () => {
  sessionStorage.setItem('codesign-mode:a:ch1', JSON.stringify({ text: 'Student words', pending: null, intent: 'project' }));
  const client = createReaderQueryClient();
  const action: HomeProjectAction = { owner: 'a', id: 'ch1', action: 'improve', stageId: '', n: 10 };
  const consumed = vi.fn();
  render(<QueryClientProvider client={client}><Chat project={projectAt('problem_identification')} homeAction={action} consumed={consumed}/></QueryClientProvider>);
  const draft = screen.getByRole('textbox') as HTMLTextAreaElement;
  expect(draft.value).toContain('Student words');
  expect(draft.value).toContain('My idea:');
  expect(draft.value).toContain("What I'd like feedback on:");
  expect(consumed).toHaveBeenCalledOnce();
});

it('does not consume another owner or chat Home action', () => {
  const client = createReaderQueryClient();
  const consumed = vi.fn();
  render(<QueryClientProvider client={client}><Chat project={projectAt('problem_identification')} homeAction={{ owner: 'other', id: 'ch1', action: 'improve', stageId: '', n: 1 }} consumed={consumed}/></QueryClientProvider>);
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
  expect(consumed).not.toHaveBeenCalled();
});

it.each([['feedback', 'Summary'], ['decision', 'Progression']] as const)('opens Home %s in the requested Review view without changing stage', (action, tab) => {
  sessionStorage.setItem('codesign-mode:a:ch1', JSON.stringify({ text: 'Keep this', pending: null, intent: 'lecture' }));
  const client = createReaderQueryClient();
  const project = projectAt('problem_identification');
  render(<QueryClientProvider client={client}><Chat project={project} homeAction={{ owner: 'a', id: 'ch1', action, stageId: project.current_stage, n: 1 }}/></QueryClientProvider>);
  expect(screen.getByRole('tab', { name: tab }).getAttribute('aria-selected')).toBe('true');
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Keep this');
  expect(project.current_stage).toBe('problem_identification');
});


it.each(['pending', 'evaluation', 'completed'] as const)('rejects Home tools when the project newly becomes %s', state => {
  const client = createReaderQueryClient();
  const project = projectAt('problem_identification');
  if (state === 'evaluation') project.hmw_evaluation_available = true;
  if (state === 'completed') project.stages[0].completed = true;
  if (state === 'pending') project.pending = { from_stage: 'problem_identification', to_stage: 'concept_generation', rationale: 'Ready' } as Project['pending'];
  const consumed = vi.fn();
  render(<QueryClientProvider client={client}><Chat project={project} homeAction={{ owner: 'a', id: 'ch1', action: 'tool', stageId: project.current_stage, n: 1 }} consumed={consumed}/></QueryClientProvider>);
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
  expect(consumed).toHaveBeenCalledOnce();
});

it('waits for the new-chat busy lock before inserting Improve once', () => {
  const client = createReaderQueryClient();
  const consumed = vi.fn();
  const action: HomeProjectAction = { owner: 'a', id: 'ch1', action: 'improve', stageId: '', n: 1 };
  const tree = (busy: boolean) => <QueryClientProvider client={client}><Chat project={projectAt('problem_identification')} busy={busy} homeAction={action} consumed={consumed}/></QueryClientProvider>;
  const view = render(tree(true));
  expect(consumed).not.toHaveBeenCalled();
  view.rerender(tree(false));
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toContain('My idea:');
  expect(consumed).toHaveBeenCalledOnce();
});

it('closes restored Review when Home explicitly requests an editable tool', () => {
  sessionStorage.setItem('codesign-review:a:ch1', JSON.stringify({ open: true, tab: 'Summary' }));
  sessionStorage.setItem('codesign-mode:a:ch1', JSON.stringify({ text: 'My notes', pending: null, intent: 'project' }));
  const client = createReaderQueryClient();
  render(<QueryClientProvider client={client}><Chat project={projectAt('problem_identification')} homeAction={{ owner: 'a', id: 'ch1', action: 'tool', stageId: 'problem_identification', n: 1 }}/></QueryClientProvider>);
  expect(screen.getByLabelText('Saved conversation').classList.contains('review-open')).toBe(false);
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toContain('My notes');
  expect(JSON.parse(sessionStorage.getItem('codesign-review:a:ch1') || '{}').open).toBe(false);
});


it('opens an explicit original-message link through restored Review without preventing later Review reopening', async () => {
  sessionStorage.setItem('codesign-review:a:ch1', JSON.stringify({ open: true, tab: 'Summary' }));
  const scroll = vi.fn();
  HTMLElement.prototype.scrollIntoView = scroll;
  const client = createReaderQueryClient();
  render(<QueryClientProvider client={client}><Chat project={projectAt('problem_identification')} mapMessageId="m1"/></QueryClientProvider>);
  await waitFor(() => expect(document.activeElement?.id).toBe('message-m1'));
  expect(scroll).toHaveBeenCalled();
  expect(screen.getByLabelText('Saved conversation').classList.contains('review-open')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Review' }));
  expect(screen.getByLabelText('Saved conversation').classList.contains('review-open')).toBe(true);
});
