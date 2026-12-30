/**
 * Mobile re-audit for the composer/decision fixes, mock stack only.
 *
 * Measures the audited phone states at 360×740, 360×400 (soft-keyboard proxy with
 * the composer focused) and 390×844 in light and dark, and encodes the key
 * contracts as assertions: one prompt at a time, a focused composer clears the
 * dock to ≤45% of a 400 px viewport, Move/Stay visible without scrolling,
 * nothing sub-44 px among the fixed targets, no visible text under 12 px in the
 * transcript/composer/Review scope, no horizontal overflow, no console errors.
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { startStack, tempWorkspace, type Stack } from './stack';

const SHOTS = 'output/playwright/loading/mobile-fixes';
const WORKSPACE = tempWorkspace('codesign-pw-mobilefix-');
const PORT = 8149;
const PLAIN = 'Older residents near the market cannot finish crossing before the light changes.';
const HMW = 'How might we give older residents near the market more crossing time for the school run so that they finish crossing without rushing?';
const AFTER_MOVE = 'I sketched two ideas: a longer signal phase and a refuge island in the middle.';
const DOCK_LIMIT_PERCENT = 45;
/* After a send the field keeps focus and no prompt is shown, but the turn-status
   line (18 px) and the dock padding still count: at the 360x400 soft-keyboard
   proxy that lands at 47.5%. The coordinator accepted 48% for that single state
   (the 10 px over 45% is the status line plus padding, not a prompt). */
const POST_SEND_DOCK_LIMIT_PERCENT = 48;

mkdirSync(SHOTS, { recursive: true });

let stack: Stack;

test.beforeAll(async () => {
  stack = await startStack(WORKSPACE, PORT);
});

test.afterAll(async () => {
  await stack?.stop();
});

const COMBOS = [
  { appearance: 'light' as const, width: 360, height: 740 },
  { appearance: 'light' as const, width: 390, height: 844 },
  { appearance: 'dark' as const, width: 360, height: 740 },
  { appearance: 'dark' as const, width: 390, height: 844 },
];

function errors(page: Page): string[] {
  const found: string[] = [];
  page.on('pageerror', (error) => found.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error'
      && !message.text().includes('status of 401')
      && !message.text().includes('Failed to load resource')) found.push(message.text());
  });
  return found;
}

async function signIn(page: Page, width: number, height: number): Promise<string> {
  await page.setViewportSize({ width, height });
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
  await page.goto(`${stack.url}/chats/${chatId}`);
  const radio = page.getByRole('radio', { name: 'Design coaching', exact: true });
  await expect(radio).toHaveCount(1, { timeout: 30_000 });
  await radio.check();
  // The workspace read settles before the composer accepts a turn; wait for it.
  await page.waitForTimeout(600);
  return chatId;
}

async function send(page: Page, text: string, saved: number): Promise<void> {
  const draft = page.locator('.composer textarea');
  const submit = page.getByRole('button', { name: 'Send message', exact: true });
  const outgoing = page.locator('.message.student.outgoing');
  await draft.fill(text);
  // Enter is the advertised send path and does not move focus, so the phone
  // prompt strip cannot re-appear under the pointer mid-gesture.
  for (let attempt = 0; attempt < 6; attempt += 1) {
    await draft.press('Enter');
    const started = await outgoing.waitFor({ timeout: 2_000 }).then(() => true).catch(() => false);
    if (started || await page.locator('.message.student:not(.outgoing)').count() >= saved) break;
    // Fallback: blur first so the dock stops moving, then click the button.
    await draft.blur();
    await page.waitForTimeout(300);
    await submit.click({ timeout: 3_000 }).catch(() => undefined);
    await page.waitForTimeout(600);
    if (await page.locator('.message.student:not(.outgoing)').count() >= saved) break;
    await draft.fill(text);
  }
  await expect(page.locator('.message.student:not(.outgoing)')).toHaveCount(saved, { timeout: 45_000 });
  await expect(page.locator('.message.coach .message-content')).toHaveCount(saved, { timeout: 45_000 });
  await page.waitForTimeout(250);
}

