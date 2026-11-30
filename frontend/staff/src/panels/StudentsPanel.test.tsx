/**
 * Behaviour tests for the Students roster's chat-count column.
 *
 * The panel is rendered directly with roster rows as the API sends them, so
 * these cases cover the count cell, its accessible name, the drill-down
 * callback and the roster controls that must not regress.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { StudentsPanel, type RosterRow } from './StudentsPanel';

const student = (overrides: Partial<RosterRow> & Pick<RosterRow, 'id' | 'name'>): RosterRow => ({
  current_stage: 'Concept generation',
  stage_progress: 0.4,
  student_messages: 12,
  active_days: 3,
  last_active: '2026-09-13T09:00:00+08:00',
  needs_attention: [],
  ...overrides,
});

const renderRoster = (rows: RosterRow[], onOpenChatsForUser = vi.fn()) =>
  render(
    <StudentsPanel
      students={rows}
      total={rows.length}
      followUp={[]}
      thresholdDays={7}
      hidden={false}
      onOpenChatsForUser={onOpenChatsForUser}
    />,
  );

describe('students roster chat counts', () => {
  it('shows the selectable chat count for every loaded row, zero included', () => {
    renderRoster([
      student({ id: 'stu_alex', name: 'Alex Lim', chat_count: 3, owner_type: 'student' }),
      student({ id: 'stu_bea', name: 'Bea Tan', chat_count: 0, owner_type: 'student' }),
    ]);

    const table = screen.getByRole('table', { name: 'Students' });
    expect(within(table).getByRole('columnheader', { name: 'No. of chats' })).toBeTruthy();
    expect(within(table).getByRole('button', { name: 'View 3 chats for Alex Lim' })).toBeTruthy();

    const zero = within(table).getByRole('button', { name: 'View 0 chats for Bea Tan' });
    expect(zero.textContent).toBe('0');
    expect((zero as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows an unavailable count instead of a fabricated zero when the row has none', () => {
    renderRoster([student({ id: 'stu_cal', name: 'Cal Ng' })]);

    const table = screen.getByRole('table', { name: 'Students' });
    expect(within(table).queryByRole('button', { name: /chats for Cal Ng/ })).toBeNull();
    const cell = table.querySelector('td[data-label="No. of chats"]') as HTMLTableCellElement;
    expect(cell.textContent).toBe('—');
    expect(cell.querySelector('button')).toBeNull();
    expect(cell.textContent).not.toContain('0');
  });

  it('opens Chats & notebooks filtered to the exact student or guest whose count was activated', () => {
    const onOpen = vi.fn();
    renderRoster(
      [
        student({ id: 'stu_dara', name: 'Dara Silva', chat_count: 2, owner_type: 'student' }),
        student({ id: 'guest_4f2a', name: 'Guest 4f2a', chat_count: 5, owner_type: 'guest' }),
      ],
      onOpen,
    );

    fireEvent.click(screen.getByRole('button', { name: 'View 2 chats for Dara Silva' }));
    expect(onOpen).toHaveBeenLastCalledWith({ id: 'stu_dara', name: 'Dara Silva', type: 'student' });

    fireEvent.click(screen.getByRole('button', { name: 'View 5 chats for Guest 4f2a' }));
    expect(onOpen).toHaveBeenLastCalledWith({ id: 'guest_4f2a', name: 'Guest 4f2a', type: 'guest' });
  });

  it('activates a zero count for a keyboard user with a native, focusable button', () => {
    const onOpen = vi.fn();
    renderRoster([student({ id: 'stu_eve', name: 'Eve Ong', chat_count: 0, owner_type: 'student' })], onOpen);

    const zero = screen.getByRole('button', { name: 'View 0 chats for Eve Ong' });
    expect(zero.tagName).toBe('BUTTON');
    expect(zero.getAttribute('type')).toBe('button');
    expect((zero as HTMLButtonElement).disabled).toBe(false);
    expect(zero.getAttribute('tabindex')).not.toBe('-1');

    zero.focus();
    expect(document.activeElement).toBe(zero);
    fireEvent.click(zero);
    expect(onOpen).toHaveBeenCalledWith({ id: 'stu_eve', name: 'Eve Ong', type: 'student' });
  });

  it('keeps roster search, sort and the follow-up-only filter working beside the new column', () => {
    const rows = [
      student({ id: 'stu_zara', name: 'Zara Iyer', chat_count: 4, owner_type: 'student' }),
      student({ id: 'stu_ada', name: 'Ada Bell', chat_count: 0, owner_type: 'student', last_active: null }),
    ];
    render(
      <StudentsPanel
        students={rows}
        total={rows.length}
        followUp={[
          {
            id: 'stu_ada',
            name: 'Ada Bell',
            last_saved_contribution: null,
            days_since_saved: 12,
            latest_project: null,
            reasons: [{ code: 'inactive', reason: 'No saved contribution' }],
          },
        ]}
        thresholdDays={7}
        hidden={false}
        onOpenChatsForUser={vi.fn()}
      />,
    );

    const table = screen.getByRole('table', { name: 'Students' });
    const rowNames = () =>
      within(table)
        .getAllByRole('row')
        .slice(1)
        .map((row) => row.querySelector('td.name')?.textContent);
    expect(rowNames()).toEqual(['Zara Iyer', 'Ada Bell']);

    fireEvent.click(screen.getByRole('button', { name: /Follow-up only · 1/ }));
    expect(rowNames()).toEqual(['Ada Bell']);
    expect(within(table).getByRole('button', { name: 'View 0 chats for Ada Bell' })).toBeTruthy();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search students' }), {
      target: { value: 'zzz' },
    });
    const empty = within(table).getByText('No students match this search.');
    expect((empty as HTMLTableCellElement).colSpan).toBe(within(table).getAllByRole('columnheader').length);

    fireEvent.click(screen.getByRole('button', { name: /Follow-up only · 1/ }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search students' }), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sort students by name' }));

    expect(rowNames()).toEqual(['Ada Bell', 'Zara Iyer']);
    expect(within(table).getByRole('button', { name: 'View 4 chats for Zara Iyer' })).toBeTruthy();
  });
});
