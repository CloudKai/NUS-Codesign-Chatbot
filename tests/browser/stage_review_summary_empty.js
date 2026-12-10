/** Verify honest empty Summary states on the same disposable mock stack as stage_review_summary.js. */
async page => {
  page.setDefaultTimeout(10000);
  const assert = (value, message) => { if (!value) throw new Error(message); };
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto('http://127.0.0.1:8093/');
  const guest = page.getByRole('button', { name: 'Continue as Guest' });
  const nav = page.getByRole('complementary', { name: 'Your notebooks' });
  await guest.or(nav).waitFor();
  if (await guest.isVisible()) await guest.click();
  await nav.waitFor();
  const newChat = await page.evaluate(async () => {
    const response = await fetch('/api/v1/reader/threads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'chat' }) });
    if (!response.ok) throw new Error('Disposable chat creation failed');
    const { notebook } = await response.json();
    const name = `Empty review ${notebook.id}`;
    const renamed = await fetch(`/api/v1/reader/threads/${notebook.id}/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
    if (!renamed.ok) throw new Error('Disposable chat naming failed');
    return { id: notebook.id, name };
  });
  await page.reload();
  await nav.getByRole('button', { name: newChat.name, exact: true }).click();
  await page.getByRole('heading', { name: newChat.name, exact: true }).waitFor();
  const design = page.getByRole('radio', { name: 'Design coaching', exact: true });
  await page.locator('.mode-switch label').filter({ has: design }).click();
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  await page.getByRole('tab', { name: 'Summary', exact: true }).click();
  const summary = page.getByRole('tabpanel', { name: 'Summary', exact: true });
  await summary.getByRole('heading', { name: 'Your next step' }).waitFor();
  await summary.getByText('Share who you’re designing for and what they need to start your brief.', { exact: true }).waitFor();
  assert(await summary.locator('.project-brief-fields').count() === 0, 'Empty project brief must not show placeholder facts');
  const stage = 'Problem identification';
  await summary.getByRole('button', { name: stage, exact: true }).click();
  await summary.getByRole('region', { name: `Going well in ${stage}`, exact: true })
    .getByText('No saved Going well feedback for this stage yet.', { exact: true }).waitFor();
  await summary.getByRole('region', { name: `To work on in ${stage}`, exact: true })
    .getByText('No saved To work on feedback for this stage yet.', { exact: true }).waitFor();
  assert(await summary.getByRole('button', { name: 'Concept generation', exact: true }).count() === 0,
    'Future stages without saved feedback belong in Progression');
  await summary.getByText('Your skill scores will appear here as you share your thinking with the coach.', { exact: true }).waitFor();
  assert(await summary.getByRole('button', { name: 'Practice this' }).count() === 0, 'Empty assessments must not imply a score');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 960 });
    await page.screenshot({ path: `output/playwright/summary-30/empty-${width}.png` });
  }
  return 'PASS: one actionable next step, current-stage empty feedback and unassessed Facione';
}
