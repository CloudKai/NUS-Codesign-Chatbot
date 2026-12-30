/** CDE2300 Home on a disposable mock workspace, including fresh and mounted chats. */
import { expect, test, type Page } from '@playwright/test';
import { startStack, tempWorkspace, type Stack } from './stack';

let stack: Stack;
test.beforeAll(async () => {
  stack = await startStack(tempWorkspace('codesign-pw-home-'), 8167);
});
test.afterAll(async () => { await stack?.stop(); });

async function visitHome(page: Page) {
  const home = page.getByRole('button', { name: 'Home', exact: true });
  if (!await home.isVisible()) await page.getByRole('button', { name: 'Open navigation' }).click();
  await home.click();
  await expect(page.locator('.home')).toBeVisible();
}

async function send(page: Page, content: string) {
  const replies = page.locator('.message.coach .message-content');
  const count = await replies.count();
  await page.locator('.composer textarea').fill(content);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(replies.nth(count)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeVisible();
}

async function checkLayout(page: Page) {
  const layout = await page.locator('.home').evaluate(home => ({
    overflow: Math.max(home.scrollWidth - home.clientWidth, document.documentElement.scrollWidth - innerWidth),
    small: [...home.querySelectorAll('button, summary, select')].filter(control =>
      control.checkVisibility() && control.getBoundingClientRect().height < 44).map(control => control.textContent),
  }));
  expect(layout.overflow).toBeLessThanOrEqual(1);
  expect(layout.small).toEqual([]);
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`Home keeps decisions explicit and opens the correct tool and feedback at ${viewport.width}px`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: viewport.width === 390 ? 'dark' : 'light' });
    await page.goto(stack.url);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const tab = (name: string) => page.getByRole('tab', { name, exact: true });
    await button('Continue as Guest').click();
    await expect(button('Start my design project')).toBeVisible();
    await checkLayout(page);
    await button('Start my design project').click();
    await send(page, 'I saw older residents near the market waiting for a second green light.');
    const draft = page.locator('.composer textarea');
    await draft.fill('Keep my observation.');
    await draft.blur();
    await visitHome(page);
    await button('Draft my HMW').click();
    await expect(draft).toHaveValue(/Keep my observation\.[\s\S]*How might we/);
    await send(page, 'How might we make the crossing less stressful for older residents so that they can reach the shops safely?');
    await expect(button('Move to Concept generation')).toBeVisible();
    await visitHome(page);
    const decision = button('Review decision');
    await expect(decision).toBeVisible();
    await decision.click();
    await expect(tab('Progression')).toHaveAttribute('aria-selected', 'true');
    const review = page.getByRole('dialog', { name: 'Review' });
    await review.getByRole('button', { name: 'Move to Concept generation' }).click();
    await expect(page.locator('.path-toggle')).toContainText('2/5');
    await button('Close Review').click();
    const note = 'I want to keep my observations.';
    await draft.fill(note);
    await draft.blur();
    const writes: string[] = [];
    page.on('request', request => {
      if (!['GET', 'HEAD'].includes(request.method())) writes.push(new URL(request.url()).pathname);
    });
    await visitHome(page);
    const card = page.getByRole('article', { name: 'Continue where you left off' });
    await expect(card.getByText('Concept generation', { exact: true }).first()).toBeVisible();
    await checkLayout(page);
    await tab('Resume').press('ArrowRight');
    await expect(tab('Recent chats')).toBeFocused();
    await tab('Recent chats').click();
    await checkLayout(page);
    await tab('Start new').click();
    await expect(button('Ask a lecture question')).toBeVisible();
    await tab('Resume').click();
    await expect(card.getByRole('button', { name: /creative matrix/i })).toHaveCount(0);
    await expect(card.locator('.fieldbook-tool')).toHaveCount(0);
    await button('Continue').click();
    await expect(draft).toHaveValue(note);
    await visitHome(page);
    await page.reload();
    await button('Review feedback').click();
    await expect(tab('Summary')).toHaveAttribute('aria-selected', 'true');
    await expect(review.locator('.skill-row:visible')).toHaveCount(6);
    // A direct message link must also work with Review left open in the desktop dock.
    if (viewport.width === 390) await button('Close Review').click();
    await visitHome(page);
    await card.getByText('Project details', { exact: true }).click();
    await checkLayout(page);
    await button('Find original message').click();
    const original = page.locator('.message.student[data-highlighted="true"]');
    await expect(original).toContainText('How might we');
    await expect(original).toBeFocused();
    await expect(original).toBeInViewport();
    await expect(draft).toHaveValue(note);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test('Lecture-only chats reopen from Home and Improve an idea prepares an unsent draft', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto(stack.url);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Continue as Guest').click();
  await button('Ask a lecture question').waitFor();
  await checkLayout(page);
  await button('Ask a lecture question').click();
  await expect(page.getByRole('radio', { name: 'Lecture help' })).toBeChecked();
  await send(page, 'How do I compare two design concepts?');
  const lectureUrl = page.url();
  await visitHome(page);
  await expect(button('Continue')).toBeVisible();
  await expect(button('Review feedback')).toHaveCount(0);
  await button('Continue').click();
  await expect(page).toHaveURL(lectureUrl);
  await visitHome(page);
  await page.getByRole('tab', { name: 'Start new' }).click();
  await button('Improve an idea').click();
  const draft = page.locator('.composer textarea');
  await expect(draft).toHaveValue(/My idea/i);
  await expect(page.getByRole('radio', { name: 'Design coaching' })).toBeChecked();
  const initial = await draft.inputValue();
  await page.reload();
  await expect(draft).toHaveValue(initial);
  await expect(page.locator('.message.student')).toHaveCount(0);
});
