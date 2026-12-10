/**
 * @vitest-environment jsdom
 */
/** Wordless pending recovery at the lifecycle level: a check that finds no saved
 * reply frees the composer automatically, so no recovery buttons are needed.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useChatLifecycle, type Receipt } from './chatLifecycle';
import { browserClient } from './api/client';

const session = { owner_id: 'a', kind: 'registered', display_name: 'Student' };
const savedTurn = { response_text: 'Saved reply.', assessment: { response_mode: 'lecture', citations: [] } };
const started = { event: 'started', thread_id: 't1', idempotency_key: 'k1', stage: 'framing' };
const done = { event: 'done', turn: savedTurn };

function jsonResponse(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status,
    headers: { 'Content-Type': 'application/json' } }));
}

function ndjson(events: unknown[]) {
  const bytes = new TextEncoder().encode(events.map(event => JSON.stringify(event)).join('\n'));
  return Promise.resolve(new Response(new ReadableStream({ start(controller) {
    controller.enqueue(bytes);
    controller.close();
  } }), { headers: { 'Content-Type': 'application/x-ndjson' } }));
}

type StatusName = 'pending' | 'saved' | 'absent';

/** Serve the status seam from a scripted list; the last entry repeats. */
function statusSequence(sequence: StatusName[]) {
  let index = 0;
  return () => sequence[Math.min(index++, sequence.length - 1)];
}

function mountLifecycle(initialPending: Receipt | null, options: {
  saved?: unknown; failCheck?: boolean; draftText?: string;
  status?: StatusName | (() => StatusName); statusMissing?: boolean;
} = {}) {
  browserClient.setConfig({ baseUrl: 'https://app.test' });
  const nextStatus = typeof options.status === 'function' ? options.status : statusSequence([options.status ?? (options.saved ? 'saved' : 'absent')]);
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    if (url.includes('/reader/session')) return jsonResponse(session);
    if (url.includes('/coach-turn/status')) {
      if (options.statusMissing) return jsonResponse({ detail: 'Not Found' }, 404);
      if (options.failCheck) return jsonResponse({ detail: 'down' }, 500);
      const status = nextStatus();
      return jsonResponse({ status, retry_after_seconds: status === 'pending' ? 1 : null });
    }
    if (url.includes('/coach-turn')) return options.failCheck ? jsonResponse({ detail: 'down' }, 500) : jsonResponse(options.saved ?? null);
    if (init?.method === 'POST' && url.includes('/stream')) return ndjson([started, done]);
    return jsonResponse({ detail: 'unexpected request' }, 500);
  });
  vi.stubGlobal('fetch', fetchMock);
  const text = { current: options.draftText ?? 'Queued question' };
  const intent = { current: 'improve' as const };
  const remember = vi.fn((nextText: string) => { text.current = nextText; });
  const refresh = vi.fn(async () => {});
  const hook = renderHook(() => useChatLifecycle({
    threadId: 't1', owner: 'a', expired: () => {}, refresh,
    composer: { current: null }, busy: false, moving: false, externalBlocked: false,
    feedbackBusy: false, projectUncertain: false, stickToLatest: { current: true },
    draft: { text, intent, attachments: [], remember }, initialPending,
  }));
  return { ...hook, fetchMock, text, remember, refresh };
}

afterEach(() => vi.unstubAllGlobals());

it('a check that finds no saved reply frees the composer automatically', async () => {
  const view = mountLifecycle({ key: 'k1', text: 'Queued question' });
  await waitFor(() => expect(view.remember).toHaveBeenLastCalledWith('Queued question', null), { timeout: 8000 });
  expect(view.text.current).toBe('Queued question');
});

