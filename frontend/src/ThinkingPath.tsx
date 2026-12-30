/** Canonical saved-work view; eligibility and next actions come only from the API. */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { Bookmark, Project, ProjectBriefResult, Stage } from './api';
import { summaryFeedback } from './summaryFeedback';
import { CriticalThinkingSkills } from './CriticalThinkingSkills';
import { ProjectBriefCard } from './ProjectBrief';
import { CoachText } from './CoachText';
import { Icon } from './Icon';
import { downloadProject } from './projectExport';
import { latestStageWork, workExcerpt } from './stageWork';
import { isStudentWork, practiceContribution, practiceExercise, practiceGeneralExercise, practiceQuestion, verbatimExcerpt, courseTools, skillExplanation, skillLevel, skillSummary, skillTip } from './coachingContent';
import { courseCodeFromDocument, isLegacyCourseCode } from './branding';

const reviewTabs = ['Progression', 'Summary', 'My work'] as const;
export type ReviewTab = (typeof reviewTabs)[number];
const tabSlug = (tab: ReviewTab) => tab.toLowerCase().replace(/\s+/g, '-');

/** Short locale date for a saved timestamp; an unreadable value shows no date rather than a wrong one. */
function shortDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date);
}

/** Show saved feedback and the explicit Thinking Path actions for this chat. */
export function ThinkingPath({ studentName, projectMode = true, project, title, disabled, act, onClose, status, children, insertScaffold, initialTab, onTabChange, bookmarks, bookmarkError, bookmarksReady, refreshBookmarks, removeStar, jumpToMessage }: {
  jumpToMessage: (id: string) => void; bookmarks: Bookmark[]; bookmarkError: string; bookmarksReady: boolean; refreshBookmarks: () => void; removeStar: (id: string) => void;
  studentName?: string;
  projectMode?: boolean;
  project: Project; title: string; disabled: boolean; insertScaffold: (text: string, switchTo?: 'project') => void; initialTab?: ReviewTab; onTabChange: (tab: ReviewTab) => void; act: (route: string, body: object) => Promise<void>;
  onClose: () => void; status: string; children: ReactNode;
}) {
  const fieldbook = courseCodeFromDocument() === 'CDE2300';
  const cde2300 = fieldbook;
  const [activeTab, setActiveTab] = useState<ReviewTab>(initialTab ?? (project.pending ? 'Progression' : fieldbook ? 'Summary' : 'Progression'));
  const summaryGroup = useId();
  const [feedbackStageId, setFeedbackStageId] = useState('');
  const [skillDimension, setSkillDimension] = useState('');
  const tabButtons = useRef<Array<HTMLButtonElement | null>>([]);
  const [opened, setOpened] = useState('');
  const [workFocus, setWorkFocus] = useState<{ id: string; n: number }>();
  const [saved, setSaved] = useState('');
  const savedTimer = useRef(0);
  // A newer project status, or a new action starting, replaces the short-lived download note.
  useEffect(() => { window.clearTimeout(savedTimer.current); setSaved(''); }, [status, disabled]);
  const current = project.stages.find(stage => stage.id === project.current_stage)!;
  const pending = project.pending;
  const destination = project.stages.find(stage => stage.id === pending?.to_stage)?.label ?? 'the next stage';
  const review = project.review;
  const recentWork = latestStageWork(current);
  const nextAction = project.hmw_evaluation_available
    ? 'Evaluate your HMW in chat or share which trade-off matters to you and why.'
    : current.next_action;
  // Only stages with real saved items earn a Stage feedback row; the default face shows no placeholders.
  const feedbackStages = project.stages.filter(stage => {
    const strengths = review?.strengths.find(group => group.stage_id === stage.id)?.items ?? [];
    const improvements = review?.improvements.find(group => group.stage_id === stage.id)?.items ?? [];
    return [...strengths, ...improvements].some(item => item.trim());
  });
  const feedbackStage = feedbackStages.find(stage => stage.id === feedbackStageId)
    ?? feedbackStages.find(stage => stage.id === current.id)
    ?? feedbackStages.at(-1);
  const [generatedBrief, setGeneratedBrief] = useState<ProjectBriefResult | null>(null);
  const downloadView = generatedBrief && review && generatedBrief.version === review.project_brief?.version
    ? { ...project, review: { ...review, project_brief: generatedBrief } } : project;
  const scores = review?.facione_scores ?? [];
  // Confirmed decisions are saved history: newest first, never a progress claim.
  const recaps = [...(project.recaps ?? [])].sort((a, b) => b.confirmed_at.localeCompare(a.confirmed_at));
  const skills = skillSummary(scores);
  const selectedSkill = scores.find(item => item.dimension === skillDimension)
    ?? scores.find(item => item.dimension === skills?.grow);
  // One saved excerpt shared by the quote, the question and the draft. Current stage first;
  // an earlier stage only when an assessed skill can use it, and always attributed then.
  const currentQuote = recentWork ? verbatimExcerpt(recentWork.text, 200) : '';
  const earlier = skills && !recentWork ? practiceContribution(project, { excludeStageId: current.id }) : null;
  const excerpt = recentWork
    ? `${currentQuote}${currentQuote.length < recentWork.text.trim().length ? '…' : ''}`
    : earlier ? `${earlier.quote}${earlier.truncated ? '…' : ''}` : '';
  const excerptId = recentWork?.message_id ?? earlier?.messageId ?? '';
  const excerptSource = recentWork ? '' : earlier?.stageLabel ?? '';
  const practicePrompt = skills ? practiceQuestion(skills.grow, excerpt ? 'saved' : 'general') : '';
  const practiceAction = skills ? (excerpt ? practiceExercise(skills.grow, excerpt) : practiceGeneralExercise(skills.grow)) : '';
  // A missing or failed brief still needs its explicit generate/retry action; an empty or preview-only brief is omitted.
  const savedBrief = review?.project_brief;
  const showBrief = Boolean(savedBrief && (savedBrief.status === 'current' ? savedBrief.brief : savedBrief.status === 'missing' || savedBrief.status === 'failed'));
  async function decide(route: string, body: object) {
    await act(route, body);
    document.getElementById('review-heading')?.focus({ preventScroll: true });
  }
  function selectTab(tab: ReviewTab, button: HTMLButtonElement) {
    if (tab === activeTab) return;
    setActiveTab(tab);
    onTabChange(tab);
    button.closest('dialog')?.scrollTo({ top: 0 });
    button.focus({ preventScroll: true });
  }

  return <section className="thinking-path">
    <div className="review-toolbar">
      <header className="review-header">
        <h2 id="review-heading" tabIndex={-1}>Review</h2>
        <div className="review-header-actions">
          {projectMode ? <button className="icon-button" aria-label="Download project summary" title="Download project summary"
            onClick={() => { downloadProject(downloadView, title); setSaved('Project summary downloaded.'); window.clearTimeout(savedTimer.current); savedTimer.current = window.setTimeout(() => setSaved(''), 4000); }}><Icon name="download"/></button> : null}
          <button className="icon-button" aria-label="Close Review" title="Close Review" onClick={onClose}><Icon name="close"/></button>
        </div>
      </header>
      {projectMode ? <div className="review-tabs" role="tablist" aria-label="Review views">
        {reviewTabs.map((tab, index) => {
          const id = tabSlug(tab);
          const selected = activeTab === tab;
          const pendingDecision = tab === 'Progression' && pending;
          return <button key={tab} ref={button => { tabButtons.current[index] = button; }}
            type="button" role="tab" id={`review-tab-${id}`} aria-controls={`review-panel-${id}`}
            aria-selected={selected} tabIndex={selected ? 0 : -1}
            aria-description={pendingDecision ? 'Stage decision pending' : undefined}
            onClick={event => selectTab(tab, event.currentTarget)}
            onKeyDown={event => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const last = reviewTabs.length - 1;
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? last : event.key === 'ArrowRight' ? (index === last ? 0 : index + 1) : (index === 0 ? last : index - 1);
              const button = tabButtons.current[next];
              if (button) selectTab(reviewTabs[next], button);
            }}>
            {tab}{pendingDecision ? <span className="decision-dot" aria-hidden="true"/> : null}
          </button>;
        })}
      </div> : null}
    </div>
    <p className="review-status supporting" role="status">{(projectMode && saved) || status}</p>
    {children}
    {projectMode ? <>
    <section id="review-panel-progression" role="tabpanel" aria-labelledby="review-tab-progression"
      hidden={activeTab !== 'Progression'} tabIndex={0}>
      {pending ? <section className="review-card recommendation-card" aria-labelledby="recommendation-title">
        <p className="hero-eyebrow">Decision needed</p>
        <h3 id="recommendation-title" className="hero-title" tabIndex={-1}>Ready for {destination}?</h3>
        <p className="next-text">{pending.rationale}</p>
        <div className="stage-actions">
          <button className="primary" disabled={disabled} onClick={() => void decide(`resolve/${encodeURIComponent(pending.id)}`, { accepted: true })}>Move to {destination}</button>
          <button disabled={disabled} onClick={() => void decide(`resolve/${encodeURIComponent(pending.id)}`, { accepted: false })}>Stay here</button>
        </div>
        {recentWork ? <p className="decision-work"><strong>Your work:</strong> {workExcerpt(recentWork.text)}</p> : null}
        {current.criteria.length ? <details className="stage-block stage-card-criteria">
          <summary>What you're confirming ({current.criteria.length})</summary>
          <ul className="stage-criteria">{current.criteria.map(item => <li key={item}>{item}</li>)}</ul>
        </details> : null}
        <p className="supporting">You stay in {current.label} until you confirm.</p>
      </section> : null}
      <section className="review-card" aria-labelledby="path-title">
        <header className="card-head">
          <span className="card-icon" aria-hidden="true"><Icon name="path"/></span>
          <h3 id="path-title">All stages</h3>
        </header>
        <ol aria-label="Thinking Path stages" className="stage-list">
          {project.stages.map((stage, index) => {
            const isCurrent = stage.id === current.id;
            const expanded = opened === stage.id;
            const count = stage.student_work.filter(item => isStudentWork(item.text)).length;
            const caption = [isCurrent ? 'Current' : stage.completed ? 'Done' : '', count ? `${count} ${count === 1 ? 'contribution' : 'contributions'}` : '']
              .filter(Boolean).join(' · ');
            return <li key={stage.id} className={isCurrent ? 'current-stage' : ''}>
              <button className="stage-row" aria-current={isCurrent ? 'step' : undefined} aria-expanded={expanded} aria-controls={`stage-work-${stage.id}`} onClick={() => setOpened(expanded ? '' : stage.id)}>
                <span className={`stage-number ${stage.completed ? 'completed' : ''}`} aria-hidden="true">{stage.completed ? <Icon name="check"/> : index + 1}</span>
                <span className="stage-label">{stage.label}{stage.completed ? <span className="sr-only"> (completed)</span> : null}
                  {caption ? <small className="stage-count">{caption}</small> : null}</span>
                <Icon name={expanded ? 'chevronDown' : 'chevronRight'}/>
              </button>
              <section hidden={!expanded} id={`stage-work-${stage.id}`} className="stage-work" aria-label={`${stage.label} saved work`}>
                {expanded ? <StageDetail bookmarkCount={bookmarks.filter(item => item.stage_id === stage.id).length} stage={stage} isCurrent={isCurrent} disabled={disabled} onUseTool={text => insertScaffold(text, 'project')} onSeeWork={() => { setActiveTab('My work'); onTabChange('My work'); setWorkFocus(value => ({ id: stage.id, n: (value?.n ?? 0) + 1 })); }}
                  onSelect={() => void decide('select-stage', { stage_id: stage.id })} onFindWork={jumpToMessage}/> : null}
              </section>
            </li>;
          })}
        </ol>
      </section>
    </section>
    <section id="review-panel-summary" role="tabpanel" aria-labelledby="review-tab-summary"
      hidden={activeTab !== 'Summary'} tabIndex={0} className="review-summary">
      {cde2300 ? <>
        <CriticalThinkingSkills scores={scores}/>
        <section className="review-card summary-feedback-list cde2300-stage-feedback" aria-labelledby="summary-feedback-title">
          <h3 id="summary-feedback-title">Stage feedback</h3>
          {project.stages.map(stage => <RestoredStageFeedback key={stage.id} stage={stage} review={review} studentName={studentName}/>)}
        </section>
      </> : <>
      <section className="review-next" aria-labelledby="review-next-step">
        <div className="review-next-card">
          <h3 id="review-next-step">Your next step</h3>
          <p className="review-next-action">{nextAction}</p>
        </div>
        {excerpt || skills ? <div className="review-practice">
          {skills ? <h4>Practise {skills.grow}</h4> : null}
          {!excerpt ? <p className="review-practice-general">General exercise for any stage.</p> : null}
          {skills ? <p className="review-practice-question">{practicePrompt}</p> : null}
          {excerpt ? <figure className="review-practice-source">
            <blockquote className="review-excerpt">{excerpt}</blockquote>
            {excerptSource ? <figcaption className="review-excerpt-source">From {excerptSource}</figcaption> : null}
          </figure> : null}
          <footer className="review-practice-actions">
            {excerpt ? <button type="button" className="review-find-message" disabled={disabled}
              onClick={() => jumpToMessage(excerptId)}>Find this message</button> : null}
            {skills ? <button type="button" className="review-practice-button" disabled={disabled}
              onClick={() => insertScaffold(practiceAction, 'project')}><Icon name="edit"/> Practice this</button> : null}
          </footer>
        </div> : null}
      </section>
      <div className="review-details">
        {showBrief || recaps.length || feedbackStages.length || skills ? <h3>Project details</h3> : null}
        {showBrief ? <details name={summaryGroup} className="review-detail" data-detail="project-brief">
          <summary><Icon name="document"/><span>Project brief</span><Icon name="chevronDown"/></summary>
          <ProjectBriefCard project={project} disabled={disabled} onSaved={setGeneratedBrief}/>
        </details> : null}
        {recaps.length ? <details name={summaryGroup} className="review-detail" data-detail="confirmed-decisions">
          <summary><Icon name="check"/><span>Confirmed decisions</span><Icon name="chevronDown"/></summary>
          <ol className="recap-list" aria-label="Confirmed stage decisions">
            {recaps.map(recap => <RecapEntry key={recap.id} recap={recap} disabled={disabled} jumpToMessage={jumpToMessage}/>)}
          </ol>
        </details> : null}
        {feedbackStage ? <details name={summaryGroup} className="review-detail" data-detail="stage-feedback">
          <summary><Icon name="chat"/><span>Stage feedback</span><Icon name="chevronDown"/></summary>
          <div className="review-feedback-panel">
            {feedbackStages.length > 1 ? <label className="review-stage-picker">
              Stage
              <select value={feedbackStage.id} onChange={event => setFeedbackStageId(event.currentTarget.value)}>
                {feedbackStages.map(stage => <option key={stage.id} value={stage.id}>{stage.label}</option>)}
              </select>
            </label> : null}
            <StageFeedback stage={feedbackStage} review={review}/>
          </div>
        </details> : null}
        {skills && selectedSkill ? <details name={summaryGroup} className="review-detail" data-detail="skills">
          <summary><Icon name="path"/><span>Critical-thinking skills</span><Icon name="chevronDown"/></summary>
          <div className="review-feedback-panel">
            <p className="review-detail-note">Feedback on your critical thinking, not a grade.</p>
            {scores.length > 1 ? <fieldset className="review-skill-picker">
              <legend className="sr-only">Skill</legend>
              {scores.map(item => <label key={item.dimension}>
                <input className="sr-only" type="radio" name={`${summaryGroup}-skill`} value={item.dimension}
                  checked={item.dimension === selectedSkill.dimension} onChange={() => setSkillDimension(item.dimension)}/>
                <span>{item.dimension}</span>
              </label>)}
            </fieldset> : null}
            <dl className="review-skill-card" data-unassessed={selectedSkill.score === null || undefined}>
              <dt>{selectedSkill.dimension}</dt>
              <dd>
                <span className="review-skill-tip">{selectedSkill.score === null ? skillExplanation(selectedSkill.dimension) : skillTip(selectedSkill.dimension, selectedSkill.score)}</span>
                <span className="review-skill-score">{selectedSkill.score === null ? 'Not yet assessed' : `${skillLevel(selectedSkill.score)} · ${selectedSkill.score}/4`}</span>
              </dd>
            </dl>
          </div>
        </details> : null}
      </div>
      </>}
    </section>
    </> : null}
    <div id="review-panel-my-work" role={projectMode ? 'tabpanel' : undefined} aria-labelledby={projectMode ? 'review-tab-my-work' : undefined}
      hidden={projectMode && activeTab !== 'My work'} tabIndex={projectMode ? 0 : undefined}>
      <MyWork project={project} groupByStage={projectMode} focus={workFocus} bookmarks={bookmarks} disabled={disabled} error={bookmarkError} ready={bookmarksReady} refresh={refreshBookmarks} removeStar={removeStar} jumpToMessage={jumpToMessage}/>
    </div>
  </section>;
}

