/**
 * Reply-loading QA: placeholder → long-wait note → streaming → saved, at two widths
 * and in both appearances, against the disposable mock stack.
 *
 * The stream request is held ~14 s with a CDP Fetch pause and then forwarded
 * untouched, so every event and chunk ordering stays genuine. That gives the
 * placeholder a real 10 s+ single-step wait so the reassurance note can appear,
 * and it keeps the streamed reply on screen long enough to observe the swap to
 * the saved transcript.
 *
 * A 50 ms in-page sampler records the transition so three things are provable:
 * there is never a frame with neither the streamed preview nor the saved reply,
 * the transcript content top does not shift at the swap, and the saved reply
 * appears exactly once.
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { startStack, tempWorkspace, type Stack } from './stack';

const SHOTS = '/private/tmp/codesign-loading';
const WORKSPACE = tempWorkspace('codesign-pw-loading-');
const PORT = 8144;
const QUESTION = 'Older pedestrians near the market cannot cross before the light changes. What should I check next?';
const STREAM_DELAY_MS = 14_000;
// The streamed heading reads "writing" and turns to "finishing" after 1.2 s without new text,
// so either name is correct while the unsaved preview is on screen.
const WRITING_NAME = 'Coach writing, not saved yet';
const FINISHING_NAME = 'Coach finishing, not saved yet';
const WRITING_NAMES = [WRITING_NAME, FINISHING_NAME];
const LONG_WAIT_COPY = 'Still working on it. Thoughtful replies can take a little longer.';
const MAX_SHIFT_PX = 8;

mkdirSync(SHOTS, { recursive: true });

let stack: Stack;

test.beforeAll(async () => {
  stack = await startStack(WORKSPACE, PORT);
});

test.afterAll(async () => {
  await stack.stop();
});

interface Sample {
  t: number;
  placeholder: boolean;
  label: string;
  note: boolean;
  preview: boolean;
  previewChars: number;
  saved: number;
  student: number;
  /** Scroll-independent content offset of the chat column (layout shift probe). */
  columnTop: number | null;
  /** Viewport-relative top of the last reply block (diagnostic only). */
  replyTop: number | null;
}

interface ContrastStyle {
  color: string;
  opacity: number;
  background: string;
  fontSize: string;
}

/** Sign in as the disposable guest, create a chat and open it at the target size. */
async function openChat(page: Page, width: number, height: number): Promise<string> {
  await page.goto(stack.url);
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
  await page.goto(`${stack.url}/chats/${chatId}`);
  await page.getByRole('radio', { name: 'Design coaching', exact: true }).check();
  return chatId;
}

/** Hold the real stream request for `delayMs`, then forward it untouched. */
async function delayStream(page: Page, delayMs: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*stream*', requestStage: 'Request' }] });
  cdp.on('Fetch.requestPaused', (event) => {
    void (async () => {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      await cdp.send('Fetch.continueRequest', { requestId: event.requestId }).catch(() => {});
    })();
  });
}

/** Collapse the separator some engines insert before punctuation in an accessible name. */
function normalizeName(name: string): string {
  return name.replace(/\s+([,.!?;:])/g, '$1').replace(/\s+/g, ' ').trim();
}

/** Start the 50 ms transition sampler used for the gap and shift assertions. */
async function startSampler(page: Page): Promise<void> {
  await page.evaluate(() => {
    const scroller = document.querySelector('.transcript');
    const samples: Sample[] = [];
    const state = { samples, running: true };
    (window as unknown as { __loading: typeof state }).__loading = state;
    const lastReply = (): Element | null => {
      const nodes = document.querySelectorAll('.message');
      return nodes.length ? nodes[nodes.length - 1] : null;
    };
    const tick = (): void => {
      if (!state.running) return;
      const column = document.querySelector('.chat-column');
      const reply = lastReply();
      const preview = document.querySelector('.message.preview');
      samples.push({
        t: performance.now(),
        placeholder: Boolean(document.querySelector('.thinking-indicator')),
        label: document.querySelector('.thinking-label')?.textContent ?? '',
        note: Boolean(document.querySelector('.thinking-note')),
        preview: Boolean(preview),
        previewChars: (preview?.querySelector('.message-content')?.textContent ?? '').length,
        saved: document.querySelectorAll('.message.coach .message-content').length,
        student: document.querySelectorAll('.message.student').length,
        columnTop: column && scroller
          ? column.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
          : null,
        replyTop: reply ? reply.getBoundingClientRect().top : null,
      });
      window.setTimeout(tick, 50);
    };
    tick();
  });
}