it('an unsaved question survives recovery alongside a newer composer draft', async () => {
  const view = mountLifecycle({ key: 'k1', text: 'Queued question' }, { draftText: 'Follow-up draft' });
  await waitFor(() => expect(view.remember).toHaveBeenLastCalledWith('Follow-up draft\n\nQueued question', null), { timeout: 8000 });
  expect(view.text.current).toContain('Follow-up draft');
  expect(view.text.current).toContain('Queued question');
  expect(view.fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
});

it('a saved reply is adopted, clears the receipt and clears the composer', async () => {
  const view = mountLifecycle({ key: 'k1', text: 'Queued question' }, { saved: savedTurn });
  await waitFor(() => expect(view.refresh).toHaveBeenCalled(), { timeout: 8000 });
  expect(view.remember).toHaveBeenLastCalledWith('', null, []);
  expect(view.text.current).toBe('');
});

it('a failed check keeps the question pending so progress can continue', async () => {
  const view = mountLifecycle({ key: 'k1', text: 'Queued question' }, { failCheck: true });
  await waitFor(() => expect(view.fetchMock.mock.calls.some(([request]) =>
    String(request).includes('/coach-turn/status')).valueOf()).toBe(true), { timeout: 8000 });
  expect(view.result.current.pending?.key).toBe('k1');
  expect(view.fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
});

it('a terminal failure announces the outcome and returns the text to the composer', async () => {
  browserClient.setConfig({ baseUrl: 'https://app.test' });
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    if (url.includes('/reader/session')) return jsonResponse(session);
    if (url.includes('/coach-turn/status')) return jsonResponse({ status: 'absent', retry_after_seconds: null });
    if (url.includes('/coach-turn')) return jsonResponse(null);
    if (init?.method === 'POST' && url.includes('/stream')) {
      const body = JSON.parse(String(init.body)) as { idempotency_key: string };
      const acknowledged = { event: 'started', thread_id: 't1', idempotency_key: body.idempotency_key, stage: 'framing' };
      return ndjson([acknowledged, { event: 'error', status: 503, detail: 'Provider unavailable', category: 'unavailable' }]);
    }
    return jsonResponse({ detail: 'unexpected request' }, 500);
  });
  vi.stubGlobal('fetch', fetchMock);
  const text = { current: 'Why does this fail?' };
  const intent = { current: 'improve' as const };
  const remember = vi.fn((nextText: string) => { text.current = nextText; });
  const hook = renderHook(() => useChatLifecycle({
    threadId: 't1', owner: 'a', expired: () => {}, refresh: async () => {},
    composer: { current: null }, busy: false, moving: false, externalBlocked: false,
    feedbackBusy: false, projectUncertain: false, stickToLatest: { current: true },
    draft: { text, intent, attachments: [], remember }, initialPending: null,
  }));
  await hook.result.current.send();
  await waitFor(() => expect(remember).toHaveBeenLastCalledWith('Why does this fail?', null), { timeout: 8000 });
  await waitFor(() => expect(hook.result.current.status).toContain('coach'), { timeout: 8000 });
  expect(hook.result.current.pending).toBeNull();
});

it('sending moves the message out of the composer while the receipt keeps it safe', async () => {
  browserClient.setConfig({ baseUrl: 'https://app.test' });
  let release: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    if (url.includes('/reader/session')) return jsonResponse(session);
    if (init?.method === 'POST' && url.includes('/stream')) {
      const body = JSON.parse(String(init.body)) as { idempotency_key: string };
      await held;
      return ndjson([{ ...started, idempotency_key: body.idempotency_key }, done]);
    }
    return jsonResponse({ detail: 'unexpected request' }, 500);
  });
  vi.stubGlobal('fetch', fetchMock);
  const file = { id: 'f1', title: 'sketch.png' };
  const text = { current: 'Who is affected?' };
  const intent = { current: 'improve' as const };
  const remember = vi.fn((nextText: string) => { text.current = nextText; });
  const hook = renderHook(() => useChatLifecycle({
    threadId: 't1', owner: 'a', expired: () => {}, refresh: async () => {},
    composer: { current: null }, busy: false, moving: false, externalBlocked: false,
    feedbackBusy: false, projectUncertain: false, stickToLatest: { current: true },
    draft: { text, intent, attachments: [file] as never, remember }, initialPending: null,
  }));
  const sending = hook.result.current.send();
  await waitFor(() => expect(remember).toHaveBeenCalled());
  const [cleared, receipt, attachments] = remember.mock.calls[0] as unknown as [string, unknown, unknown];
  expect(cleared).toBe('');
  expect(receipt).toMatchObject({ text: 'Who is affected?', attachments: [file] });
  expect(attachments).toEqual([]);
  release();
  await sending;
});