/** One confirmed decision; every saved decision sits newest-first inside the Confirmed decisions disclosure. */
function RecapEntry({ recap, disabled, jumpToMessage }: {
  recap: NonNullable<Project['recaps']>[number]; disabled: boolean; jumpToMessage: (id: string) => void;
}) {
  const messageId = recap.relevant_work[0]?.message_id;
  return <li className="recap-entry">
    <p className="recap-head"><strong>{recap.stage_label}</strong>
      {shortDate(recap.confirmed_at) ? <time dateTime={recap.confirmed_at}>{shortDate(recap.confirmed_at)}</time> : null}</p>
    <p className="recap-next">{recap.next_action}</p>
    {messageId ? <button type="button" className="card-link" disabled={disabled}
      onClick={() => jumpToMessage(messageId)}>Find this message</button> : null}
  </li>;
}

/** Disclose saved feedback; adapt only known mock phrases and keep real comments verbatim. */
function RestoredStageFeedback({ stage, review, studentName }: { stage: Stage; review: Project['review']; studentName?: string }) {
  const [open, setOpen] = useState(false);
  const [groups, setGroups] = useState({ strengths: true, improvements: true });
  const feedback = {
    strengths: review?.strengths.find(group => group.stage_id === stage.id)?.items ?? [],
    improvements: review?.improvements.find(group => group.stage_id === stage.id)?.items ?? [],
  };
  const caption = feedback.strengths.length || feedback.improvements.length
    ? <><span className="feedback-count tone-strength">{feedback.strengths.length} going well</span>{' · '}<span className="feedback-count tone-improve">{feedback.improvements.length} to work on</span></>
    : 'No saved feedback yet';
  return <section className="stage-feedback" aria-labelledby={`summary-stage-${stage.id}`}>
    <h4><button id={`summary-stage-${stage.id}`} className="feedback-toggle" aria-label={stage.label} aria-describedby={`summary-feedback-count-${stage.id}`} aria-expanded={open}
      aria-controls={`summary-feedback-${stage.id}`} onClick={() => setOpen(value => !value)}>
      <span className="feedback-stage-label"><span>{stage.label}</span><small id={`summary-feedback-count-${stage.id}`}>{caption}</small></span><Icon name={open ? 'chevronDown' : 'chevronRight'}/>
    </button></h4>
    <div id={`summary-feedback-${stage.id}`} hidden={!open}>
      {(['strengths', 'improvements'] as const).map(field => {
        const label = field === 'strengths' ? 'Going well' : 'To work on';
        const tone = field === 'strengths' ? 'strength' : 'improve';
        const items = summaryFeedback(stage, feedback[field], field, studentName);
        const id = `summary-${field}-${stage.id}`;
        return <div className={`feedback-group feedback-group-bordered tone-${tone}`} key={field}>
          <h5><button className={`feedback-toggle journey-label tone-${tone}`} aria-expanded={groups[field]}
            aria-controls={id} onClick={() => setGroups(value => ({ ...value, [field]: !value[field] }))}>
            <span>{label}</span><Icon name={groups[field] ? 'chevronDown' : 'chevronRight'}/>
          </button></h5>
          <section id={id} hidden={!groups[field]} aria-label={`${label} in ${stage.label}`}>
            {items.length ? <ul className={`journey-points tone-${tone}`}>{items.map(item => <li key={item}>
              <Icon name={field === 'strengths' ? 'check' : 'arrow'}/><span>{item}</span>
            </li>)}</ul> : <p className="supporting">No saved {label} feedback for this stage yet.</p>}
          </section>
        </div>;
      })}
    </div>
  </section>;
}

