/** CDE2300 Fieldbook landing page, composed entirely from saved workspace data. */
import { useId, useState } from 'react';
import type { ChatSummary, MilestoneRecapView, Notebook, Project } from './api';
import { cde2300Suggestion } from './coachingContent';
import { Icon } from './Icon';
import { StageStepper, hasProjectWork } from './StageStepper';
import './home2300.css';

const units: [Intl.RelativeTimeFormatUnit, number][] = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]];
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

/** "2 days ago" style label; empty when the time is unknown. */
export function relativeTime(iso: string | undefined, now = Date.now()) {
  const time = Date.parse(iso ?? '');
  if (!Number.isFinite(time)) return '';
  const seconds = Math.round((time - now) / 1000);
  for (const [unit, size] of units) if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit);
  return 'just now';
}

type Intent = 'project' | 'improve' | 'lecture';
type ProjectAction = 'feedback' | 'decision' | 'tool';
const actions: { intent: Intent; label: string; hint: string; icon: 'path' | 'spark' | 'book' }[] = [
  { intent: 'project', label: 'Start my design project', hint: 'Explore a problem worth solving.', icon: 'path' },
  { intent: 'improve', label: 'Improve an idea', hint: 'Get feedback on a design you already have.', icon: 'spark' },
  { intent: 'lecture', label: 'Ask a lecture question', hint: 'Get an answer from your course materials.', icon: 'book' },
];
const tabs = ['Resume', 'Recent chats', 'Start new'];
const stageNames = ['Problem identification', 'Concept generation', 'Design specification', 'Ethics & Critical Thinking', 'Reflection'];