it('stopping a send returns its text and attachments to an empty composer', async () => {
  browserClient.setConfig({ baseUrl: 'https://app.test' });
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    if (url.includes('/reader/session')) return jsonResponse(session);
    if (init?.method === 'POST' && url.includes('/stream')) {
      const body = JSON.parse(String(init.body)) as { idempotency_key: string };
      return ndjson([{ ...started, idempotency_key: body.idempotency_key }, { event: 'error', status: 499, detail: 'Stopped', category: 'cancelled' }]);
    }
    return jsonResponse({ detail: 'unexpected request' }, 500);
  });
  vi.stubGlobal('fetch', fetchMock);
  const file = { id: 'f1', title: 'sketch.png' };
  const text = { current: 'Who is affected?' };
  const intent = { current: 'improve' as const };
  const remember = vi.fn((nextText: string) => { text.current = nextText; });
  const hook = renderHook(() => useChatLifecycle({
    threadId: 't1', owner: 'a', expired: () => {}, refresh: async () => {},
    composer: { current: null }, busy: false, moving: false, externalBlocked: false,
    feedbackBusy: false, projectUncertain: false, stickToLatest: { current: true },
    draft: { text, intent, attachments: [file] as never, remember }, initialPending: null,
  }));
  await hook.result.current.send();
  expect(remember).toHaveBeenLastCalledWith('Who is affected?', null, [file]);
  expect(hook.result.current.pending).toBeNull();
});

it('stopping a send keeps the message when the student typed a new draft during the stream', async () => {
  browserClient.setConfig({ baseUrl: 'https://app.test' });
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    if (url.includes('/reader/session')) return jsonResponse(session);
    if (init?.method === 'POST' && url.includes('/stream')) {
      const body = JSON.parse(String(init.body)) as { idempotency_key: string };
      const bytes = new TextEncoder();
      return Promise.resolve(new Response(new ReadableStream({
        async start(controller) {
          controller.enqueue(bytes.encode(`${JSON.stringify({ ...started, idempotency_key: body.idempotency_key })}\n`));
          await gate;
          controller.enqueue(bytes.encode(`${JSON.stringify({ event: 'error', status: 499, detail: 'Stopped', category: 'cancelled' })}\n`));
          controller.close();
        },
      }), { headers: { 'Content-Type': 'application/x-ndjson' } }));
    }
    return jsonResponse({ detail: 'unexpected request' }, 500);
  });
  vi.stubGlobal('fetch', fetchMock);
  const file = { id: 'f1', title: 'sketch.png' };
  const text = { current: 'Who is affected?' };
  const intent = { current: 'project' as const };
  const remember = vi.fn((nextText: string) => { text.current = nextText; });
  const hook = renderHook(() => useChatLifecycle({
    threadId: 't1', owner: 'a', expired: () => {}, refresh: async () => {},
    composer: { current: null }, busy: false, moving: false, externalBlocked: false,
    feedbackBusy: false, projectUncertain: false, stickToLatest: { current: true },
    draft: { text, intent, attachments: [file] as never, remember }, initialPending: null,
  }));
  const sending = hook.result.current.send();
  await waitFor(() => expect(remember).toHaveBeenCalledWith('', expect.anything(), []));
  // The student types a new draft while the reply streams, then presses Stop.
  text.current = 'A different question';
  release();
  await sending;
  // The stopped message returns with its attachments, merged above the draft typed meanwhile.
  expect(remember).toHaveBeenLastCalledWith('A different question\n\nWho is affected?', null, [file]);
  expect(hook.result.current.pending).toBeNull();
});