/** One stage's saved feedback, showing only the groups that actually hold items. */
function StageFeedback({ stage, review }: { stage: Stage; review: Project['review'] }) {
  const groups = ([
    { field: 'strengths', label: 'Going well', tone: 'strength' },
    { field: 'improvements', label: 'To work on', tone: 'improve' },
  ] as const).map(group => ({
    ...group,
    items: (review?.[group.field].find(entry => entry.stage_id === stage.id)?.items ?? []).filter(item => item.trim()),
  })).filter(group => group.items.length);
  return <section className="stage-feedback" aria-label={stage.label}>
    <h4>{stage.label}</h4>
    {groups.map(group => <div className="feedback-group" key={group.field}>
      <h5 className={`journey-label tone-${group.tone}`}>{group.label}</h5>
      <ul className={`journey-points tone-${group.tone}`} aria-label={`${group.label} in ${stage.label}`}>
        {group.items.map(item => <li key={item}>
          <Icon name={group.field === 'strengths' ? 'check' : 'arrow'}/><span>{item}</span>
        </li>)}
      </ul>
    </div>)}
  </section>;
}

/** Compact stage detail: next action, a short coach summary, a link to the saved work, and course tools one tap away. */
function StageDetail({ stage, bookmarkCount, isCurrent, disabled, onSelect, onUseTool, onSeeWork, onFindWork }: { stage: Stage; bookmarkCount: number; isCurrent: boolean; disabled: boolean; onSelect: () => void; onUseTool: (text: string) => void; onSeeWork: () => void; onFindWork: (id: string) => void }) {
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const latestWork = latestStageWork(stage);
  const longSummary = stage.coach_summary.length > 220;
  const actionLabel = stage.completed ? 'Revisit' : 'Continue';
  const showTools = isCurrent || stage.selectable;
  const courseCode = courseCodeFromDocument();
  const tools = showTools ? courseTools(stage.id, courseCode) : [];
  const toolsLabel = isLegacyCourseCode(courseCode) ? 'Tools from the course' : 'General design tools';
  return <div className="stage-detail">
    <p className="stage-next">{stage.next_action}</p>
    {stage.criteria.length ? <div className="stage-block">
      <h4>What a useful deliverable looks like</h4>
      <ul className="stage-criteria">{stage.criteria.map(item => <li key={item}>{item}</li>)}</ul>
    </div> : null}
    {latestWork ? <div className="stage-block stage-latest-work">
      <h4>Your latest work for this stage</h4>
      <blockquote className="work-quote">{workExcerpt(latestWork.text)}</blockquote>
      <button type="button" className="card-link" disabled={disabled}
        onClick={() => onFindWork(latestWork.message_id)}>Find this message</button>
    </div> : null}
    {!isCurrent && !stage.selectable ? <p className="supporting">Not available yet.</p> : null}
    {!isCurrent && stage.selectable ? <button className="stage-continue" aria-label={`${actionLabel} ${stage.label}`} disabled={disabled} onClick={onSelect}>
      {actionLabel} <Icon name="chevronRight"/></button> : null}
    {stage.coach_summary ? <div className="stage-block">
      <h4>Coach summary</h4>
      <div className="stage-summary" id={`stage-summary-${stage.id}`} data-clamped={(longSummary && !summaryOpen) || undefined}><CoachText text={stage.coach_summary}/></div>
      {longSummary ? <button className="card-link" aria-expanded={summaryOpen} aria-controls={`stage-summary-${stage.id}`} onClick={() => setSummaryOpen(open => !open)}>
        {summaryOpen ? 'Show less' : 'Read more'}</button> : null}
    </div> : null}
    {bookmarkCount ? <button className="card-link stage-work-link" onClick={onSeeWork}>Starred messages · {bookmarkCount}<Icon name="chevronRight"/></button> : null}
    {tools.length ? <div className="stage-block">
      <button className="tool-toggle" aria-expanded={toolsOpen} aria-controls={`stage-tools-${stage.id}`} onClick={() => setToolsOpen(open => !open)}>
        <span>{toolsLabel}</span><small>{tools.length}</small><Icon name={toolsOpen ? 'chevronDown' : 'chevronRight'}/></button>
      <ul className="tool-list" id={`stage-tools-${stage.id}`} hidden={!toolsOpen}>{tools.map(tool => <li key={tool.label}>
        <button className="tool-chip" disabled={disabled} onClick={() => onUseTool(tool.text)}>
          {tool.label}{tool.week ? <small>{tool.week}</small> : null}</button></li>)}</ul>
    </div> : null}
  </div>;
}