async function stopSampler(page: Page): Promise<Sample[]> {
  return page.evaluate(() => {
    const state = (window as unknown as { __loading?: { running: boolean; samples: Sample[] } }).__loading;
    if (!state) return [];
    state.running = false;
    return state.samples;
  });
}

/** Read the resolved text colour, opacity and local background of one selector. */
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

/** WCAG contrast of `color` at `alpha` over the style's own background. */
function ratioAt(style: ContrastStyle, alpha: number): number {
  const [fr, fg, fb] = channels(style.color);
  const [br, bg, bb] = channels(style.background);
  const foreground: [number, number, number, number] = [
    fr * alpha + br * (1 - alpha),
    fg * alpha + bg * (1 - alpha),
    fb * alpha + bb * (1 - alpha),
    1,
  ];
  const a = relativeLuminance(foreground);
  const b = relativeLuminance([br, bg, bb, 1]);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** Plain ratio (element opacity only) and the worst ratio at the marker's own keyframe floor. */
function contrastReport(style: ContrastStyle, floorOpacity = 1): Record<string, unknown> {
  const alpha = channels(style.color)[3] * style.opacity;
  return {
    ...style,
    plain: Number(ratioAt(style, alpha).toFixed(2)),
    worst: Number(ratioAt(style, Math.min(alpha, floorOpacity)).toFixed(2)),
  };
}

for (const appearance of ['light', 'dark'] as const) {
  test.describe(`${appearance} appearance`, () => {
    test.use({ colorScheme: appearance });

    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      test(`placeholder, long wait, streaming and saved reply at ${viewport.width} px (${appearance})`, async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        page.on('console', (message) => {
          if (message.type() === 'error'
            && !message.text().includes('status of 401')
            && !message.text().includes('Failed to load resource')) errors.push(message.text());
        });
        const prefix = `${appearance}-${viewport.width}`;
        const report: Record<string, unknown> = { appearance, viewport };

        const chatId = await openChat(page, viewport.width, viewport.height);
        const backdrop = await readStyle(page, '.chat-column');
        expect(backdrop, 'the transcript backdrop resolved').not.toBeNull();
        const backdropLuminance = relativeLuminance(channels(backdrop!.background));
        report.backdrop = { ...backdrop, luminance: Number(backdropLuminance.toFixed(3)) };
        if (appearance === 'dark') expect(backdropLuminance).toBeLessThan(0.2);
        else expect(backdropLuminance).toBeGreaterThan(0.5);

        await delayStream(page, STREAM_DELAY_MS);
        await startSampler(page);
        const sentAt = Date.now();
        const draft = page.getByRole('textbox', { name: 'Your project contribution', exact: true });
        await draft.fill(QUESTION);
        await page.getByRole('button', { name: 'Send message', exact: true }).click();

        // 1. Placeholder carrying the server step text.
        const placeholder = page.locator('.thinking-indicator');
        await expect(placeholder).toBeVisible({ timeout: 10_000 });
        const label = page.locator('.thinking-label');
        await expect.poll(async () => (await label.textContent())?.trim() ?? '', { timeout: 10_000 })
          .not.toBe('');
        const firstLabel = (await label.textContent())?.trim() ?? '';
        await page.screenshot({ path: `${SHOTS}/${prefix}-1-placeholder.png` });

        // 2. The long-wait note after ~10 s on one step, with its contrast.
        const note = page.locator('.thinking-note');
        await expect(note).toBeVisible({ timeout: 25_000 });
        const noteAtMs = Date.now() - sentAt;
        expect(noteAtMs).toBeGreaterThanOrEqual(9_500);
        await expect(note).toHaveText(LONG_WAIT_COPY);
        await expect(label).toHaveText(firstLabel);
        // The note enters with a 220 ms fade; measure it once the animation settles.
        await expect.poll(async () => Number(await note.evaluate((element) => getComputedStyle(element).opacity)),
          { timeout: 5_000 }).toBe(1);
        report.label = contrastReport((await readStyle(page, '.thinking-label'))!);
        report.note = contrastReport((await readStyle(page, '.thinking-note'))!);
        await page.screenshot({ path: `${SHOTS}/${prefix}-2-longwait.png` });

        // 3. Streaming reply with the accessible "not saved yet" heading.
        await page.waitForFunction(() => Boolean(document.querySelector('.message.preview')), undefined,
          { timeout: 25_000, polling: 16 });
        // Read the accessibility tree while the unsaved reply is on screen.
        const aria = await page.locator('.message.preview').ariaSnapshot();
        const accessibleName = aria.match(/heading "([^"]*)"/)?.[1] ?? '';
        report.streaming = { accessibleName, intended: WRITING_NAMES, aria };
        writeFileSync(`${SHOTS}/${prefix}-3-streaming-aria.txt`, aria);
        expect(WRITING_NAMES, `streamed heading name: ${accessibleName}`).toContain(normalizeName(accessibleName));
        await expect(page.locator('.message.preview .writing-marker')).toBeVisible();
        // Read the marker colour before the short streamed window can close.
        const markerStyle = await readStyle(page, '.message.preview .writing-marker');
        await page.screenshot({ path: `${SHOTS}/${prefix}-3-streaming.png` });
        const previewAtScreenshot = await page.evaluate(() => Boolean(document.querySelector('.message.preview')));
        // The marker breathes between opacity .55 and 1; sample what is actually painted.
        const opacities: number[] = [];
        for (let index = 0; index < 4; index += 1) {
          try {
            opacities.push(Number(await page.locator('.message.preview .writing-marker')
              .evaluate((element) => getComputedStyle(element).opacity)));
          } catch {
            break;
          }
          await page.waitForTimeout(90);
        }
        if (markerStyle) {
          report.marker = {
            ...contrastReport(markerStyle, Math.min(...opacities)),
            opacities,
            previewAtScreenshot,
          };
        }

        // 4. Saved transcript replaces it: one coach message, no preview article.
        const savedCoach = page.locator('.message.coach .message-content');
        await expect(savedCoach).toHaveCount(1, { timeout: 30_000 });
        await expect(page.locator('.message.preview')).toHaveCount(0);
        await expect(page.locator('.thinking-indicator')).toHaveCount(0);
        await expect(page.locator('.turn-status')).toHaveText('Your answer is ready.');
        await page.screenshot({ path: `${SHOTS}/${prefix}-4-saved.png` });

        // Let the sampler record a few frames of the saved state before stopping.
        await page.waitForTimeout(200);
        const samples = await stopSampler(page);
        writeFileSync(`${SHOTS}/${prefix}-samples.json`, JSON.stringify(samples));

        // Sampler-derived invariants.
        const streamingStart = samples.findIndex((sample) => sample.preview);
        expect(streamingStart, 'the streamed preview was observed').toBeGreaterThanOrEqual(0);
        const afterStreaming = samples.slice(streamingStart);
        const gap = afterStreaming.filter((sample) => !sample.preview && sample.saved < 1);
        expect(gap.length, `frames with neither preview nor saved reply: ${JSON.stringify(gap.slice(0, 5))}`).toBe(0);
        expect(Math.max(...afterStreaming.map((sample) => sample.saved))).toBe(1);
        expect(samples[samples.length - 1]).toMatchObject({ preview: false, saved: 1 });

        const worstShift = (values: Array<number | null>): number => values
          .filter((value): value is number => value !== null)
          .reduce((worst, value, index, all) => index === 0 ? worst : Math.max(worst, Math.abs(value - all[index - 1])), 0);
        // The swap window starts with the streamed preview; the empty-chat layout
        // release at send time is measured separately as a diagnostic.
        const contentShift = worstShift(afterStreaming.map((sample) => sample.columnTop));
        const sendShift = worstShift(samples.slice(0, streamingStart).map((sample) => sample.columnTop));
        // Diagnostic: the reply moves down when the student's own message is inserted above it.
        const replyShift = worstShift(afterStreaming.map((sample) => sample.replyTop));
        report.shift = {
          contentTopAtSwapPx: Number(contentShift.toFixed(1)),
          contentTopAtSendPx: Number(sendShift.toFixed(1)),
          replyBlockPx: Number(replyShift.toFixed(1)),
        };
        expect(contentShift, 'transcript content top shift at the swap (px)').toBeLessThanOrEqual(MAX_SHIFT_PX);

        // Saved once, composer free.
        await expect(draft).toHaveValue('');
        const stored = await page.evaluate(async (thread) => {
          const response = await fetch(`/api/v1/reader/threads/${thread}/messages/page`);
          return (await response.json()).total_count as number;
        }, chatId);
        expect(stored).toBe(2);

        // 5. Review Summary tab is exactly "Summary" (no unlock hint).
        await page.locator('.path-toggle').click();
        const summary = page.getByRole('tab', { name: /Summary/ });
        await expect(summary).toBeVisible();
        expect((await summary.textContent())?.trim()).toBe('Summary');
        expect(await summary.getAttribute('aria-description')).toBeNull();
        await page.screenshot({ path: `${SHOTS}/${prefix}-5-review.png` });

        // Contrast gate for the placeholder copy in this appearance.
        for (const key of ['label', 'note'] as const) {
          const entry = report[key] as { plain: number } | undefined;
          expect(entry?.plain, `${key} contrast`).toBeGreaterThanOrEqual(4.5);
        }
        writeFileSync(`${SHOTS}/${prefix}-report.json`, JSON.stringify(report, null, 2));

        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
        expect(errors).toEqual([]);
      });
    }
  });
}