it('a completed stream keeps the reply on screen and adopts it without a recovery check', async () => {
  browserClient.setConfig({ baseUrl: 'https://app.test' });
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    if (url.includes('/reader/session')) return jsonResponse(session);
    if (url.includes('/coach-turn')) return jsonResponse({ status: 'saved', retry_after_seconds: null });
    if (init?.method === 'POST' && url.includes('/stream')) {
      const body = JSON.parse(String(init.body)) as { idempotency_key: string };
      return ndjson([{ ...started, idempotency_key: body.idempotency_key }, done]);
    }
    return jsonResponse({ detail: 'unexpected request' }, 500);
  });
  vi.stubGlobal('fetch', fetchMock);
  const text = { current: 'Who is affected by the crossing?' };
  const intent = { current: 'improve' as const };
  const remember = vi.fn((nextText: string) => { text.current = nextText; });
  let finishRefresh = () => {};
  const refresh = vi.fn(() => new Promise<void>(resolve => { finishRefresh = resolve; }));
  const hook = renderHook(() => useChatLifecycle({
    threadId: 't1', owner: 'a', expired: () => {}, refresh,
    composer: { current: null }, busy: false, moving: false, externalBlocked: false,
    feedbackBusy: false, projectUncertain: false, stickToLatest: { current: true },
    draft: { text, intent, attachments: [], remember }, initialPending: null,
  }));
  const sending = hook.result.current.send();
  // The saved transcript loads promptly, with no settle delay first.
  await waitFor(() => expect(refresh).toHaveBeenCalled(), { timeout: 600 });
  // The reply stays visible until the saved copy replaces it.
  expect(hook.result.current.preview).toBe('Saved reply.');
  finishRefresh();
  await sending;
  await waitFor(() => expect(hook.result.current.preview).toBe(''));
  expect(hook.result.current.pending).toBeNull();
  expect(text.current).toBe('');
  expect(fetchMock.mock.calls.some(([request]) => String(request).includes('/coach-turn'))).toBe(false);
});

it('a dropped stream whose reply was saved reports the saved answer, not a retry', async () => {
  browserClient.setConfig({ baseUrl: 'https://app.test' });
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    if (url.includes('/reader/session')) return jsonResponse(session);
    if (url.includes('/coach-turn/status')) return jsonResponse({ status: 'saved', retry_after_seconds: null });
    if (url.includes('/coach-turn')) return jsonResponse(savedTurn);
    if (init?.method === 'POST' && url.includes('/stream')) {
      const body = JSON.parse(String(init.body)) as { idempotency_key: string };
      const acknowledged = { event: 'started', thread_id: 't1', idempotency_key: body.idempotency_key, stage: 'framing' };
      // The worker committed the turn, then the stream reported a failure.
      return ndjson([acknowledged, { event: 'error', status: 500, detail: 'Stream dropped', category: 'unavailable' }]);
    }
    return jsonResponse({ detail: 'unexpected request' }, 500);
  });
  vi.stubGlobal('fetch', fetchMock);
  const text = { current: 'Is my HMW too broad?' };
  const intent = { current: 'improve' as const };
  const remember = vi.fn((nextText: string) => { text.current = nextText; });
  const refresh = vi.fn(async () => {});
  const hook = renderHook(() => useChatLifecycle({
    threadId: 't1', owner: 'a', expired: () => {}, refresh,
    composer: { current: null }, busy: false, moving: false, externalBlocked: false,
    feedbackBusy: false, projectUncertain: false, stickToLatest: { current: true },
    draft: { text, intent, attachments: [], remember }, initialPending: null,
  }));
  await hook.result.current.send();
  await waitFor(() => expect(refresh).toHaveBeenCalled(), { timeout: 8000 });
  await waitFor(() => expect(hook.result.current.status).toBe('Your answer is ready.'), { timeout: 8000 });
  expect(hook.result.current.status).not.toContain('back in the composer');
  expect(text.current).toBe('');
  expect(fetchMock.mock.calls.filter(([request, init]) =>
    init?.method === 'POST' && String(request).includes('/stream'))).toHaveLength(1);
}, 20_000);

