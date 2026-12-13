/** Student coaching journey through the production-built reader, surviving a backend restart. */
import { expect, test, type Page } from '@playwright/test';
import { startStack, tempWorkspace, type Stack } from './stack';

let stack: Stack;
test.beforeAll(async () => { stack = await startStack(tempWorkspace('codesign-pw-workspace-'), 8131); });
test.afterAll(async () => { await stack?.stop(); });

async function sendContribution(page: Page, text: string) {
  const composer = page.getByRole('textbox', { name: 'Your project contribution', exact: true });
  await composer.fill(text);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(composer).toHaveValue('');
  await expect(page.locator('.message.student .message-content').filter({ hasText: text })).toBeVisible();
}

/**
 * The notebook page now offers Chats, Map, Sources and Export only: document
 * authoring, the canvas editor and their tabs were retired from the reader, so
 * this journey proves the surviving surface — authored chat work, the confirmed
 * five-stage Thinking Path and the server-saved Review feedback — and that all
 * three come back after a real backend restart.
 */
test('authored work, confirmed progress and saved Review feedback survive a restart', async ({ page }) => {
  test.setTimeout(120_000);
  const browserErrors: string[] = [];
  page.on('pageerror', error => browserErrors.push(error.message));
  page.on('console', message => {
    // This journey restarts the backend on purpose, so refused connections while the
    // server is down are expected noise, not a product error.
    const text = message.text();
    const expected = text.includes('status of 401') || text.includes('ERR_CONNECTION_REFUSED')
      || text.includes('Failed to load resource');
    if (message.type() === 'error' && !expected) browserErrors.push(text);
  });

  await page.goto(stack.url);
  await page.getByRole('button', { name: 'Continue as Guest' }).click();
  await page.getByRole('complementary', { name: 'Your notebooks' }).waitFor();

  const chatId = await page.evaluate(async () => {
    const response = await fetch('/api/v1/reader/threads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'chat' }),
    });
    if (!response.ok) throw new Error(`Chat fixture failed: ${response.status}`);
    return (await response.json()).notebook.id as string;
  });
  await page.goto(`${stack.url}/chats/${chatId}`);
  await page.getByRole('radio', { name: 'Design coaching', exact: true }).check();

  const firstContribution = 'Older residents need a safe way to cross near the market entrance.';
  await sendContribution(page, firstContribution);

  const transitions = [
    ['Concept generation', 'We observed long waits and poor visibility when traffic turned near the crossing.'],
    ['Design specification', 'Compare a refuge island with a raised crossing for cost, safety and accessibility.'],
    ['Ethics & Critical Thinking', 'Specify clear sight lines and a level walking surface with measurable safety criteria.'],
    ['Reflection', 'Assess trade-offs for wheelchair users, older residents and drivers when judging the proposal.'],
  ];
  for (const [next, text] of transitions) {
    const confirm = page.getByRole('button', { name: `Move to ${next}`, exact: true });
    await sendContribution(page, text);
    if (!await confirm.isVisible()) {
      await sendContribution(page, `${text} We would test this with observations at two times of day.`);
    }
    await expect(confirm).toBeVisible();
    await confirm.click();
    await expect(confirm).toBeHidden();
    const dismiss = page.getByRole('button', { name: 'Dismiss milestone' });
    if (await dismiss.isVisible().catch(() => false)) await dismiss.click();
  }
  await sendContribution(page, 'We changed our design because residents valued a shorter wait and predictable crossing time.');
  await sendContribution(page, 'Next, we would share our evidence with residents and measure whether those changes helped.');

  const openReview = page.getByRole('button', { name: /^Review \d/ });
  await openReview.click();
  await page.getByRole('tab', { name: 'Summary' }).click();
  const feedbackToggle = page.getByRole('tabpanel', { name: 'Summary' }).locator('summary').filter({ hasText: /^Stage feedback$/ });
  await feedbackToggle.click();
  const feedback = page.locator('#review-panel-summary [data-detail="stage-feedback"]');
  await expect(feedback).toBeVisible();
  const savedFeedback = (await feedback.innerText()).trim();
  expect(savedFeedback.length).toBeGreaterThan(0);
  // The first stage's saved feedback is the durable slice this journey rechecks
  // after the restart; later stages may still gain checkpoint items.
  await feedback.getByRole('combobox', { name: 'Stage' }).selectOption('problem_identification');
  const firstStageFeedback = (await feedback.locator('section.stage-feedback').innerText()).trim();
  expect(firstStageFeedback.length).toBeGreaterThan(0);
  const stageBefore = (await page.locator('.path-toggle').innerText()).replace(/\s+/g, ' ').trim();
  await page.getByRole('button', { name: 'Close Review' }).click();

  // The authored work is saved once per turn and the path reached Reflection.
  const authored = await page.evaluate(async (thread) => {
    const response = await fetch(`/api/v1/reader/threads/${thread}/messages/page`);
    const body = await response.json();
    return {
      total: body.total_count as number,
      students: (body.messages as Array<{ role: string }>).filter((message) => message.role === 'user').length,
    };
  }, chatId);
  // Each coaching turn saves one student message (a stage move adds its briefing
  // reply), and the transcript renders exactly those student turns — no duplicates.
  expect(authored.students).toBeGreaterThanOrEqual(6);
  expect(authored.total).toBeGreaterThanOrEqual(authored.students);
  expect(await page.locator('.message.student:not(.outgoing)').count()).toBe(authored.students);
  expect(stageBefore).toContain('5/5');
  expect(stageBefore).toContain('Reflection');

  // A real backend restart must not lose the chat, its stage or its Review feedback.
  await page.evaluate(() => sessionStorage.clear());
  await stack.restart();
  await page.goto(stack.url);
  const resume = page.getByRole('article', { name: 'Continue where you left off' });
  await expect(resume).toBeVisible({ timeout: 30_000 });
  await expect(resume.getByRole('region', { name: 'Milestone recap' })).toBeVisible();
  await resume.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page).toHaveURL(/\/chats\//);
  await expect(page.locator('.path-toggle')).toContainText('5/5');
  await openReview.click();
  await page.getByRole('tab', { name: 'Summary' }).click();
  await feedbackToggle.click();
  // The saved stage feedback comes back after the restart (a background stage
  // checkpoint can still append to later stages, so the first stage is the stable slice).
  await feedback.getByRole('combobox', { name: 'Stage' }).selectOption('problem_identification');
  const feedbackAfter = (await feedback.locator('section.stage-feedback').innerText()).trim();
  expect(feedbackAfter).toContain(firstStageFeedback);
  // The authored transcript survived too: the newest page shows the last turn and
  // the saved total is unchanged (the transcript loads newest-first in pages).
  await expect(page.locator('.message.student .message-content')
    .filter({ hasText: 'Next, we would share our evidence with residents' })).toBeVisible();
  const afterRestart = await page.evaluate(async () => {
    const thread = window.location.pathname.split('/').pop();
    const response = await fetch(`/api/v1/reader/threads/${thread}/messages/page`);
    return (await response.json()).total_count as number;
  });
  expect(afterRestart).toBe(authored.total);

  expect(browserErrors).toEqual([]);
});

