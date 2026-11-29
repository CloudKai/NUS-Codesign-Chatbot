/** Staff shell. Six navigable views over an injected staff client, one lazy read per section. */
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { StaffClient } from './api/types';
import type { SessionAccount } from './api/session';
import { isStaffApiError } from './api/errors';
import { SideNav } from './components/SideNav';
import type { NavItem } from './components/SideNav';
import { TopBar } from './components/TopBar';
import {
  ParticipationIcon,
  ProgressIcon,
  ProjectsIcon,
  ResearchIcon,
  StudentsIcon,
  ThinkingIcon,
} from './components/Icons';
import { ClassProgressPanel } from './panels/ClassProgressPanel';
import { CriticalThinkingPanel } from './panels/CriticalThinkingPanel';
import { ParticipationPanel } from './panels/ParticipationPanel';
import { ProjectsPanel } from './panels/ProjectsPanel';
import { ResearchPanel } from './panels/ResearchPanel';
import { StudentsPanel } from './panels/StudentsPanel';
import { SectionStatus } from './components/SectionStatus';
import { weekRangeLabel } from './lib/derive';
import { SECTION_META } from './lib/sections';
import { VIEW_ORDER } from './lib/views';
import type { ViewId } from './lib/views';
import { useStaffSections } from './lib/useStaffSections';

export type StaffDataSource = 'synthetic' | 'live';

interface AppProps {
  client: StaffClient;
  /** Which client is wired in; controls the disclosure chrome, not the routing. */
  source?: StaffDataSource;
  /** Verified `/auth/me` account for the live entry; null for the synthetic preview. */
  account?: SessionAccount | null;
  /** Called when a staff read reports an expired session, so the shell re-bootstraps. */
  onSignedOut?: () => void;
}

type Theme = 'light' | 'dark';