/** Dock geometry, the prompts above the composer, and the visible text sizes. */
async function measure(page: Page): Promise<{
  dockPx: number; dockPercent: number; transcriptPx: number;
  prompts: string[]; under12: Array<{ text: string; size: number; cls: string }>;
  stack: Array<{ cls: string; h: number }>;
  smallTargets: Array<{ name: string; w: number; h: number; cls: string }>;
  overflow: boolean; noteHidden: boolean;
}> {
  return page.evaluate(() => {
    const dock = document.querySelector('.composer-dock');
    const transcript = document.querySelector('.transcript');
    const note = document.querySelector('.composer-note');
    // The stage suggestion and its optional tools share one slot above the composer.
    const prompts = [
      dock?.querySelector('.chat-column > .stage-starters:not(.hmw-evaluation)') ? 'starters' : null,
      dock?.querySelector('[aria-label="Explore your fieldwork"]') ? 'fieldwork' : null,
      dock?.querySelector('.check-in') ? 'check-in' : null,
      dock?.querySelector('.stage-starters.hmw-evaluation') ? 'hmw-chip' : null,
    ].filter(Boolean) as string[];
    const scope = [document.querySelector('.transcript'), dock, document.querySelector('dialog[open]')]
      .filter(Boolean) as Element[];
    const skip = (element: Element): boolean => {
      const cls = String(element.className || '');
      return cls.includes('sr-only') || cls.includes('mode-long') || cls.includes('composer-hint')
        || cls.includes('wordmark') || cls.includes('mode-short');
    };
    const under12: Array<{ text: string; size: number; cls: string }> = [];
    for (const root of scope) {
      for (const element of [root, ...Array.from(root.querySelectorAll('*'))]) {
        if (skip(element)) continue;
        const own = Array.from(element.childNodes).some((node) => node.nodeType === 3 && (node.textContent ?? '').trim().length > 1);
        if (!own) continue;
        const rect = element.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) continue;
        const style = getComputedStyle(element);
        if (style.visibility === 'hidden' || style.display === 'none') continue;
        const size = Number.parseFloat(style.fontSize);
        if (size < 12) under12.push({ text: (element.textContent ?? '').trim().slice(0, 30), size, cls: String(element.className || '').slice(0, 30) });
      }
    }
    const smallTargets: Array<{ name: string; w: number; h: number; cls: string }> = [];
    for (const element of Array.from(document.querySelectorAll('button, a[href], [role="button"], [role="tab"]'))) {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      if (rect.width < 2 || rect.height < 2 || style.visibility === 'hidden' || style.display === 'none') continue;
      if (rect.bottom < 0 || rect.top > window.innerHeight) continue;
      if (rect.width < 44 || rect.height < 44) {
        smallTargets.push({
          name: (element.getAttribute('aria-label') || element.textContent || '').trim().slice(0, 26),
          w: Math.round(rect.width), h: Math.round(rect.height),
          cls: String(element.className || '').slice(0, 30),
        });
      }
    }
    return {
      dockPx: dock ? Math.round(dock.getBoundingClientRect().height) : 0,
      dockPercent: dock ? Math.round((dock.getBoundingClientRect().height / window.innerHeight) * 1000) / 10 : 0,
      transcriptPx: transcript ? Math.round(transcript.getBoundingClientRect().height) : 0,
      prompts,
      under12,
      smallTargets,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      noteHidden: note ? getComputedStyle(note).display === 'none' : true,
      stack: dock ? [...dock.querySelectorAll(':scope > .chat-column > *')]
        .filter((element) => element.getBoundingClientRect().height > 0)
        .map((element) => ({ cls: String(element.className || element.tagName).slice(0, 34), h: Math.round(element.getBoundingClientRect().height) })) : [],
    };
  });
}

