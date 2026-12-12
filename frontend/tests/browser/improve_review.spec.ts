/**
 * Verify the shared transcript and Review on the disposable mock stack.
 *
 * The composer now offers Design coaching and Lecture help only; the removed
 * "Improve my design" entry is gone, so these tests drive Design coaching while
 * keeping their original intent (recovery without a resend on /project/stream,
 * bookmarks, the pending decision and the HMW evaluation).
 */
import { expect, test, type Page } from '@playwright/test';
import { startStack, tempWorkspace, type Stack } from './stack';

let stack: Stack;

test.beforeAll(async () => {
  stack = await startStack(tempWorkspace('codesign-pw-improve-'), 8136);
});

test.afterAll(async () => {
  await stack?.stop();
});

async function chooseMode(page: Page, name: string) {
  const radio = page.getByRole('radio', { name, exact: true });
  await page.locator('.mode-switch label').filter({ has: radio }).click();
  await expect(radio).toBeChecked();
}

for (const viewport of [{ width: 1440, height: 960 }, { width: 390, height: 844 }]) {
  test(`A failed reply check recovers without resending at ${viewport.width} px`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize(viewport);
    await page.goto(stack.url);
    await page.getByRole('button', { name: 'Continue as Guest' }).click();
    await page.getByRole('button', { name: 'Start my design project', exact: true }).click();
    let failCheck = true;
    let sends = 0;
    page.on('request', request => {
      if (request.method() === 'POST' && request.url().endsWith('/project/stream')) sends++;
    });
    // A completed stream no longer performs a read-only check, so the failure has
    // to come from the stream itself. The request never reaches the server: the
    // terminal error is acknowledged with nothing saved.
    const prompt = 'Older residents near the market cannot finish crossing before the light changes.';
    await page.route('**/project/stream', async route => {
      const body = route.request().postDataJSON() as { idempotency_key?: string };
      // The dispatch identity must match the request: take the thread from its own URL.
      const threadId = route.request().url().match(/threads\/([^/]+)\//)?.[1] ?? '';
      const events = [
        { event: 'started', thread_id: threadId, stage: 'improve_design', idempotency_key: body.idempotency_key ?? '' },
        { event: 'error', detail: 'The coach reply could not be saved. Please retry.', status: 503, category: 'unavailable' },
      ];
      await route.fulfill({
        status: 200,
        headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' },
        body: `${events.map(event => JSON.stringify(event)).join('\n')}\n`,
      });
    });
    // The recovery lookup itself is offline: the pattern covers the F13 status seam
    // (/coach-turn/status?...) and the legacy saved-turn fallback (/coach-turn?...).
    await page.route(/\/coach-turn(\/status)?\?/, route => failCheck
      ? route.fulfill({ status: 503, contentType: 'application/json', body: '{"detail":"Offline"}' })
      : route.continue());
    const draft = page.getByRole('textbox', { name: 'Your project contribution' });
    await draft.fill(prompt);
    await page.getByRole('button', { name: 'Send message' }).click();
    // The failed lookup keeps the receipt and offers a read-only check, never a resend.
    await expect(page.getByRole('status', { name: 'Checking your answer' })).toContainText('back in the composer');
    await expect(page.getByRole('button', { name: 'Check saved answer' })).toBeVisible();
    expect(sends).toBe(1);

    failCheck = false;
    await page.getByRole('button', { name: 'Check saved answer' }).click();
    // Nothing was saved, so the successful check returns the question to the composer.
    await expect(page.getByRole('status', { name: 'Checking your answer' })).toHaveCount(0, { timeout: 30_000 });
    await expect(draft).toHaveValue(prompt);
    await expect(page.locator('.message.coach .message-content')).toHaveCount(0);
    await expect(page.locator('.message.student')).toHaveCount(0);
    expect(sends).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    expect(errors).toEqual([]);
  });

  test(`Design coaching Review preserves bookmarks and the pending decision at ${viewport.width} px`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error' && !message.text().includes('status of 401')) errors.push(message.text());
    });
    await page.setViewportSize(viewport);
    await page.goto(stack.url);
    await page.getByRole('button', { name: 'Continue as Guest' }).click();
    await page.getByRole('button', { name: 'Start my design project', exact: true }).click();
    const projectDraft = page.getByRole('textbox', { name: 'Your project contribution' });
    const send = page.getByRole('button', { name: 'Send message' });
    const replies = page.locator('.message.coach .message-content');

    await projectDraft.fill('Older residents near the market cannot finish crossing before the light changes.');
    await send.click();
    await expect(replies).toHaveCount(1);
    await expect(projectDraft).toHaveValue('');
    const starredReply = page.locator('.message.coach').first();
    await starredReply.getByRole('button', { name: 'Star message', exact: true }).click();
    await expect(starredReply.getByRole('button', { name: 'Unstar message', exact: true })).toBeVisible();

    await projectDraft.fill('How might we give older residents near the market more crossing time for the school run so that they finish crossing without rushing?');
    await send.click();
    await expect(replies).toHaveCount(2);
    await expect(projectDraft).toHaveValue('');
    const recommendation = page.getByRole('region', { name: 'Coach recommendation' });
    await expect(recommendation).toBeVisible();

    // My work keeps the starred reply and jumps back to it.
    await page.getByRole('button', { name: /^Review/ }).click();
    const review = page.getByRole('dialog', { name: 'Review' });
    // A pending decision opens Review on Progression; the starred work lives in My work.
    await review.getByRole('tab', { name: 'My work' }).click();
    await expect(review.getByRole('button', { name: 'Jump to message' })).toBeVisible();
    await review.getByRole('button', { name: 'Jump to message' }).click();
    await expect(review).toHaveCount(0);
    await expect(starredReply).toBeFocused();

    // Progression owns the decision, and staying keeps the stage.
    await page.getByRole('button', { name: /^Review/ }).click();
    await expect(review.getByRole('tab', { name: 'Progression', selected: true })).toBeVisible();
    await expect(review.getByRole('button', { name: 'Move to Concept generation' })).toBeVisible();
    await review.getByRole('button', { name: 'Stay here' }).click();
    await expect(review.getByRole('status').first()).toContainText('You stayed in the current stage.');
    await review.getByRole('tab', { name: 'Summary' }).click();
    await expect(review.getByRole('heading', { name: 'Your next step' })).toBeVisible();
    await expect(review.getByText('Evaluate your HMW in chat', { exact: false })).toBeVisible();
    await review.getByRole('button', { name: 'Continue in chat' }).click();

    // The HMW evaluation keeps an unsent draft and clears the inline card.
    const evaluate = page.getByRole('button', { name: 'Evaluate my HMW' });
    // The handoff focuses the composer on its own frame; wait for that to land so a
    // later re-focus cannot race the phone keyboard dismissal below.
    await expect(projectDraft).toBeFocused();
    await projectDraft.fill('This is my draft to keep.');
    if (viewport.width < 767) {
      // On a phone the keyboard owns the composer area: Continue in chat focuses the
      // field, so the chip returns only once the keyboard is dismissed. The typed
      // draft must survive both the focus and the blur.
      await expect(evaluate).toHaveCount(0);
      await projectDraft.blur();
    }
    await expect(evaluate).toBeVisible();
    await expect(projectDraft).toHaveValue('This is my draft to keep.');
    await evaluate.click();
    await expect(replies).toHaveCount(3);
    await expect(projectDraft).toHaveValue('This is my draft to keep.');
    await expect(recommendation).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    expect(errors).toEqual([]);
  });
}

