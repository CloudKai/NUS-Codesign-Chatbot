/**
 * Ambiguous save, read-only recovery (local ticket 06, current recovery UI).
 *
 * The stream request completes server-side (`route.fetch()`), then the page's
 * connection is dropped, so the client cannot know whether the turn was saved.
 * Recovery is read-only and wordless now: a failed status read keeps the receipt
 * and offers one explicit "Check saved answer" control (never an automatic
 * resend), a successful read adopts the saved reply, and a read that reports the
 * turn absent returns the text to the composer.
 */
import { expect, test } from '@playwright/test';
import { startStack, tempWorkspace, type Stack } from './stack';

const WORKSPACE = tempWorkspace('codesign-pw-ambiguous-');
const PORT = 8127;
const FIRST = 'Draft a survey about market crossing safety for older residents.';
const SECOND = 'Which nearby shops rely on customer foot traffic at the market?';

let stack: Stack;

test.beforeAll(async () => {
  stack = await startStack(WORKSPACE, PORT);
});

test.afterAll(async () => {
  await stack.stop();
});

/** Drop the page's stream connection after the server has committed the turn. */
async function interruptStream(page: import('@playwright/test').Page): Promise<void> {
  await page.route('**/project/stream', async (route) => {
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, 150));
    await route.abort('connectionreset').catch(() => {});
    void response;
  });
}

test('ambiguous save recovers by checking and discards only on request', async ({ page }) => {
  const unexpectedErrors: string[] = [];
  page.on('pageerror', (error) => unexpectedErrors.push(error.message));

  await page.goto(stack.url);
  const guest = page.getByRole('button', { name: 'Continue as Guest' });
  const nav = page.getByRole('complementary', { name: 'Your notebooks' });
  await guest.or(nav).waitFor();
  if (await guest.isVisible()) await guest.click();
  await nav.waitFor();

  const chat = await page.evaluate(async () => {
    const response = await fetch('/api/v1/reader/threads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'chat' }),
    });
    if (!response.ok) throw new Error('Synthetic chat creation failed');
    const notebook = (await response.json()).notebook;
    const name = `Ambiguous save journey ${notebook.id}`;
    const renamed = await fetch(`/api/v1/reader/threads/${notebook.id}/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    if (!renamed.ok) throw new Error('Synthetic chat rename failed');
    return { id: notebook.id, name };
  });

  await page.reload();
  await nav.getByRole('button', { name: chat.name, exact: true }).first().click();
  await page.getByRole('radio', { name: 'Design coaching', exact: true }).check();
  const draft = page.getByRole('textbox', { name: 'Your project contribution', exact: true });

  // --- Turn 1: ambiguous save, then an explicit check recovers the saved reply. ---
  await interruptStream(page);
  // Fail the recovery read so the receipt stays pending with one explicit control.
  let failCheck = true;
  await page.route(/\/coach-turn(\/status)?\?/, (route) => failCheck
    ? route.fulfill({ status: 503, contentType: 'application/json', body: '{"detail":"Offline"}' })
    : route.continue());
  let streamPosts = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/project/stream')) streamPosts += 1;
  });

  await draft.fill(FIRST);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();

  // The question stays pending behind one read-only control; nothing is resent.
  const recovery = page.getByRole('status', { name: 'Checking your answer' });
  await expect(recovery).toBeVisible({ timeout: 30_000 });
  await expect(recovery).toContainText('your question is kept', { ignoreCase: true });
  await expect(page.getByRole('button', { name: 'Check saved answer' })).toBeVisible();
  expect(await page.locator('.message.coach').count()).toBe(0);
  expect(streamPosts, 'a dropped stream is never replayed automatically').toBe(1);

  // The server did save the turn: the ambiguity is on the client side only.
  const savedTotal = await page.evaluate(async (thread) => {
    const response = await fetch(`/api/v1/reader/threads/${thread}/messages/page`);
    return (await response.json()).total_count as number;
  }, chat.id);
  expect(savedTotal).toBe(2);

  // With the read healthy again, the explicit check adopts the saved answer.
  failCheck = false;
  await page.getByRole('button', { name: 'Check saved answer' }).click();
  await expect(page.locator('.message.coach')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.turn-status')).toHaveText('Your answer is ready.');
  await expect(page.locator('.recovery-actions')).toHaveCount(0);
  await expect(draft).toHaveValue('');
  expect(streamPosts).toBe(1);

  // --- Turn 2: the read reports the turn absent, so the text returns to the composer. ---
  await page.unroute(/\/coach-turn(\/status)?\?/);
  await page.route(
    /\/coach-turn\/status\?/,
    (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"status":"absent","retry_after_seconds":null}' }),
  );
  await draft.fill(SECOND);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(draft).toHaveValue(SECOND, { timeout: 30_000 });
  await expect(page.locator('.recovery-actions')).toHaveCount(0);
  await expect(page.locator('.message.coach')).toHaveCount(1);
  expect(streamPosts, 'each dropped stream is dispatched exactly once').toBe(2);

  expect(unexpectedErrors).toEqual([]);
});
