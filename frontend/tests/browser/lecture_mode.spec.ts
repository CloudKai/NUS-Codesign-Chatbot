/**
 * Lecture help QA for the two-mode composer against the disposable mock stack.
 *
 * Lecture help posts to its own saved lecture route and must not inherit the
 * Thinking Path aids (starters, check-ins, the HMW chip, stage controls, or the
 * "Use in my project" affordance). Covered at 1440×900 and 390×844 in light and
 * dark, with native radio keyboard semantics and phone target sizes measured.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { startStack, tempWorkspace, type Stack } from './stack';

const SHOTS = 'output/playwright/loading/lecture';
const WORKSPACE = tempWorkspace('codesign-pw-lecture-');
const PORT = 8148;
const PLAIN_TURN = 'Older residents near the market cannot finish crossing before the light changes.';
const HMW_TURN = 'How might we give older residents near the market more crossing time for the school run so that they finish crossing without rushing?';
const LECTURE_QUESTION = 'What is the double diamond?';
const LECTURE_PLACEHOLDER = 'Ask about a lecture, reading or course idea…';

mkdirSync(SHOTS, { recursive: true });

let stack: Stack;

test.beforeAll(async () => {
  stack = await startStack(WORKSPACE, PORT);
});

test.afterAll(async () => {
  await stack?.stop();
});

const COMBOS = [
  { appearance: 'light' as const, width: 1440, height: 900 },
  { appearance: 'light' as const, width: 390, height: 844 },
  { appearance: 'dark' as const, width: 1440, height: 900 },
  { appearance: 'dark' as const, width: 390, height: 844 },
];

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
  return chatId;
}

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

function modeRadio(page: Page, name: string): Locator {
  return page.getByRole('radio', { name, exact: true });
}

/** Choose a composer mode through its visible label (the input is visually hidden). */
async function chooseMode(page: Page, name: string): Promise<void> {
  const radio = modeRadio(page, name);
  await page.locator('.mode-switch label').filter({ has: radio }).click();
  await expect(radio).toBeChecked();
}

async function send(page: Page, text: string, saved: number): Promise<void> {
  const draft = page.getByRole('textbox', { name: /Your project contribution|Your lecture question|What you want to improve/ });
  await draft.fill(text);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(page.locator('.message.student:not(.outgoing)')).toHaveCount(saved, { timeout: 45_000 });
  await expect(page.locator('.message.coach .message-content')).toHaveCount(saved, { timeout: 45_000 });
}

/** A check-in can outrank the starters; dismiss it so the starters are observable. */
async function clearCheckIn(page: Page): Promise<void> {
  const dismiss = page.getByRole('button', { name: 'Dismiss check-in' });
  if (await dismiss.isVisible().catch(() => false)) {
    await dismiss.click();
    await expect(page.locator('.check-in')).toHaveCount(0);
  }
}