/**
 * F06 dedupe across a restored Review panel: with Review docked and open the
 * transcript only points at the decision, and that stays true after a reload even
 * though the restored panel reopens without an explicit click. On phones the modal
 * layout keeps both decisions inline.
 */
for (const viewport of [{ width: 1440, height: 960 }, { width: 390, height: 844 }]) {
  test(`Review owns the stage decision while docked at ${viewport.width} px`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize(viewport);
    await page.goto(stack.url);
    await page.getByRole('button', { name: 'Continue as Guest' }).click();
    await page.getByRole('button', { name: 'Start my design project', exact: true }).click();
    await chooseMode(page, 'Design coaching');

    const draft = page.getByRole('textbox', { name: 'Your project contribution', exact: true });
    const saved = page.locator('.message.student:not(.outgoing)');
    const replies = page.locator('.message.coach .message-content');
    await draft.fill('Older residents near the market cannot finish crossing before the light changes.');
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(saved).toHaveCount(1, { timeout: 45_000 });
    await draft.fill('How might we give older residents near the market more crossing time for the school run so that they finish crossing without rushing?');
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(saved).toHaveCount(2, { timeout: 45_000 });
    await expect(replies).toHaveCount(2, { timeout: 45_000 });

    const transcript = page.locator('#chat-transcript');
    const docked = viewport.width > 767;
    await page.locator('.path-toggle').click();
    const dialog = page.getByRole('dialog', { name: 'Review' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: /^Move to Concept generation$/ })).toBeVisible();

    if (docked) {
      await expect(transcript.locator('.stage-card-compact')).toBeVisible();
      await expect(transcript.getByRole('button', { name: /^Move to / })).toHaveCount(0);
      await expect(transcript.getByRole('button', { name: 'Stay here', exact: true })).toHaveCount(0);
      expect(await page.getByRole('button', { name: /^Move to / }).count()).toBe(1);

      // The restored panel is open without an explicit click; the transcript still defers.
      await page.reload();
      await expect(page.locator('.path-toggle')).toHaveAttribute('aria-expanded', 'true');
      await expect(dialog).toBeVisible();
      await expect(transcript.locator('.stage-card-compact')).toBeVisible();
      await expect(transcript.getByRole('button', { name: /^Move to / })).toHaveCount(0);
      expect(await page.getByRole('button', { name: /^Move to / }).count()).toBe(1);
      await expect(dialog.getByRole('button', { name: /^Move to Concept generation$/ })).toBeEnabled();
    } else {
      await expect(transcript.locator('.stage-card')).toHaveCount(1);
      expect(await transcript.locator('.stage-card button').count()).toBe(2);
    }

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    expect(errors).toEqual([]);
  });
}
