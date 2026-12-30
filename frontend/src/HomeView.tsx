/** Welcome-back home: where the student left off, in one click. Read-only; no model calls. */
import { Home2300, relativeTime } from './Home2300';
export { relativeTime } from './Home2300';
import { courseCodeFromDocument } from './branding';
import { useEffect, useMemo, useState } from 'react';
import type { ChatSummary, Notebook, Project } from './api';
import { readProject, readArtifacts } from './api/client';
import { skillSummary } from './coachingContent';
import { Icon } from './Icon';
import { recentChats } from './notebookChats';
import { StageStepper, hasProjectWork } from './StageStepper';

const STAGE_NAMES = ['Problem identification', 'Concept generation', 'Design specification', 'Ethics & Critical Thinking', 'Reflection'];

/** Time-of-day greeting from the browser clock. */
function greeting(now: Date) {
  const hour = now.getHours();
  return hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
}

/** Increment and return the new visit count for this owner, persisted in localStorage. */
function recordNoticeVisit(owner: string): number {
  const key = `codesign-noticed:${owner}`;
  try {
    const stored = localStorage.getItem(key);
    const count = (typeof stored === 'string' ? parseInt(stored, 10) : 0) || 0;
    const next = count + 1;
    localStorage.setItem(key, String(next));
    return next;
  } catch {
    return 1;
  }
}