test('Thinking map stage notes open their original messages with context', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(stack.url);
  await page.getByRole('button', { name: 'Continue as Guest' }).click();
  await expect(page.getByRole('button', { name: 'Continue as Guest' })).toBeHidden();
  const notebookId = await page.evaluate(async () => {
    const created = await fetch('/api/v1/reader/threads', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Map navigation', kind: 'notebook' }),
    });
    if (!created.ok) throw new Error(`Notebook fixture failed: ${created.status}`);
    const id: string = (await created.json()).notebook.id;
    const seeded = await fetch(`/api/v1/reader/threads/${id}/example-chats`, { method: 'POST' });
    if (!seeded.ok) throw new Error(`Map fixture failed: ${seeded.status}`);
    return id;
  });
  await page.goto(`${stack.url}/notebooks/${notebookId}`);
  await page.getByRole('tab', { name: 'Map', exact: true }).click();
  const map = page.getByRole('region', { name: 'Thinking map' });
  await expect(map.locator('.thinking-map-lane-title button')).toHaveCount(0);
  const problemNote = map.locator('.thinking-map-card').filter({ hasText: 'Unsafe crossing' });
  await problemNote.getByRole('button', { name: /Go to message/ }).click();
  await expect(page).toHaveURL(/\/chats\/.*\?message=/);
  const transcript = page.locator('#chat-transcript');
  const target = transcript.locator('[data-highlighted="true"]');
  await expect(target).toContainText('Unsafe crossing');
  await expect(target).toBeInViewport();
  await expect(target).toBeFocused();
  await expect(transcript).toContainText('Older residents walk to the far signal');
  await expect(page.getByRole('dialog', { name: 'Original message' })).toHaveCount(0);

  await page.goBack();
  await page.reload();
  await page.getByRole('tab', { name: 'Map', exact: true }).click();
  // Simulate a newest page that no longer includes this stage note. The
  // original and nearby turns must still come from the real context endpoint.
  await page.route('**/api/v1/reader/threads/*/workspace', async route => {
    const response = await route.fetch();
    const data = await response.json();
    data.page.messages = data.page.messages.filter((message: { content: string }) => !message.content.startsWith('Refuge island'));
    await route.fulfill({ response, json: data });
  });
  const conceptNote = map.locator('.thinking-map-card').filter({ hasText: 'Refuge island' });
  const contextRead = page.waitForResponse(response => response.url().endsWith('/context') && response.ok());
  await conceptNote.getByRole('button', { name: /Go to message/ }).click();
  await contextRead;
  await expect(target).toContainText('Refuge island');
  await expect(target).toBeInViewport();
  await expect(target).toBeFocused();
  await page.getByRole('button', { name: 'Go to latest' }).click();
  await expect(page).toHaveURL(/\/chats\/[^?]+$/);
  await expect(target).toHaveCount(0);
  await page.goto(`${page.url()}?message=missing-message`);
  await expect(page.getByText('Original message unavailable.')).toBeVisible();
  await expect(transcript).toContainText('Older residents walk to the far signal');
});