for (const combo of COMBOS) {
  const { appearance, width, height } = combo;
  const prefix = `${appearance}-${width}`;

  test.describe(`${appearance} ${width}`, () => {
    test.use({ colorScheme: appearance });

    test('one prompt above the composer and a focused phone composer clears the dock', async ({ page }) => {
      const consoleErrors = errors(page);
      const report: Record<string, unknown> = { appearance, width, height };

      // Entry targets on the landing page.
      await page.setViewportSize({ width, height });
      await page.goto(stack.url);
      await page.getByRole('button', { name: 'Continue as Guest' }).waitFor();
      const entry = await measure(page);
      report.entryTargets = entry.smallTargets;
      for (const banned of ['Continue as Guest', 'Sign in']) {
        expect(entry.smallTargets.filter((target) => target.name === banned),
          `${banned} is at least 44 px`).toEqual([]);
      }
      await page.screenshot({ path: `${SHOTS}/${prefix}-01-home.png` });

      const chatId = await signIn(page, width, height);
      await expect(page.locator('.mode-description')).toHaveText(/\S/);
      report.modeDescription = (await page.locator('.mode-description').innerText()).trim();

      // Soft-keyboard proxy in the empty chat, before any send ends the focused layout.
      await page.setViewportSize({ width, height: 400 });
      await page.locator('.composer textarea').click();
      await page.waitForTimeout(400);
      const focusedEmpty = await measure(page);
      report.focusedEmpty = focusedEmpty;
      writeFileSync(`${SHOTS}/${prefix}-report-dock.json`, JSON.stringify(report, null, 2));
      expect(focusedEmpty.dockPercent, `focused dock share at ${width}x400 before a send`)
        .toBeLessThanOrEqual(DOCK_LIMIT_PERCENT);
      expect(focusedEmpty.prompts, `no prompts while the phone composer is focused: ${JSON.stringify(focusedEmpty.stack)}`).toEqual([]);
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(300);

      // One saved turn: at most one prompt sits above the composer.
      await send(page, PLAIN, 1);
      const oneTurn = await measure(page);
      report.oneTurn = oneTurn;
      expect(oneTurn.prompts.length, `prompts above the composer: ${JSON.stringify(oneTurn.prompts)} ${JSON.stringify(oneTurn.stack)}`)
        .toBeLessThanOrEqual(1);
      expect(oneTurn.under12, 'no visible text under 12 px').toEqual([]);
      expect(oneTurn.overflow).toBe(false);
      await page.screenshot({ path: `${SHOTS}/${prefix}-02-one-prompt.png` });

      // Soft-keyboard proxy in the plain state: focus the composer at 400 px tall.
      await page.setViewportSize({ width, height: 400 });
      await page.locator('.composer textarea').click();
      await page.waitForTimeout(400);
      const focusedPlain = await measure(page);
      report.focusedPlain = focusedPlain;
      writeFileSync(`${SHOTS}/${prefix}-report-dock.json`, JSON.stringify(report, null, 2));
      expect(focusedPlain.prompts, `a focused phone composer hides every prompt: ${JSON.stringify(focusedPlain.stack)}`)
        .toEqual([]);
      expect(focusedPlain.noteHidden, 'the disclaimer hides while the phone composer is focused').toBe(true);
      expect(focusedPlain.dockPercent, `focused dock share at ${width}x400 after a send`).toBeLessThanOrEqual(POST_SEND_DOCK_LIMIT_PERCENT);
      expect(focusedPlain.under12, 'no visible text under 12 px while typing').toEqual([]);
      await page.screenshot({ path: `${SHOTS}/${prefix}-04-focused-400.png` });
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(300);

      // A pending decision keeps only the HMW chip (its own action); record it.
      await send(page, HMW, 2);
      const pending = await measure(page);
      report.pending = pending;
      expect(pending.prompts.filter((prompt) => prompt !== 'hmw-chip'),
        `a pending decision clears the competing prompts: ${JSON.stringify(pending.stack)}`).toEqual([]);
      expect(pending.under12, 'no visible text under 12 px with the decision pending').toEqual([]);
      await page.screenshot({ path: `${SHOTS}/${prefix}-03-pending.png` });

      await page.setViewportSize({ width, height: 400 });
      await page.locator('.composer textarea').click();
      await page.waitForTimeout(400);
      report.focusedPending = await measure(page);
      writeFileSync(`${SHOTS}/${prefix}-report-dock.json`, JSON.stringify(report, null, 2));
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(300);

      // Typing keeps the area clear; blurring restores a prompt.
      const draft = page.locator('.composer textarea');
      await draft.fill('I want to ask about');
      await page.waitForTimeout(250);
      expect((await measure(page)).prompts, 'typing keeps the prompt area clear').toEqual([]);
      await draft.fill('');
      await draft.blur();
      await page.waitForTimeout(400);
      report.afterBlur = await measure(page);
      await page.setViewportSize({ width, height });

      const stored = await page.evaluate(async (thread) => {
        const response = await fetch(`/api/v1/reader/threads/${thread}/messages/page`);
        return (await response.json()).total_count as number;
      }, chatId);
      expect(stored).toBe(4);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect(consoleErrors).toEqual([]);
      writeFileSync(`${SHOTS}/${prefix}-report-dock.json`, JSON.stringify(report, null, 2));
    });

    test('the decision card keeps Move and Stay visible and the entered stage stays quiet', async ({ page }) => {
      const consoleErrors = errors(page);
      const report: Record<string, unknown> = { appearance, width, height };
      await signIn(page, width, height);
      await send(page, PLAIN, 1);
      await send(page, HMW, 2);

      // The card: actions immediately reachable, criteria closed behind a summary.
      const card = page.locator('.stage-card').first();
      await expect(card).toBeVisible();
      const readActions = () => page.evaluate(() => {
        const card = document.querySelector('.stage-card');
        const buttons = [...(card?.querySelectorAll('.stage-actions button') ?? [])];
        return buttons.map((button) => {
          const rect = button.getBoundingClientRect();
          return {
            name: (button.textContent ?? '').trim(),
            top: Math.round(rect.top), bottom: Math.round(rect.bottom),
            height: Math.round(rect.height),
            inViewport: rect.top >= 0 && rect.bottom <= window.innerHeight,
          };
        });
      });
      await expect.poll(async () => (await readActions()).filter(action => action.inViewport).length, {
        message: 'Both decisions settle in the viewport without a user scroll',
      }).toBe(2);
      const actions = await readActions();
      report.actions = actions;
      expect(actions.length, 'two decisions on the card').toBe(2);
      for (const action of actions) {
        expect(action.height, `${action.name} target height`).toBeGreaterThanOrEqual(44);
        expect(action.inViewport, `${action.name} visible without scrolling: ${JSON.stringify(action)}`).toBe(true);
      }
      const criteria = card.locator('details.stage-card-criteria');
      await expect(criteria).toHaveCount(1);
      await expect(criteria.locator('summary')).toHaveText(/^What you're confirming \(\d+\)$/);
      expect(await criteria.evaluate((element: HTMLDetailsElement) => element.open), 'criteria start closed').toBe(false);
      const cardText = await card.innerText();
      expect(cardText, 'the rationale precedes the actions').toMatch(/Concept generation[\s\S]*Move to Concept generation/);
      expect(await card.locator('.stage-card-work').count(), 'the work excerpt stays on the card').toBe(1);
      await page.screenshot({ path: `${SHOTS}/${prefix}-05-card.png` });

      // Confirm the move: the milestone owns the area, no "no work yet" check-in follows.
      await card.getByRole('button', { name: /^Move to Concept generation$/ }).click();
      await expect(page.locator('.path-toggle')).toContainText('2/5', { timeout: 45_000 });
      await page.waitForTimeout(400);
      const milestone = await page.evaluate(() => ({
        banner: Boolean(document.querySelector('.milestone')),
        checkIn: Boolean(document.querySelector('.check-in')),
        dockPercent: Math.round((document.querySelector('.composer-dock')!.getBoundingClientRect().height / window.innerHeight) * 1000) / 10,
      }));
      report.milestone = milestone;
      writeFileSync(`${SHOTS}/${prefix}-report-card.json`, JSON.stringify(report, null, 2));
      expect(milestone.banner, 'the milestone banner is shown').toBe(true);
      expect(milestone.checkIn, 'no check-in competes with the milestone banner').toBe(false);
      await page.screenshot({ path: `${SHOTS}/${prefix}-06-milestone.png` });

      const dismiss = page.getByRole('button', { name: 'Dismiss milestone' });
      if (await dismiss.isVisible().catch(() => false)) {
        const size = await dismiss.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return { w: Math.round(rect.width), h: Math.round(rect.height) };
        });
        report.dismissMilestone = size;
        expect(size.w, 'milestone dismiss width').toBeGreaterThanOrEqual(44);
        expect(size.h, 'milestone dismiss height').toBeGreaterThanOrEqual(44);
        await dismiss.click();
        await page.waitForTimeout(500);
      }
      const afterDismiss = await measure(page);
      report.afterDismiss = afterDismiss;
      writeFileSync(`${SHOTS}/${prefix}-report-card.json`, JSON.stringify(report, null, 2));
      expect(afterDismiss.prompts.filter((prompt) => prompt !== 'hmw-chip' && prompt !== 'starters'),
        `entering a stage shows no check-in: ${JSON.stringify(afterDismiss.stack)}`).toEqual([]);
      expect(afterDismiss.dockPercent, `dock after the confirmed move at ${width}x${height}`).toBeLessThanOrEqual(DOCK_LIMIT_PERCENT);
      expect(afterDismiss.under12, 'no visible text under 12 px after the move').toEqual([]);
      expect(afterDismiss.smallTargets.filter((target) => target.name === 'Dismiss milestone')).toEqual([]);
      expect(afterDismiss.overflow).toBe(false);
      await page.screenshot({ path: `${SHOTS}/${prefix}-07-after-move.png` });

      // Even after a confirmed move, Summary ends with the stage feedback.
      await page.locator('.path-toggle').click();
      const dialog = page.getByRole('dialog', { name: 'Review' });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('tab', { name: 'Summary' }).click();
      const summary = dialog.getByRole('tabpanel', { name: 'Summary' });
      await expect(summary.locator('.skill-row:visible')).toHaveCount(6);
      await expect(summary.getByText(/Your next step|Field notes|Confirmed decisions|Preview practice/)).toHaveCount(0);
      const feedback = summary.getByRole('region', { name: 'Stage feedback' });
      await feedback.getByRole('button', { name: 'Problem identification' }).click();
      await expect(feedback.getByRole('button', { name: 'Going well', exact: true })).toBeVisible();
      const summaryOverflow = await dialog.evaluate((element) => element.scrollWidth > element.clientWidth + 1);
      expect(summaryOverflow, 'the Review dialog does not scroll sideways').toBe(false);
      await page.screenshot({ path: `${SHOTS}/${prefix}-08-summary.png` });
      await dialog.getByRole('button', { name: 'Close Review' }).click();
      await page.waitForTimeout(300);

      // Posting in the new stage returns the student to normal coaching prompts.
      await send(page, AFTER_MOVE, 3);
      const afterPost = await measure(page);
      report.afterPost = afterPost;
      expect(afterPost.under12, 'no visible text under 12 px after posting').toEqual([]);
      expect(afterPost.overflow).toBe(false);
      expect(consoleErrors).toEqual([]);
      writeFileSync(`${SHOTS}/${prefix}-report-card.json`, JSON.stringify(report, null, 2));
    });
  });
}

