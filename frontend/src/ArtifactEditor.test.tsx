/**
 * @vitest-environment jsdom
 */
/** The artifact evidence panel links authorized sources with resolved availability. */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ArtifactEditor } from './ArtifactEditor';
import { browserClient } from './api/client';
import type { Artifact } from './api';
import { draftKey } from './useArtifactAutosave';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); sessionStorage.clear(); });

const savedArtifact: Artifact = {
  owner_id: 'a', thread_id: 't1', id: 'a1', title: 'Field notes', kind: 'notes',
  document: { type: 'doc', content: [] }, schema_version: 1, revision: 1, origin: 'editor',
  created_at: '2026-11-25T00:00:00Z', updated_at: '2026-11-25T00:00:00Z', references: [],
};

function jsonResponse(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status,
    headers: { 'Content-Type': 'application/json' } }));
}

it('links a notebook source to the artifact through an explicit guarded save', async () => {
  browserClient.setConfig({ baseUrl: 'https://app.test' });
  const capturePut = vi.fn();
  const linked: Artifact = { ...savedArtifact, revision: 2, references: [
    { kind: 'source', id: 'src-1', available: true, title: 'Lecture slides' }] };
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = input instanceof Request ? input.method : (init?.method ?? 'GET');
    if (url.includes('/reader/session')) return jsonResponse({ owner_id: 'a' });
    if (method === 'PUT' && url.includes('/artifacts/a1')) {
      capturePut(url, JSON.parse(typeof init?.body === 'string' ? init.body : await (input as Request).text()));
      return jsonResponse(linked);
    }
    if (url.includes('/sources')) return jsonResponse({ owner_id: 'a', thread_id: 't1',
      sources: [{ id: 'src-1', title: 'Lecture slides', selected: true, locked: false,
        kind: 'pdf', size: 10 }], max_files: 10, max_file_bytes: 1000 });
    return jsonResponse(savedArtifact);
  });
  vi.stubGlobal('fetch', fetchMock);
  render(<ArtifactEditor owner="a" threadId="t1" artifactId="a1" expired={vi.fn()} onClose={vi.fn()}/>);
  await screen.findByLabelText('Document title');
  fireEvent.click(screen.getByRole('button', { name: 'Evidence' }));
  const picker = await screen.findByLabelText('Source to link');
  fireEvent.change(picker, { target: { value: 'src-1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Link source' }));
  await waitFor(() => expect(screen.getByText('Evidence updated.')).toBeTruthy());
  expect(screen.getAllByText('Lecture slides').length).toBeGreaterThan(0);
  expect(capturePut).toHaveBeenCalledTimes(1);
  const body = capturePut.mock.calls[0][1] as { references: { kind: string; id: string }[] };
  expect(body.references).toEqual([{ kind: 'source', id: 'src-1' }]);
});

it('shows removed sources as unavailable instead of substituting content', async () => {
  browserClient.setConfig({ baseUrl: 'https://app.test' });
  const removed: Artifact = { ...savedArtifact, revision: 2, references: [
    { kind: 'source', id: 'src-gone', available: false, title: null }] };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes('/reader/session')) return jsonResponse({ owner_id: 'a' });
    if (url.includes('/sources')) return jsonResponse({ owner_id: 'a', thread_id: 't1',
      sources: [], max_files: 10, max_file_bytes: 1000 });
    return jsonResponse(removed);
  }));
  render(<ArtifactEditor owner="a" threadId="t1" artifactId="a1" expired={vi.fn()} onClose={vi.fn()}/>);
  await screen.findByLabelText('Document title');
  fireEvent.click(screen.getByRole('button', { name: 'Evidence' }));
  expect(await screen.findByText('Unavailable or outdated evidence')).toBeTruthy();
});

