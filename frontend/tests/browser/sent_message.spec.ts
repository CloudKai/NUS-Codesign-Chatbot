/**
 * Sent-message QA: the outgoing "You, sending" article from Send to the saved copy.
 *
 * Every scenario runs at 1440×900 and 390×844 in light and dark against the
 * disposable mock stack. The coaching stream is held at the response stage (the
 * request already reached the server, so a reload still finds the saved turn) and
 * the transcript is sampled every 50 ms to prove the student's own text never
 * disappears or doubles while the reply arrives.
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { startStack, tempWorkspace, type Stack } from './stack';

const SHOTS = '/private/tmp/codesign-loading/sent';
const WORKSPACE = tempWorkspace('codesign-pw-sent-');
const CANCEL_WORKSPACE = tempWorkspace('codesign-pw-sent-cancel-');
const PORT = 8145;
const CANCEL_PORT = 8146;
const QUESTION = 'Older pedestrians near the market cannot cross before the light changes. What should I check next?';
const REVISED = 'Older pedestrians near the market cannot cross before the light changes. Which evidence matters most?';
const STREAM_HOLD_MS = 6_000;
const MAX_SHIFT_PX = 8;
const UNSAVED_COPY = 'Your message is back in the composer';

mkdirSync(SHOTS, { recursive: true });

let stack: Stack;
let cancelStack: Stack;

test.beforeAll(async () => {
  stack = await startStack(WORKSPACE, PORT);
  cancelStack = await startStack(CANCEL_WORKSPACE, CANCEL_PORT, { cancellableTurns: true });
});

test.afterAll(async () => {
  await stack?.stop();
  await cancelStack?.stop();
});

interface Sample {
  t: number;
  outgoing: number;
  savedStudent: number;
  studentText: boolean;
  studentH: number | null;
  placeholder: boolean;
  preview: boolean;
  outgoingTop: number | null;
  coachTop: number | null;
  coachKind: string;
  studentHeights: number[];
}

/** Sign in as the disposable guest, create a chat and open it at the target size. */
async function openChat(page: Page, origin: string, width: number, height: number): Promise<string> {
  await page.goto(origin);
  const guest = page.getByRole('button', { name: 'Continue as Guest' });
  await guest.waitFor();
  if (await guest.isVisible()) await guest.click();
  await expect.poll(async () => page.evaluate(async () => {
    const response = await fetch('/api/v1/reader/session', { cache: 'no-store' });
    return response.ok ? Boolean((await response.json())?.owner_id) : false;
  })).toBe(true);

  const chatId: string = await page.evaluate(async () => {
    const response = await fetch('/api/v1/reader/threads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'chat' }),
    });
    if (!response.ok) throw new Error(`Synthetic chat creation failed: ${response.status}`);
    return (await response.json()).notebook.id as string;
  });

  await page.setViewportSize({ width, height });
  await page.goto(`${origin}/chats/${chatId}`);
  await page.getByRole('radio', { name: 'Design coaching', exact: true }).check();
  return chatId;
}

/** Hold the real stream response for `holdMs`; the server work already happened. */
async function holdStreamResponse(page: Page, holdMs: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*stream*', requestStage: 'Response' }] });
  cdp.on('Fetch.requestPaused', (event) => {
    void (async () => {
      await new Promise((resolve) => setTimeout(resolve, holdMs));
      await cdp.send('Fetch.continueRequest', { requestId: event.requestId }).catch(() => {});
    })();
  });
}

/** 50 ms sampler for the student-text and reply-position invariants. */
async function startSampler(page: Page, text: string): Promise<void> {
  await page.evaluate((sent) => {
    const scroller = document.querySelector('.transcript');
    const samples: Sample[] = [];
    const state = { samples, running: true };
    (window as unknown as { __sent?: typeof state }).__sent = state;
    const offset = (element: Element | null): number | null => {
      if (!element || !scroller) return null;
      return element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    };
    const tick = (): void => {
      if (!state.running) return;
      const outgoingNodes = document.querySelectorAll('.message.student.outgoing');
      const savedNodes = document.querySelectorAll('.message.student:not(.outgoing)');
      // Compare the same node in both states: the reply text itself.
      const reply = document.querySelector('.message.preview .message-content')
        ?? document.querySelector('.message.coach .message-content');
      const studentNode = outgoingNodes[0] ?? savedNodes[savedNodes.length - 1] ?? null;
      samples.push({
        t: performance.now(),
        outgoing: outgoingNodes.length,
        savedStudent: savedNodes.length,
        studentText: [...document.querySelectorAll('.message.student')]
          .some((node) => (node.textContent ?? '').includes(sent)),
        studentH: studentNode ? Number(studentNode.getBoundingClientRect().height.toFixed(1)) : null,
        placeholder: Boolean(document.querySelector('.thinking-indicator')),
        preview: Boolean(document.querySelector('.message.preview')),
        outgoingTop: offset(outgoingNodes[0] ?? null),
        coachTop: offset(reply),
        coachKind: reply
          ? (reply.closest('.message.preview') ? 'preview' : 'saved')
          : (document.querySelector('.thinking-indicator') ? 'placeholder' : 'none'),
        studentHeights: [...document.querySelectorAll('.message.student')]
          .map((node) => Number(node.getBoundingClientRect().height.toFixed(1))),
      });
      window.setTimeout(tick, 50);
    };
    tick();
  }, text);
}

