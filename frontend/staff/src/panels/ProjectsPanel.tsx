/** Projects: the recorded stage and most recent saved work for each project unit. */
import { useMemo, useState } from 'react';
import type { ProjectRow } from '../api/types';
import { formatDay } from '../lib/derive';
import { Panel } from '../components/Panel';
import './panels.css';

interface ProjectsPanelProps {
  projects: ProjectRow[];
  total: number;
  hidden: boolean;
}

/** Parse a saved timestamp for ordering; unknown or unparsable values sort last. */
function savedTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

export function ProjectsPanel({ projects, total, hidden }: ProjectsPanelProps) {
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  // The API returns newest first; enforce that order for the page actually loaded.
  const ordered = useMemo(
    () =>
      [...projects].sort((a, b) => {
        const aTime = savedTime(a.last_saved_contribution);
        const bTime = savedTime(b.last_saved_contribution);
        if (aTime === null && bTime === null) {
          return a.title.localeCompare(b.title);
        }
        if (aTime === null) return 1;
        if (bTime === null) return -1;
        return bTime - aTime;
      }),
    [projects],
  );
  const rows = useMemo(
    () => (needle ? ordered.filter((project) => project.title.toLowerCase().includes(needle)) : ordered),
    [ordered, needle],
  );
  const loaded = projects.length;
  const partialPage = total > loaded;

  return (
    <Panel
      id="projects"
      title="Projects"
      subtitle="Each project's recorded stage and most recent saved work."
      meta={`${total} ${total === 1 ? 'project' : 'projects'}`}
      hidden={hidden}
      bodyClassName="flex flex-col gap-5 max-[900px]:gap-4"
    >
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2.5">
        <label className="flex w-full max-w-[280px] flex-col gap-[5px] max-[640px]:max-w-none">
          <span className="sr-only">{partialPage ? 'Search loaded projects' : 'Search projects'}</span>
          <input
            type="search"
            role="searchbox"
            aria-label={partialPage ? 'Search loaded projects' : 'Search projects'}
            placeholder={partialPage ? 'Search loaded projects' : 'Search projects'}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="lp-search"
          />
        </label>
        {needle ? (
          <div className="flex items-baseline gap-2.5">
            <span className="lp-count" role="status" aria-live="polite">
              {rows.length === 1 ? '1 match' : `${rows.length} matches`}
            </span>
            {partialPage ? <span className="lp-sub">of {loaded} loaded rows</span> : null}
            <button type="button" className="lp-link" onClick={() => setQuery('')}>
              Clear search
            </button>
          </div>
        ) : (
          <span className="lp-sub">
            {partialPage ? `Showing ${loaded} of ${total} · search covers these rows` : 'Newest first'}
          </span>
        )}
      </div>

      <div className="min-w-0">
        <table className="lp-table" aria-label="Projects">
          <colgroup>
            <col className="lp-col-project" />
            <col className="lp-col-stage" />
            <col className="lp-col-saved" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Project</th>
              <th scope="col">Stage</th>
              <th scope="col">Saved on</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.notebook_id}>
                <td>
                  <span className="lp-project">{row.title}</span>
                </td>
                <td>
                  {row.current_stage ? (
                    <span className="lp-stage">{row.current_stage}</span>
                  ) : (
                    <span className="lp-muted">Not recorded</span>
                  )}
                </td>
                <td>
                  {row.last_saved_contribution ? (
                    <span className="lp-date">{formatDay(row.last_saved_contribution)}</span>
                  ) : (
                    <span className="lp-muted">No saved date</span>
                  )}
                </td>
              </tr>
            ))}
            {rows.length === 0 ? (
              <tr>
                <td colSpan={3} className="lp-empty-cell">
                  {query.trim()
                    ? `No projects match “${query.trim()}”.`
                    : 'No projects with saved work yet.'}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      <div className="flex flex-col gap-[5px]">
        <p className="lp-note">A stage changes only after the team confirms it in the student view.</p>
      </div>
    </Panel>
  );
}
