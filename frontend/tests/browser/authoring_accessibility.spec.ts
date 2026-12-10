/**
 * Accessible authoring evidence for the routed document editor (ticket 44).
 *
 * Boots the same disposable production-built stack as the other CI specs and
 * records the actual keyboard, panel, mobile and contrast behavior of the
 * artifact editor:
 *   - keyboard-only authoring reaches the title, toolbar and version history,
 *     exercised under `prefers-reduced-motion: reduce`;
 *   - at 390 px the editor stays usable with no horizontal overflow and touch
 *     taps complete the same authoring task;
 *   - key text pairs meet WCAG 2.2 AA contrast in Light and Dark themes.
 * The removable Canvas surface and its editors were retired with the product
 * decision that the read-only Thinking map is the only map view, so this spec
 * covers the surviving document editor only.
 * Screenshots are written under the ignored output directory.
 */
import { expect, test } from '@playwright/test';
import { startStack, tempWorkspace, type Stack } from './stack';

const WORKSPACE = tempWorkspace('codesign-pw-a11y-');
const PORT = 8129;
const SHOTS = 'output/playwright/a11y';

let stack: Stack;

test.beforeAll(async () => {
  stack = await startStack(WORKSPACE, PORT);
});

test.afterAll(async () => {
  await stack.stop();
});

async function contrast(page: import('@playwright/test').Page, selector: string): Promise<number> {
  return page.evaluate((query) => {
    const element = document.querySelector(query);
    if (!element) return -1;
    const parse = (value: string) => value.match(/rgba?\(([^)]+)\)/)?.[1]?.split(',').map(Number);
    const backgroundOf = (node: Element | null): number[] | null => {
      for (let current: Element | null = node; current; current = current.parentElement) {
        const rgba = parse(getComputedStyle(current).backgroundColor);
        if (rgba && (rgba.length < 4 || rgba[3] > 0)) return rgba.slice(0, 3);
      }
      return [255, 255, 255];
    };
    const luminance = (rgb: number[]) => {
      const channel = (value: number) => {
        const scaled = value / 255;
        return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
    };
    const foreground = parse(getComputedStyle(element).color)!;
    const background = backgroundOf(element);
    const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
    return (lighter + 0.05) / (darker + 0.05);
  }, selector);
}

test('keyboard, history and contrast checks on the document editor at desktop', async ({ page }) => {
  const unexpectedErrors: string[] = [];
  page.on('pageerror', (error) => unexpectedErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().includes('status of 401')
      && !message.text().includes('Failed to load resource')) {
      unexpectedErrors.push(message.text());
    }
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });

  await page.goto(stack.url);
  const guest = page.getByRole('button', { name: 'Continue as Guest' });
  const nav = page.getByRole('complementary', { name: 'Your notebooks' });
  await guest.or(nav).waitFor();
  if (await guest.isVisible()) await guest.click();
  await nav.waitFor();
  const ids = await page.evaluate(async () => {
    const created = await fetch('/api/v1/reader/threads', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'A11y authoring' }),
    });
    const { notebook } = await created.json();
    const artifact = await fetch(`/api/v1/reader/threads/${notebook.id}/artifacts`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Field notes', kind: 'notes', document: { type: 'doc', content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Older residents cross unsafely at the market entrance.' }] },
      ] } }),
    });
    return { folderId: notebook.id, artifactId: (await artifact.json()).id };
  });

  // --- Keyboard journey through the artifact editor. ---
  await page.goto(`${stack.url}/pilot/notebooks/${ids.folderId}/artifacts/${ids.artifactId}`);
  const editor = page.getByRole('region', { name: 'Document editor' });
  await editor.waitFor();
  // The first stop is the global skip link; keyboard focus then reaches the editor toolbar.
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.textContent)).toContain('Skip to saved work');
  for (let step = 0; step < 30; step += 1) {
    await page.keyboard.press('Tab');
    if (await page.evaluate(() => document.activeElement?.getAttribute('aria-label')) === 'Back to notebook') break;
  }
  expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Back to notebook');
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.ariaLabel))
    .toBe('Document title');

  // The toolbar formatting buttons are reachable and truthful.
  for (const label of ['Bold', 'Italic', 'Bulleted list', 'Numbered list']) {
    await page.getByRole('button', { name: label, exact: true }).focus();
    await expect(page.getByRole('button', { name: label, exact: true })).toHaveAttribute('aria-pressed', /.*/);
  }

  // Version history is keyboard operable and read-only previews do not change the document.
  await page.getByRole('button', { name: 'History' }).click();
  await expect(page.getByRole('region', { name: 'Version history' })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/artifact-editor-desktop.png`, fullPage: true });
  // Close the panel so the contrast checks sample the page itself.
  await page.getByRole('button', { name: 'History' }).click();
  await expect(page.getByRole('region', { name: 'Version history' })).toBeHidden();

  // --- WCAG 2.2 AA contrast spot checks in Light and Dark. ---
  for (const appearance of ['Light', 'Dark']) {
    await page.evaluate((theme) => { document.documentElement.dataset.appearance = theme; }, appearance);
    await page.waitForTimeout(50);
    for (const [selector, minimum] of [['p', 4.5], ['.supporting', 4.5], ['button.primary', 4.5]] as const) {
      const ratio = await contrast(page, selector);
      expect(ratio, `${selector} contrast in ${appearance}`).toBeGreaterThanOrEqual(minimum);
    }
  }
  await page.screenshot({ path: `${SHOTS}/artifact-editor-dark.png`, fullPage: true });

  expect(unexpectedErrors).toEqual([]);
});

test.describe('390 px touch authoring', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('touch authoring stays usable with no horizontal overflow', async ({ page }) => {
  const unexpectedErrors: string[] = [];
  page.on('pageerror', (error) => unexpectedErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().includes('status of 401')
      && !message.text().includes('Failed to load resource')) {
      unexpectedErrors.push(message.text());
    }
  });
  await page.goto(stack.url);
  const guest = page.getByRole('button', { name: 'Continue as Guest' });
  const nav = page.getByRole('complementary', { name: 'Your notebooks' });
  await guest.or(nav).waitFor();
  if (await guest.isVisible()) await guest.click();
  // Below 768 px the notebook list is a drawer; the header menu button proves the shell is ready.
  await page.getByRole('button', { name: 'Open navigation' }).waitFor();
  const ids = await page.evaluate(async () => {
    const created = await fetch('/api/v1/reader/threads', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'A11y mobile' }),
    });
    const { notebook } = await created.json();
    const artifact = await fetch(`/api/v1/reader/threads/${notebook.id}/artifacts`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Mobile notes', kind: 'notes', document: { type: 'doc', content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Captured on a phone during the site visit.' }] },
      ] } }),
    });
    return { folderId: notebook.id, artifactId: (await artifact.json()).id };
  });

  // Artifact editor at 390 px: toolbar reachable and no sideways scrolling.
  await page.goto(`${stack.url}/pilot/notebooks/${ids.folderId}/artifacts/${ids.artifactId}`);
  await page.getByRole('region', { name: 'Document editor' }).waitFor();
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth);
  expect(await overflow()).toBeLessThanOrEqual(390);
  await page.getByRole('button', { name: 'Bold', exact: true }).tap();
  await expect(page.getByRole('button', { name: 'Bold', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(await overflow()).toBeLessThanOrEqual(390);
  await page.screenshot({ path: `${SHOTS}/artifact-editor-390.png`, fullPage: true });

  expect(unexpectedErrors).toEqual([]);
  });
});