it('keeps canvas and document provenance when linking and detaching a source', async () => {
  browserClient.setConfig({ baseUrl: 'https://app.test' });
  const canonical = [
    { kind: 'canvas_node' as const, id: 'node-1', canvas_id: 'canvas-1' },
    { kind: 'artifact' as const, id: 'origin-1', revision: 3 },
  ];
  let saved: Artifact = { ...savedArtifact, references: canonical.map(reference => ({
    ...reference, available: true, title: reference.id,
  })) };
  const writes: unknown[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = input instanceof Request ? input.method : init?.method ?? 'GET';
    if (url.includes('/reader/session')) return jsonResponse({ owner_id: 'a' });
    if (url.includes('/sources')) return jsonResponse({
      owner_id: 'a', thread_id: 't1', sources: [{ id: 'src-1', title: 'Lecture slides' }],
      max_files: 10, max_file_bytes: 1000,
    });
    if (method === 'PUT') {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : await (input as Request).text());
      writes.push(body.references);
      saved = { ...saved, revision: saved.revision + 1, references: body.references.map(
        (reference: Artifact['references'][number]) => ({
          ...reference, available: true, title: reference.id === 'src-1' ? 'Lecture slides' : reference.id,
        }),
      ) };
    }
    return jsonResponse(saved);
  }));
  render(<ArtifactEditor owner="a" threadId="t1" artifactId="a1" expired={vi.fn()} onClose={vi.fn()}/>);
  fireEvent.click(await screen.findByRole('button', { name: 'Evidence' }));
  fireEvent.change(await screen.findByLabelText('Source to link'), { target: { value: 'src-1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Link source' }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual([...canonical, { kind: 'source', id: 'src-1' }]);
  fireEvent.click(screen.getAllByRole('button', { name: 'Detach' })[2]);
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1]).toEqual(canonical);
});

it('keeps a legacy document draft until the student chooses to reload the saved document', async () => {
  browserClient.setConfig({ baseUrl: 'https://app.test' });
  sessionStorage.setItem(draftKey('a', 'a1'), JSON.stringify({
    title: 'Unconfirmed notes',
    document: { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Draft text' }] },
    ] },
  }));
  const writes = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = input instanceof Request ? input.method : (init?.method ?? 'GET');
    if (url.includes('/reader/session')) return jsonResponse({ owner_id: 'a' });
    if (method === 'PUT') writes();
    return jsonResponse({ ...savedArtifact, revision: 2, document: { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Saved text' }] },
    ] } });
  }));
  render(<ArtifactEditor owner="a" threadId="t1" artifactId="a1" expired={vi.fn()} onClose={vi.fn()}/>);
  expect(await screen.findByText('Draft text')).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Reload the saved document' }));
  expect(await screen.findByText('Saved text')).toBeTruthy();
  expect(screen.queryByText('Draft text')).toBeNull();
  expect(sessionStorage.getItem(draftKey('a', 'a1'))).toBeNull();
  expect(writes).not.toHaveBeenCalled();
});

