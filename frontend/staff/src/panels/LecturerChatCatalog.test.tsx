/**
 * Lecturer chat catalog contract tests.
 *
 * Each case renders the isolated catalog with the exact wire shapes the
 * professor catalog and notebook-chats reads return, so the assertions are
 * about what a lecturer sees and activates rather than component internals.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  LecturerChatCatalog,
  type ChatCatalogRow,
  type LecturerChatCatalogProps,
  type NotebookChatRow,
  type NotebookChatsResponse,
} from './LecturerChatCatalog';

const STUDENT_OWNER = { id: 's-03', name: 'Alex Tan', type: 'student' as const };
const GUEST_OWNER = { id: 'guest_0123456789abcdef0123', name: 'Guest 0123', type: 'guest' as const };

const NOTEBOOK: ChatCatalogRow = {
  id: 'n-1',
  kind: 'notebook',
  title: 'Bus stop',
  owner_id: STUDENT_OWNER.id,
  owner_name: STUDENT_OWNER.name,
  owner_type: 'student',
  last_active: '2026-09-13T09:20:00+00:00',
  chat_count: 3,
  current_stage: null,
};

const STANDALONE: ChatCatalogRow = {
  id: 'c-2',
  kind: 'standalone',
  title: 'Clinic waiting room',
  owner_id: GUEST_OWNER.id,
  owner_name: GUEST_OWNER.name,
  owner_type: 'guest',
  last_active: '2026-09-12T06:00:00+00:00',
  chat_count: 1,
  current_stage: 'Concept generation',
};

const ROWS: ChatCatalogRow[] = [NOTEBOOK, STANDALONE];

const ORIGINAL_CHAT: NotebookChatRow = {
  id: 'n-1',
  title: 'Bus stop',
  current_stage: 'Design specification',
  last_active: '2026-09-13T09:20:00+00:00',
  is_original: true,
};

const LINKED_CHAT: NotebookChatRow = {
  id: 'c-1',
  title: 'Shelter layout',
  current_stage: 'Concept generation',
  last_active: '2026-09-12T08:00:00+00:00',
  is_original: false,
};

const CHILD_PAGE: NotebookChatsResponse = {
  rows: [ORIGINAL_CHAT, LINKED_CHAT],
  total: 2,
  page: 1,
  page_size: 25,
  page_count: 1,
};

const NOTEBOOK_2: ChatCatalogRow = {
  id: 'n-2',
  kind: 'notebook',
  title: 'Night-market wayfinding',
  owner_id: 's-04',
  owner_name: 'Priya Nair',
  owner_type: 'student',
  last_active: '2026-09-11T04:00:00+00:00',
  chat_count: 1,
  current_stage: null,
};

const NOTEBOOK_2_CHAT: NotebookChatRow = {
  id: 'c-4',
  title: 'Stall signage',
  current_stage: 'Reflection',
  last_active: '2026-09-11T04:00:00+00:00',
  is_original: false,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderCatalog(overrides: Partial<LecturerChatCatalogProps> = {}) {
  const props: LecturerChatCatalogProps = {
    rows: ROWS,
    total: ROWS.length,
    page: 1,
    pageCount: 1,
    search: '',
    hidden: false,
    onSearchChange: vi.fn(),
    onPageChange: vi.fn(),
    loadNotebookChats: vi.fn(async () => CHILD_PAGE),
    onOpenChat: vi.fn(),
    onOpenNotebookReview: vi.fn(),
    ...overrides,
  };
  render(<LecturerChatCatalog {...props} />);
  return props;
}

const catalogList = () => screen.getByRole('list', { name: 'Chats and notebooks' });
const topLevelRows = () => within(catalogList()).getAllByRole('listitem');

describe('catalog rows', () => {
  it('lists each notebook folder and standalone chat with owner, chats or stage, and last activity', () => {
    renderCatalog();

    expect(topLevelRows()).toHaveLength(2);

    const notebookRow = topLevelRows()[0];
    expect(within(notebookRow).getByText('Bus stop')).toBeTruthy();
    expect(within(notebookRow).getByText('Alex Tan')).toBeTruthy();
    expect(within(notebookRow).getByText('Student')).toBeTruthy();
    expect(within(notebookRow).getByText('3 chats')).toBeTruthy();
    expect(within(notebookRow).getByText('13 Sep')).toBeTruthy();

    const standaloneRow = topLevelRows()[1];
    expect(within(standaloneRow).getByText('Clinic waiting room')).toBeTruthy();
    expect(within(standaloneRow).getByText('Guest 0123')).toBeTruthy();
    expect(within(standaloneRow).getByText('Guest')).toBeTruthy();
    expect(within(standaloneRow).getByText('Concept generation')).toBeTruthy();
    expect(within(standaloneRow).getByText('12 Sep')).toBeTruthy();
  });

  it('marks a chat without a recorded stage instead of inventing one', () => {
    renderCatalog({ rows: [{ ...STANDALONE, current_stage: null }], total: 1 });

    expect(screen.getByText('Not recorded')).toBeTruthy();
  });

  it('keeps a guest under the API pseudonym and never prints a raw guest id', () => {
    renderCatalog();

    expect(screen.getByText('Guest 0123')).toBeTruthy();
    expect(document.body.textContent).not.toContain(GUEST_OWNER.id);
    expect(document.body.textContent).not.toMatch(/guest:/i);
  });
});

describe('catalog empty states', () => {
  it('reads as verified empty when no chat or notebook is saved', () => {
    renderCatalog({ rows: [], total: 0 });

    expect(screen.getByText('No chats or notebooks yet.')).toBeTruthy();
  });

  it('names the scoped person when their catalog is empty', () => {
    renderCatalog({ rows: [], total: 0, ownerFilter: { ...STUDENT_OWNER } });

    expect(screen.getByText('No chats or notebooks for Alex Tan.')).toBeTruthy();
  });

  it('distinguishes a title search with no match from a genuinely empty catalog', () => {
    renderCatalog({ rows: [], total: 0, search: 'zebra' });

    expect(screen.getByText('No chats or notebooks match “zebra”.')).toBeTruthy();
    expect(screen.queryByText('No chats or notebooks yet.')).toBeNull();
  });
});

describe('opening chats and notebook folders', () => {
  it('opens a standalone chat directly from its row', () => {
    const props = renderCatalog();

    fireEvent.click(screen.getByRole('button', { name: /Open chat: Clinic waiting room/ }));

    expect(props.onOpenChat).toHaveBeenCalledTimes(1);
    expect(props.onOpenChat).toHaveBeenCalledWith({
      ownerId: GUEST_OWNER.id,
      chatId: STANDALONE.id,
      title: 'Clinic waiting room',
      ownerName: GUEST_OWNER.name,
      ownerType: 'guest',
      notebookTitle: null,
      currentStage: 'Concept generation',
    });
  });

  it('expands a notebook as a disclosure that lazily loads its chats as a bullet list', async () => {
    const loadNotebookChats = vi.fn(async () => CHILD_PAGE);
    const props = renderCatalog({ loadNotebookChats });

    const toggle = screen.getByRole('button', { name: /Notebook: Bus stop/ });
    const panelId = toggle.getAttribute('aria-controls');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(panelId).toBeTruthy();
    expect(document.getElementById(panelId as string)?.hasAttribute('hidden')).toBe(true);

    fireEvent.click(toggle);

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(loadNotebookChats).toHaveBeenCalledTimes(1);
    expect(loadNotebookChats).toHaveBeenCalledWith({
      ownerId: STUDENT_OWNER.id,
      notebookId: NOTEBOOK.id,
      page: 1,
    });

    const panel = document.getElementById(panelId as string) as HTMLElement;
    const chats = await within(panel).findByRole('list', { name: 'Chats in Bus stop' });
    const items = within(chats).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(within(items[0]).getByText('Bus stop')).toBeTruthy();
    expect(within(items[0]).getByText('Original chat')).toBeTruthy();
    expect(within(items[0]).getByText('Design specification')).toBeTruthy();
    expect(within(items[1]).getByText('Shelter layout')).toBeTruthy();
    expect(within(items[1]).getByText('Concept generation')).toBeTruthy();

    fireEvent.click(within(items[1]).getByRole('button', { name: /Open chat: Shelter layout/ }));
    expect(props.onOpenChat).toHaveBeenCalledWith({
      ownerId: STUDENT_OWNER.id,
      chatId: LINKED_CHAT.id,
      title: 'Shelter layout',
      ownerName: STUDENT_OWNER.name,
      ownerType: 'student',
      notebookTitle: 'Bus stop',
      currentStage: 'Concept generation',
    });
  });

  it('keeps one notebook open at a time', async () => {
    const loadNotebookChats = vi.fn(async ({ notebookId }: { notebookId: string }) =>
      notebookId === NOTEBOOK_2.id
        ? { rows: [NOTEBOOK_2_CHAT], total: 1, page: 1, page_size: 25, page_count: 1 }
        : CHILD_PAGE,
    );
    renderCatalog({ rows: [NOTEBOOK, NOTEBOOK_2], total: 2, loadNotebookChats });

    fireEvent.click(screen.getByRole('button', { name: /Notebook: Bus stop/ }));
    expect(await screen.findByText('Shelter layout')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Notebook: Night-market wayfinding/ }));
    expect(await screen.findByText('Stall signage')).toBeTruthy();
    expect(screen.queryByText('Shelter layout')).toBeNull();
    expect(screen.getByRole('button', { name: /Notebook: Bus stop/ }).getAttribute('aria-expanded')).toBe('false');
  });

  it('exposes a notebook review button that does not depend on a chat being open', () => {
    const loadNotebookChats = vi.fn(async () => CHILD_PAGE);
    const props = renderCatalog({ loadNotebookChats });

    const review = screen.getByRole('button', { name: 'Notebook review: Bus stop' });
    expect(screen.getByRole('button', { name: /Notebook: Bus stop/ }).getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(review);

    expect(props.onOpenNotebookReview).toHaveBeenCalledWith({
      ownerId: STUDENT_OWNER.id,
      notebookId: NOTEBOOK.id,
      title: 'Bus stop',
    });
    expect(loadNotebookChats).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Notebook: Bus stop/ }).getAttribute('aria-expanded')).toBe('false');
  });

  it('says No chats yet for a real notebook with no selectable chats', async () => {
    renderCatalog({
      loadNotebookChats: vi.fn(async () => ({ rows: [], total: 0, page: 1, page_size: 25, page_count: 1 })),
    });

    fireEvent.click(screen.getByRole('button', { name: /Notebook: Bus stop/ }));

    expect(await screen.findByText('No chats yet')).toBeTruthy();
  });

  it('reports a failed notebook read with a retry scoped to that folder', async () => {
    const loadNotebookChats = vi
      .fn<LecturerChatCatalogProps['loadNotebookChats']>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(CHILD_PAGE);
    renderCatalog({ loadNotebookChats });

    fireEvent.click(screen.getByRole('button', { name: /Notebook: Bus stop/ }));

    expect(await screen.findByText('Chats didn’t load.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading chats in Bus stop' }));

    expect(await screen.findByText('Shelter layout')).toBeTruthy();
    expect(loadNotebookChats).toHaveBeenCalledTimes(2);
    expect(loadNotebookChats).toHaveBeenLastCalledWith({
      ownerId: STUDENT_OWNER.id,
      notebookId: NOTEBOOK.id,
      page: 1,
    });
  });

  it('ignores a notebook response that arrives after the folder closed', async () => {
    const pending = deferred<NotebookChatsResponse>();
    renderCatalog({ loadNotebookChats: vi.fn(() => pending.promise) });

    const toggle = screen.getByRole('button', { name: /Notebook: Bus stop/ });
    fireEvent.click(toggle);
    expect(screen.getByText('Loading chats…')).toBeTruthy();
    fireEvent.click(toggle);

    await act(async () => {
      pending.resolve(CHILD_PAGE);
      await pending.promise;
    });

    expect(screen.queryByText('Shelter layout')).toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('owner filter and title search', () => {
  it('shows the active owner scope with an accessible clear action', () => {
    const onClearOwnerFilter = vi.fn();
    renderCatalog({ ownerFilter: { ...STUDENT_OWNER }, onClearOwnerFilter });

    const chip = screen.getByRole('group', { name: 'Active user filter' });
    expect(chip.textContent).toContain('Alex Tan');
    expect(chip.textContent).toContain('Student');

    fireEvent.click(screen.getByRole('button', { name: 'Clear user filter' }));
    expect(onClearOwnerFilter).toHaveBeenCalledTimes(1);
  });

  it('omits the scope chip when the catalog is unfiltered', () => {
    renderCatalog();

    expect(screen.queryByRole('group', { name: 'Active user filter' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Clear user filter' })).toBeNull();
  });

  it('reports typed title search to the shell without filtering the loaded page itself', () => {
    const onSearchChange = vi.fn();
    renderCatalog({ search: '', onSearchChange });

    const input = screen.getByRole('searchbox', { name: 'Search chats and notebooks' }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'bus' } });

    expect(onSearchChange).toHaveBeenCalledWith('bus');
    expect(input.value).toBe('');
    expect(topLevelRows()).toHaveLength(2);
  });

  it('states the server match total and clears the title search', () => {
    const onSearchChange = vi.fn();
    renderCatalog({ search: 'bus', total: 2, onSearchChange });

    expect(screen.getByText('2 matches')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(onSearchChange).toHaveBeenCalledWith('');
  });
});

describe('catalog pagination', () => {
  it('shows the current server page and moves one page at a time', () => {
    const onPageChange = vi.fn();
    renderCatalog({ page: 2, pageCount: 3, total: 51, onPageChange });

    expect(screen.getByText('Page 2 of 3')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
    expect(onPageChange).toHaveBeenLastCalledWith(1);

    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(onPageChange).toHaveBeenLastCalledWith(3);
  });

  it('disables previous on the first page and next on the last page', () => {
    const { unmount } = render(
      <LecturerChatCatalog
        rows={ROWS}
        total={51}
        page={1}
        pageCount={3}
        hidden={false}
        search=""
        onSearchChange={() => {}}
        onPageChange={() => {}}
        loadNotebookChats={async () => CHILD_PAGE}
        onOpenChat={() => {}}
        onOpenNotebookReview={() => {}}
      />,
    );
    expect((screen.getByRole('button', { name: 'Previous page' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Next page' }) as HTMLButtonElement).disabled).toBe(false);
    unmount();

    renderCatalog({ page: 3, pageCount: 3, total: 51 });
    expect((screen.getByRole('button', { name: 'Previous page' }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: 'Next page' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows no pager when the catalog is one page', () => {
    renderCatalog({ page: 1, pageCount: 1 });

    expect(screen.queryByRole('button', { name: 'Previous page' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Next page' })).toBeNull();
  });
});

describe('catalog read states', () => {
  it('keeps the toolbar mounted while loading and does not show the previous rows', () => {
    renderCatalog({ status: 'loading', page: 2, pageCount: 3, total: 51 });

    expect(screen.getByRole('searchbox', { name: 'Search chats and notebooks' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeTruthy();
    expect(screen.getByText('Loading chats…')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Chats and notebooks' })).toBeNull();
    expect(screen.queryByText('Bus stop')).toBeNull();
  });

  it('reports a failed catalog read with a retry and keeps the toolbar mounted', () => {
    const onRetryCatalog = vi.fn();
    renderCatalog({ status: 'error', onRetryCatalog });

    expect(screen.getByText('Chats didn’t load.')).toBeTruthy();
    expect(screen.getByRole('searchbox', { name: 'Search chats and notebooks' })).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Chats and notebooks' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry loading chats' }));
    expect(onRetryCatalog).toHaveBeenCalledTimes(1);
  });

  it('hides rows that answer a different owner scope', () => {
    renderCatalog({
      ownerFilter: { id: 's-04', name: 'Priya Nair', type: 'student' },
      dataScope: { owner_id: STUDENT_OWNER.id, search: '', page: 1 },
    });

    expect(screen.getByText('Loading chats…')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Chats and notebooks' })).toBeNull();
    expect(screen.queryByText('Bus stop')).toBeNull();
  });

  it('closes an open folder when the owner or title search changes', async () => {
    const element = (search: string) => (
      <LecturerChatCatalog
        rows={ROWS}
        total={ROWS.length}
        page={1}
        pageCount={1}
        hidden={false}
        search={search}
        onSearchChange={() => {}}
        onPageChange={() => {}}
        loadNotebookChats={async () => CHILD_PAGE}
        onOpenChat={() => {}}
        onOpenNotebookReview={() => {}}
      />
    );
    const { rerender } = render(element(''));

    fireEvent.click(screen.getByRole('button', { name: /Notebook: Bus stop/ }));
    expect(await screen.findByText('Shelter layout')).toBeTruthy();

    rerender(element('clinic'));
    expect(screen.getByRole('button', { name: /Notebook: Bus stop/ }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Shelter layout')).toBeNull();
  });
});

describe('notebook chat pagination', () => {
  it('pages the open folder through its own chat envelope', async () => {
    const pageOne: NotebookChatsResponse = {
      rows: [LINKED_CHAT],
      total: 2,
      page: 1,
      page_size: 1,
      page_count: 2,
    };
    const pageTwo: NotebookChatsResponse = {
      rows: [{ ...LINKED_CHAT, id: 'c-9', title: 'Shelter bench' }],
      total: 2,
      page: 2,
      page_size: 1,
      page_count: 2,
    };
    const loadNotebookChats = vi
      .fn<LecturerChatCatalogProps['loadNotebookChats']>()
      .mockResolvedValueOnce(pageOne)
      .mockResolvedValueOnce(pageTwo);
    renderCatalog({ loadNotebookChats });

    fireEvent.click(screen.getByRole('button', { name: /Notebook: Bus stop/ }));
    expect(await screen.findByText('Shelter layout')).toBeTruthy();
    expect(screen.getByText('Page 1 of 2')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Next chats page in Bus stop' }));
    expect(await screen.findByText('Shelter bench')).toBeTruthy();
    expect(loadNotebookChats).toHaveBeenLastCalledWith({
      ownerId: STUDENT_OWNER.id,
      notebookId: NOTEBOOK.id,
      page: 2,
    });
    expect(screen.getByText('Page 2 of 2')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Next chats page in Bus stop' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