/**
 * The stated contract: the unsaved reply's heading exposes exactly
 * "Coach writing, not saved yet" (or "finishing" after a quiet 1.2 s). The flow tests above tolerate a separator that
 * some engines insert before the comma, so this check keeps the exact copy visible
 * as its own red/green signal.
 */
test.describe('accessible name', () => {
  test.use({ colorScheme: 'light' });

  test('the unsaved reply heading names the unsaved reply exactly', async ({ page }) => {
    await openChat(page, 1440, 900);
    await delayStream(page, 2_000);
    const draft = page.getByRole('textbox', { name: 'Your project contribution', exact: true });
    await draft.fill(QUESTION);
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await page.waitForFunction(() => Boolean(document.querySelector('.message.preview')), undefined,
      { timeout: 25_000, polling: 16 });
    const aria = await page.locator('.message.preview').ariaSnapshot();
    writeFileSync(`${SHOTS}/strict-aria.txt`, aria);
    const accessibleName = aria.match(/heading "([^"]*)"/)?.[1] ?? '';
    writeFileSync(`${SHOTS}/strict-accessible-name.json`, JSON.stringify({
      accessibleName,
      intended: WRITING_NAMES,
      normalized: normalizeName(accessibleName),
      aria,
    }, null, 2));
    await page.screenshot({ path: `${SHOTS}/strict-3-streaming.png` });
    expect(WRITING_NAMES, 'exact accessible name of the streaming heading').toContain(accessibleName);
  });
});
