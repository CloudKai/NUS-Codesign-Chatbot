/**
 * B02: a terminal stream error that lands AFTER the worker saved the turn.
 *
 * The browser harness lets the real coaching request finish server-side
 * (`route.fetch()`), so the reply is durably saved, and then replaces the
 * terminal `done` event with an `error` event. The client therefore sees
 * `started … error` while `GET /coach-turn/status` already reports `saved`.
 *
 * Before the fix the read-only recovery adopted the saved reply and then
 * overwrote the status with "…Your message is back in the composer — try again
 * in a moment.", inviting a duplicate turn even though the composer was empty.
 *
 * The negative control keeps the honest copy when nothing was saved, so the
 * post-save assertions cannot pass by suppressing the failure message entirely.
 *
 * Everything here is mock-only: the body rewrite happens in the browser route
 * interceptor, so no backend or application code is changed for this check.
 */
import { expect, test, type Page } from '@playwright/test';
import { startStack, tempWorkspace, type Stack } from './stack';

const WORKSPACE = tempWorkspace('codesign-pw-b02-');
const PORT = 8143;
const QUESTION = 'Which crossing evidence should I collect near the market?';
const UNSAVED_COPY = 'Your message is back in the composer';
const SAVED_COPY = 'Your answer is ready.';

let stack: Stack;

test.beforeAll(async () => {
  stack = await startStack(WORKSPACE, PORT);
});

test.afterAll(async () => {
  await stack.stop();
});

/** Create one synthetic chat through the real reader API. */
async function createChat(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const response = await fetch('/api/v1/reader/threads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'chat' }),
    });
    if (!response.ok) throw new Error('Synthetic chat creation failed');
    const notebook = (await response.json()).notebook;
    const name = `Post-save drop ${notebook.id}`;
    const renamed = await fetch(`/api/v1/reader/threads/${notebook.id}/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    if (!renamed.ok) throw new Error('Synthetic chat rename failed');
    return notebook.id as string;
  });
}

/** Sign in as the disposable guest and open a chat by URL at the target size. */
async function openChat(page: Page, viewport: { width: number; height: number }): Promise<string> {
  // Sign in and create the chat at the default viewport (the mobile layout hides
  // the notebook sidebar), then open the chat route directly at the target size.
  await page.goto(stack.url);
  const guest = page.getByRole('button', { name: 'Continue as Guest' });
  await guest.waitFor();
  if (await guest.isVisible()) await guest.click();
  await expect.poll(async () => page.evaluate(async () => {
    const response = await fetch('/api/v1/reader/session', { cache: 'no-store' });
    return response.ok ? Boolean((await response.json())?.owner_id) : false;
  })).toBe(true);

  const chatId = await createChat(page);
  await page.setViewportSize(viewport);
  await page.goto(`${stack.url}/chats/${chatId}`);
  await page.getByRole('radio', { name: 'Design coaching', exact: true }).check();
  return chatId;
}

/**
 * Let the real stream complete (so the turn is saved) and then rewrite its
 * terminal event from `done` to a terminal `error`.
 */
async function dropAfterSave(page: Page): Promise<() => number> {
  let rewrites = 0;
  await page.route('**/project/stream', async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    const events = body.split('\n').filter((line) => line.trim().length > 0);
    const rewritten = events.map((line) => {
      const event = JSON.parse(line) as { event?: string };
      if (event.event !== 'done') return line;
      rewrites += 1;
      // The shape the server sends when a save cannot be confirmed, although here
      // the turn really was saved: recovery must adopt it, not invite a resend.
      return JSON.stringify({
        event: 'error',
        detail: 'The coach reply could not be saved. Please retry.',
        status: 503,
        category: 'unavailable',
      });
    });
    const headers = { ...response.headers(), 'content-type': 'application/x-ndjson' };
    delete headers['content-encoding'];
    delete headers['transfer-encoding'];
    delete headers['content-length'];
    await route.fulfill({ status: 200, headers, body: `${rewritten.join('\n')}\n` });
  });
  return () => rewrites;
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`a post-save stream error adopts the saved reply at ${viewport.width} px`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error'
        && !message.text().includes('status of 401')
        && !message.text().includes('Failed to load resource')) errors.push(message.text());
    });
    let streamPosts = 0;
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/project/stream')) streamPosts += 1;
    });

    const chatId = await openChat(page, viewport);
    const rewrites = await dropAfterSave(page);
    const draft = page.getByRole('textbox', { name: 'Your project contribution', exact: true });
    await draft.fill(QUESTION);
    await page.getByRole('button', { name: 'Send message', exact: true }).click();

    // Recovery adopts the reply the worker saved before the stream failed.
    const coachMessages = page.locator('.message.coach');
    await expect(coachMessages).toHaveCount(1, { timeout: 30_000 });
    await expect(page.locator('.turn-status')).toHaveText(SAVED_COPY, { timeout: 30_000 });
    expect(await rewrites(), 'the terminal done event was replaced by an error').toBe(1);

    // Exactly one visible saved reply, and never the "back in the composer" copy.
    await expect(page.locator('.message.coach .message-content')).toHaveCount(1);
    const savedReply = (await page.locator('.message.coach .message-content').first().innerText()).trim();
    expect(savedReply.length).toBeGreaterThan(0);
    await expect(page.getByText(/back in the composer/i)).toHaveCount(0);
    await expect(page.getByText(/could not be saved/i)).toHaveCount(0);
    await expect(page.locator('.recovery-actions')).toHaveCount(0);
    await expect(page.locator('.message.preview')).toHaveCount(0);

    // The question is kept out of the composer once its reply is saved.
    await expect(draft).toHaveValue('');

    // One request, one durable turn: no replayed write and no second coach reply.
    expect(streamPosts).toBe(1);
    const stored = await page.evaluate(async (thread) => {
      const response = await fetch(`/api/v1/reader/threads/${thread}/messages/page`);
      return (await response.json()).total_count as number;
    }, chatId);
    expect(stored).toBe(2);
    expect(await page.locator('.message.student', { hasText: QUESTION }).count()).toBe(1);

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    expect(errors).toEqual([]);
  });
}

test('the same terminal error without a save keeps the honest failure copy', async ({ page }) => {
  const viewport = { width: 1440, height: 900 };
  let streamPosts = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/project/stream')) streamPosts += 1;
  });
  const chatId = await openChat(page, viewport);

  // Never call route.fetch(): nothing is persisted, so the status read is `absent`.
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

  await expect(page.locator('.turn-status')).toContainText(UNSAVED_COPY, { timeout: 30_000 });
  await expect(page.getByText(SAVED_COPY)).toHaveCount(0);
  await expect(page.locator('.message.coach')).toHaveCount(0);
  // The unsaved question returns to the composer instead of being dropped.
  await expect(draft).toHaveValue(QUESTION);
  expect(streamPosts).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
});
