/**
 * Review decisions, saved work and Summary layout against the disposable mock stack.
 *
 * Placement matrix: 1280×800 and 1440×900 dock Review (the inline card defers to
 * Review), 390×844 opens it as a modal (the inline card keeps both decisions).
 * Light and dark are both exercised. Nothing here reaches a paid provider.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { startStack, tempWorkspace, type Stack } from './stack';

const SHOTS = '/private/tmp/codesign-loading/review';
const WORKSPACE = tempWorkspace('codesign-pw-review-');
const PORT = 8147;
const FIRST = 'Older residents near the market cannot finish crossing before the light changes.';
const HMW = 'How might we give older residents near the market more crossing time for the school run so that they finish crossing without rushing?';

mkdirSync(SHOTS, { recursive: true });

let stack: Stack;

test.beforeAll(async () => {
  stack = await startStack(WORKSPACE, PORT);
});

test.afterAll(async () => {
  await stack?.stop();
});

const COMBOS = [
  { appearance: 'light' as const, width: 1280, height: 800, docked: true },
  { appearance: 'light' as const, width: 1440, height: 900, docked: true },
  { appearance: 'light' as const, width: 390, height: 844, docked: false },
  { appearance: 'dark' as const, width: 1280, height: 800, docked: true },
  { appearance: 'dark' as const, width: 390, height: 844, docked: false },
];

/** Sign in as the disposable guest, create a project chat and open it at the target size. */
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

/** Send one contribution in Design coaching and wait for its saved reply. */
async function sendProject(page: Page, text: string, expected: number): Promise<void> {
  const draft = page.getByRole('textbox', { name: 'Your project contribution', exact: true });
  await draft.fill(text);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(page.locator('.message.student:not(.outgoing)')).toHaveCount(expected, { timeout: 45_000 });
  await expect(page.locator('.message.coach .message-content')).toHaveCount(expected, { timeout: 45_000 });
}

/** Reach a pending decision for Problem Identification with a workable HMW as the work. */
async function reachPending(page: Page): Promise<void> {
  await sendProject(page, FIRST, 1);
  await sendProject(page, HMW, 2);
  await expect(page.locator('.stage-card').first()).toBeVisible({ timeout: 30_000 });
}

/** Collect page errors and console errors that are not the expected auth noise. */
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

interface ContrastStyle { color: string; opacity: number; background: string; fontSize: string }

async function readStyle(locator: Locator): Promise<ContrastStyle> {
  return locator.evaluate((element) => {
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
  });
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

/** Where focus actually landed, for the decision-card focus assertion. */
async function focused(page: Page): Promise<string> {
  return page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    if (!active) return 'none';
    const label = (active.getAttribute('aria-label') || active.textContent || '').trim().slice(0, 40);
    return `${active.tagName.toLowerCase()}#${active.id || '-'}.${active.className || '-'} "${label}"`;
  });
}

test('project brief opens without a write and preserves explicit retry', async ({ page }) => {
  const errors = watchErrors(page);
  const version = 'summary-browser-fixture';
  await page.route('**/api/v1/reader/threads/*/workspace', async route => {
    const response = await route.fetch();
    const body = await response.json();
    body.project.review.project_brief = { status: 'missing', version, brief: null };
    await route.fulfill({ response, json: body });
  });
  const retries: boolean[] = [];
  await page.route('**/api/v1/reader/threads/*/project/brief', async route => {
    retries.push(route.request().postDataJSON().retry);
    if (retries.length === 1) {
      await route.fulfill({ status: 503, json: {} });
      return;
    }
    const unknown = { text: null, evidence: [] };
    await route.fulfill({ json: {
      status: 'current', version, brief: {
        who_and_why: { text: 'Older residents crossing near the market.', evidence: [] },
        problem: unknown, current_idea: unknown, what_matters: unknown, still_to_explore: unknown,
      },
    } });
  });
  await openChat(page, 390, 844);
  await page.locator('.path-toggle').click();
  const dialog = page.getByRole('dialog', { name: 'Review' });
  await dialog.getByRole('tab', { name: 'Summary' }).click();
  const summary = dialog.getByRole('tabpanel', { name: 'Summary' });
  const disclosure = summary.locator('summary').filter({ hasText: /^Project brief$/ });
  const summarise = summary.getByRole('button', { name: 'Summarise chat' });
  await expect(summary.locator('blockquote')).toHaveCount(0);
  await expect(summary.getByRole('button', { name: 'Practice this' })).toHaveCount(0);
  await expect(summary.locator('summary')).toHaveCount(1);
  await expect(summarise).toBeHidden();
  await disclosure.click();
  await expect(summarise).toBeVisible();
  expect(retries).toEqual([]);
  await summarise.click();
  await expect(summary.getByRole('alert')).toContainText('Try again');
  await disclosure.click();
  await disclosure.click();
  expect(retries).toEqual([false]);
  await summarise.click();
  await expect(summary.getByText('Older residents crossing near the market.')).toBeVisible();
  expect(retries).toEqual([false, true]);
  expect(errors).toEqual([]);
});