it('keeps the official formatting controls and rejects unsafe links in a named dialog', async () => {
  browserClient.setConfig({ baseUrl: 'https://app.test' });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes('/reader/session')) return jsonResponse({ owner_id: 'a' });
    return jsonResponse({ ...savedArtifact, document: { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Crossing times vary by hour.' }] }] } });
  }));
  render(<ArtifactEditor owner="a" threadId="t1" artifactId="a1" expired={vi.fn()} onClose={vi.fn()}/>);

  const toolbar = await screen.findByRole('toolbar', { name: 'Formatting' });
  // The official controls keep the accessible names the editor already had and
  // report truthful pressed state from the one editor instance.
  for (const name of ['Undo', 'Redo', 'Bold', 'Italic', 'Heading', 'Subheading',
    'Bulleted list', 'Numbered list']) {
    const button = within(toolbar).getByRole('button', { name });
    expect(button.className).toContain('tiptap-button');
  }
  // Only the toggling controls report a pressed state; undo/redo are actions.
  for (const name of ['Bold', 'Italic', 'Heading', 'Subheading', 'Bulleted list', 'Numbered list']) {
    expect(within(toolbar).getByRole('button', { name }).getAttribute('aria-pressed')).toBe('false');
  }
  for (const label of ['History', 'Text style', 'Headings and lists', 'Coach actions']) {
    expect(within(toolbar).getByRole('group', { name: label })).toBeTruthy();
  }

  // The link popover is a dialog with a name; the field keeps its own label.
  fireEvent.click(within(toolbar).getByRole('button', { name: 'Link' }));
  const dialog = await screen.findByRole('dialog', { name: 'Edit link' });
  const field = within(dialog).getByLabelText('Link address');
  fireEvent.change(field, { target: { value: 'javascript:alert(1)' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add link' }));
  expect((await within(dialog).findByRole('alert')).textContent)
    .toBe('Use an http(s) or site-relative link.');
  expect(within(dialog).getByLabelText('Link address')).toBeTruthy();

  // A safe address applies and closes the dialog without leaving it mounted.
  fireEvent.change(field, { target: { value: 'https://example.org/evidence' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add link' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit link' })).toBeNull());
  expect(document.querySelector('.doc-page .tiptap a')?.getAttribute('href'))
    .toBe('https://example.org/evidence');
});

it('turns an active list back into a paragraph from a caret inside it', async () => {
  // A real Tiptap editor with the document's extensions: the toolbar click path
  // in jsdom cannot place a caret, so the selection is set explicitly (the
  // production path clicks inside the list first, which is the same TextSelection).
  const { Editor } = await import('@tiptap/react');
  const { default: StarterKit } = await import('@tiptap/starter-kit');
  const { toggleList } = await import('./components/tiptap-ui/list-button');
  const text = 'Crossing times vary by hour.';

  for (const [type, listNode] of [['bulletList', 'bulletList'], ['orderedList', 'orderedList']] as const) {
    const editor = new Editor({
      extensions: [StarterKit],
      content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] },
    });
    try {
      editor.commands.setTextSelection(4);
      expect(toggleList(editor, type)).toBe(true);
      expect(editor.getJSON().content?.[0].type).toBe(listNode);

      // Caret inside the list item, then the same control again.
      editor.commands.setTextSelection(4);
      expect(toggleList(editor, type)).toBe(true);
      const blocks = editor.getJSON().content ?? [];
      expect(blocks.length).toBeGreaterThan(0);
      expect(blocks.every(block => block.type === 'paragraph')).toBe(true);
      expect((blocks[0].content?.[0] as { text?: string } | undefined)?.text).toBe(text);
    } finally {
      editor.destroy();
    }
  }
});

it('groups the writing chrome and keeps link entry behind a disclosure', async () => {
  browserClient.setConfig({ baseUrl: 'https://app.test' });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes('/reader/session')) return jsonResponse({ owner_id: 'a' });
    return jsonResponse({ ...savedArtifact, document: { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Older pedestrians need more crossing time.' }] }] } });
  }));
  render(<ArtifactEditor owner="a" threadId="t1" artifactId="a1" expired={vi.fn()} onClose={vi.fn()}/>);

  const title = await screen.findByLabelText('Document title');
  const bar = title.closest('header');
  expect(bar).not.toBeNull();
  // Title and truthful save state share the document bar with the primary Save.
  expect(within(bar as HTMLElement).getByRole('status').textContent)
    .toMatch(/changes save automatically|All changes saved/);
  expect(within(bar as HTMLElement).getByRole('button', { name: 'Save' })).toBeTruthy();

  // Link entry is progressive disclosure, not a permanent full-width field.
  expect(screen.queryByLabelText('Link address')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Link' }));
  expect(await screen.findByLabelText('Link address')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  await waitFor(() => expect(screen.queryByLabelText('Link address')).toBeNull());

  // The document text sits on its own page; exports are quiet and out of the writing path.
  expect(document.querySelector('.doc-page .tiptap')).not.toBeNull();
  const exports = screen.getByRole('group', { name: 'Export document' });
  expect(exports.className).toContain('doc-footer');
});