export function HomeView({ owner, name, entries, summaries, locked, openChat, startChat,
  openArtifact, onProjectAction }: {
  owner: string; name: string; entries: Notebook[]; summaries: Record<string, ChatSummary>; locked: boolean;
  openChat: (id: string, messageId?: string) => void; startChat: (intent: 'project' | 'improve' | 'lecture') => void;
  expired?: () => void;
  onProjectAction?: (id: string, action: 'feedback' | 'decision' | 'tool', stageId: string) => void;
  openArtifact?: (folderId: string, artifactId: string) => void;
}) {
  // Chats without a saved preview are empty or untitled drafts, so they are not worth resuming from Home.
  const chats = useMemo(() => recentChats([
    ...entries.filter(entry => entry.kind === 'chat'),
    ...entries.filter(entry => entry.kind === 'notebook'),
  ].filter(entry => summaries[entry.id]?.preview), summaries), [entries, summaries]);
  const latest = chats[0];
  const others = chats.slice(1, 4);
  const [project, setProject] = useState<Project | null>(null);
  async function loadProject(id: string, signal: AbortSignal) {
    const value = await readProject(id, signal);
    if (!signal.aborted && value.owner_id === owner && value.thread_id === id) setProject(value);
  }
  useEffect(() => {
    setProject(null);
    if (!latest) return;
    const request = new AbortController();
    loadProject(latest.id, request.signal)
      .catch(() => { /* The card still shows title, preview and time without progress. */ });
    return () => request.abort();
  }, [latest?.id, owner]);
  const folder = (chat: Notebook) => entries.find(entry => entry.id === chat.parent_notebook_id && entry.kind === 'notebook')?.name;
  const stage = project?.stages.find(item => item.id === project.current_stage);
  const skills = skillSummary(project?.review?.facione_scores ?? []);
  // The project notebook owns the persistent artifacts; everything
  // here reuses persisted summaries, timestamps and bounded list reads. No
  // model call, no fabricated progress and no activity counts as learning.
  const projectNotebookId = latest
    ? (latest.kind === 'notebook' ? latest.id : latest.parent_notebook_id ?? undefined)
    : undefined;
  const [artifacts, setArtifacts] = useState<{ id: string; title: string; updated_at: string }[] | null>(null);
  const [artifactScope, setArtifactScope] = useState('');
  useEffect(() => {
    setArtifacts(null);
    if (!projectNotebookId) return;
    const request = new AbortController();
    readArtifacts(projectNotebookId, request.signal)
      .then(list => {
        if (request.signal.aborted || list.owner_id !== owner || list.thread_id !== projectNotebookId) return;
        setArtifactScope(`${owner}:${projectNotebookId}`);
        setArtifacts(list.artifacts.slice(0, 2));
      })
      .catch(() => { /* The card still shows the chat and progress without saved work. */ });
    return () => request.abort();
  }, [projectNotebookId, owner]);
  const stageFeedback = (project?.review?.improvements ?? [])
    .find(item => item.stage_id === project?.current_stage)?.items.slice(0, 2) ?? [];
  // The most recent confirmed-milestone recap, persisted at confirmation time.
  const recap = (project?.recaps ?? [])
    .slice()
    .sort((a, b) => (a.confirmed_at < b.confirmed_at ? 1 : -1))[0] ?? null;
  // The student's own latest saved contribution, so Home shows the companion remembers their work.
  const lastShared = (() => {
    if (!project || project.owner_id !== owner || project.thread_id !== latest?.id) return '';
    if (courseCodeFromDocument() === 'CDE2300') {
      const text = stage?.student_work.at(-1)?.text.trim() || recap?.relevant_work[0]?.preview.trim() || '';
      return text.length > 160 ? `${text.slice(0, 157).trimEnd()}…` : text;
    }
    const ordered = [...project.stages].sort((a, b) => Number(b.id === project.current_stage) - Number(a.id === project.current_stage));
    const text = ordered.map(item => item.student_work[item.student_work.length - 1]?.text).find(Boolean)?.trim() ?? '';
    return text.length > 160 ? `${text.slice(0, 157).trimEnd()}…` : text;
  })();
  const when = useMemo(() => greeting(new Date()), []);

  // Track how many times the full notice has been shown; increment once per mount.
  // Uses localStorage so the count persists across sessions (not just the current tab).
  const [visitCount] = useState(() => recordNoticeVisit(owner));
  const showFullNotice = visitCount <= 3;

  if (courseCodeFromDocument() === 'CDE2300') return <Home2300
    name={name} greeting={when} showFullNotice={showFullNotice} chats={chats}
    summaries={summaries} project={project?.owner_id === owner && project.thread_id === latest?.id ? project : null}
    locked={locked} openChat={openChat} startChat={startChat} onProjectAction={onProjectAction}
    lastShared={lastShared} folderName={latest ? folder(latest) : undefined}
    artifacts={artifactScope === `${owner}:${projectNotebookId}` ? artifacts : null} notebookId={projectNotebookId} openArtifact={openArtifact}/>;

  // The not-graded notice is a pane-level reassurance, not part of the reading
  // column: it sits at the top-right of Home, above the greeting.
  return <section className="home" aria-labelledby="home-title">
    {showFullNotice
      ? <p className="home-notice">
          <strong>Not graded.</strong> This space is for developing your idea — the coach
          asks questions and helps you think; it never marks your work.
        </p>
      : <p className="home-notice-quiet">Not graded — this space is for developing your idea.</p>
    }
    <div className="home-column">
    <div className="home-head">
      <span className="welcome-mark"><Icon name="spark"/></span>
      <h1 id="home-title">{when}{name ? `, ${name}` : ''}</h1>
    </div>
    {latest ? <>
      <p className="home-lead">Pick up where you left off.</p>
      <article className="continue-card" aria-label="Continue where you left off">
        <div className="continue-meta">
          <span>{lastActive(summaries[latest.id], folder(latest))}</span>
        </div>
        <h2>{latest.name}</h2>
        {lastShared || summaries[latest.id]?.preview
          ? <p className="continue-preview">{lastShared ? <span className="continue-label">You last shared</span> : null}{lastShared ? `“${lastShared}”` : summaries[latest.id].preview}</p> : null}
        {project && stage && hasProjectWork(project) ? <div className="continue-progress">
          <StageStepper stages={project.stages} currentStage={project.current_stage} pending={!!project.pending} compact/>
          <p className="home-work-on"><span className="continue-label">To work on</span>
            {(() => {
              const pending = project.pending;
              const pendingLabel = pending
                ? project.stages.find(item => item.id === pending.to_stage)?.label ?? 'the next stage'
                : '';
              return project.pending
                ? `“${bounded(project.pending.rationale) || pendingLabel}”`
                : stage.next_action;
            })()}</p>
          <button className="primary" disabled={locked} onClick={() => openChat(latest.id)}>Continue <Icon name="chevronRight"/></button>
          {stageFeedback.length
            ? <p className="supporting">Saved feedback for this stage: {stageFeedback.join(' · ')}</p> : null}
          {skills ? <p className="supporting">Strongest skill: {skills.strongest}. Next to grow: {skills.grow}.</p> : null}
        </div> : null}
        {recap ? <section className="milestone-recap" aria-label="Milestone recap">
          <h3>Milestone: {recap.stage_label} confirmed</h3>
          {recap.accomplishments ? <p>{recap.accomplishments}</p> : null}
          {recap.changes ? <p>What changed: {recap.changes}</p> : null}
          {recap.gaps.length ? <p className="supporting">Still open: {recap.gaps.join(' · ')}</p> : null}
          <p className="supporting">Next: {recap.next_action}</p>
        </section> : null}
        {projectNotebookId ? <section className="recent-work" aria-label="Recent work">
          <h3>Recent work</h3>
          {artifacts === null ? null : artifacts.length
            ? <ul>{artifacts.map(entry => <li key={entry.id}>
                <button disabled={locked || !openArtifact}
                  onClick={() => openArtifact?.(projectNotebookId, entry.id)}>
                  <Icon name="document"/><span>{entry.title}</span>
                  <time>{relativeTime(entry.updated_at)}</time>
                </button>
              </li>)}</ul>
            : <p className="supporting">No documents yet.</p>}
        </section> : null}
      </article>
      {others.length ? <section className="recent-chats" aria-label="Other recent chats">
        <h2>Recent chats</h2>
        <ul>{others.map(chat => <li key={chat.id}><button disabled={locked} onClick={() => openChat(chat.id)}>
          <Icon name="chat"/>
          <span><strong>{chat.name}</strong>{summaries[chat.id]?.preview ? <small>{summaries[chat.id].preview}</small> : null}</span>
          <time>{relativeTime(summaries[chat.id]?.activity_at)}</time>
        </button></li>)}</ul>
      </section> : null}
    </> : <>
      <p className="home-lead">Bring a half-formed thought. We’ll work through it together.</p>
      <section className="first-run" aria-label="How the Thinking Path works">
        <h2>Your Thinking Path has five stages</h2>
        <ol>{STAGE_NAMES.map((label, index) => <li key={label}><span className="stage-number" aria-hidden="true">{index + 1}</span>{label}</li>)}</ol>
        <p className="supporting">The coach suggests when to move on. You decide.</p>
        <div className="empty-workspace-actions">
          <button className="primary" disabled={locked} onClick={() => startChat('project')}>Start my design project</button>
          <button aria-describedby="home-lecture-description" disabled={locked} onClick={() => startChat('lecture')}>Ask a lecture question</button>
        </div>
        <p id="home-lecture-description" className="supporting">Get an answer from your course materials.</p>
      </section>
    </>}
    </div>
  </section>;
}

function lastActive(summary: ChatSummary | undefined, folder: string | undefined) {
  const when = relativeTime(summary?.activity_at);
  return [when ? `Last active ${when}` : 'Your latest chat', folder ? `in ${folder}` : ''].filter(Boolean).join(' ');
}

/** Bounded AI-generated work-on text: the saved coach rationale, never re-generated on page load. */
function bounded(text: string): string {
  const trimmed = text.split(/\s+/).filter(Boolean).join(' ').trim();
  return trimmed.length > 160 ? `${trimmed.slice(0, 157).trimEnd()}…` : trimmed;
}