for (const combo of COMBOS) {
  const { appearance, width, height, docked } = combo;
  const prefix = `${appearance}-${width}`;

  test.describe(`${appearance} ${width}`, () => {
    test.use({ colorScheme: appearance });

    test('the decision card defers to Review when docked and shows work plus criteria', async ({ page }) => {
      const errors = watchErrors(page);
      const report: Record<string, unknown> = { appearance, width, docked };
      await openChat(page, width, height);
      await reachPending(page);

      const transcript = page.locator('#chat-transcript');
      const inlineCard = transcript.locator('.stage-card').first();
      await expect(inlineCard).toBeVisible();

      // Requirement 3 on the inline card: the student's own work and the criteria.
      await expect(inlineCard.locator('.stage-card-work')).toContainText('Your work:');
      await expect(inlineCard.locator('.stage-card-work')).toContainText('How might we give older residents');
      const inlineDetails = inlineCard.locator('details.stage-card-criteria');
      await expect(inlineDetails).toHaveCount(1);
      await expect(inlineDetails.locator('summary')).toHaveText(/^What you're confirming \(\d+\)$/);
      expect(await inlineDetails.evaluate((element: HTMLDetailsElement) => element.open),
        'the criteria start closed on the card').toBe(false);
      await inlineDetails.locator('summary').click();
      expect(await inlineDetails.evaluate((element: HTMLDetailsElement) => element.open),
        'the summary opens the criteria').toBe(true);
      const inlineCriteria = await inlineDetails.locator('li').allInnerTexts();
      expect(inlineCriteria.length).toBeGreaterThanOrEqual(3);
      await page.screenshot({ path: `${SHOTS}/${prefix}-1-inline-card.png` });

      // Requirement 2 with Review closed: both decisions, same box class, Stay not a link.
      const closedMove = transcript.getByRole('button', { name: /^Move to / });
      const closedStay = transcript.getByRole('button', { name: 'Stay here', exact: true });
      await expect(closedMove).toHaveCount(1);
      await expect(closedStay).toHaveCount(1);
      const moveBox = await closedMove.boundingBox();
      const stayBox = await closedStay.boundingBox();
      expect(moveBox, 'Move box measured').not.toBeNull();
      expect(stayBox, 'Stay box measured').not.toBeNull();
      // Same control box class: identical height, padding, radius, font and border.
      // Widths follow the label text in this flex row, so they are measured, not asserted.
      const boxStyle = async (locator: Locator) => locator.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          tag: element.tagName,
          display: style.display,
          decoration: style.textDecorationLine,
          border: style.borderTopWidth,
          paddingInline: style.paddingInlineStart,
          radius: style.borderTopLeftRadius,
          fontSize: style.fontSize,
          minHeight: style.minHeight,
        };
      });
      const stayStyle = await boxStyle(closedStay);
      const moveStyle = await boxStyle(closedMove);
      report.closedButtons = { moveBox, stayBox, moveStyle, stayStyle };
      expect(Math.abs(moveBox!.height - stayBox!.height), 'both decisions share a height').toBeLessThanOrEqual(1);
      for (const property of ['tag', 'display', 'decoration', 'paddingInline', 'radius', 'fontSize', 'minHeight'] as const) {
        expect(stayStyle[property], `Stay here matches Move on ${property}`).toBe(moveStyle[property]);
      }
      expect(stayStyle.tag, 'Stay here is a button').toBe('BUTTON');
      expect(stayStyle.decoration, 'Stay here is not a text link').toBe('none');
      expect(Number.parseFloat(stayStyle.border), 'Stay here keeps a control border').toBeGreaterThan(0);
      if (width < 767) {
        expect(moveBox!.height, 'Move target size on phones').toBeGreaterThanOrEqual(44);
        expect(stayBox!.height, 'Stay target size on phones').toBeGreaterThanOrEqual(44);
      }

      // Requirement 1/2 with Review docked open, or the modal at 390.
      await page.locator('.path-toggle').click();
      const dialog = page.getByRole('dialog', { name: 'Review' });
      await expect(dialog).toBeVisible();

      // Requirement 3 on the Review decision card.
      const progression = dialog.locator('#review-panel-progression');
      const reviewCard = progression.locator('.recommendation-card');
      await expect(reviewCard.locator('#recommendation-title')).toHaveText('Ready for Concept generation?');
      await expect(reviewCard.locator('.decision-work')).toContainText('Your work:');
      await expect(reviewCard.locator('.decision-work')).toContainText('How might we give older residents');
      const reviewDetails = reviewCard.locator('details.stage-card-criteria');
      await expect(reviewDetails.locator('summary')).toHaveText(/^What you're confirming \(\d+\)$/);
      expect(await reviewDetails.evaluate((element: HTMLDetailsElement) => element.open),
        'the Review criteria start closed').toBe(false);
      await reviewDetails.locator('summary').click();
      expect(await reviewDetails.evaluate((element: HTMLDetailsElement) => element.open),
        'the Review summary opens the criteria').toBe(true);
      const reviewCriteria = await reviewDetails.locator('li').allInnerTexts();
      expect(reviewCriteria.length).toBeGreaterThanOrEqual(3);
      await page.screenshot({ path: `${SHOTS}/${prefix}-2-review-card.png` });

      // Requirement 6: contrast of the new decision copy.
      const work = await readStyle(reviewCard.locator('.decision-work').first());
      const criteria = await readStyle(reviewDetails.locator('li').first());
      report.contrast = {
        decisionWork: { ...work, ratio: contrastRatio(work) },
        criteria: { ...criteria, ratio: contrastRatio(criteria) },
      };
      expect(report.contrast && (report.contrast as { decisionWork: { ratio: number } }).decisionWork.ratio)
        .toBeGreaterThanOrEqual(4.5);
      expect((report.contrast as { criteria: { ratio: number } }).criteria.ratio).toBeGreaterThanOrEqual(4.5);

      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect(errors).toEqual([]);
      writeFileSync(`${SHOTS}/${prefix}-report.json`, JSON.stringify(report, null, 2));

      if (docked) {
        // The inline card becomes a pointer, so one surface owns the decision.
        await expect(transcript.locator('.stage-card-compact')).toBeVisible();
        await expect(transcript.locator('.stage-card-compact')).toContainText(
          'Your coach suggests moving to Concept generation.');
        await expect(transcript.getByRole('button', { name: /^Move to / })).toHaveCount(0);
        await expect(transcript.getByRole('button', { name: 'Stay here', exact: true })).toHaveCount(0);
        report.confirmControls = await page.getByRole('button', { name: /^Move to / }).count();
        expect(report.confirmControls, 'exactly one visible control can confirm the move').toBe(1);
        await page.screenshot({ path: `${SHOTS}/${prefix}-3-compact-card.png` });

        // "Decide in Review" opens Progression and focuses its decision card.
        await transcript.getByRole('button', { name: 'Decide in Review', exact: true }).click();
        await expect(dialog.getByRole('tab', { name: 'Progression', selected: true })).toBeVisible();
        // The focus move is scheduled on the next animation frame, so poll for it.
        const cardOwnsFocus = () => page.evaluate(() => {
          const active = document.activeElement;
          const card = document.querySelector('.recommendation-card');
          return Boolean(active && card && (card === active || card.contains(active)));
        });
        let owned = false;
        try {
          await expect.poll(cardOwnsFocus, { timeout: 3_000 }).toBe(true);
          owned = true;
        } catch {
          owned = false;
        }
        const focus = await focused(page);
        report.focusAfterDecideInReview = focus;
        report.focusLandedOnCard = owned;
        writeFileSync(`${SHOTS}/${prefix}-report.json`, JSON.stringify(report, null, 2));
        expect(owned, `focus should land on the decision card, got ${focus}`).toBe(true);
      } else {
        // The modal leaves the inline decisions in place behind it.
        await expect(transcript.locator('.stage-card')).toHaveCount(1);
        expect(await transcript.locator('.stage-card button').count()).toBe(2);
        await expect(dialog.getByRole('button', { name: /^Move to / })).toHaveCount(1);
      }

    });

    test('Summary shows confirmed decisions and usable practice linked to saved work', async ({ page }) => {
      const errors = watchErrors(page);
      const report: Record<string, unknown> = { appearance, width, docked };
      await openChat(page, width, height);
      await reachPending(page);

      const dialog = page.getByRole('dialog', { name: 'Review' });
      await page.locator('.path-toggle').click();
      await expect(dialog).toBeVisible();
      if (!docked) {
        // Phone layout: the modal covers the chat, so close it again for the jump checks.
        await expect(dialog.getByRole('tab', { name: 'Summary' })).toBeVisible();
      }
      await dialog.getByRole('tab', { name: 'Summary' }).click();

      const summary = dialog.getByRole('tabpanel', { name: 'Summary' });
      const nextStep = summary.getByRole('region', { name: 'Your next step' });
      const confirmed = summary.locator('summary').filter({ hasText: /^Confirmed decisions$/ });
      await expect(nextStep.getByRole('heading', { name: 'Your next step' })).toBeVisible();
      await expect(summary.getByRole('button', { name: 'Continue in chat' })).toHaveCount(0);
      await expect(confirmed).toHaveCount(0);
      await expect(summary.getByText('No saved feedback yet')).toHaveCount(0);
      await page.screenshot({ path: `${SHOTS}/${prefix}-summary-before-decision.png` });

      // Confirm the move from Progression.
      await dialog.getByRole('tab', { name: 'Progression' }).click();
      await dialog.getByRole('button', { name: /^Move to Concept generation$/ }).click();
      await expect(dialog.getByRole('status').first()).toContainText('Saved project updated.', { timeout: 30_000 });
      await expect(page.locator('.path-toggle')).toContainText('2/5', { timeout: 30_000 });

      await dialog.getByRole('tab', { name: 'Summary' }).click();
      await expect(confirmed).toBeVisible();
      await expect(summary.locator('details[open]')).toHaveCount(0);
      await expect(summary.getByText(/\b[1-4]\/4\b/).first()).not.toBeVisible();
      await expect(nextStep.locator('blockquote')).toHaveCount(1);
      await expect(nextStep.locator('blockquote')).toContainText(HMW);
      const excerptLink = nextStep.getByRole('button', { name: 'Find this message' });
      const practiceButton = summary.getByRole('button', { name: 'Practice this' });
      await expect(excerptLink).toBeVisible();
      await expect(practiceButton).toBeVisible();
      const layout = await summary.evaluate(panel => ({
        horizontalOverflow: panel.scrollWidth > panel.clientWidth,
        quoteCount: [...panel.querySelectorAll('blockquote')].filter(quote => quote.getClientRects().length).length,
      }));
      expect(layout.horizontalOverflow).toBe(false);
      expect(layout.quoteCount).toBe(1);
      for (const control of [excerptLink, practiceButton, confirmed]) {
        if (!docked) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      const quoteContrast = contrastRatio(await readStyle(nextStep.locator('blockquote')));
      expect(quoteContrast).toBeGreaterThanOrEqual(4.5);
      report.summaryLayout = layout;
      report.summaryQuoteContrast = quoteContrast;
      await page.screenshot({ path: `${SHOTS}/${prefix}-summary-redesign.png` });
      if (appearance === 'dark' && docked) {
        const resize = page.getByRole('separator', { name: 'Resize Review panel' });
        await resize.press('Shift+ArrowRight');
        await resize.press('Shift+ArrowRight');
        await expect(resize).toHaveAttribute('aria-valuenow', '320');
        expect(await dialog.evaluate(panel => panel.scrollWidth > panel.clientWidth)).toBe(false);
        await page.screenshot({ path: `${SHOTS}/${prefix}-summary-320-dock.png` });
      }
      await excerptLink.click();
      await expect(dialog).toHaveCount(0);
      await expect(page.locator('.message.student:focus')).toContainText(HMW);
      await page.locator('.path-toggle').click();
      await dialog.getByRole('tab', { name: 'Summary' }).click();
      const skills = summary.locator('summary').filter({ hasText: /^Critical-thinking skills$/ });
      await skills.focus();
      await page.keyboard.press('Enter');
      await expect(summary.getByText(/\b[1-4]\/4\b/).first()).toBeVisible();
      await expect(summary.locator('.review-skill-tip + .review-skill-score').first()).toBeVisible();
      await summary.locator('.review-skill-score').first().scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/${prefix}-summary-skills.png`, animations: 'disabled' });
      const analysis = summary.getByRole('radio', { name: 'Analysis', exact: true });
      await analysis.focus();
      await analysis.press('Space');
      await expect(analysis).toBeChecked();
      await expect(summary.locator('.review-skill-card dt')).toHaveText('Analysis');

      const feedback = summary.locator('[data-detail="stage-feedback"]');
      await feedback.locator('summary').click();
      await expect(summary.locator('[data-detail="skills"]')).not.toHaveAttribute('open');
      await expect(summary.locator('details[open]')).toHaveCount(1);
      const feedbackStage = feedback.getByRole('region', { name: 'Problem identification' });
      await expect(feedbackStage.getByRole('heading', { name: 'Problem identification' })).toHaveCSS('font-weight', '700');
      for (const label of await feedbackStage.getByRole('heading', { level: 5 }).all()) {
        expect(contrastRatio(await readStyle(label))).toBeGreaterThanOrEqual(4.5);
      }
      await feedbackStage.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/${prefix}-summary-stage-feedback.png`, animations: 'disabled' });
      await feedback.locator('summary').click();

      // The confirmed decision is still available with its date and a working link.
      await confirmed.click();
      const recaps = dialog.getByRole('list', { name: 'Confirmed stage decisions' });
      await expect(recaps).toBeVisible();
      const entries = recaps.locator('.recap-entry');
      await expect(entries).toHaveCount(1);
      await expect(entries.first()).toContainText('Problem identification');
      await expect(entries.first().locator('time')).toHaveCount(1);
      await expect(entries.first().locator('.recap-next')).not.toHaveText('');

      await entries.first().getByRole('button', { name: 'Find this message' }).click();
      await expect(dialog).toHaveCount(0, { timeout: 15_000 });
      await expect.poll(async () => page.evaluate(() => {
        const active = document.activeElement;
        return Boolean(active && active.classList.contains('message') && active.classList.contains('student')
          && (active.textContent ?? '').includes('How might we give older residents'));
      }), { timeout: 15_000 }).toBe(true);
      report.recapJumpFocus = await focused(page);
      await page.screenshot({ path: `${SHOTS}/${prefix}-6-recap-jump.png` });

      // Requirement 5: the stage detail quotes the latest work and jumps to it.
      await page.locator('.path-toggle').click();
      await expect(dialog).toBeVisible();
      await dialog.getByRole('tab', { name: 'Progression' }).click();
      await dialog.getByRole('button', { name: /Problem identification/ }).click();
      const latest = dialog.locator('.stage-latest-work');
      await expect(latest).toBeVisible();
      await expect(latest.locator('h4')).toHaveText('Your latest work for this stage');
      await expect(latest.locator('.work-quote')).toContainText('How might we give older residents');
      await page.screenshot({ path: `${SHOTS}/${prefix}-7-latest-work.png` });
      const quote = await readStyle(latest.locator('.work-quote'));
      report.contrast = { latestWorkQuote: { ...quote, ratio: contrastRatio(quote) } };
      expect(contrastRatio(quote)).toBeGreaterThanOrEqual(4.5);

      await latest.getByRole('button', { name: 'Find this message' }).click();
      await expect(dialog).toHaveCount(0, { timeout: 15_000 });
      await expect.poll(async () => page.evaluate(() => {
        const active = document.activeElement;
        return Boolean(active && active.classList.contains('message') && active.classList.contains('student'));
      }), { timeout: 15_000 }).toBe(true);
      const jumped = await page.evaluate(() => {
        const active = document.activeElement as HTMLElement;
        const transcript = document.querySelector('#chat-transcript');
        const box = active.getBoundingClientRect();
        const frame = transcript?.getBoundingClientRect();
        return {
          id: active.id,
          newest: [...document.querySelectorAll('.message.student:not(.outgoing)')].at(-1)?.id ?? '',
          visible: Boolean(frame && box.top >= frame.top - 2 && box.bottom <= frame.bottom + 2),
        };
      });
      report.latestWorkJump = jumped;
      expect(jumped.id, 'the newest student message owns focus').toBe(jumped.newest);
      expect(jumped.visible, 'the focused message is scrolled into view').toBe(true);

      const draft = page.getByRole('textbox', { name: 'Your project contribution', exact: true });
      await draft.fill('I still need to measure the crossing time.');
      const studentMessages = page.locator('.message.student:not(.outgoing)');
      const savedCount = await studentMessages.count();
      await page.locator('.path-toggle').click();
      await dialog.getByRole('tab', { name: 'Summary' }).click();
      const practiceQuote = await nextStep.locator('blockquote').innerText();
      const practiceQuestion = await nextStep.locator('.review-practice-question').innerText();
      await practiceButton.click();
      await dialog.getByRole('button', { name: 'Close Review' }).click();
      await expect(draft).toHaveValue(/^I still need to measure the crossing time\.[\s\S]*Practise .+[\s\S]*My response:/);
      await expect(page.locator('.path-toggle')).toBeFocused();
      expect(await draft.inputValue()).toContain(practiceQuote);
      expect(await draft.inputValue()).toContain(practiceQuestion);
      await expect(studentMessages).toHaveCount(savedCount);

      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect(errors).toEqual([]);
      writeFileSync(`${SHOTS}/${prefix}-report-b.json`, JSON.stringify(report, null, 2));
    });
  });
}