/** Show explicitly starred messages, grouping by stage for Design coaching. */
function MyWork({ project, groupByStage, focus, bookmarks, disabled, error, ready, refresh, removeStar, jumpToMessage }: {
  project: Project; groupByStage: boolean; focus?: { id: string; n: number }; bookmarks: Bookmark[]; disabled: boolean;
  jumpToMessage: (id: string) => void; error: string; ready: boolean; refresh: () => void; removeStar: (id: string) => void;
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({ [project.current_stage]: true });
  useEffect(() => {
    if (!focus) return;
    setOpen(value => ({ ...value, [focus.id]: true }));
    window.requestAnimationFrame(() => document.getElementById(`bookmarks-${focus.id}`)?.scrollIntoView({ block: 'nearest' }));
  }, [focus]);
  const groups = [...project.stages.map(stage => ({ id: stage.id, label: stage.label })),
    ...(bookmarks.some(item => item.stage_id === null) ? [{ id: 'none', label: 'No stage' }] : [])];
  return <section className="review-card bookmarks" aria-labelledby="my-work-title">
    <header className="card-head"><h3 id="my-work-title">My work</h3></header>
    <p className="supporting">Star messages in Chat to keep useful ideas and coach replies here.</p>
    {error ? <p role="alert">{error} <button disabled={disabled} onClick={refresh}>Refresh bookmarks</button></p> : !ready ? <p role="status">Loading bookmarks…</p> : null}
    {!groupByStage && ready && !bookmarks.length ? <p className="supporting">No starred messages yet.</p> : null}
    {!groupByStage && bookmarks.length ? <BookmarkList label="Starred messages" entries={bookmarks} disabled={disabled}
      jumpToMessage={jumpToMessage} removeStar={removeStar}/> : null}
    {groupByStage ? groups.map(group => {
      const entries = bookmarks.filter(item => (item.stage_id ?? 'none') === group.id);
      return <section className="bookmark-group" id={`bookmarks-${group.id}`} key={group.id} aria-labelledby={`bookmark-heading-${group.id}`}>
        <h4><button id={`bookmark-heading-${group.id}`} className="bookmark-heading" aria-label={group.label} aria-describedby={`bookmark-count-${group.id}`} aria-expanded={!!open[group.id]} aria-controls={`bookmark-list-${group.id}`}
          onClick={() => setOpen(value => ({ ...value, [group.id]: !value[group.id] }))}>
          <span>{group.label}</span><small id={`bookmark-count-${group.id}`}>{entries.length} saved</small><Icon name={open[group.id] ? 'chevronDown' : 'chevronRight'}/>
        </button></h4>
        <div className="bookmark-content" id={`bookmark-list-${group.id}`} hidden={!open[group.id]}>
          {ready && !entries.length ? <p className="supporting">No starred messages in this stage yet.</p> : null}
          <BookmarkList label={`Starred messages in ${group.label}`} entries={entries} disabled={disabled}
            jumpToMessage={jumpToMessage} removeStar={removeStar}/>
        </div>
      </section>;
    }) : null}
  </section>;
}

/** Keep saved previews and their actions consistent across both Review modes. */
function BookmarkList({ label, entries, disabled, jumpToMessage, removeStar }: {
  label: string; entries: Bookmark[]; disabled: boolean; jumpToMessage: (id: string) => void; removeStar: (id: string) => void;
}) {
  return <ol className="bookmark-list" aria-label={label}>{entries.map(item => <li key={item.id} className="bookmark-entry">
    <p className="bookmark-author"><strong>{item.role === 'user' ? 'You' : 'Coach'}</strong>{item.interaction_intent === 'lecture_help' ? <span className="bookmark-mode">Lecture Help</span> : null}</p>
    <div className="bookmark-preview">{item.role === 'assistant' ? <CoachText text={item.preview} links={false}/> : item.preview}</div>
    <div className="bookmark-actions"><button className="bookmark-jump" disabled={disabled} onClick={() => jumpToMessage(item.id)}>Jump to message<Icon name="chevronRight"/></button>
      <button className="bookmark-remove" disabled={disabled} aria-label="Remove star" title="Remove star" onClick={() => removeStar(item.id)}><Icon name="star"/></button></div>
  </li>)}</ol>;
}