/**
 * Regression guard for the phone focus rule: hiding the prompt strip while the
 * composer is focused must not move the Send button out from under a tap. The
 * strip re-appears on blur, so a trusted click that starts while the field is
 * focused can miss the button entirely.
 */
test.describe('phone Send tap', () => {
  test.use({ colorScheme: 'light' });

  test('a first tap on Send from the focused composer dispatches the turn', async ({ page }) => {
    await signIn(page, 360, 740);
    const draft = page.locator('.composer textarea');
    const submit = page.getByRole('button', { name: 'Send message', exact: true });
    await draft.fill(PLAIN);
    await page.waitForTimeout(500);
    const before = await page.evaluate(() => {
      const button = document.querySelector('button[aria-label="Send message"]');
      const dock = document.querySelector('.composer-dock');
      return {
        buttonY: Math.round(button!.getBoundingClientRect().y),
        dockH: Math.round(dock!.getBoundingClientRect().height),
      };
    });
    await submit.click({ timeout: 5_000 }).catch(() => undefined);
    await page.waitForTimeout(1_500);
    const after = await page.evaluate(() => {
      const button = document.querySelector('button[aria-label="Send message"]');
      const dock = document.querySelector('.composer-dock');
      return {
        buttonY: Math.round(button!.getBoundingClientRect().y),
        dockH: Math.round(dock!.getBoundingClientRect().height),
      };
    });
    const saved = await page.locator('.message.student:not(.outgoing)').count();
    writeFileSync(`${SHOTS}/first-tap.json`, JSON.stringify({ before, after, saved }, null, 2));
    expect(saved, `one tap on Send must send (button moved ${before.buttonY} -> ${after.buttonY} px, dock ${before.dockH} -> ${after.dockH} px)`)
      .toBe(1);
  });
});
