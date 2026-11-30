/**
 * Students: the roster (searchable, sortable, filterable) beside the authorised
 * named follow-up worklist. Reads only; nothing here edits a student record.
 */
import { useMemo, useState } from 'react';
import type { FollowUpRow, StudentListItem } from '../api/types';
import { filterStudents, followUpRow, formatDay, isFollowUp, sortStudents } from '../lib/derive';
import { Panel } from '../components/Panel';
import { SearchIcon } from '../components/Icons';

/** Owner type the Chats & notebooks filter uses for a roster row. */
export type RosterOwnerType = 'student' | 'guest';

/**
 * A roster row as the staff API sends it.
 *
 * `chat_count` and `owner_type` are additive fields to the shared list row, so
 * they stay optional at this panel boundary: an absent count renders as
 * unavailable, never as a fabricated zero.
 */
export type RosterRow = StudentListItem & {
  chat_count?: number;
  owner_type?: RosterOwnerType;
};

/** The exact person a chat-count drill-down scopes Chats & notebooks to. */
export interface ChatsOwner {
  id: string;
  name: string;
  type: RosterOwnerType;
}

interface StudentsPanelProps {
  students: RosterRow[];
  total: number;
  followUp: FollowUpRow[];
  thresholdDays: number;
  hidden: boolean;
  /** Switches the shell to Chats & notebooks filtered to this exact owner. */
  onOpenChatsForUser?: (owner: ChatsOwner) => void;
}

export function StudentsPanel({
  students,
  total,
  followUp,
  thresholdDays,
  hidden,
  onOpenChatsForUser,
}: StudentsPanelProps) {
  const [query, setQuery] = useState('');
  const [onlyFollowUp, setOnlyFollowUp] = useState(false);
  const [sortMode, setSortMode] = useState<'recent' | 'name'>('recent');
  const visible = sortStudents(filterStudents(students, followUp, onlyFollowUp, query), sortMode);
  const byId = useMemo(() => new Map(followUp.map((row) => [row.id, row])), [followUp]);
  // Counts come from the roster payload itself, keyed by the public id the
  // Chats & notebooks filter also uses; the derived, sorted list only orders
  // those rows.
  const rosterById = useMemo(() => new Map(students.map((row) => [row.id, row])), [students]);
  const meta = `${visible.length} of ${students.length} loaded · ${total} in cohort`;

  return (
    <Panel
      id="students"
      title="Students"
      subtitle="Roster, saved turns, and who may benefit from a check-in."
      meta={meta}
      hidden={hidden}
      bodyClassName="grid grid-cols-[minmax(0,1fr)_280px] gap-5 max-[1080px]:grid-cols-1 max-[900px]:gap-4"
    >
      <div className="min-w-0">
        <div className="mb-3 flex flex-wrap items-center gap-[5px]">
          <label className="search-field">
            <SearchIcon />
            <span className="sr">Search students</span>
            <input
              type="search"
              placeholder="Search name or stage"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <button
            type="button"
            className="tool-btn"
            aria-pressed={onlyFollowUp}
            onClick={() => setOnlyFollowUp((value) => !value)}
          >
            Follow-up only · {followUp.length}
          </button>
          <button
            type="button"
            className="tool-btn"
            aria-label={`Sort students by ${sortMode === 'name' ? 'last active' : 'name'}`}
            onClick={() => setSortMode((value) => (value === 'recent' ? 'name' : 'recent'))}
          >
            Sort: {sortMode === 'name' ? 'Name' : 'Last active'}
          </button>
          <p role="status" className="sr">
            {visible.length} students shown.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="data-table students-table" aria-label="Students">
            <thead>
              <tr>
                <th scope="col">Student</th>
                <th scope="col">Phase</th>
                <th scope="col" className="num" title="Saved student messages">
                  Turns
                </th>
                <th scope="col" className="num" title="Selectable saved chats">
                  No. of chats
                </th>
                <th scope="col">Last active</th>
                <th scope="col">Follow-up</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((student) => {
                const flag = byId.get(student.id);
                const rosterRow = rosterById.get(student.id);
                const count = rosterRow?.chat_count;
                const ownerType = rosterRow?.owner_type;
                return (
                  <tr key={student.id}>
                    <td className="name">{student.name}</td>
                    <td data-label="Phase">
                      {student.current_stage ? (
                        <span className="phase">{student.current_stage}</span>
                      ) : (
                        <span className="muted">Not recorded</span>
                      )}
                    </td>
                    <td className="num" data-label="Turns">
                      {student.student_messages}
                    </td>
                    <td className="num" data-label="No. of chats">
                      {count === undefined || ownerType === undefined ? (
                        <span className="muted" title="Chat count not reported">
                          —
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="count"
                          style={{ minHeight: 0, border: 0 }}
                          aria-label={`View ${count} chats for ${student.name}`}
                          onClick={() =>
                            onOpenChatsForUser?.({ id: student.id, name: student.name, type: ownerType })
                          }
                        >
                          {count}
                        </button>
                      )}
                    </td>
                    <td data-label="Last active">{formatDay(student.last_active)}</td>
                    <td data-label="Follow-up">
                      {isFollowUp(student, followUp) && flag ? (
                        <span className="flag">{followUpRow(flag).daysLabel}</span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
              {visible.length === 0 ? (
                <tr>
                  <td colSpan={6} className="muted">
                    {query.trim()
                      ? 'No students match this search.'
                      : onlyFollowUp
                        ? 'No student is on the follow-up list.'
                        : 'No students are loaded.'}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>

      <aside aria-labelledby="followup-title" className="min-w-0 self-start">
        <div className="mb-[5px] flex items-baseline justify-between gap-2.5">
          <h3 id="followup-title" className="label mb-0">
            Follow-up
          </h3>
          <span className="count">{followUp.length}</span>
        </div>
        <p className="mb-1.5 text-[12px] leading-[1.45] text-ink-3">
          Last saved contribution older than {thresholdDays} days.
        </p>
        {followUp.map((row) => {
          const item = followUpRow(row);
          return (
            <details key={row.id} className="fu">
              <summary>
                <span className="fu-name">{item.name}</span>
                <span className="flag">{item.daysLabel}</span>
                <span className="chev" aria-hidden="true" />
              </summary>
              <div className="pt-[5px] text-[12.5px] leading-[1.5] text-ink-2">
                {item.reasons.map((reason) => (
                  <p key={reason}>{reason}</p>
                ))}
                {item.project ? <p className="text-ink">Latest project: {item.project}</p> : null}
                <p>Last saved contribution: {item.lastSaved}</p>
              </div>
            </details>
          );
        })}
      </aside>
    </Panel>
  );
}
