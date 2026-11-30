/**
 * Parity tests for the synthetic staff preview.
 *
 * The preview is what a lecturer sees before sign-in, so its catalog, folder,
 * transcript and review reads must obey the same counting, filtering, paging
 * and scope rules as the protected API. These tests read through the injected
 * client only, exactly as the App does.
 */
import { describe, expect, it } from 'vitest';
import {
  SYNTHETIC_CHAT_CATALOG,
  SYNTHETIC_NOTEBOOK_CHATS,
  SYNTHETIC_NOTEBOOK_REVIEWS,
  SYNTHETIC_STUDENTS,
} from './fixture';
import { createSyntheticStaffClient } from './syntheticClient';

const client = () => createSyntheticStaffClient();

describe('synthetic catalog counts', () => {
  it('keeps every roster chat count equal to the sum of that owner’s catalog rows', () => {
    for (const row of SYNTHETIC_STUDENTS.students) {
      const counted = SYNTHETIC_CHAT_CATALOG.rows
        .filter((catalog) => catalog.owner_id === row.id)
        .reduce((total, catalog) => total + catalog.chat_count, 0);
      expect(row.chat_count).toBe(counted);
    }
  });

  it('keeps each folder chat count equal to the children the folder expands to', () => {
    for (const row of SYNTHETIC_CHAT_CATALOG.rows.filter((catalog) => catalog.kind === 'notebook')) {
      expect(row.chat_count).toBe((SYNTHETIC_NOTEBOOK_CHATS[row.id] ?? []).length);
    }
  });
});

describe('synthetic catalog reads', () => {
  it('lists newest saved activity first, with a real empty notebook visible at zero', async () => {
    const catalog = await client().chatCatalog();

    expect(catalog.rows.map((row) => row.title)).toEqual([
      'Night-market wayfinding',
      'Reusable cup return loop',
      'Accessible bus boarding',
      'Campus food waste audit',
    ]);
    expect(catalog.rows[0].chat_count).toBe(3);
    expect(catalog.rows[3]).toMatchObject({ kind: 'notebook', chat_count: 0, last_active: null });
    expect(catalog.total).toBe(4);
  });

  it('narrows by the exact public owner and never by display name', async () => {
    const scoped = await client().chatCatalog({ ownerId: 's-01' });
    const byName = await client().chatCatalog({ ownerId: 'Aiko Tan' });

    expect(scoped.rows.map((row) => row.id)).toEqual(['n-01', 'n-04']);
    expect(scoped.total).toBe(2);
    expect(byName.total).toBe(0);
    expect(byName.rows).toEqual([]);
  });

  it('matches a child title and keeps the whole folder', async () => {
    const catalog = await client().chatCatalog({ search: 'sign audit' });

    expect(catalog.rows.map((row) => row.id)).toEqual(['n-01']);
    expect(catalog.rows[0].chat_count).toBe(3);
    expect(catalog.rows[0].title).toBe('Night-market wayfinding');
  });

  it('answers an unknown owner with one empty, successful page', async () => {
    const catalog = await client().chatCatalog({ ownerId: 'nobody' });

    expect(catalog).toEqual({ rows: [], total: 0, page: 1, page_size: 25, page_count: 1 });
  });

  it('clamps an out-of-range page to the last page and a page size to the cap', async () => {
    const late = await client().chatCatalog({ page: 99, pageSize: 2 });
    const capped = await client().chatCatalog({ pageSize: 999 });

    expect(late.page).toBe(2);
    expect(late.page_count).toBe(2);
    expect(late.rows.map((row) => row.id)).toEqual(['c-31', 'n-04']);
    expect(capped.page_size).toBe(50);
    expect(capped.rows).toHaveLength(4);
  });
});