/** Presents a compact start or resume journey without creating or changing saved work. */
export function Home2300({ name, greeting, showFullNotice, chats, summaries, project, locked, openChat,
  startChat, onProjectAction, lastShared, folderName, artifacts, notebookId, openArtifact }: {
  name: string; greeting: string; showFullNotice: boolean; chats: Notebook[];
  summaries: Record<string, ChatSummary>; project: Project | null; locked: boolean;
  openChat: (id: string, messageId?: string) => void; startChat: (intent: Intent) => void;
  onProjectAction?: (id: string, action: ProjectAction, stageId: string) => void;
  lastShared: string; folderName?: string;
  artifacts: { id: string; title: string; updated_at: string }[] | null;
  notebookId?: string; openArtifact?: (folderId: string, artifactId: string) => void;
}) {
  const [tab, setTab] = useState('Resume');
  const id = useId();
  const latest = chats[0];
  const stage = project?.stages.find(item => item.id === project.current_stage);
  const progress = project && hasProjectWork(project);
  const suggestion = progress && stage && !stage.completed && !project.pending && !project.hmw_evaluation_available
    ? cde2300Suggestion(stage.id) : undefined;
  const recaps = project?.recaps?.slice().sort((a, b) => b.confirmed_at.localeCompare(a.confirmed_at)) ?? [];
  const comments = project?.review?.improvements.find(item => item.stage_id === stage?.id)?.items ?? [];
  const start = <>
    <h2>What would you like to work on?</h2>
    <div className="fieldbook-actions">{actions.map(action => <button key={action.intent}
      aria-label={action.label} disabled={locked} onClick={() => startChat(action.intent)}>
      <Icon name={action.icon}/>
      <span><strong>{action.label}</strong>
        <small>{action.hint}</small>
      </span>
      <Icon name="chevronRight"/>
    </button>)}</div>
    <details className="fieldbook-guide"><summary>Your five-stage Thinking Path</summary>
      <ol>{stageNames.map(label => <li key={label}>{label}</li>)}</ol>
      <p className="supporting">The coach suggests when to move on. You decide.</p>
    </details>
  </>;
  return <section className="home home2300" aria-labelledby="home-title">
    {showFullNotice ? <p className="home-notice"><strong>Not graded.</strong> Use this space to develop your ideas.</p>
      : <p className="home-notice-quiet">Not graded — this space is for developing your idea.</p>}
    <div className="home-column">
      <header className="fieldbook-heading"><span className="fieldbook-kicker">Your fieldbook</span>
        <h1 id="home-title">{greeting}{name ? `, ${name}` : ''}</h1>
        {!latest ? <p className="home-lead">Bring a half-formed thought. We’ll work through it together.</p> : null}
      </header>
      {latest ? <>
        <div role="tablist" aria-label="Your workspace" className="fieldbook-tabs">{tabs.map((label, index, labels) => <button
          key={label} role="tab" id={`${id}-tab-${index}`} aria-controls={`${id}-panel`} aria-selected={tab === label}
          tabIndex={tab === label ? 0 : -1} onClick={() => setTab(label)} onKeyDown={event => {
            const positions: Record<string, number> = {
              ArrowRight: (index + 1) % labels.length,
              ArrowLeft: (index + labels.length - 1) % labels.length,
              Home: 0, End: labels.length - 1,
            };
            const next = positions[event.key] ?? -1;
            if (next >= 0) {
              event.preventDefault();
              setTab(labels[next]);
              document.getElementById(`${id}-tab-${next}`)?.focus();
            }
          }}>{label}</button>)}</div>
        <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${tabs.indexOf(tab)}`} tabIndex={0}>
          {tab === 'Start new' ? start : tab === 'Recent chats' ? <RecentChatList chats={chats} summaries={summaries} locked={locked} openChat={openChat}/> : <article aria-label="Continue where you left off" className="fieldbook-resume">
            <p className="fieldbook-meta">{folderName ? `${folderName} · ` : ''}{relativeTime(summaries[latest.id]?.activity_at)}</p>
            <h2>{latest.name}</h2>
            {progress && stage ? <StageStepper stages={project.stages} currentStage={stage.id} pending={!!project.pending} compact/> : null}
            {lastShared || summaries[latest.id]?.preview ? <p className="fieldbook-quote"><span className="continue-label">{lastShared ? 'You last shared' : 'Last conversation'}</span>{lastShared ? `“${lastShared}”` : summaries[latest.id]?.preview}</p> : null}
            {progress && stage && (project.pending?.rationale || stage.next_action) ? <p className="fieldbook-next"><span className="continue-label">To work on</span>{project.pending?.rationale || stage.next_action}</p> : null}
            <div className="fieldbook-resume-actions">
              <button className="primary" disabled={locked} onClick={() => openChat(latest.id)}>
                Continue <Icon name="chevronRight"/>
              </button>
              {progress && stage && onProjectAction ? <button disabled={locked}
                onClick={() => onProjectAction(latest.id, project.pending ? 'decision' : 'feedback', stage.id)}>
                {project.pending ? 'Review decision' : 'Review feedback'}
              </button> : null}
            </div>
            {suggestion && stage && onProjectAction ? <button className="fieldbook-tool" disabled={locked}
              onClick={() => onProjectAction(latest.id, 'tool', stage.id)}>
              <Icon name="spark"/>{suggestion.action}<Icon name="chevronRight"/>
            </button> : null}
            {recaps.length || comments.length || artifacts?.length ? <details className="fieldbook-details">
              <summary>Project details</summary>
              {recaps.length ? <MilestoneHistory recaps={recaps} locked={locked}
                openMessage={messageId => openChat(latest.id, messageId)}/> : null}
              {comments.length ? <section aria-label="Stage comments">
                <h3>Stage comments</h3>
                <ul>{comments.map((comment, index) => <li key={index}>{comment}</li>)}</ul></section> : null}
              {artifacts?.length && notebookId ? <section aria-label="Recent work">
                <h3>Recent documents</h3>
                <ul>{artifacts.map(artifact => <li key={artifact.id}><button disabled={locked || !openArtifact} onClick={() => openArtifact?.(notebookId, artifact.id)}><Icon name="document"/>{artifact.title}<time>{relativeTime(artifact.updated_at)}</time>
                </button></li>)}</ul>
              </section> : null}
            </details> : null}
          </article>}
        </div>
      </> : start}
    </div>
  </section>;
}

/** Saved chat previews and dates, with one action per row. */
function RecentChatList({ chats, summaries, locked, openChat }: {
  chats: Notebook[]; summaries: Record<string, ChatSummary>; locked: boolean; openChat: (id: string) => void;
}) {
  return <ul className="fieldbook-chat-list">{chats.slice(0, 4).map(chat => <li key={chat.id}><button disabled={locked} onClick={() => openChat(chat.id)}>
            <Icon name="chat"/>
      <span><strong>{chat.name}</strong>
        <small>{summaries[chat.id]?.preview}</small><time>{relativeTime(summaries[chat.id]?.activity_at)}</time></span>
      <Icon name="chevronRight"/>
          </button></li>)}</ul>;
}

/** One selected saved milestone and the evidence link that supports it. */
function MilestoneHistory({ recaps, locked, openMessage }: {
  recaps: MilestoneRecapView[]; locked: boolean; openMessage: (messageId: string) => void;
}) {
  const [selectedId, setSelectedId] = useState('');
  const recap = recaps.find(item => item.id === selectedId) ?? recaps[0];
  const detail = recap.accomplishments || recap.changes || (recap.gaps[0] ? `Still open: ${recap.gaps[0]}` : '');
  const messageId = recap.relevant_work[0]?.message_id;
  return <section aria-label="Milestone recap">
    <label className="fieldbook-milestone-label">
      Saved milestone
      <select aria-label="Saved milestone" value={recap.id}
        onChange={event => setSelectedId(event.target.value)}>
        {recaps.map(item => <option key={item.id} value={item.id}>
          {item.stage_label} · {new Date(item.confirmed_at).toLocaleDateString()}
        </option>)}
      </select>
    </label>
    {detail ? <p>{detail}</p> : null}
    {messageId ? <button disabled={locked} onClick={() => openMessage(messageId)}>
      Find original message
    </button> : null}
  </section>;
}