it('a new send stays blocked while a receipt is unresolved', async () => {
  const view = mountLifecycle({ key: 'k1', text: 'Queued question' }, { failCheck: true });
  await waitFor(() => expect(view.result.current.pending?.key).toBe('k1'), { timeout: 8000 });
  view.text.current = 'Another question';
  await view.result.current.send();
  expect(view.fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
});

it('a live reservation stays pending, then adopts the save it lands without a new send', async () => {
  const view = mountLifecycle({ key: 'k1', text: 'Queued question' }, { status: statusSequence(['pending', 'pending', 'saved']), saved: savedTurn });
  await waitFor(() => expect(view.refresh).toHaveBeenCalledTimes(1), { timeout: 15_000 });
  expect(view.remember).toHaveBeenLastCalledWith('', null, []);
  expect(view.text.current).toBe('');
  expect(view.fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
});

it('a reservation that outlives the bounded checks keeps the same receipt for an explicit recheck', async () => {
  const view = mountLifecycle({ key: 'k1', text: 'Queued question' }, { status: 'pending' });
  await waitFor(() => expect(view.result.current.status).toContain('still saving'), { timeout: 15_000 });
  expect(view.result.current.pending?.key).toBe('k1');
  expect(view.text.current).toBe('Queued question');
  expect(view.remember).not.toHaveBeenLastCalledWith('Queued question', null);
  expect(view.fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
  // A recheck under the original identity adopts the reply once it is saved.
  const recheck = mountLifecycle({ key: 'k2', text: 'Queued question' }, { status: 'saved', saved: savedTurn });
  await waitFor(() => expect(recheck.refresh).toHaveBeenCalledTimes(1), { timeout: 8000 });
  expect(recheck.fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
});

it('a pending reservation blocks a new send with a different identity', async () => {
  const view = mountLifecycle({ key: 'k1', text: 'Queued question' }, { status: 'pending' });
  await waitFor(() => expect(view.result.current.status).toContain('still saving'), { timeout: 15_000 });
  view.text.current = 'Another question';
  await view.result.current.send();
  expect(view.fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
});

it('an older edge without the status route falls back to the legacy saved-turn lookup', async () => {
  const unsaved = mountLifecycle({ key: 'k1', text: 'Queued question' }, { statusMissing: true, saved: null });
  await waitFor(() => expect(unsaved.remember).toHaveBeenLastCalledWith('Queued question', null), { timeout: 8000 });
  expect(unsaved.fetchMock.mock.calls.some(([request]) => /\/coach-turn\?/.test(String(request)))).toBe(true);

  const saved = mountLifecycle({ key: 'k2', text: 'Queued question' }, { statusMissing: true, saved: savedTurn });
  await waitFor(() => expect(saved.refresh).toHaveBeenCalledTimes(1), { timeout: 8000 });
  expect(saved.remember).toHaveBeenLastCalledWith('', null, []);
});

it('a session change during pending polling expires the view and applies nothing', async () => {
  browserClient.setConfig({ baseUrl: 'https://app.test' });
  let sessionReads = 0;
  const expired = vi.fn();
  const refresh = vi.fn(async () => {});
  const fetchMock = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    if (url.includes('/reader/session')) {
      sessionReads += 1;
      // The owner changes after the first read: the receipt belongs to someone else now.
      return jsonResponse({ ...session, owner_id: sessionReads > 1 ? 'b' : 'a' });
    }
    if (url.includes('/coach-turn/status')) return jsonResponse({ status: 'pending', retry_after_seconds: 1 });
    return jsonResponse({ detail: 'unexpected request' }, 500);
  });
  vi.stubGlobal('fetch', fetchMock);
  const text = { current: 'Queued question' };
  const intent = { current: 'improve' as const };
  const remember = vi.fn((nextText: string) => { text.current = nextText; });
  renderHook(() => useChatLifecycle({
    threadId: 't1', owner: 'a', expired, refresh,
    composer: { current: null }, busy: false, moving: false, externalBlocked: false,
    feedbackBusy: false, projectUncertain: false, stickToLatest: { current: true },
    draft: { text, intent, attachments: [], remember },
    initialPending: { key: 'k1', text: 'Queued question' },
  }));
  await waitFor(() => expect(expired).toHaveBeenCalled(), { timeout: 8000 });
  expect(refresh).not.toHaveBeenCalled();
  expect(remember).not.toHaveBeenLastCalledWith('', null, []);
});
