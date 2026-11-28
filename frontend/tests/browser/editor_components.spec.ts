test('formatting reaches the saved canonical document and survives a reload', async ({ page }) => {
  const problems = watchConsole(page);
  const fixtures = await seedNotebook(page, 'Document formatting', 'Waiting for a safe gap at the market entrance.');
  await page.goto(`${stack.url}/pilot/notebooks/${fixtures.folderId}/artifacts/${fixtures.artifactId}`);
  const editor = page.getByRole('region', { name: 'Document editor' });
  await editor.waitFor();

  const text = page.locator('.tiptap[contenteditable="true"]');
  await text.click();
  await expect(text).toBeFocused();
  await page.keyboard.press(SELECT_ALL);
  const bold = page.getByRole('button', { name: 'Bold', exact: true });
  const heading = page.getByRole('button', { name: 'Heading', exact: true });
  await expect(bold).toHaveAttribute('aria-pressed', 'false');
  await bold.click();
  await expect(bold).toHaveAttribute('aria-pressed', 'true');
  // Let the editor take focus back on its animation frame before the next
  // formatting click, so the heading toggle starts from a settled selection.
  await expect(text).toBeFocused();
  await heading.click();
  // The heading is applied to the whole selection, which also spans the trailing
  // paragraph, so the block is a heading but not yet "the active block". Put the
  // caret inside it, then the pressed state is the truthful one.
  await expect(page.locator('.tiptap h2')).toHaveCount(1);
  await page.locator('.tiptap h2').click();
  await expect(heading).toHaveAttribute('aria-pressed', 'true');
  // Formatting returns focus to the editor on the next animation frame; typing
  // before that would land on the toolbar button instead of the document.
  await expect(text).toBeFocused();
  // Converting the paragraph to a heading leaves an empty trailing paragraph.
  // Use it directly: `End` is a no-op in macOS contenteditable, so pressing it
  // and Enter would split the heading and type inside it.
  const trailing = page.locator('.tiptap > p').last();
  await expect(trailing).toBeVisible();
  await trailing.click();
  await expect(text).toBeFocused();
  await page.keyboard.type('Waiting times peak after school.');
  // Work from the paragraph that actually holds the sentence; selecting the whole
  // document and collapsing to the end lands in the trailing empty paragraph and
  // would wrap an empty list item.
  const listParagraph = page.locator('.tiptap p', { hasText: 'Waiting times peak after school.' });
  await expect(listParagraph).toHaveText('Waiting times peak after school.');
  await listParagraph.click();
  await expect(text).toBeFocused();
  await page.getByRole('button', { name: 'Bulleted list', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Bulleted list', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.tiptap ul li')).toContainText('Waiting times peak after school.');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('All changes saved.')).toBeVisible();

  const saved = await readArtifact(page, fixtures);
  expect(saved.schema_version).toBe(1);
  expect(saved.revision).toBeGreaterThan(0);
  expect(saved.document.type).toBe('doc');
  for (const block of saved.document.content) {
    expect(ALLOWED_BLOCKS.has(block.type), `unexpected saved block ${block.type}`).toBe(true);
    for (const child of block.content ?? []) {
      for (const mark of child.marks ?? []) {
        expect(ALLOWED_MARKS.has(mark.type), `unexpected saved mark ${mark.type}`).toBe(true);
      }
    }
  }
  const block = saved.document.content[0];
  expect(block.type).toBe('heading');
  expect(block.attrs?.level).toBe(2);
  expect(block.content?.[0]?.marks?.some((mark: { type: string }) => mark.type === 'bold')).toBe(true);
  // The list block is stored as a real bulletList with its item text.
  const savedList = saved.document.content.find((entry: { type: string }) => entry.type === 'bulletList');
  expect(savedList, 'bulletList saved').toBeTruthy();
  expect(JSON.stringify(savedList)).toContain('Waiting times peak after school.');

  await page.reload();
  await editor.waitFor();
  await expect(page.locator('.tiptap[contenteditable="true"]')).toContainText('Waiting for a safe gap');
  await expect(page.locator('.tiptap ul')).toHaveCount(1);
  await page.locator('.tiptap h2').first().click();
  await expect(heading).toHaveAttribute('aria-pressed', 'true');

  // Bulleted list toggles off from inside its item, and the heading survives.
  await page.locator('.tiptap ul li').first().click();
  const bulleted = page.getByRole('button', { name: 'Bulleted list', exact: true });
  await expect(bulleted).toHaveAttribute('aria-pressed', 'true');
  await bulleted.click();
  await expect(bulleted).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('All changes saved.')).toBeVisible();
  const delisted = await readArtifact(page, fixtures);
  expect(delisted.revision).toBeGreaterThan(saved.revision);
  expect(delisted.document.content.some((entry: { type: string }) => entry.type === 'bulletList')).toBe(false);
  expect(delisted.document.content[0].type).toBe('heading');

  await page.reload();
  await editor.waitFor();
  await expect(page.locator('.tiptap ul')).toHaveCount(0);
  await expect(page.locator('.tiptap[contenteditable="true"]')).toContainText('Waiting for a safe gap');
  await expect(page.locator('.tiptap h2')).toHaveCount(1);

  // The toolbar is a roving-tabindex widget: only one control is in the tab order,
  // and the arrow keys move between controls. Focusing Bold and stepping with the
  // arrow keys proves reachability without relying on a manual .focus() call.
  await bold.focus();
  await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Italic');
  await page.keyboard.press('ArrowLeft');
  expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Bold');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Heading');
  await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Subheading');
  await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Bulleted list');
  await page.screenshot({ path: `${SHOTS}/document-formatting.png`, fullPage: true });
  expect(problems).toEqual([]);
});

