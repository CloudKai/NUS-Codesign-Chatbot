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

const SHOTS = 'output/playwright/loading/review';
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
    // Composite any translucent backgrounds before measuring contrast.
    const layers: string[] = [];
    for (let node: Element | null = element; node; node = node.parentElement) {
      layers.push(getComputedStyle(node).backgroundColor);
    }
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d')!;
    for (const layer of layers.reverse()) {
      context.fillStyle = layer;
      context.fillRect(0, 0, 1, 1);
    }
    const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
    const style = getComputedStyle(element);
    return {
      color: style.color,
      opacity: Number(style.opacity),
      background: `rgb(${red}, ${green}, ${blue})`,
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

test('all six skills can be explored before assessment without requesting a review', async ({ page }) => {
  await page.route('**/api/v1/reader/threads/*/workspace', async route => {
    const response = await route.fetch();
    const body = await response.json();
    body.project.review.project_brief = { status: 'missing', version: 'v1', brief: null };
    await route.fulfill({ response, json: body });
  });
  await openChat(page, 320, 740);
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST') writes.push(new URL(request.url()).pathname);
  });
  await page.locator('.path-toggle').click();
  const panel = page.getByRole('tabpanel', { name: 'Summary' });
  await expect(panel.getByRole('heading').first()).toHaveText(/Facione/);
  await expect(panel.getByRole('heading', { name: /Project details|Explore your project/ })).toHaveCount(0);
  await expect(panel.locator('[data-detail="project-brief"], .project-brief-card')).toHaveCount(0);
  await expect(panel.getByText(/Summarise chat|Your project so far|Project brief/)).toHaveCount(0);
  const names = panel.locator('.skill-head strong');
  await expect(names).toHaveText(['Analysis', 'Interpretation', 'Inference', 'Evaluation', 'Explanation', 'Self-Regulation']);
  await expect(panel.locator('.skill-value:visible').filter({ hasText: 'Not yet assessed' })).toHaveCount(6);
  await expect(panel.locator('.skill-pips [data-on]')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Show tips' }).click();
  await expect(panel.locator('.skill-note:visible')).toHaveCount(6);
  await panel.getByRole('button', { name: 'Hide tips' }).click();
  await expect(panel.getByText(/0\/4/)).toHaveCount(0);
  const stages = panel.locator('.summary-feedback-list .stage-feedback h4 button');
  await expect(stages).toHaveCount(5);
  for (const stage of await stages.all()) {
    await expect(stage).toContainText('No saved feedback yet');
    expect((await stage.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await stage.click();
    await expect(stage).toHaveAttribute('aria-expanded', 'true');
    expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  }
  await expect(panel.getByRole('button', { name: 'Going well', exact: true })).toHaveCount(5);
  await expect(panel.getByRole('button', { name: 'To work on', exact: true })).toHaveCount(5);
  await page.getByRole('button', { name: 'Close Review' }).click();
  await expect(page.locator('.composer textarea')).toHaveValue('');
  expect(writes).toEqual([]);
});

test('other courses retain project brief generation and explicit retry', async ({ page }) => {
  // Serve a generic course shell for the same disposable backend.
  await page.route('**/chats/*', async route => {
    const response = await route.fetch();
    const html = await response.text();
    await route.fulfill({ response, body: html.replaceAll('CDE2300', 'CDE9999') });
  });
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
  await expect(page.locator('meta[name="course-code"]')).toHaveAttribute('content', 'CDE9999');
  await expect(summary.getByText(/\b0\/4\b/)).toHaveCount(0);
  await expect(disclosure).toHaveCount(1);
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

    test('Summary contains only Facione ratings and stage feedback before and after a move', async ({ page }) => {
      const errors = watchErrors(page);
      const report: Record<string, unknown> = { appearance, width, docked };
      await openChat(page, width, height);
      const named = width === 1440;
      if (named) {
        await page.getByRole('button', { name: 'Settings', exact: true }).click();
        await page.getByLabel('Display name', { exact: true }).fill('Kai');
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(page.locator('.settings-status')).toHaveText('Changes saved.');
        await page.getByRole('button', { name: 'Back to chat' }).click();
      }
      await reachPending(page);

      const dialog = page.getByRole('dialog', { name: 'Review' });
      await page.locator('.path-toggle').click();
      await expect(dialog).toBeVisible();
      await dialog.getByRole('tab', { name: 'Summary' }).click();

      const summary = dialog.getByRole('tabpanel', { name: 'Summary' });
      const expectAssessmentOnly = async () => {
        await expect(summary.getByRole('heading', { level: 3 })).toHaveText(['Facione critical-thinking skills', 'Stage feedback']);
        await expect(summary.getByText(/Your next step|Field notes|Confirmed decisions|Preview practice|Practice this|Project brief/)).toHaveCount(0);
        await expect(summary.locator('.summary-feedback-list:last-child')).toBeVisible();
      };
      await expectAssessmentOnly();
      await expect(summary.getByText('No saved feedback yet')).toHaveCount(5);
      await page.screenshot({ path: `${SHOTS}/${prefix}-summary-before-decision.png` });

      // Confirm the move from Progression.
      await dialog.getByRole('tab', { name: 'Progression' }).click();
      await dialog.getByRole('button', { name: /^Move to Concept generation$/ }).click();
      await expect(dialog.getByRole('status').first()).toContainText('Saved project updated.', { timeout: 30_000 });
      await expect(page.locator('.path-toggle')).toContainText('2/5', { timeout: 30_000 });

      await dialog.getByRole('tab', { name: 'Summary' }).click();
      await expectAssessmentOnly();
      const skillsPanel = summary.getByRole('region', { name: /Facione/ });
      await expect(skillsPanel.locator('.skill-row:visible')).toHaveCount(6);
      await expect(skillsPanel.locator('.skill-row').nth(0)).toContainText(/Analysis.*2\/4/);
      await expect(skillsPanel.locator('.skill-row').nth(1)).toContainText(/Interpretation.*1\/4/);
      await expect(skillsPanel.locator('.skill-highlights, .skill-detail-disclosure')).toHaveCount(0);
      await expect(summary.locator('.cde2300-skills + .summary-feedback-list')).toBeVisible();
      expect(await summary.evaluate(panel => panel.scrollWidth > panel.clientWidth)).toBe(false);
      const scoreContrast = contrastRatio(await readStyle(skillsPanel.locator('.skill-value').first()));
      expect(scoreContrast).toBeGreaterThanOrEqual(4.5);
      report.scoreContrast = scoreContrast;
      await page.screenshot({ path: `${SHOTS}/${prefix}-summary-redesign.png` });
      if (appearance === 'dark' && docked) {
        const resize = page.getByRole('separator', { name: 'Resize Review panel' });
        await resize.press('Shift+ArrowRight');
        await resize.press('Shift+ArrowRight');
        await expect(resize).toHaveAttribute('aria-valuenow', '320');
        expect(await dialog.evaluate(panel => panel.scrollWidth > panel.clientWidth)).toBe(false);
        await page.screenshot({ path: `${SHOTS}/${prefix}-summary-320-dock.png` });
      }
      const skillRows = skillsPanel.locator('.skill-row');
      await expect(skillRows).toHaveCount(6);
      await expect(skillRows.first()).toBeVisible();
      await expect(skillRows.locator('.skill-head strong')).toHaveText([
        'Analysis', 'Interpretation', 'Inference', 'Evaluation', 'Explanation', 'Self-Regulation',
      ]);
      await expect(skillRows.locator('.skill-pips span')).toHaveCount(24);
      await expect(skillRows.nth(0).locator('.skill-pips [data-on]')).toHaveCount(2);
      await expect(skillRows.nth(1).locator('.skill-pips [data-on]')).toHaveCount(1);
      await expect(skillRows.locator('.skill-value').filter({ hasText: 'Not yet assessed' })).toHaveCount(4);
      await skillsPanel.getByRole('button', { name: 'Show tips' }).press('Space');
      await expect(skillRows.locator('.skill-note')).toHaveCount(6);
      await expect(skillRows.first().locator('.skill-note')).toBeVisible();
      expect(await dialog.evaluate(panel => panel.scrollWidth > panel.clientWidth)).toBe(false);
      await page.screenshot({ path: `${SHOTS}/${prefix}-summary-skills.png`, animations: 'disabled' });
      await skillsPanel.getByRole('button', { name: 'Hide tips' }).click();
      await expect(skillRows.locator('.skill-note')).toHaveCount(0);

      const feedback = summary.getByRole('region', { name: 'Stage feedback' });
      const feedbackStage = feedback.getByRole('region', { name: 'Problem identification', exact: true });
      const problem = feedbackStage.getByRole('button', { name: 'Problem identification' });
      await expect(problem).toContainText(/2 going well.*1 to work on/);
      await problem.click();
      await expect(problem).toHaveAttribute('aria-expanded', 'true');
      const strengths = feedbackStage.getByRole('region', { name: 'Going well in Problem identification' });
      const gaps = feedbackStage.getByRole('region', { name: 'To work on in Problem identification' });
      await expect(strengths.getByRole('listitem')).toHaveCount(2);
      await expect(gaps.getByRole('listitem')).toHaveCount(1);
      await expect(feedbackStage).not.toContainText(/Produced a usable|earlier Thinking Path context|later revisit|Guest workspace/);
      await expect(strengths).toContainText(/How might we|HMW/i);
      expect((await feedbackStage.innerText()).match(/\bKai\b/g) ?? []).toHaveLength(named ? 1 : 0);
      const groups = feedbackStage.locator('.feedback-group');
      await expect(groups).toHaveCount(2);
      for (const group of await groups.all()) {
        await expect(group).toHaveCSS('border-top-style', 'solid');
        expect(await group.evaluate(node => {
          const style = getComputedStyle(node);
          return [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth]
            .every(width => parseFloat(width) >= 1) && node.scrollWidth <= node.clientWidth;
        })).toBe(true);
      }
      await feedbackStage.getByRole('button', { name: 'Going well', exact: true }).click();
      await expect(strengths).toBeHidden();
      await expect(gaps).toBeVisible();
      await feedbackStage.getByRole('button', { name: 'Going well', exact: true }).click();
      await expect(strengths).toBeVisible();
      for (const label of await feedbackStage.locator('h5 button').all()) {
        expect(contrastRatio(await readStyle(label))).toBeGreaterThanOrEqual(4.5);
      }
      await feedbackStage.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/${prefix}-summary-stage-feedback.png`, animations: 'disabled' });
      await problem.click();

      // Progression still links directly to the latest saved work.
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
      await problem.click();
      await expect(gaps).toBeVisible();
      await dialog.getByRole('button', { name: 'Close Review' }).click();
      await expect(draft).toHaveValue('I still need to measure the crossing time.');
      await expect(page.locator('.path-toggle')).toBeFocused();
      await expect(studentMessages).toHaveCount(savedCount);

      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect(errors).toEqual([]);
      writeFileSync(`${SHOTS}/${prefix}-report-b.json`, JSON.stringify(report, null, 2));
    });
  });
}