describe('synthetic folder expansion', () => {
  it('lists the Original chat once inside its folder and pages the children', async () => {
    const first = await client().notebookChats({ ownerId: 's-01', notebookId: 'n-01', pageSize: 2 });
    const second = await client().notebookChats({ ownerId: 's-01', notebookId: 'n-01', page: 2, pageSize: 2 });

    expect(first.rows.map((row) => row.title)).toEqual(['Interview synthesis', 'Night-market sign audit']);
    expect(first.total).toBe(3);
    expect(first.page_count).toBe(2);
    expect(second.rows).toEqual([
      {
        id: 'n-01',
        title: 'Original chat',
        current_stage: 'Design specification',
        last_active: '2026-09-11T02:00:00+00:00',
        is_original: true,
      },
    ]);
  });

  it('lists an empty notebook as zero chats rather than hiding it', async () => {
    const empty = await client().notebookChats({ ownerId: 's-01', notebookId: 'n-04' });

    expect(empty.rows).toEqual([]);
    expect(empty.total).toBe(0);
  });

  it('refuses a standalone chat or unknown id used as a folder', async () => {
    for (const notebookId of ['c-21', 'missing']) {
      const failure = await client()
        .notebookChats({ ownerId: 's-02', notebookId })
        .catch((error: unknown) => error);
      expect((failure as { status?: number }).status).toBe(404);
    }
  });

  it('refuses a folder that belongs to somebody else', async () => {
    const failure = await client()
      .notebookChats({ ownerId: 's-02', notebookId: 'n-01' })
      .catch((error: unknown) => error);

    expect((failure as { status?: number }).status).toBe(404);
  });
});

describe('synthetic selected chat', () => {
  it('serves the newest page first, oldest inside it, then pages older with a cursor', async () => {
    const newest = await client().conversationMessages({ ownerId: 's-01', chatId: 'c-12', limit: 2 });
    expect(newest.messages.map((message) => message.content)).toEqual([
      'What pattern repeats across vendors?',
      'Lighting matters more than signage.',
    ]);
    expect(newest.next_cursor).not.toBeNull();

    const older = await client().conversationMessages({
      ownerId: 's-01',
      chatId: 'c-12',
      limit: 2,
      cursor: newest.next_cursor,
    });
    expect(older.messages.map((message) => message.content)).toEqual([
      'We interviewed six night-market vendors.',
    ]);
    expect(older.next_cursor).toBeNull();
  });

  it('keeps attachments as metadata only, with no fetchable location', async () => {
    const page = await client().conversationMessages({ ownerId: 's-01', chatId: 'c-12' });
    const attachment = page.messages[0].attachments[0];

    expect(attachment).toEqual({
      id: 'a-c12-1',
      title: 'vendor-notes.pdf',
      mime: 'application/pdf',
      kind: 'document',
      size: 51200,
    });
    expect(JSON.stringify(page)).not.toMatch(/"(url|href|download|path)"/);
  });

  it('refuses a transcript for a chat the owner does not have', async () => {
    const failure = await client()
      .conversationMessages({ ownerId: 's-02', chatId: 'c-12' })
      .catch((error: unknown) => error);

    expect((failure as { status?: number }).status).toBe(404);
  });

  it('rejects an aborted read instead of resolving late', async () => {
    const controller = new AbortController();
    controller.abort();

    const failure = await client()
      .conversationMessages({ ownerId: 's-01', chatId: 'c-12', signal: controller.signal })
      .catch((error: unknown) => error);

    expect((failure as { name?: string }).name).toBe('AbortError');
  });

  it('scopes the chat review to the selected chat, including an explicit empty one', async () => {
    const saved = await client().conversationReview({ ownerId: 's-01', chatId: 'c-12' });
    const empty = await client().conversationReview({ ownerId: 's-01', chatId: 'c-11' });

    expect(saved.summary).toContain('vendor');
    expect(saved.stage_reviews.concept_generation.stage).toBe('Concept generation');
    expect(empty.summary).toBe('');
    expect(empty.strength_sections).toEqual([]);
    expect(empty.stage_reviews).toEqual({});
  });
});

describe('synthetic notebook review', () => {
  it('reads the folder’s own review, never a child chat’s', async () => {
    const folder = await client().notebookReview({ ownerId: 's-01', notebookId: 'n-01' });
    const child = await client().conversationReview({ ownerId: 's-01', chatId: 'c-12' });

    expect(folder.summary).toBe(SYNTHETIC_NOTEBOOK_REVIEWS['n-01'].summary);
    expect(folder.summary).not.toBe(child.summary);
    expect(folder.stage_reviews).toEqual({});
  });

  it('shows an explicit empty notebook review rather than a sibling’s copy', async () => {
    const empty = await client().notebookReview({ ownerId: 's-01', notebookId: 'n-04' });

    expect(empty.summary).toBe('');
    expect(empty.conclusion).toBe('');
    expect(empty.has_personalized_assessment).toBe(false);
  });

  it('refuses a standalone chat id used as a notebook review', async () => {
    const failure = await client()
      .notebookReview({ ownerId: 's-02', notebookId: 'c-21' })
      .catch((error: unknown) => error);

    expect((failure as { status?: number }).status).toBe(404);
  });
});