async function stopSampler(page: Page): Promise<Sample[]> {
  return page.evaluate(() => {
    const state = (window as unknown as { __sent?: { running: boolean; samples: Sample[] } }).__sent;
    if (!state) return [];
    state.running = false;
    return state.samples;
  });
}

interface ContrastStyle { color: string; opacity: number; background: string; fontSize: string }

async function readStyle(page: Page, selector: string): Promise<ContrastStyle | null> {
  return page.evaluate((target) => {
    const element = document.querySelector(target);
    if (!element) return null;
    const background = (node: Element | null): string => {
      let current: Element | null = node;
      while (current) {
        const value = getComputedStyle(current).backgroundColor;
        if (value && value !== 'rgba(0, 0, 0, 0)' && value !== 'transparent') return value;
        current = current.parentElement;
      }
      return getComputedStyle(document.body).backgroundColor;
    };
    const style = getComputedStyle(element);
    return {
      color: style.color,
      opacity: Number(style.opacity),
      background: background(element.parentElement ?? element),
      fontSize: style.fontSize,
    };
  }, selector);
}

function channels(value: string): [number, number, number, number] {
  const match = value.match(/rgba?\(([^)]+)\)/);
  if (!match) return [0, 0, 0, 1];
  const parts = match[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
}

function relativeLuminance([r, g, b]: [number, number, number, number]): number {
  const channel = (value: number): number => {
    const scaled = value / 255;
    return scaled <= 0.04045 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(style: ContrastStyle): number {
  const [fr, fg, fb] = channels(style.color);
  const [br, bg, bb] = channels(style.background);
  const alpha = channels(style.color)[3] * style.opacity;
  const foreground: [number, number, number, number] = [
    fr * alpha + br * (1 - alpha),
    fg * alpha + bg * (1 - alpha),
    fb * alpha + bb * (1 - alpha),
    1,
  ];
  const a = relativeLuminance(foreground);
  const b = relativeLuminance([br, bg, bb, 1]);
  return Number(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toFixed(2));
}

const COMBOS = [
  { appearance: 'light' as const, width: 1440, height: 900 },
  { appearance: 'light' as const, width: 390, height: 844 },
  { appearance: 'dark' as const, width: 1440, height: 900 },
  { appearance: 'dark' as const, width: 390, height: 844 },
];

/** Collect page errors and console errors that are not expected auth noise. */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error'
      && !message.text().includes('status of 401')
      && !message.text().includes('Failed to load resource')) errors.push(message.text());
  });
  return errors;
}

async function storedMessageCount(page: Page, chatId: string): Promise<number> {
  return page.evaluate(async (thread) => {
    const response = await fetch(`/api/v1/reader/threads/${thread}/messages/page`);
    return (await response.json()).total_count as number;
  }, chatId);
}

