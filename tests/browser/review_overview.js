/** Basic replacement/empty brief contract on the disposable mock app at 8093. */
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
  const brief = page.getByRole('region', { name: 'Your project so far', exact: true });
  await brief.waitFor();
  assert(await brief.locator('.project-brief-fields').count() === 0, 'An empty chat shows how to start a brief');
  assert(!/Your recent prompts|Saved coach recap|Stage \d of 5/i.test(await brief.innerText()), 'Old recap/progress UI must be absent');
  return 'PASS: compact project brief replaces the recent-prompt/recap UI without inventing empty-chat details';
}