export default function App({ client, source = 'synthetic', account = null, onSignedOut }: AppProps) {
  const [activeId, setActiveId] = useState<ViewId>('progress');
  const [navOpen, setNavOpen] = useState(true);
  const [theme, setTheme] = useState<Theme>(() =>
    typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  );
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const { sections, retry } = useStaffSections(client, activeId);

  const activeError = sections[activeId]?.status === 'error' ? sections[activeId].error : null;

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem('cdesk-staff-theme', theme);
    } catch {
      // A blocked storage API must not break the preview.
    }
  }, [theme]);

  useEffect(() => {
    if (!activeError || !onSignedOut) return;
    if (isStaffApiError(activeError) && activeError.kind === 'unauthorized') onSignedOut();
  }, [activeError, onSignedOut]);

  const progress = sections.progress?.status === 'ready' ? sections.progress.data : null;
  const students = sections.students?.status === 'ready' ? sections.students.data : null;
  const projects = sections.projects?.status === 'ready' ? sections.projects.data.projects : null;
  const research = sections.research?.status === 'ready' ? sections.research.data.research : null;

  const items: NavItem[] = [
    { id: 'progress', label: 'Class progress', icon: <ProgressIcon /> },
    {
      id: 'students',
      label: 'Students',
      icon: <StudentsIcon />,
      count: students ? String(students.students.total) : undefined,
    },
    {
      id: 'projects',
      label: 'Projects',
      icon: <ProjectsIcon />,
      count: projects ? String(projects.total) : undefined,
    },
    { id: 'thinking', label: 'Critical thinking', icon: <ThinkingIcon /> },
    { id: 'participation', label: 'Participation', icon: <ParticipationIcon /> },
    {
      id: 'research',
      label: 'Research',
      icon: <ResearchIcon />,
      count: research ? String(research.active_observations) : undefined,
    },
  ];

  const cohortRange = progress
    ? weekRangeLabel(progress.contributors.weeks)
    : sections.progress?.status === 'error'
      ? 'Contributor weeks unavailable'
      : 'Loading weeks…';

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const focusedIndex = tabRefs.current.findIndex((node) => node === document.activeElement);
    const current = focusedIndex === -1 ? VIEW_ORDER.indexOf(activeId) : focusedIndex;
    let next = current;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (current + 1) % VIEW_ORDER.length;
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (current - 1 + VIEW_ORDER.length) % VIEW_ORDER.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = VIEW_ORDER.length - 1;
    else return;
    event.preventDefault();
    setActiveId(VIEW_ORDER[next]);
    tabRefs.current[next]?.focus();
  };

  const isHidden = (id: ViewId) => activeId !== id;

  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <TopBar
        source={source}
        account={account}
        navOpen={navOpen}
        onToggleNav={() => setNavOpen((value) => !value)}
        theme={theme}
        onToggleTheme={() => setTheme((value) => (value === 'dark' ? 'light' : 'dark'))}
      />
      <div
        className={`grid min-h-[calc(100vh-var(--header-height))] min-w-0 ${
          navOpen ? 'grid-cols-[236px_minmax(0,1fr)] max-[900px]:block' : 'grid-cols-[minmax(0,1fr)]'
        }`}
      >
        {navOpen ? (
          <SideNav
            items={items}
            activeId={activeId}
            onSelect={(id) => setActiveId(id)}
            tabRefs={tabRefs}
            onKeyDown={onTabKeyDown}
            cohortSize={progress ? progress.overview.students : null}
            cohortRange={cohortRange}
          />
        ) : null}

        <main
          id="main"
          tabIndex={-1}
          className="flex min-w-0 flex-col gap-6 p-5 focus:outline-none max-[900px]:gap-4 max-[900px]:p-4"
        >
          {progress ? (
            <ClassProgressPanel
              overview={progress.overview}
              contributors={progress.contributors}
              hidden={isHidden('progress')}
              onOpenStudents={() => setActiveId('students')}
            />
          ) : (
            <SectionStatus
              id="progress"
              hidden={isHidden('progress')}
              state={sections.progress}
              onRetry={() => retry('progress')}
            />
          )}

          {students ? (
            <StudentsPanel
              students={students.students.students}
              total={students.students.total}
              followUp={students.followUp.rows}
              thresholdDays={students.followUp.threshold_days}
              hidden={isHidden('students')}
            />
          ) : (
            <SectionStatus
              id="students"
              hidden={isHidden('students')}
              state={sections.students}
              onRetry={() => retry('students')}
            />
          )}

          {projects ? (
            <ProjectsPanel projects={projects.rows} total={projects.total} hidden={isHidden('projects')} />
          ) : (
            <SectionStatus
              id="projects"
              hidden={isHidden('projects')}
              state={sections.projects}
              onRetry={() => retry('projects')}
            />
          )}

          {sections.thinking?.status === 'ready' ? (
            <CriticalThinkingPanel thinking={sections.thinking.data.thinking} hidden={isHidden('thinking')} />
          ) : (
            <SectionStatus
              id="thinking"
              hidden={isHidden('thinking')}
              state={sections.thinking}
              onRetry={() => retry('thinking')}
            />
          )}

          {sections.participation?.status === 'ready' ? (
            <ParticipationPanel
              engagement={sections.participation.data.engagement}
              weeks={sections.participation.data.contributors.weeks}
              promptIntents={sections.participation.data.contributors.prompt_intents ?? null}
              hidden={isHidden('participation')}
            />
          ) : (
            <SectionStatus
              id="participation"
              hidden={isHidden('participation')}
              state={sections.participation}
              onRetry={() => retry('participation')}
            />
          )}

          {sections.research?.status === 'ready' ? (
            <ResearchPanel research={sections.research.data.research} hidden={isHidden('research')} />
          ) : (
            <SectionStatus
              id="research"
              hidden={isHidden('research')}
              state={sections.research}
              onRetry={() => retry('research')}
            />
          )}
        </main>
      </div>
    </>
  );
}