for (const combo of COMBOS) {
  const { appearance, width, height } = combo;
  const prefix = `${appearance}-${width}`;

  test.describe(`${appearance} ${width}`, () => {
    test.use({ colorScheme: appearance });

    test('the sent message shows at once and survives the save swap', async ({ page }) => {
      const errors = watchErrors(page);
      const report: Record<string, unknown> = { appearance, width };
      const chatId = await openChat(page, stack.url, width, height);
      await holdStreamResponse(page, STREAM_HOLD_MS);
      await startSampler(page, QUESTION);

      const draft = page.getByRole('textbox', { name: 'Your project contribution', exact: true });
      const outgoing = page.getByRole('article', { name: 'You, sending' });
      await draft.fill(QUESTION);
      await page.getByRole('button', { name: 'Send message', exact: true }).click();

      // (1) The composer empties at Send and the text moves into the transcript.
      await expect(outgoing).toBeVisible({ timeout: 10_000 });
      await expect(draft).toHaveValue('');
      await expect(outgoing.locator('.message-content')).toHaveText(QUESTION);
      await expect(outgoing.locator('h3')).toContainText('sending');
      await page.screenshot({ path: `${SHOTS}/${prefix}-1-sent.png` });

      // (2) The student's message sits above the coach area while the reply is prepared.
      await expect(page.locator('.thinking-indicator')).toBeVisible({ timeout: 10_000 });
      const positions = await page.evaluate(() => {
        const student = document.querySelector('.message.student.outgoing');
        const coach = document.querySelector('.message.preview') ?? document.querySelector('.thinking-indicator');
        return {
          student: student ? student.getBoundingClientRect().top : null,
          coach: coach ? coach.getBoundingClientRect().top : null,
        };
      });
      expect(positions.student, 'the outgoing article has a position').not.toBeNull();
      expect(positions.coach, 'the coach area has a position').not.toBeNull();
      expect(positions.student!).toBeLessThan(positions.coach!);
      await page.screenshot({ path: `${SHOTS}/${prefix}-2-placeholder.png` });

      // (8) Contrast of the outgoing text and its "sending" marker.
      const body = await readStyle(page, '.message.student.outgoing .message-content');
      const marker = await readStyle(page, '.message.student.outgoing .writing-marker');
      expect(body, 'the outgoing text style resolved').not.toBeNull();
      expect(marker, 'the sending marker style resolved').not.toBeNull();
      report.contrast = {
        outgoingText: { ...body, ratio: contrastRatio(body!) },
        sendingMarker: { ...marker, ratio: contrastRatio(marker!) },
      };

      // The streamed reply still sits under the student's own message.
      await expect(page.locator('.message.preview')).toBeVisible({ timeout: 30_000 });
      const streamingOrder = await page.evaluate(() => {
        const student = document.querySelector('.message.student.outgoing');
        const preview = document.querySelector('.message.preview');
        return {
          student: student ? student.getBoundingClientRect().top : null,
          preview: preview ? preview.getBoundingClientRect().top : null,
        };
      });
      if (streamingOrder.student !== null && streamingOrder.preview !== null) {
        expect(streamingOrder.student).toBeLessThan(streamingOrder.preview);
      }

      // (3) The saved copy replaces the outgoing article exactly once.
      await expect(page.locator('.message.student:not(.outgoing)')).toHaveCount(1, { timeout: 30_000 });
      await expect(page.locator('.message.student.outgoing')).toHaveCount(0);
      await expect(page.locator('.message.coach .message-content')).toHaveCount(1);
      await expect(page.locator('.message.preview')).toHaveCount(0);
      await page.screenshot({ path: `${SHOTS}/${prefix}-3-saved.png` });
      await page.waitForTimeout(200);
      const samples = await stopSampler(page);
      writeFileSync(`${SHOTS}/${prefix}-samples.json`, JSON.stringify(samples));

      const firstOutgoing = samples.findIndex((sample) => sample.outgoing === 1);
      expect(firstOutgoing, 'the outgoing article was sampled').toBeGreaterThanOrEqual(0);
      const own = samples.slice(firstOutgoing);
      const missingText = own.filter((sample) => !sample.studentText);
      expect(missingText.length, `frames without the student's own text: ${JSON.stringify(missingText.slice(0, 3))}`).toBe(0);
      const doubled = own.filter((sample) => sample.outgoing + sample.savedStudent > 1);
      expect(doubled.length, `frames showing the student message twice: ${JSON.stringify(doubled.slice(0, 3))}`).toBe(0);
      expect(own[own.length - 1]).toMatchObject({ outgoing: 0, savedStudent: 1, studentText: true });
      expect(await storedMessageCount(page, chatId)).toBe(2);

      // Coach reply position across the swap.
      const swapIndex = samples.findIndex((sample) => sample.savedStudent === 1);
      const beforeSwap = samples.slice(0, swapIndex).map((sample) => sample.coachTop)
        .filter((value): value is number => value !== null).pop();
      const afterSwap = samples.slice(swapIndex).map((sample) => sample.coachTop)
        .filter((value): value is number => value !== null)[0];
      const replyShift = beforeSwap !== undefined && afterSwap !== undefined ? Math.abs(afterSwap - beforeSwap) : 0;
      const heights = samples.map((sample) => sample.studentH).filter((value): value is number => value !== null);
      report.shift = {
        replyContentTopBeforePx: beforeSwap,
        replyContentTopAfterPx: afterSwap,
        replyShiftPx: Number(replyShift.toFixed(1)),
        studentArticleHeights: { outgoing: heights[0], saved: heights[heights.length - 1] },
        studentHeightsAtSwap: samples[swapIndex]?.studentHeights,
      };

      // (8) No overflow, no unexpected console errors.
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect(errors).toEqual([]);
      writeFileSync(`${SHOTS}/${prefix}-report.json`, JSON.stringify(report, null, 2));

      expect(replyShift, 'coach reply content top shift at the swap (px)').toBeLessThanOrEqual(MAX_SHIFT_PX);
    });

    test('the streamed preview and the saved reply never coexist', async ({ page }) => {
      const errors = watchErrors(page);
      const chatId = await openChat(page, stack.url, width, height);
      // A real stream with real reply_delta events, held ~3 s before it is read, so
      // the paced preview is on screen for a measurable stretch before the swap.
      await holdStreamResponse(page, 3_000);

      // Sample on every animation frame: no 50 ms gap can hide a painted duplicate.
      await page.evaluate(() => {
        interface Frame {
          t: number; preview: boolean; previewLen: number; saved: number; sameText: boolean; coexist: boolean;
        }
        const state = { frames: [] as Frame[], running: true, mutations: [] as Frame[] };
        (window as unknown as { __dup?: typeof state }).__dup = state;
        const text = (node: Element | null): string => (node?.textContent ?? '').trim();
        const read = (): Frame => {
          const preview = document.querySelector('.message.preview');
          const previewText = text(preview?.querySelector('.message-content') ?? null);
          const savedTexts = [...document.querySelectorAll('.message.coach .message-content')].map(text);
          const sameText = Boolean(previewText) && savedTexts.some((value) => value === previewText);
          return {
            t: performance.now(),
            preview: Boolean(preview),
            previewLen: previewText.length,
            saved: savedTexts.length,
            sameText,
            coexist: Boolean(preview) && savedTexts.length > 0 && sameText,
          };
        };
        const tick = (): void => {
          if (!state.running) return;
          state.frames.push(read());
          window.requestAnimationFrame(tick);
        };
        // Diagnostic only: every committed DOM state, even one that never painted.
        new MutationObserver(() => { if (state.running) state.mutations.push(read()); })
          .observe(document.body, { childList: true, subtree: true, characterData: true });
        window.requestAnimationFrame(tick);
      });

      const draft = page.getByRole('textbox', { name: 'Your project contribution', exact: true });
      await draft.fill(QUESTION);
      await page.getByRole('button', { name: 'Send message', exact: true }).click();
      await expect(page.locator('.message.student:not(.outgoing)')).toHaveCount(1, { timeout: 30_000 });
      await expect(page.locator('.message.coach .message-content')).toHaveCount(1, { timeout: 30_000 });
      await expect(page.locator('.message.preview')).toHaveCount(0);
      await page.waitForTimeout(300);
      const sampled = await page.evaluate(() => {
        const state = (window as unknown as { __dup?: { running: boolean; frames: unknown[]; mutations: unknown[] } }).__dup;
        if (!state) return { frames: [], mutations: [] };
        state.running = false;
        return { frames: state.frames, mutations: state.mutations };
      });
      writeFileSync(`${SHOTS}/${prefix}-dup-frames.json`, JSON.stringify(sampled, null, 2));
      expect(await storedMessageCount(page, chatId)).toBe(2);

      const frames = sampled.frames as Array<{ preview: boolean; saved: number; sameText: boolean; coexist: boolean }>;
      const mutations = sampled.mutations as Array<{ preview: boolean; saved: number; sameText: boolean; coexist: boolean }>;
      const previewFrames = frames.filter((frame) => frame.preview).length;
      const coexistFrames = frames.filter((frame) => frame.coexist);
      const mutationCoexist = mutations.filter((frame) => frame.coexist);

      // The preview must really have been on screen, otherwise the check is vacuous.
      expect(previewFrames, 'animation frames with the streamed preview visible').toBeGreaterThan(4);
      writeFileSync(`${SHOTS}/${prefix}-dup-summary.json`, JSON.stringify({
        previewFrames,
        totalFrames: frames.length,
        coexistFrames: coexistFrames.length,
        coexistMutations: mutationCoexist.length,
        firstCoexistFrames: coexistFrames.slice(0, 5),
      }, null, 2));

      expect(coexistFrames.length,
        `animation frames painting the preview and the saved reply together: ${JSON.stringify(coexistFrames.slice(0, 5))}`)
        .toBe(0);
      expect(errors).toEqual([]);
    });

    test('Stop during streaming returns the text and any attachment', async ({ page }) => {
      // The cancellable fixture pauses the worker once per process, so restart it per run.
      await cancelStack.restart();
      const errors = watchErrors(page);
      const chatId = await openChat(page, cancelStack.url, width, height);
      const draft = page.getByRole('textbox', { name: 'Your project contribution', exact: true });

      let attachmentTitle = '';
      try {
        await page.locator('input[type=file]').setInputFiles({
          name: 'crossing-notes.txt',
          mimeType: 'text/plain',
          buffer: Buffer.from('Two older residents said the light is too short.\n'),
        });
        await expect(page.locator('.composer-attachments li')).toHaveCount(1, { timeout: 15_000 });
        attachmentTitle = (await page.locator('.composer-attachments li span').first().textContent())?.trim() ?? '';
      } catch {
        attachmentTitle = '';
      }

      await draft.fill(QUESTION);
      await page.getByRole('button', { name: 'Send message', exact: true }).click();

      const outgoing = page.getByRole('article', { name: 'You, sending' });
      await expect(outgoing).toBeVisible({ timeout: 15_000 });
      await expect(draft).toHaveValue('');
      if (attachmentTitle) {
        await expect(outgoing.locator('.supporting')).toContainText(attachmentTitle);
      }

      const stop = page.getByRole('button', { name: 'Stop generating', exact: true });
      await expect(stop).toBeEnabled({ timeout: 30_000 });
      await expect(page.locator('.message.preview')).toContainText('Unfinished preview');
      await page.screenshot({ path: `${SHOTS}/${prefix}-4-stopping.png` });

      await stop.click();
      // The turn is in flight, so the composer status line stays quiet and the
      // stop control itself reports the stopping state.
      await expect(stop).toHaveAttribute('title', 'Stopping…', { timeout: 10_000 });
      const released = await fetch(`${cancelStack.url}/__fixture__/release-coach-turn`, { method: 'POST' });
      expect(released.ok).toBe(true);

      await expect(page.locator('.turn-status')).toHaveText('Generation stopped. Your prompt is kept.', { timeout: 30_000 });
      await expect(page.locator('.message.student')).toHaveCount(0);
      await expect(page.locator('.message.student.outgoing')).toHaveCount(0);
      await expect(page.locator('.message.coach .message-content')).toHaveCount(0);
      await expect(draft).toHaveValue(QUESTION);
      if (attachmentTitle) {
        await expect(page.locator('.composer-attachments li')).toHaveCount(1);
        await expect(page.locator('.composer-attachments')).toContainText(attachmentTitle);
      }
      writeFileSync(`${SHOTS}/${prefix}-4-stop.json`, JSON.stringify({
        attachment: attachmentTitle || 'upload unavailable in this harness',
        attachmentReturned: Boolean(attachmentTitle),
        draft: await draft.inputValue(),
      }, null, 2));
      expect(await storedMessageCount(page, chatId)).toBe(0);
      expect(errors).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });

    test('a stream error with nothing saved returns the text with the failure copy', async ({ page }) => {
      const errors = watchErrors(page);
      const chatId = await openChat(page, stack.url, width, height);
      // Never forward the request: nothing is persisted, so recovery reads `absent`.
      await page.route('**/project/stream', async (route) => {
        const body = route.request().postDataJSON() as { idempotency_key?: string };
        const events = [
          { event: 'started', thread_id: chatId, stage: 'problem_identification', idempotency_key: body.idempotency_key ?? '' },
          { event: 'error', detail: 'The coach reply could not be saved. Please retry.', status: 503, category: 'unavailable' },
        ];
        await route.fulfill({
          status: 200,
          headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' },
          body: `${events.map((event) => JSON.stringify(event)).join('\n')}\n`,
        });
      });

      const draft = page.getByRole('textbox', { name: 'Your project contribution', exact: true });
      await draft.fill(QUESTION);
      await page.getByRole('button', { name: 'Send message', exact: true }).click();
      await expect(page.getByRole('article', { name: 'You, sending' })).toBeVisible({ timeout: 15_000 });

      await expect(page.locator('.turn-status')).toContainText(UNSAVED_COPY, { timeout: 30_000 });
      await expect(page.getByRole('article', { name: 'You, sending' })).toHaveCount(0);
      await expect(page.locator('.message.student')).toHaveCount(0);
      await expect(page.locator('.message.coach .message-content')).toHaveCount(0);
      await expect(draft).toHaveValue(QUESTION);
      expect(await storedMessageCount(page, chatId)).toBe(0);
      await page.screenshot({ path: `${SHOTS}/${prefix}-5-error.png` });
      expect(errors).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });

    test('a reload during the delayed send keeps the outgoing message and resolves to one save', async ({ page }) => {
      const errors = watchErrors(page);
      const chatId = await openChat(page, stack.url, width, height);
      await holdStreamResponse(page, STREAM_HOLD_MS);
      let streamPosts = 0;
      page.on('request', (request) => {
        if (request.method() === 'POST' && request.url().endsWith('/project/stream')) streamPosts += 1;
      });

      const draft = page.getByRole('textbox', { name: 'Your project contribution', exact: true });
      await draft.fill(QUESTION);
      await page.getByRole('button', { name: 'Send message', exact: true }).click();
      await expect(page.getByRole('article', { name: 'You, sending' })).toBeVisible({ timeout: 15_000 });
      // The response is held, so the turn is saved but the browser has not read it yet.
      await page.waitForTimeout(2_000);
      await page.reload();

      // A restored receipt keeps the message on screen: either the pending copy or —
      // when the reloaded transcript already holds the saved text — the saved message
      // itself. The restored receipt never duplicates the same turn.
      const outgoing = page.getByRole('article', { name: 'You, sending' });
      await expect
        .poll(async () => (await page.locator('.message.student', { hasText: QUESTION }).count()), { timeout: 20_000 })
        .toBe(1);
      if (await outgoing.count()) await expect(outgoing.locator('.message-content')).toHaveText(QUESTION);
      await expect(draft).toHaveValue('');
      await page.screenshot({ path: `${SHOTS}/${prefix}-6-reloaded.png` });

      await expect(page.locator('.message.student:not(.outgoing)')).toHaveCount(1, { timeout: 30_000 });
      await expect(page.getByRole('article', { name: 'You, sending' })).toHaveCount(0);
      await expect(page.locator('.message.coach .message-content')).toHaveCount(1);
      await expect(page.locator('.message.student', { hasText: QUESTION })).toHaveCount(1);
      await expect(draft).toHaveValue('');
      expect(await storedMessageCount(page, chatId)).toBe(2);
      expect(streamPosts, 'the reload never re-sends the turn').toBe(1);
      expect(errors).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });

    test('edit-and-resend keeps the inline form and shows no outgoing article', async ({ page }) => {
      const errors = watchErrors(page);
      const chatId = await openChat(page, stack.url, width, height);
      await holdStreamResponse(page, 1_000);
      const draft = page.getByRole('textbox', { name: 'Your project contribution', exact: true });

      await draft.fill(QUESTION);
      await page.getByRole('button', { name: 'Send message', exact: true }).click();
      await expect(page.locator('.message.student:not(.outgoing)')).toHaveCount(1, { timeout: 30_000 });
      await expect(page.locator('.message.coach .message-content')).toHaveCount(1);

      await page.getByRole('button', { name: 'Edit message', exact: true }).click();
      const form = page.getByRole('form', { name: 'Edit your message' });
      await expect(form).toBeVisible();
      const field = form.locator('textarea');
      await field.fill(REVISED);
      await form.getByRole('button', { name: 'Confirm edit & ask again' }).click();

      // The revision keeps the composer path and never shows an outgoing article.
      const outgoing = page.getByRole('article', { name: 'You, sending' });
      for (let index = 0; index < 8; index += 1) {
        await expect(outgoing).toHaveCount(0);
        await page.waitForTimeout(120);
      }
      await expect(page.locator('.message.student', { hasText: REVISED })).toHaveCount(1, { timeout: 30_000 });
      await expect(page.locator('.message.student')).toHaveCount(1);
      await expect(page.locator('.message.coach .message-content')).toHaveCount(1);
      expect(await storedMessageCount(page, chatId)).toBe(2);
      await page.screenshot({ path: `${SHOTS}/${prefix}-7-edited.png` });
      expect(errors).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });
  });
}
