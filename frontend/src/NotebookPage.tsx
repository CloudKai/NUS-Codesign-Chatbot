/** Notebook views: conversations, the read-only Thinking map, sources and export. */
import { useRef, useState } from 'react';
import type { ChatSummary, Notebook } from './api';
import { downloadProjectExport } from './api/client';
import { ApiError } from './api/errors';
import { Icon } from './Icon';
import { ThinkingMapView } from './ThinkingMapView';
import { relativeTime } from './HomeView';
import { originalNotebookChat, recentChats } from './notebookChats';
import { Sources } from './Sources';

interface NotebookPageProps {
  notebook: Notebook;
  entries: Notebook[];
  summaries: Record<string, ChatSummary>;
  owner: string;
  locked: boolean;
  expired: () => void;
  createChat: () => void;
  openChat: (id: string, messageId?: string) => void;
}

const views = ['Chats', 'Map', 'Sources', 'Export'] as const;

/** Render one notebook's conversations, Thinking map, sources and export. */
export function NotebookPage({ notebook, entries, summaries, owner, locked, expired,
  createChat, openChat }: NotebookPageProps) {
  const [tab, setTab] = useState<(typeof views)[number]>('Chats');
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const children = entries.filter(entry => entry.parent_notebook_id === notebook.id);
  if (summaries[notebook.id]) children.push(originalNotebookChat(notebook));
  const chats = recentChats(children, summaries).sort((a, b) => Number(b.pinned) - Number(a.pinned));
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState('');
  const [exportError, setExportError] = useState('');
  const exportController = useRef(new AbortController());

  async function downloadExport() {
    if (locked || exporting) return;
    setExporting(true); setExportError(''); setExportStatus('');
    try {
      await downloadProjectExport(notebook.id, notebook.name, [], [],
        exportController.current.signal);
      setExportStatus('Project export downloaded.');
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 0) {
        setExportError('Could not download the project export. Try again.');
      }
    } finally { setExporting(false); }
  }

  return <section className="notebook-page" aria-labelledby="folder-title">
    <header className="folder-heading">
      <h1 id="folder-title"><Icon name="folder"/><span>{notebook.name}</span></h1>
      <button className="primary folder-new-chat" disabled={locked} onClick={createChat}>
        <Icon name="plus"/> New chat in this notebook
      </button>
    </header>
    <div className="folder-tabs" role="tablist" aria-label="Notebook views">
      {views.map((view, index) => <button key={view} type="button" ref={element => { tabs.current[index] = element; }}
        id={`folder-tab-${view}`} role="tab" aria-selected={tab === view} aria-controls={`folder-panel-${view}`}
        tabIndex={tab === view ? 0 : -1} onClick={() => setTab(view)} onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? views.length - 1
            : (index + (event.key === 'ArrowLeft' ? views.length - 1 : 1)) % views.length;
          setTab(views[next]);
          tabs.current[next]?.focus();
        }}>{view}</button>)}
    </div>
    <section id="folder-panel-Chats" role="tabpanel" aria-labelledby="folder-tab-Chats" tabIndex={0} hidden={tab !== 'Chats'}>
      <div className="notebook-column">
      {chats.length ? <ul className="folder-chats">{chats.map(chat => {
        const summary = summaries[chat.id];
        const date = new Date(summary?.activity_at ?? '');
        const when = relativeTime(summary?.activity_at);
        return <li key={chat.id}><button className="folder-chat" disabled={locked} onClick={() => openChat(chat.id)}>
          <span className="folder-chat-text">
            <strong>{chat.name}{chat.pinned ? <Icon name="pin"/> : null}</strong>
            {summary?.preview ? <span className="folder-chat-preview">{summary.preview}</span> : null}
          </span>
          {when ? <time dateTime={date.toISOString()} title={date.toLocaleString()}>{when}</time> : null}
        </button></li>;
      })}</ul> : <p className="folder-empty supporting">Start a chat here to use this notebook’s shared sources.</p>}
      </div>
    </section>
    <section id="folder-panel-Map" role="tabpanel" aria-labelledby="folder-tab-Map" tabIndex={0} hidden={tab !== 'Map'}>
      <ThinkingMapView threadId={notebook.id} onOpenChat={openChat}/>
    </section>
    <section id="folder-panel-Sources" role="tabpanel" aria-labelledby="folder-tab-Sources" tabIndex={0} hidden={tab !== 'Sources'}>
      {tab === 'Sources' ? <div className="notebook-column">
        <Sources embedded thread={notebook.id} owner={owner} disabled={locked} expired={expired}/>
      </div> : null}
    </section>
    <section id="folder-panel-Export" role="tabpanel" aria-labelledby="folder-tab-Export" tabIndex={0} hidden={tab !== 'Export'}>
      {tab === 'Export' ? <div className="notebook-column">
        <p className="supporting">The export carries this notebook's conversation, summary,
          Thinking Path and cited sources.</p>
        {exportError ? <p role="alert">{exportError}</p> : null}
        {exportStatus ? <p role="status">{exportStatus}</p> : null}
        <button className="primary" disabled={locked || exporting}
          onClick={() => void downloadExport()}>
          {exporting ? 'Preparing…' : 'Download project export'}
        </button>
      </div> : null}
    </section>
  </section>;
}
