/**
 * F13: a dropped stream must not be mistaken for an absent turn.
 *
 * The fixture stack truncates the next coaching stream after `started` and
 * holds `StudentStore.persist_coach_turn`, so the browser sees a lost
 * connection while the worker still owns a live reservation. The client must
 * read `pending`, keep the exact receipt, never re-POST, and adopt the saved
 * reply once persistence lands — with exactly one provider invocation and one
 * durable write.
 */
import { expect, test, type Page } from '@playwright/test';
import { startStack, tempWorkspace, type Stack } from './stack';

const WORKSPACE = tempWorkspace('codesign-pw-f13-');
const PORT = 8141;
const QUESTION = 'Which crossing evidence should I collect near the market?';

let stack: Stack;

test.beforeAll(async () => {
  stack = await startStack(WORKSPACE, PORT, { holdPersistence: true });
});

test.afterAll(async () => {
  await stack.stop();
});

/** Control the fixture's stream truncation and held persistence. */
async function fixture(page: Page, route: string): Promise<void> {
  await page.evaluate(async (path) => {
    await fetch(path, { method: 'POST' });
  }, route);
}

async function counts(page: Page): Promise<{ persist: number; provider: number }> {
  return page.evaluate(async () => (await fetch('/__fixture__/counts')).json());
}

test('a dropped stream stays pending, keeps one identity and adopts the delayed save', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let streamPosts = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/project/stream')) streamPosts += 1;
  });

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
    const name = `Dropped stream ${notebook.id}`;
    await fetch(`/api/v1/reader/threads/${notebook.id}/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    return { id: notebook.id, name };
  });

  await page.reload();
  await nav.getByRole('button', { name: chat.name, exact: true }).first().click();
  await page.getByRole('radio', { name: 'Design coaching', exact: true }).check();
  const draft = page.getByRole('textbox', { name: 'Your project contribution', exact: true });

  await fixture(page, '/__fixture__/arm-drop');
  await draft.fill(QUESTION);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();

  // The reservation outlives the client's bounded automatic checks: the exact
  // receipt stays, the question is not resent, and the student is invited to
  // check again rather than told the reply is lost.
  await expect(page.locator('.recovery-actions')).toContainText(
    'The coach is still saving your reply. Check again in a moment.',
    { timeout: 30_000 },
  );
  const recover = page.getByRole('button', { name: 'Check saved answer' });
  await expect(recover).toBeVisible();
  expect(await page.locator('.message.coach').count()).toBe(0);
  expect(streamPosts).toBe(1);

  // A check while the save is still held stays pending and still never resends.
  await recover.click();
  await expect(page.locator('.recovery-actions')).toContainText(
    'The coach is still saving your reply. Check again in a moment.',
    { timeout: 30_000 },
  );
  expect(streamPosts).toBe(1);

  // The save lands; the original key now reports saved.
  await fixture(page, '/__fixture__/release-persist');
  await expect(page.getByRole('button', { name: 'Check saved answer' })).toBeVisible();
  await page.getByRole('button', { name: 'Check saved answer' }).click();

  await expect(page.locator('.message.coach')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.turn-status')).toHaveText('Your answer is ready.');
  await expect(page.locator('.recovery-actions')).toHaveCount(0);
  await expect(draft).toHaveValue('');

  const saved = await page.evaluate(async (thread) => {
    const response = await fetch(`/api/v1/reader/threads/${thread}/messages/page`);
    return (await response.json()).total_count as number;
  }, chat.id);
  expect(saved).toBe(2);
  const call = await counts(page);
  expect(call).toEqual({ persist: 1, provider: 1 });
  expect(streamPosts).toBe(1);
  expect(errors).toEqual([]);
});

/**
 * The same post-commit drop, reconciled through the status seam.
 *
 * `interrupted_stream_recovers.spec.ts` asserts the older client behaviour of
 * reading `GET /coach-turn?idempotency_key=…`. The client now reads
 * `GET /coach-turn/status?idempotency_key=…` and only falls back to the legacy
 * lookup on a 404, so this test keeps the equivalent guarantee — the recovery
 * read uses the original request key and renders exactly one saved turn — on
 * the endpoint the shipped client actually calls.
 */
test('an interrupted stream recovers through the status seam under the original key', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let streamPosts = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/project/stream')) streamPosts += 1;
  });

  await page.goto(stack.url);
  const guest = page.getByRole('button', { name: 'Continue as Guest' });
  await guest.or(page.getByRole('complementary', { name: 'Your notebooks' })).waitFor();
  if (await guest.isVisible()) await guest.click();
  // The guest button paints before the session cookie exists; wait for the owner.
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
    if (!response.ok) throw new Error('Synthetic chat creation failed');
    return (await response.json()).notebook.id as string;
  });
  await page.goto(`${stack.url}/chats/${chatId}`);
  await page.getByRole('radio', { name: 'Design coaching', exact: true }).check();

  // Let the real request finish and persist server-side, then drop the response.
  let originalKey = '';
  await page.route('**/project/stream', async (route) => {
    const body = route.request().postDataJSON() as { idempotency_key?: string };
    originalKey = body.idempotency_key ?? '';
    await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, 150));
    await route.abort('connectionreset').catch(() => {});
  });

  // Observe, without changing, which recovery read the client performs.
  const recoveryReads: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith('/coach-turn/status') || url.pathname.endsWith('/coach-turn')) {
      recoveryReads.push(`${url.pathname}?${url.searchParams.toString()}`);
    }
  });

  const before = await counts(page);
  const draft = page.getByRole('textbox', { name: 'Your project contribution', exact: true });
  await draft.fill(QUESTION);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();

  const coachMessages = page.locator('.message.coach');
  await expect(coachMessages).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.turn-status')).toHaveText('Your answer is ready.');
  expect(await coachMessages.locator('.message-content').first().innerText()).not.toBe('');

  // The recovery read carries the original request identity on the status route.
  expect(originalKey).not.toBe('');
  expect(recoveryReads.length).toBeGreaterThan(0);
  expect(recoveryReads[0]).toContain('/coach-turn/status');
  expect(recoveryReads.every((read) => read.includes(`idempotency_key=${originalKey}`))).toBe(true);

  // No replayed write: one request, one saved student message, one saved reply.
  expect(streamPosts).toBe(1);
  expect(await page.locator('.message.student', { hasText: QUESTION }).count()).toBe(1);
  await expect(draft).toHaveValue('');
  // The fixture counters are cumulative for this stack: assert this turn's delta.
  const after = await counts(page);
  expect({ persist: after.persist - before.persist, provider: after.provider - before.provider })
    .toEqual({ persist: 1, provider: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);
  expect(errors).toEqual([]);
});