for (const combo of COMBOS) {
  const { appearance, width, height } = combo;
  const phone = width < 767;
  const prefix = `${appearance}-${width}`;

  test.describe(`${appearance} ${width}`, () => {
    test.use({ colorScheme: appearance });

    test('two modes fit, answer the keyboard and hide the design aids', async ({ page }) => {
      const consoleErrors = errors(page);
      const report: Record<string, unknown> = { appearance, width, phone };
      const chatId = await openChat(page, width, height);
      await chooseMode(page, 'Design coaching');

      // Exactly two composer modes now: Design coaching and Lecture help.
      await expect(page.locator('.mode-switch input[type="radio"]')).toHaveCount(2);
      for (const name of ['Design coaching', 'Lecture help']) {
        await expect(modeRadio(page, name)).toHaveCount(1);
      }
      await expect(modeRadio(page, 'Improve my design')).toHaveCount(0);
      // The muted line under the switch describes the active mode.
      await expect(page.locator('.mode-description')).toHaveText(
        'Work through your project. The coach may suggest moving on.');
      const group = page.locator('.mode-switch');
      const groupBox = await group.boundingBox();
      const composerBox = await page.locator('.composer').boundingBox();
      expect(groupBox, 'the mode group is laid out').not.toBeNull();
      report.modeGroup = groupBox;
      report.composer = composerBox;
      expect(groupBox!.x + groupBox!.width, 'the mode group fits inside the composer')
        .toBeLessThanOrEqual(composerBox!.x + composerBox!.width + 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

      const targets: Array<{ name: string; box: { x: number; y: number; width: number; height: number } }> = [];
      for (const name of ['Design coaching', 'Lecture help']) {
        const label = page.locator('.mode-switch label').filter({ has: modeRadio(page, name) });
        const box = await label.boundingBox();
        expect(box, `${name} target measured`).not.toBeNull();
        targets.push({ name, box: box! });
      }
      report.targets = targets;
      if (phone) {
        for (const target of targets) {
          expect(target.box.height, `${target.name} phone target height`).toBeGreaterThanOrEqual(44);
          expect(target.box.width, `${target.name} phone target width`).toBeGreaterThanOrEqual(44);
        }
      }
      await page.screenshot({ path: `${SHOTS}/${prefix}-1-modes.png` });

      // Native radio keyboard semantics: arrows move the selection and focus with it.
      await modeRadio(page, 'Design coaching').focus();
      await page.keyboard.press('ArrowRight');
      await expect(modeRadio(page, 'Lecture help')).toBeChecked();
      report.focusAfterRight = await page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.value ?? null);
      expect(report.focusAfterRight).toBe('lecture');
      await expect(page.locator('.mode-description')).toHaveText(
        'Answers from your course materials. Never moves your stages.');
      await page.keyboard.press('ArrowLeft');
      await expect(modeRadio(page, 'Design coaching')).toBeChecked();
      await expect(page.locator('.mode-description')).toHaveText(
        'Work through your project. The coach may suggest moving on.');
      expect(await page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.value ?? null)).toBe('project');

      // The format is visible before the coach has any work to evaluate.
      const draftHmw = page.getByRole('button', { name: 'Draft my HMW', exact: true });
      const projectDraft = page.getByRole('textbox', { name: 'Your project contribution' });
      await expect(page.locator('.composer .stage-starters')).toHaveCount(0);
      await expect(draftHmw).toBeVisible();
      await expect(page.locator('.stage-starters')).toContainText(/How might we .* for .* so that/i);
      await expect(page.getByRole('button', { name: 'Evaluate my HMW' })).toHaveCount(0);
      await draftHmw.click();
      await expect(projectDraft).toHaveValue(/^How might we[\s\S]+for[\s\S]+so that/i);
      await expect(page.locator('.message.student')).toHaveCount(0);

      // A design turn gives the transcript the aids a lecture turn must not carry.
      await send(page, PLAIN_TURN, 1);
      if (phone) await projectDraft.blur();
      await clearCheckIn(page);
      await expect(draftHmw).toBeVisible();
      await expect(page.getByRole('button', { name: 'Evaluate my HMW' })).toHaveCount(0);

      // Lecture help: its own placeholder and none of the design aids.
      await chooseMode(page, 'Lecture help');
      // The composer textarea keeps one id across modes; its label changes with the mode.
      const draft = page.locator('.composer textarea');
      await expect(page.getByRole('textbox', { name: 'Your lecture question' })).toBeVisible();
      await expect(draft).toHaveAttribute('placeholder', LECTURE_PLACEHOLDER);
      await expect(page.locator('.stage-starters')).toHaveCount(0);
      await expect(page.locator('.check-in')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Evaluate my HMW' })).toHaveCount(0);
      await page.screenshot({ path: `${SHOTS}/${prefix}-2-lecture-mode.png` });

      // An empty Lecture help composer cannot send.
      await expect(draft).toHaveValue('');
      const submit = page.getByRole('button', { name: 'Send message', exact: true });
      await expect(submit).toBeDisabled();
      let lecturePosts = 0;
      page.on('request', (request) => {
        if (request.method() === 'POST' && request.url().endsWith('/lecture/stream')) lecturePosts += 1;
      });
      await draft.press('Enter');
      await page.waitForTimeout(400);
      expect(lecturePosts, 'an empty lecture composer posts nothing').toBe(0);
      await expect(page.locator('.message.coach .message-content')).toHaveCount(1);

      // Back to Design coaching: the starters return.
      await chooseMode(page, 'Design coaching');
      await expect(page.getByRole('textbox', { name: 'Your project contribution' })).toBeVisible();
      await expect(draft).toHaveAttribute('placeholder', 'Share an idea or ask a question…');
      await expect(page.locator('.stage-starters')).toHaveCount(1);
      await page.screenshot({ path: `${SHOTS}/${prefix}-3-back-to-design.png` });

      // A workable HMW shows the evaluation chip, which lecture mode then drops.
      await send(page, HMW_TURN, 2);
      if (phone) await projectDraft.blur();
      const chip = page.getByRole('button', { name: 'Evaluate my HMW' });
      await expect(chip).toBeVisible({ timeout: 30_000 });
      await expect(draftHmw).toHaveCount(0);
      await expect(page.locator('.hmw-evaluation')).toContainText(/How might we .* for .* so that/i);
      if (phone) {
        await page.setViewportSize({ width: 320, height });
        await expect(chip).toBeInViewport({ ratio: 1 });
        expect((await chip.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        await page.setViewportSize({ width, height });
      }
      await chooseMode(page, 'Lecture help');
      await expect(page.getByRole('button', { name: 'Evaluate my HMW' })).toHaveCount(0);
      await expect(page.locator('.stage-starters')).toHaveCount(0);
      await chooseMode(page, 'Design coaching');
      await expect(page.getByRole('button', { name: 'Evaluate my HMW' })).toBeVisible();

      const stored = await page.evaluate(async (thread) => {
        const response = await fetch(`/api/v1/reader/threads/${thread}/messages/page`);
        return (await response.json()).total_count as number;
      }, chatId);
      expect(stored, 'both design turns are saved with their replies').toBe(4);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect(consoleErrors).toEqual([]);
      writeFileSync(`${SHOTS}/${prefix}-report-a.json`, JSON.stringify(report, null, 2));
    });

    test('a Lecture help send posts once and saves a Q&A reply without design controls', async ({ page }) => {
      const consoleErrors = errors(page);
      const report: Record<string, unknown> = { appearance, width, phone };
      const chatId = await openChat(page, width, height);
      await chooseMode(page, 'Design coaching');

      // One design turn first, so "no design controls on the lecture reply" is not vacuous.
      await send(page, PLAIN_TURN, 1);
      await expect(page.locator('.message.coach .use-in-project')).toHaveCount(1);
      await expect(page.locator('#chat-transcript .stage-card')).toHaveCount(0);

      await chooseMode(page, 'Lecture help');
      await expect(page.getByRole('textbox', { name: 'Your lecture question' }))
        .toHaveAttribute('placeholder', LECTURE_PLACEHOLDER);

      let lecturePosts = 0;
      const streamPosts: string[] = [];
      page.on('request', (request) => {
        if (request.method() !== 'POST') return;
        const url = new URL(request.url());
        streamPosts.push(url.pathname);
        if (url.pathname.endsWith('/lecture/stream')) lecturePosts += 1;
      });

      const draft = page.getByRole('textbox', { name: 'Your lecture question' });
      await draft.fill(LECTURE_QUESTION);
      await page.getByRole('button', { name: 'Send message', exact: true }).click();

      // The sent message shows immediately, then exactly one Q&A reply is saved.
      const outgoing = page.getByRole('article', { name: 'You, sending' });
      const outgoingSeen = await outgoing.isVisible().catch(() => false);
      report.outgoingSeen = outgoingSeen;
      await expect(page.locator('.message.student:not(.outgoing)')).toHaveCount(2, { timeout: 45_000 });
      await expect(page.locator('.message.coach .message-content')).toHaveCount(2, { timeout: 45_000 });
      await expect(draft).toHaveValue('');
      await expect(page.locator('.turn-status')).toHaveText('Your answer is ready.');
      await page.screenshot({ path: `${SHOTS}/${prefix}-4-lecture-reply.png` });

      const routes = streamPosts.filter((path) => path.endsWith('/stream'));
      report.streamPosts = routes;
      expect(lecturePosts, 'exactly one lecture stream post').toBe(1);
      expect(routes.every((path) => path.endsWith('/lecture/stream')), 'no design stream route was used')
        .toBe(true);

      const saved = await page.evaluate(async (thread) => {
        const response = await fetch(`/api/v1/reader/threads/${thread}/messages/page`);
        const body = await response.json();
        const messages = (body.messages ?? []) as Array<{ interaction_intent?: string; role?: string }>;
        return {
          total: body.total_count as number,
          intents: messages.map((message) => `${message.role}:${message.interaction_intent}`),
        };
      }, chatId);
      report.saved = saved;
      expect(saved.total).toBe(4);
      expect(saved.intents.filter((value) => value === 'user:lecture_help').length, 'the lecture turn is saved as lecture help')
        .toBe(1);

      // No Thinking Path aids or design affordances around the Q&A reply.
      await expect(page.locator('#chat-transcript .stage-card')).toHaveCount(0);
      await expect(page.locator('.stage-starters')).toHaveCount(0);
      await expect(page.locator('.check-in')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Evaluate my HMW' })).toHaveCount(0);
      await expect(page.locator('.message.coach .use-in-project')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Review' })).toBeVisible();

      // The affordances are gated by the mode, not removed for good.
      await chooseMode(page, 'Design coaching');
      await expect(page.locator('.message.coach .use-in-project')).toHaveCount(2);
      await page.screenshot({ path: `${SHOTS}/${prefix}-5-design-again.png` });

      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect(consoleErrors).toEqual([]);
      writeFileSync(`${SHOTS}/${prefix}-report-b.json`, JSON.stringify(report, null, 2));
    });
  });
}