test('link popover focuses its field, rejects unsafe schemes and restores focus on Escape', async ({ page }) => {
  const problems = watchConsole(page);
  const fixtures = await seedNotebook(page, 'Link policy', 'Residents described the crossing as unpredictable.');
  await page.goto(`${stack.url}/pilot/notebooks/${fixtures.folderId}/artifacts/${fixtures.artifactId}`);
  await page.getByRole('region', { name: 'Document editor' }).waitFor();

  const text = page.locator('.tiptap[contenteditable="true"]');
  await text.click();
  await expect(text).toBeFocused();
  await page.keyboard.press(SELECT_ALL);
  const linkTrigger = page.getByRole('button', { name: 'Link', exact: true });
  await linkTrigger.click();
  const field = page.getByLabel('Link address');
  const popup = page.locator('.doc-link-popover');
  await expect(field).toBeFocused();
  // Regression: the roving toolbar must not collect Base UI's focus guards as
  // navigation items, which used to rewrite their tabindex and dismiss the open
  // popover during its exit animation. The popup stays open past that window and
  // focus stays in the field (never on a focus-guard sentinel).
  await expect(popup).toHaveAttribute('data-open', /.*/);
  await page.waitForTimeout(350);
  await expect(popup).toHaveAttribute('data-open', /.*/);
  await expect(popup).not.toHaveAttribute('data-closed', /.*/);
  await expect(field).toBeFocused();
  expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[data-base-ui-focus-guard]')))).toBe(false);

  await field.fill('javascript:alert(1)');
  const addLink = page.getByRole('button', { name: 'Add link', exact: true });
  // Prove the button is the real hit target at its centre, so a passing click
  // cannot come from pointer-events masking over an already-closed popup.
  const addBox = await addLink.boundingBox();
  expect(addBox).not.toBeNull();
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.textContent ?? null,
    { x: addBox!.x + addBox!.width / 2, y: addBox!.y + addBox!.height / 2 })).toBe('Add link');
  await addLink.click();
  await expect(popup.getByRole('alert')).toHaveText('Use an http(s) or site-relative link.');
  await expect(popup).toHaveAttribute('data-open', /.*/);
  await expect(field).toBeVisible();
  // Captured while the portal is open so the popover surface itself can be reviewed.
  await page.screenshot({ path: `${SHOTS}/document-link-popover-unsafe.png`, fullPage: true });

  await page.keyboard.press('Escape');
  await expect(field).toBeHidden();
  await expect(linkTrigger).toBeFocused();
  const afterReject = await readArtifact(page, fixtures);
  const rejectedMarks = JSON.stringify(afterReject.document);
  expect(rejectedMarks).not.toContain('javascript:');

  await linkTrigger.click();
  await expect(field).toBeFocused();
  await field.fill('https://example.org/evidence');
  await page.keyboard.press('Enter');
  await expect(field).toBeHidden();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('All changes saved.')).toBeVisible();
  const saved = await readArtifact(page, fixtures);
  const hrefs = (saved.document.content[0].content ?? []).flatMap((child: any) =>
    (child.marks ?? []).filter((mark: any) => mark.type === 'link').map((mark: any) => mark.attrs?.href));
  expect(hrefs).toContain('https://example.org/evidence');
  expect(problems).toEqual([]);
});
