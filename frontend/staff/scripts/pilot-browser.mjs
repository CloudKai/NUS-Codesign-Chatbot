/**
 * End-to-end pass over the deployed staff pilot edge, on a real Caddy binary.
 *
 * The script boots the disposable synthetic lecturer fixture
 * (`tests/browser/staff_stack_app.py`: mock provider, temporary SQLite under
 * CO_DESIGN_STACK_DIR), runs Caddy with `deploy/lecturer-pilot/Caddyfile`, and
 * drives the built `/lecturer/` bundle. Only two substitutions are applied to the
 * deployed file — the site address and the app upstream — because a laptop
 * cannot bind :80 or resolve `app`; everything else is the file that ships.
 *
 * It proves, through the edge and not through the app:
 *   - anonymous and invalid cookies never receive the shell;
 *   - a verified student is refused at the page and at every staff read;
 *   - a verified lecturer gets the shell, lazy reads and fresh (no-store)
 *     responses, and a refresh keeps the session;
 *   - both research writes, the CSV export, the full unpaged transcript, the
 *     workspace, sources, attachment paths and the queue are 404;
 *   - the gate subrequest itself is not a public route;
 *   - `/streamlit/` still runs its own entitlement gate;
 *   - `/` sends a verified staff session to the gated pilot, while a student or
 *     a signed-out visitor keeps the student shell;
 *   - a staff browser holding only the refresh and hint cookies is renewed by
 *     the app's refresh route and still lands on the pilot;
 *   - Students reports **No. of chats**, a count opens **Chats & notebooks**
 *     scoped to that exact public person (no raw guest identifier in the
 *     payload or the page), and Clear returns the whole class;
 *   - a real notebook folder expands lazily to its saved Original chat and
 *     linked chats with distinct stages, an empty folder says **No chats yet**,
 *     unsent drafts never appear, and a standalone chat opens directly;
 *   - a selected chat transcript carries only that chat's learner/coach turns,
 *     keeps its reading position behind the saved-summary and saved-review
 *     overlays, returns focus to the trigger on dismiss and Back, shows
 *     attachment filename/type/size without any download path, and never reads
 *     a review before one is opened;
 *   - the folder's own **Notebook review** is independent of every child chat;
 *   - every published read is `no-store`, wrong-owner and student reads fail
 *     closed, and no forbidden professor path is requested.
 *
 * The whole journey runs twice: 1440×960 (side panel) and 390×844 (sheet), with
 * a no-horizontal-scroll check at each width.
 *
 * Run from `frontend`:
 *   STAFF_PYTHON=/path/to/.venv/bin/python node staff/scripts/pilot-browser.mjs
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
const PYTHON = process.env.STAFF_PYTHON ?? path.join(REPO, '.venv/bin/python');
const CADDY = process.env.STAFF_CADDY ?? '/opt/homebrew/bin/caddy';
const API_PORT = Number(process.env.STAFF_API_PORT ?? 8413);
const EDGE_PORT = Number(process.env.STAFF_EDGE_PORT ?? 8414);
const HOST = '127.0.0.1';
const ORIGIN = `http://${HOST}:${EDGE_PORT}`;
const WORKSPACE = process.env.CO_DESIGN_STACK_DIR ?? path.join(tmpdir(), 'staff-pilot-cohort');
const COOKIE = process.env.COGNITO_ID_TOKEN_COOKIE_NAME ?? 'co_design_id';
const SHOTS = process.env.STAFF_SHOTS_DIR ?? path.join(process.env.HOME ?? '.', '.hermes/artifacts/lecturer-pilot');
const LECTURER_TOKEN = 'id-token-staff-preview-lecturer';
// Kept in sync with tests/browser/staff_stack_app.py's seeded refresh token.
const LECTURER_REFRESH = 'refresh-token-staff-preview-lecturer';
// The seeded guest owner's internal id (staff_stack_app.py GUEST_OWNER_ID). The
// lecturer projection derives the opaque pseudonym from it; the raw value must
// never appear in a response the browser renders.
const GUEST_INTERNAL_MARKER = '8c1d6f2a-4b70-4f4e-9a1d-3f5c2e7b6a91';
const STUDENT_TOKEN = 'id-token-staff-preview-learner-c';
const REFRESH_COOKIE = process.env.COGNITO_REFRESH_COOKIE_NAME ?? 'co_design_refresh';
const HINT_COOKIE = process.env.COGNITO_SESSION_HINT_COOKIE_NAME ?? 'co_design_session';
const PILOT_CADDY = path.join(REPO, 'deploy/lecturer-pilot/Caddyfile');
const ATTACHMENT_ID = 'staff-preview-attachment-1';

// Saved copy seeded by tests/browser/staff_stack_app.py. Ten distinct strings
// prove that a chat summary, a child chat's summary and the notebook's own
// saved review are three different persisted scopes.
const FIXTURE = {
  folder: 'Synthetic interchange notebook',
  concept: 'Interchange concept shortlist',
  spec: 'Interchange specification draft',
  emptyNotebook: 'Synthetic empty notebook',
  standalone: 'Synthetic unanswered signage question',
  guestChat: 'Guest shuttle bay question',
  draft: 'Synthetic unsent draft',
  chatSummary:
    'Saved chat summary: three interchange concepts were compared and two were kept for testing.',
  chatStrength: 'Framed the night-shift commuter need clearly',
  chatImprovement: 'Name the shelter safety constraint explicitly',
  specSummary: 'Saved spec summary: clearance and drainage were tested against the shelter brief.',
  notebookSummary:
    'Saved notebook summary: the interchange problem is framed around lit, sheltered waiting.',
  attachmentName: 'interchange-shelter.pdf',
  attachmentMime: 'application/pdf',
  attachmentSize: '2.0 KB',
  conceptNote: 'Concept chat note: we tested a sheltered island stop.',
  specNote: 'Spec chat note: the shelter needs 2.4 m clearance.',
  originalNote: 'Original chat note: the night-shift queue forms before the first bus.',
  standaloneNote: 'Signage chat note: is the wayfinding font legible from the far platform?',
  guestNote: 'Guest chat note: which shuttle bay serves the hostel?',
};

// Exactly the professor paths the built staff client may call. Anything else —
// the full unpaged transcript, workspace, sources, attachments, journey,
// research queue or CSV — is a violation, not a slow read.
const STAFF_READ_ALLOWLIST = [
  /^\/api\/v1\/professor\/(?:overview|contributors|learning-funnel|students|follow-up|projects|engagement|critical-thinking|research\/summary|chat-catalog)$/,
  /^\/api\/v1\/professor\/students\/[^/]+\/notebooks\/[^/]+\/(?:chats|review)$/,
  /^\/api\/v1\/professor\/students\/[^/]+\/conversations\/[^/]+\/(?:messages|review)$/,
];

/** Assert every recorded professor read is one of the published staff reads. */
function assertAllowedStaffReads(reads, context) {
  for (const read of reads) {
    const pathname = read.split('?')[0];
    assert.ok(
      STAFF_READ_ALLOWLIST.some((pattern) => pattern.test(pathname)),
      `${context} must not call ${pathname}`,
    );
  }
}

/** Wait until the focused element's visible text is exactly `expected`. */
async function waitForFocusedText(page, expected, message) {
  try {
    await page.waitForFunction(
      (value) => (document.activeElement?.textContent ?? '').replace(/\s+/g, ' ').trim() === value,
      expected,
      { timeout: 10_000 },
    );
  } catch {
    throw new Error(`${message} (focused text is not "${expected}")`);
  }
}

/** Wait until the focused element's accessible label is exactly `expected`. */
async function waitForFocusedLabel(page, expected, message) {
  try {
    await page.waitForFunction(
      (value) => document.activeElement?.getAttribute('aria-label') === value,
      expected,
      { timeout: 10_000 },
    );
  } catch {
    throw new Error(`${message} (focused label is not "${expected}")`);
  }
}

/** Wait until an overlay finished its saved-review read instead of polling. */
async function waitForReviewLoaded(page, dialog) {
  await page.waitForFunction(
    () => {
      const open = document.querySelector('[role="dialog"]');
      return open !== null && !open.textContent.includes('Loading saved');
    },
    undefined,
    { timeout: 15_000 },
  );
  return dialog;
}

/**
 * Drive the complete read-only Chats and notebooks journey at one width.
 *
 * Everything expected comes from the API projections already read, so the UI
 * assertions prove the rendered scope rather than re-stating fixture numbers.
 */
async function runChatJourney(browser, { label, viewport, fixture }) {
  const { catalog, learnerA, guest, ownerRows, folderChats } = fixture;
  const context = await browser.newContext({ viewport });
  await context.addCookies([{ name: COOKIE, value: LECTURER_TOKEN, domain: HOST, path: '/' }]);
  const page = await context.newPage();
  const errors = [];
  const reads = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('request', (request) => {
    if (request.url().includes('/api/v1/professor/')) {
      const url = new URL(request.url());
      reads.push(`${url.pathname}${url.search}`);
    }
  });

  await page.goto(`${ORIGIN}/lecturer/`, { waitUntil: 'domcontentloaded' });
  await page.getByText('Lecturer', { exact: true }).waitFor();
  await page.getByRole('tab', { name: /Students/ }).click();
  const studentsTable = page.getByRole('table', { name: 'Students' });
  await studentsTable.getByRole('cell', { name: 'Synthetic Learner A', exact: true }).waitFor();
  if (label === 'desktop') {
    assert.equal(
      await studentsTable.getByRole('columnheader', { name: 'No. of chats' }).count(),
      1,
      'the roster column is No. of chats',
    );
  }

  // The count is a real button named for the person and the exact chat number.
  await studentsTable
    .locator('tbody tr', { hasText: learnerA.name })
    .getByRole('button', { name: `View ${learnerA.chat_count} chats for ${learnerA.name}` })
    .click();

  const catalogTab = page.getByRole('tab', { name: /Chats & notebooks/ });
  const catalogList = page.getByRole('list', { name: 'Chats and notebooks' });
  await catalogList.waitFor();
  assert.equal(await catalogTab.getAttribute('aria-selected'), 'true', 'the count opens Chats & notebooks');
  const chip = page.getByRole('group', { name: 'Active user filter' });
  const chipText = await chip.innerText();
  assert.ok(chipText.includes(learnerA.name), `the chip names the person: ${chipText}`);
  assert.match(chipText, /student/i, 'the chip names the owner type');
  await waitForFocusedText(page, 'Chats and notebooks', 'focus moves into the opened catalog');

  // The exact owner scope, never a different person's rows.
  const rowItems = catalogList.locator('> li');
  assert.equal(await rowItems.count(), ownerRows.length, 'the scope shows this owner’s rows only');
  for (let index = 0; index < ownerRows.length; index += 1) {
    const rowText = await rowItems.nth(index).innerText();
    assert.ok(rowText.includes(learnerA.name), `scoped row ${index} names the owner`);
    assert.ok(!rowText.includes(guest.name), `scoped row ${index} is not another owner`);
  }
  const scopedPageText = await page.locator('body').innerText();
  assert.ok(!scopedPageText.includes(GUEST_INTERNAL_MARKER), 'the internal guest owner id never renders');
  assert.ok(!scopedPageText.includes('guest:'), 'a raw guest identifier never renders');

  // Row geometry: the click band is the only painted highlight, so it keeps the
  // catalog's 5px clearance from both separators and from the panel edge; the
  // notebook Review control keeps 5px from that band and from the edge; and the
  // metadata columns share one x whether the row is a notebook or a chat.
  const INSET = 5;
  const TOLERANCE = 0.5;
  const rowGeometry = await catalogList.locator('> li').evaluateAll((items) =>
    items.map((item) => {
      const row = item.querySelector('.lcc-row');
      const toggle = item.querySelector('.lcc-toggle');
      const review = item.querySelector('.lcc-review');
      const itemBox = item.getBoundingClientRect();
      const rowBox = row.getBoundingClientRect();
      const band = toggle.getBoundingClientRect();
      const control = review ? review.getBoundingClientRect() : null;
      const cells = [...toggle.querySelectorAll(':scope > .lcc-title, :scope > .lcc-cell')];
      return {
        kind: row.classList.contains('lcc-row--notebook') ? 'notebook' : 'standalone',
        clearance: {
          top: band.top - itemBox.top,
          bottom: itemBox.bottom - 1 - rowBox.bottom,
          left: band.left - itemBox.left,
          right: itemBox.right - band.right,
        },
        review: control
          ? {
              gapToBand: control.left - band.right,
              toEdge: itemBox.right - control.right,
              belowBand: control.top - band.bottom,
              height: control.height,
            }
          : null,
        cellLefts: cells.map((cell) => Math.round((cell.getBoundingClientRect().left - itemBox.left) * 10) / 10),
      };
    }),
  );
  assert.ok(
    rowGeometry.some((row) => row.kind === 'notebook') && rowGeometry.some((row) => row.kind === 'standalone'),
    'the geometry check covers a notebook and a standalone row',
  );
  for (const row of rowGeometry) {
    for (const side of ['top', 'bottom', 'left', 'right']) {
      assert.ok(
        row.clearance[side] >= INSET - TOLERANCE,
        `${row.kind} highlight must clear the ${side} separator/edge by ${INSET}px (got ${row.clearance[side]})`,
      );
    }
  }
  for (const row of rowGeometry.filter((candidate) => candidate.kind === 'notebook')) {
    assert.ok(row.review, 'a notebook row carries its own Review control');
  }
  if (label === 'desktop') {
    // One shared column grid: a notebook and a standalone row start every
    // metadata cell at the same x, the Review control keeps its 5px from the
    // click band and the row edge, and the row tint paints on hover.
    for (const row of rowGeometry.filter((candidate) => candidate.review)) {
      assert.ok(
        Math.abs(row.review.gapToBand - INSET) <= TOLERANCE,
        `Review must keep ${INSET}px from the click band (got ${row.review.gapToBand})`,
      );
      assert.ok(
        row.review.toEdge >= INSET - TOLERANCE,
        `Review must clear the row edge by ${INSET}px (got ${row.review.toEdge})`,
      );
    }
    const [reference, ...others] = rowGeometry;
    for (const row of others) {
      row.cellLefts.forEach((left, index) => {
        assert.ok(
          Math.abs(left - reference.cellLefts[index]) <= TOLERANCE,
          `metadata column ${index} must share one x across row kinds (${reference.cellLefts[index]} vs ${left})`,
        );
      });
    }
    const hoverBand = page.getByRole('button', { name: `Notebook: ${FIXTURE.folder}`, exact: true });
    await hoverBand.hover();
    const hoverTint = await hoverBand.evaluate((element) => getComputedStyle(element).backgroundColor);
    assert.notEqual(hoverTint, 'rgba(0, 0, 0, 0)', 'the hovered click band paints the row tint');
  } else {
    // Narrow screens stack instead of reserving an action column.
    for (const row of rowGeometry.filter((candidate) => candidate.review)) {
      assert.ok(
        row.review.belowBand >= INSET - TOLERANCE,
        `stacked Review must sit ${INSET}px below the band (got ${row.review.belowBand})`,
      );
      assert.ok(row.review.height >= 44, `stacked Review keeps a 44px touch band (got ${row.review.height})`);
    }
  }

  // A real notebook folder expands to its Original chat and linked chats.
  const folderToggle = page.getByRole('button', { name: `Notebook: ${FIXTURE.folder}`, exact: true });
  assert.equal(await folderToggle.getAttribute('aria-expanded'), 'false');
  await folderToggle.click();
  assert.equal(await folderToggle.getAttribute('aria-expanded'), 'true');
  const folderGroup = page.getByRole('group', { name: `Chats in ${FIXTURE.folder}` });
  const folderList = folderGroup.getByRole('list', { name: `Chats in ${FIXTURE.folder}` });
  await folderList.waitFor();
  assert.equal(await folderGroup.locator('li').count(), folderChats.total, 'Original chat plus linked chats');
  const parentTitle = await folderToggle.locator('.lcc-title').boundingBox();
  const childTitles = await folderList.locator('.lcc-chat-title').evaluateAll(
    (titles) => titles.map((title) => title.getBoundingClientRect().left),
  );
  assert.ok(parentTitle && childTitles.length > 0);
  for (const left of childTitles) {
    assert.ok(
      left >= parentTitle.x && left - parentTitle.x <= 24,
      `child chats must sit just beneath the notebook title, not centered (indent ${left - parentTitle.x}px)`,
    );
  }
  const folderText = await folderGroup.innerText();
  for (const title of [FIXTURE.concept, FIXTURE.spec, 'Original chat']) {
    assert.ok(folderText.includes(title), `expanded notebook lists ${title}`);
  }
  assert.ok(!folderText.includes(FIXTURE.draft), 'an unsent draft is never listed as a chat');
  for (const stage of ['Concept generation', 'Design specification', 'Problem identification']) {
    assert.match(folderText, new RegExp(stage), `the child row shows ${stage}`);
  }
  assert.ok(!JSON.stringify(folderChats).includes('chat note'), 'the notebook-chats payload carries no message body');

  // An empty real notebook stays visible and expands to an explicit empty state.
  const emptyToggle = page.getByRole('button', { name: `Notebook: ${FIXTURE.emptyNotebook}`, exact: true });
  assert.match(await emptyToggle.innerText(), /0 chats/, 'an empty notebook shows zero chats');
  await emptyToggle.click();
  await page.getByText('No chats yet', { exact: true }).waitFor();
  assert.equal(await folderToggle.getAttribute('aria-expanded'), 'false', 'one folder is open at a time');

  // A notebook with no saved review says so explicitly and never borrows one.
  await page
    .getByRole('button', { name: `Notebook review: ${FIXTURE.emptyNotebook}`, exact: true })
    .click();
  const emptyNotebookDialog = page.getByRole('dialog', { name: 'Notebook review' });
  await emptyNotebookDialog.waitFor();
  await waitForReviewLoaded(page, emptyNotebookDialog);
  await emptyNotebookDialog.getByText('No notebook review saved.', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await emptyNotebookDialog.waitFor({ state: 'detached' });

  await emptyToggle.click();
  await folderToggle.click();
  await folderList.waitFor();

  // Opening one chat reads one transcript and nothing else.
  const readsBeforeChat = reads.length;
  const conceptChild = page.getByRole('button', {
    name: `Open chat: ${FIXTURE.concept}, stage Concept generation`,
    exact: true,
  });
  await conceptChild.click();
  const readerHeading = page.getByRole('heading', { name: FIXTURE.concept, exact: true });
  await readerHeading.waitFor();
  await waitForFocusedText(page, FIXTURE.concept, 'opening a chat focuses its heading');
  const reader = page.locator('section.lcr');
  await reader.getByRole('log', { name: 'Transcript' }).waitFor();
  await reader.getByText(FIXTURE.conceptNote, { exact: true }).first().waitFor();
  const readerText = await reader.innerText();
  assert.match(readerText, /Stage: Concept generation/, 'the header carries the current stage');
  assert.ok(readerText.includes(`Notebook · ${FIXTURE.folder}`), 'the header names the parent notebook');
  assert.match(readerText, /learner/i, 'turns are labelled Learner');
  assert.match(readerText, /coach/i, 'turns are labelled Coach');
  assert.ok(!readerText.includes(FIXTURE.specNote), 'no sibling transcript body');
  assert.ok(!readerText.includes(FIXTURE.originalNote), 'no parent transcript body');
  assert.equal(await reader.getByRole('textbox').count(), 0, 'the reader has no composer');

  const chatReads = reads
    .slice(readsBeforeChat)
    .map((read) => read.split('?')[0]);
  assert.ok(
    chatReads.some((read) => /\/conversations\/[^/]+\/messages$/.test(read)),
    `the chat transcript is read: ${chatReads.join(', ')}`,
  );
  assert.ok(
    !chatReads.some((read) => /\/review$/.test(read)),
    'no saved review is read before Summary or Review is opened',
  );
  assert.ok(!chatReads.includes('/api/v1/professor/projects'), 'the old flat project read is gone');
  assert.ok(
    !chatReads.some((read) => read.includes('/attachments/')),
    'attachment metadata is already on the message; nothing is fetched',
  );

  // Attachments are metadata only: filename, type, size, no link or URL.
  const attachmentList = reader.getByRole('list', { name: 'Attachments' });
  const attachmentText = await attachmentList.innerText();
  assert.ok(
    attachmentText.includes(FIXTURE.attachmentName) && attachmentText.includes(FIXTURE.attachmentMime),
    `attachment metadata is shown: ${attachmentText}`,
  );
  assert.ok(attachmentText.includes(FIXTURE.attachmentSize), 'attachment size is shown');
  assert.equal(await attachmentList.locator('a').count(), 0, 'metadata only, no download link');

  // Summary and Review are dismissible overlays over the mounted transcript.
  const transcript = reader.getByRole('log', { name: 'Transcript' });
  await transcript.evaluate((element) => {
    element.scrollTop = Math.min(60, element.scrollHeight);
  });
  const scrollBefore = await transcript.evaluate((element) => element.scrollTop);

  const summaryTrigger = reader.getByRole('button', { name: 'Summary', exact: true });
  await summaryTrigger.click();
  const summaryDialog = page.getByRole('dialog', { name: 'Summary' });
  await summaryDialog.getByText(FIXTURE.chatSummary, { exact: true }).waitFor();
  assert.equal(
    await summaryDialog.getAttribute('data-variant'),
    label === 'mobile' ? 'sheet' : 'panel',
    'desktop opens a panel and mobile a sheet',
  );
  assert.equal(
    await summaryDialog.getAttribute('aria-modal'),
    label === 'mobile' ? 'true' : 'false',
    'only the mobile sheet traps modality',
  );
  await waitForFocusedLabel(page, 'Close Summary', 'focus enters the overlay');
  assert.equal(await transcript.count(), 1, 'the transcript stays mounted behind the overlay');
  assert.equal(
    await transcript.evaluate((element) => element.scrollTop),
    scrollBefore,
    'the reading position is untouched by the overlay',
  );
  await page.keyboard.press('Escape');
  await summaryDialog.waitFor({ state: 'detached' });
  await waitForFocusedText(page, 'Summary', 'dismissing returns focus to the Summary trigger');
  assert.equal(
    await transcript.evaluate((element) => element.scrollTop),
    scrollBefore,
    'the reading position survives the overlay',
  );

  const reviewTrigger = reader.getByRole('button', { name: 'Review', exact: true });
  await reviewTrigger.click();
  const reviewDialog = page.getByRole('dialog', { name: 'Review' });
  await reviewDialog.getByText(FIXTURE.chatStrength, { exact: true }).waitFor();
  const reviewText = await reviewDialog.innerText();
  assert.match(reviewText, new RegExp(FIXTURE.chatImprovement.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.ok(!reviewText.includes(FIXTURE.notebookSummary), 'chat review never borrows the notebook review');
  assert.match(reviewText, /Strengths/, 'saved strengths keep a heading');
  assert.match(reviewText, /Areas to revisit/, 'saved improvements keep a heading');
  assert.equal(
    reads.filter((read) => /\/conversations\/[^/]+\/review$/.test(read.split('?')[0])).length,
    1,
    'Summary and Review share one saved-review read',
  );
  await reviewDialog.getByRole('button', { name: 'Close Review' }).click();
  await reviewDialog.waitFor({ state: 'detached' });
  await waitForFocusedText(page, 'Review', 'closing returns focus to the Review trigger');

  // Back returns to the same open folder and the row that opened the chat.
  await page.getByRole('button', { name: 'Back to chats and notebooks' }).click();
  await readerHeading.waitFor({ state: 'detached' });
  await catalogList.waitFor();
  await waitForFocusedLabel(
    page,
    `Open chat: ${FIXTURE.concept}, stage Concept generation`,
    'Back returns focus to the triggering row',
  );
  assert.equal(
    await folderGroup.getByRole('list', { name: `Chats in ${FIXTURE.folder}` }).count(),
    1,
    'the folder stays open after Back',
  );

  // The notebook review is its own persisted scope, never a child's.
  const notebookReviewTrigger = page.getByRole('button', {
    name: `Notebook review: ${FIXTURE.folder}`,
    exact: true,
  });
  await notebookReviewTrigger.click();
  const notebookDialog = page.getByRole('dialog', { name: 'Notebook review' });
  await notebookDialog.getByText(FIXTURE.notebookSummary, { exact: true }).waitFor();
  const notebookText = await notebookDialog.innerText();
  assert.ok(notebookText.includes(`Notebook · ${FIXTURE.folder}`), 'the overlay names its notebook scope');
  assert.ok(!notebookText.includes(FIXTURE.chatSummary), 'no child chat summary is copied in');
  assert.ok(!notebookText.includes(FIXTURE.specSummary), 'no other child summary is copied in');
  assert.ok(
    reads.some((read) => /\/students\/[^/]+\/notebooks\/[^/]+\/review$/.test(read.split('?')[0])),
    'the notebook review reads the folder route, not a chat route',
  );
  await notebookDialog.getByRole('button', { name: 'Close notebook review' }).click();
  await notebookDialog.waitFor({ state: 'detached' });
  await waitForFocusedLabel(
    page,
    `Notebook review: ${FIXTURE.folder}`,
    'closing the notebook review returns focus to its trigger',
  );

  // Clear drops the owner scope and the whole class returns, guest included.
  await page.getByRole('button', { name: 'Clear user filter' }).click();
  await chip.waitFor({ state: 'detached' });
  await catalogList.waitFor();
  assert.equal(await rowItems.count(), catalog.rows.length, 'clearing shows the whole first page');
  if (label === 'desktop') {
    assert.ok(
      (await catalogTab.innerText()).includes(String(catalog.total)),
      'the navigation badge keeps the class total, not the filtered one',
    );
  } else {
    await page.getByText(`${catalog.total} notebooks and chats`, { exact: true }).waitFor();
  }
  const clearedText = await page.locator('body').innerText();
  assert.ok(clearedText.includes(guest.name), 'guest work stays listed under the pseudonym');
  assert.ok(!clearedText.includes(guest.id), 'the guest public id is not rendered as a raw value');
  assert.ok(!clearedText.includes(GUEST_INTERNAL_MARKER), 'the internal guest owner id never renders');
  assert.ok(!clearedText.includes('guest:'), 'a raw guest identifier never renders');

  // A standalone question with no saved reply opens directly, not in a folder.
  const standaloneItem = catalogList.locator('> li', { hasText: FIXTURE.standalone });
  assert.equal(
    await standaloneItem.getByRole('button', { name: /^Notebook review: / }).count(),
    0,
    'a standalone chat has no notebook review',
  );
  await page.getByRole('button', { name: `Open chat: ${FIXTURE.standalone}`, exact: true }).click();
  const standaloneHeading = page.getByRole('heading', { name: FIXTURE.standalone, exact: true });
  await standaloneHeading.waitFor();
  const standaloneReader = page.locator('section.lcr');
  await standaloneReader.getByText(FIXTURE.standaloneNote, { exact: true }).waitFor();
  const standaloneText = await standaloneReader.innerText();
  assert.match(standaloneText, /Standalone chat/, 'a standalone chat says so in its header');
  assert.match(standaloneText, /No reply saved/, 'a prompt with no saved reply is explicit');
  await standaloneReader.getByRole('button', { name: 'Summary', exact: true }).click();
  const emptySummary = page.getByRole('dialog', { name: 'Summary' });
  await emptySummary.waitFor();
  await waitForReviewLoaded(page, emptySummary);
  // Approved behaviour: a chat with no saved review shows an explicit empty
  // state. The legacy "will be summarized here" placeholder is not saved copy.
  await emptySummary.getByText('No summary saved for this chat.', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await emptySummary.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Back to chats and notebooks' }).click();
  await standaloneHeading.waitFor({ state: 'detached' });

  // A guest-owned chat is readable under the pseudonym, never the raw id.
  await page.getByRole('button', { name: `Open chat: ${FIXTURE.guestChat}`, exact: true }).click();
  const guestHeading = page.getByRole('heading', { name: FIXTURE.guestChat, exact: true });
  await guestHeading.waitFor();
  const guestReader = page.locator('section.lcr');
  await guestReader.getByText(FIXTURE.guestNote, { exact: true }).waitFor();
  const guestReaderText = await guestReader.innerText();
  assert.match(guestReaderText, /guest/i, 'the reader tags the guest owner type');
  assert.ok(guestReaderText.includes(guest.name), 'the reader shows the safe pseudonym');
  assert.ok(!guestReaderText.includes(GUEST_INTERNAL_MARKER), 'the internal guest id never renders');
  await page.getByRole('button', { name: 'Back to chats and notebooks' }).click();
  await guestHeading.waitFor({ state: 'detached' });

  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  assert.ok(
    overflow.scrollWidth <= overflow.innerWidth + 1,
    `${label} has horizontal page overflow: ${JSON.stringify(overflow)}`,
  );
  assert.deepEqual(errors, [], `${label} logs no console errors`);
  assertAllowedStaffReads(reads, `${label} journey`);
  const rowCount = await rowItems.count();

  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `pilot-chats-${label}.png`), fullPage: true });
  const shot = path.join(SHOTS, `pilot-chats-${label}.png`);
  await context.close();
  return { reads: reads.length, chat_count: learnerA.chat_count, rows: rowCount, shot };
}

mkdirSync(WORKSPACE, { recursive: true });

// The deployed edge, with only the site address and the app upstream retargeted.
const deployed = readFileSync(PILOT_CADDY, 'utf8');
const localised = deployed
  .replace(':80 {', `:${EDGE_PORT} {`)
  .replaceAll('app:8000', `${HOST}:${API_PORT}`);
const restored = localised
  .replace(`:${EDGE_PORT} {`, ':80 {')
  .replaceAll(`${HOST}:${API_PORT}`, 'app:8000');
assert.equal(restored, deployed, 'only the site address and app upstream may be retargeted');
const edgeConfig = path.join(WORKSPACE, 'Caddyfile.pilot.local');
writeFileSync(edgeConfig, localised);

const children = [];

function launch(command, args, options) {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
  const log = [];
  child.stdout.on('data', (chunk) => log.push(String(chunk)));
  child.stderr.on('data', (chunk) => log.push(String(chunk)));
  children.push(child);
  return { child, log };
}

function stopAll() {
  for (const child of children) child.kill('SIGTERM');
}

async function waitFor(url, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.status < 500) return response;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`timed out waiting for ${url}`);
}

const api = launch(
  PYTHON,
  ['-m', 'uvicorn', 'staff_stack_app:app', '--app-dir', 'tests/browser', '--host', HOST, '--port', String(API_PORT)],
  {
    cwd: REPO,
    env: {
      ...process.env,
      MODEL_PROVIDER: 'mock',
      MOCK_OPENAI: 'true',
      OPENAI_API_KEY: '',
      DATABASE_PROVIDER: 'sqlite',
      FILE_STORAGE_PROVIDER: 'local',
      GUEST_ACCESS_ENABLED: 'false',
      AUTO_ADVANCE_STAGES: 'false',
      APP_ENV: 'development',
      PYTHON_DOTENV_DISABLED: '1',
      APP_DATA_DIR: WORKSPACE,
      APP_DATABASE_PATH: path.join(WORKSPACE, 'workspace.sqlite3'),
      APP_FILES_DIR: path.join(WORKSPACE, 'files'),
      APP_WORKSPACES_DIR: path.join(WORKSPACE, 'workspaces'),
      LECTURE_NOTES_DIR: path.join(WORKSPACE, 'lecture_notes'),
      CO_DESIGN_PUBLIC_API_URL: ORIGIN,
      CO_DESIGN_UI_URL: ORIGIN,
    },
  },
);

const edge = launch(CADDY, ['run', '--config', edgeConfig, '--adapter', 'caddyfile'], {
  cwd: REPO,
  env: { ...process.env, XDG_DATA_HOME: path.join(WORKSPACE, 'caddy-data'), XDG_CONFIG_HOME: path.join(WORKSPACE, 'caddy-config') },
});

const report = { origin: ORIGIN, workspace: WORKSPACE, edge: 'deploy/lecturer-pilot/Caddyfile', checks: {} };

const get = (target, headers = {}) => fetch(`${ORIGIN}${target}`, { headers, redirect: 'manual' });
const cookies = (token) => ({ cookie: `${COOKIE}=${token}` });

try {
  await waitFor(`http://${HOST}:${API_PORT}/api/v1/ready`);
  await waitFor(`${ORIGIN}/api/v1/health`);

  // 1. The edge refuses the shell without a verified staff session.
  const anonymousPage = await get('/lecturer/');
  assert.ok([302, 401, 403].includes(anonymousPage.status), `anonymous page ${anonymousPage.status}`);
  assert.ok(!(await anonymousPage.text()).includes('id="root"'), 'anonymous must not receive the shell');

  const forgedPage = await get('/lecturer/', cookies('id-token-forged'));
  assert.ok([302, 401, 403].includes(forgedPage.status), `forged cookie page ${forgedPage.status}`);

  const studentPage = await get('/lecturer/', cookies(STUDENT_TOKEN));
  assert.equal(studentPage.status, 403, 'a verified student is refused the shell');
  const studentRead = await get('/api/v1/professor/contributors', cookies(STUDENT_TOKEN));
  assert.equal(studentRead.status, 403, 'a verified student is refused every staff read');
  assert.equal((await studentRead.json()).detail, 'Professor access required');
  report.checks.refused = `anonymous ${anonymousPage.status}, forged ${forgedPage.status}, student ${studentPage.status}/${studentRead.status}`;

  // 2. The lecturer gets the shell, uncached, and only the reads it needs.
  const page = await fetch(`${ORIGIN}/lecturer/`, { headers: cookies(LECTURER_TOKEN), redirect: 'manual' });
  assert.equal(page.status, 200, 'the lecturer receives the shell');
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.equal(page.headers.get('x-robots-tag'), 'noindex, nofollow');
  const html = await page.text();
  const assets = [...html.matchAll(/"(\/lecturer\/assets\/[^"]+)"/g)].map((match) => match[1]);
  assert.ok(assets.length >= 2, 'the shell references its built assets');
  for (const asset of assets) {
    const response = await get(asset, cookies(LECTURER_TOKEN));
    assert.equal(response.status, 200, asset);
    // The one cacheable pilot path: the built, content-hashed script/style.
    if (/\.(?:js|css)$/.test(asset)) {
      assert.equal(
        response.headers.get('cache-control'),
        'public, max-age=31536000, immutable',
        `${asset} must be immutable through the edge`,
      );
    } else {
      assert.equal(response.headers.get('cache-control'), 'no-store', `${asset} must not be cached`);
    }
  }
  // A missing asset, the page and the gate stay uncacheable through the edge.
  const missing = await get('/lecturer/assets/missing-Bgysa3nr.js', cookies(LECTURER_TOKEN));
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('cache-control'), 'no-store', 'a 404 must stay no-store');
  const gate = await get('/api/v1/auth/staff-access', cookies(LECTURER_TOKEN));
  assert.equal(gate.status, 404, 'the gate is a proxy subrequest, not a public route');
  report.checks.shell = `${assets.length} assets, hashed js/css immutable`;

  // 3. Read-only: writes, bulk export, the unpaged transcript, workspace,
  //    sources, attachment bytes and the queue stay outside the pilot.
  const blocked = [
    ['POST', '/api/v1/professor/research/reviews'],
    ['POST', '/api/v1/professor/research/adjudications'],
    ['GET', '/api/v1/professor/research/export.csv'],
    ['GET', '/api/v1/professor/research/queue'],
    ['GET', '/api/v1/professor/students/student/conversations/notebook'],
    ['GET', '/api/v1/professor/students/student/conversations/notebook/workspace'],
    ['GET', '/api/v1/professor/students/student/conversations/notebook/sources'],
    ['GET', '/api/v1/professor/students/student/conversations/notebook/attachments/attachment'],
  ];
  for (const [method, target] of blocked) {
    const response = await fetch(`${ORIGIN}${target}`, { method, headers: cookies(LECTURER_TOKEN), redirect: 'manual' });
    assert.equal(response.status, 404, `${method} ${target} must be 404 at the pilot edge`);
  }
  const stillReadable = await get('/api/v1/professor/overview', cookies(LECTURER_TOKEN));
  assert.equal(stillReadable.status, 200, 'the allowlisted reads still work');
  const publicGate = await get('/api/v1/auth/staff-access');
  assert.equal(publicGate.status, 404, 'the gate subrequest is not a public route');
  report.checks.read_only = 'writes, export, unpaged transcript, workspace, sources, attachments, queue and gate are 404';

  // 3a. The Home visit record belongs to the pilot surface only. A direct
  // Streamlit-style loopback read (no trusted edge header) must return no visit
  // and must not advance the record; the edge overwrites a viewer-supplied
  // surface value, and a refresh keeps the same visit comparison.
  const directUrl = `http://${HOST}:${API_PORT}/api/v1/professor/overview`;
  const direct = await fetch(directUrl, {
    headers: { ...cookies(LECTURER_TOKEN), 'X-Staff-Surface': 'streamlit' },
  });
  assert.equal(direct.status, 200);
  const directBody = await direct.json();
  assert.equal(directBody.visit_comparison, null, 'a non-pilot read must not return a visit');
  assert.equal(directBody.since_last_visit, null, 'a non-pilot read must not return a window');

  const edgeVisit = await fetch(`${ORIGIN}/api/v1/professor/overview`, {
    headers: { ...cookies(LECTURER_TOKEN), 'X-Staff-Surface': 'streamlit' },
  });
  assert.equal(edgeVisit.status, 200);
  const edgeBody = await edgeVisit.json();
  assert.ok(edgeBody.visit_comparison, 'the edge must set the trusted surface signal');
  const edgeComparison = edgeBody.visit_comparison;

  const directAgain = await fetch(directUrl, { headers: cookies(LECTURER_TOKEN) });
  assert.equal((await directAgain.json()).visit_comparison, null);
  const refreshed = await fetch(`${ORIGIN}/api/v1/professor/overview`, {
    headers: cookies(LECTURER_TOKEN),
  });
  assert.deepEqual(
    (await refreshed.json()).visit_comparison,
    edgeComparison,
    'a refresh inside the visit keeps the same comparison',
  );
  report.checks.visit_surface = `direct null, edge baseline ${edgeComparison.previous_captured_at ?? 'first visit'}`;

  // Both remaining published aggregate reads stay no-store at the edge.
  for (const target of [
    '/api/v1/professor/critical-thinking',
    '/api/v1/professor/research/summary',
  ]) {
    const response = await get(target, cookies(LECTURER_TOKEN));
    assert.equal(response.status, 200, target);
    assert.equal(response.headers.get('cache-control'), 'no-store', `${target} must be no-store`);
  }
  report.checks.published_reads = 'critical-thinking and research/summary 200 + no-store';

  // 4. Preserved surfaces: Streamlit keeps its own gate; the student surfaces stay routed.
  const studentStreamlit = await get('/streamlit/', cookies(STUDENT_TOKEN));
  assert.equal(studentStreamlit.status, 403, 'Streamlit entitlement gate still refuses a student');
  const lecturerStreamlit = await get('/streamlit/', cookies(LECTURER_TOKEN));
  assert.notEqual(lecturerStreamlit.status, 404, 'the Streamlit handler is still routed');
  const studentApi = await get('/api/v1/reader/session');
  assert.equal(studentApi.status, 401, 'the student reader API is still routed, not shadowed');
  const studentShell = await get('/pilot/index.html');
  assert.ok(
    !(await studentShell.text()).startsWith('Not Found'),
    'the student shell path still reaches the app instead of the edge fallthrough',
  );
  // The root landing picks a surface from the persisted role and never bounces
  // a student, guest or Streamlit-only account at the staff gate.
  const lecturerRoot = await get('/', cookies(LECTURER_TOKEN));
  assert.equal(lecturerRoot.status, 302, 'staff landing must redirect');
  assert.equal(new URL(lecturerRoot.headers.get('location'), ORIGIN).pathname, '/lecturer/');
  assert.equal(lecturerRoot.headers.get('cache-control'), 'no-store');
  const studentRoot = await get('/', cookies(STUDENT_TOKEN));
  assert.equal(studentRoot.status, 200, 'a student landing stays in the student shell');
  const guestRoot = await get('/');
  assert.equal(guestRoot.status, 200, 'a signed-out landing stays the student shell');
  report.checks.preserved = `streamlit student ${studentStreamlit.status}, lecturer ${lecturerStreamlit.status}, reader ${studentApi.status}, shell ${studentShell.status}, landing lecturer ${lecturerRoot.status} student ${studentRoot.status} guest ${guestRoot.status}`;

  // 5. Browser pass on the real bundle: role badge, lazy reads, no console errors.
  const rosterRead = await get('/api/v1/professor/students', cookies(LECTURER_TOKEN));
  assert.equal(rosterRead.status, 200, 'the roster read succeeds through the edge');
  const roster = await rosterRead.json();
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  await context.addCookies([{ name: COOKIE, value: LECTURER_TOKEN, domain: HOST, path: '/' }]);
  const browserPage = await context.newPage();
  const errors = [];
  const reads = [];
  browserPage.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  browserPage.on('pageerror', (error) => errors.push(String(error)));
  browserPage.on('request', (request) => {
    if (request.url().includes('/api/v1/professor/')) reads.push(new URL(request.url()).pathname);
  });
  await browserPage.goto(`${ORIGIN}/lecturer/`, { waitUntil: 'domcontentloaded' });
  await browserPage.getByText('Lecturer', { exact: true }).waitFor();
  await browserPage.getByText(`${roster.total} students`).waitFor();
  const initial = [...reads];
  assert.deepEqual(initial, ['/api/v1/professor/overview', '/api/v1/professor/contributors']);
  await browserPage.getByRole('tab', { name: /Students/ }).click();
  await browserPage.getByRole('cell', { name: 'Synthetic Learner A', exact: true }).waitFor();
  assert.ok(reads.includes('/api/v1/professor/students'));
  assert.ok(reads.includes('/api/v1/professor/follow-up'));
  assert.equal(await browserPage.getByText('Synthetic data').count(), 0, 'live mode must not claim synthetic data');
  assert.deepEqual(errors, [], 'no console errors through the edge');
  assertAllowedStaffReads(reads, 'lecturer overview');
  report.checks.browser = `lecturer badge, ${reads.length} reads, no console errors`;
  await context.close();

  // 6. Chats and notebooks contract through the edge: counts, scope, folder
  //    children, one chat transcript, saved summaries/reviews and denials.
  const staffJson = async (target) => {
    const response = await get(target, cookies(LECTURER_TOKEN));
    assert.equal(response.status, 200, `${target} must answer 200`);
    assert.equal(response.headers.get('cache-control'), 'no-store', `${target} must stay no-store`);
    return response.json();
  };

  const rosterText = JSON.stringify(roster);
  assert.ok(!rosterText.includes('guest:'), 'no raw guest identifier may appear in the roster payload');
  assert.ok(
    roster.students.every((row) => Number.isInteger(row.chat_count) && Number.isInteger(row.project_count)),
    'every roster row reports integer project and chat counts',
  );

  const guestRows = roster.students.filter((row) => /^guest_[0-9a-f]{20}$/.test(row.id));
  assert.equal(guestRows.length, 1, `exactly one seeded guest row, saw ${guestRows.length}`);
  const guest = guestRows[0];
  assert.match(guest.name, /^Guest [0-9A-F]{10}$/, 'the guest keeps the existing opaque pseudonym');
  assert.equal(guest.owner_type, 'guest', 'the guest row is typed as a guest');

  const zeroOwner = roster.students.find((row) => row.name === 'Synthetic Learner D');
  assert.ok(zeroOwner, 'the lecture-help-only learner is on the roster');
  assert.equal(zeroOwner.project_count, 0, 'lecture-help-only work has no saved project');
  assert.equal(zeroOwner.chat_count, 1, '…but its saved lecture question is one chat');

  const learnerA = roster.students.find((row) => row.name === 'Synthetic Learner A');
  assert.ok(learnerA, 'Learner A is on the roster');
  assert.ok(
    learnerA.chat_count > learnerA.project_count,
    `chats and projects are different units: ${learnerA.chat_count} chats, ${learnerA.project_count} projects`,
  );

  const catalog = await staffJson('/api/v1/professor/chat-catalog');
  assert.equal(catalog.page, 1);
  assert.ok(catalog.total <= catalog.page_size, 'the whole class fits page one');
  assert.equal(catalog.rows.length, catalog.total, 'page one carries every group');
  const catalogText = JSON.stringify(catalog);
  assert.ok(!catalogText.includes('chat note'), 'the catalog carries no message body');
  assert.ok(!catalogText.includes('reader_parent_notebook_id'), 'the catalog leaks no raw settings');
  assert.ok(!catalogText.includes(GUEST_INTERNAL_MARKER), 'the catalog leaks no internal guest id');

  // One exact person's count is that person's catalog chat total.
  const guestCatalog = await staffJson(`/api/v1/professor/chat-catalog?owner_id=${encodeURIComponent(guest.id)}`);
  assert.equal(guestCatalog.total, guestCatalog.rows.length, 'the filtered list fits one page');
  assert.equal(
    guestCatalog.rows.reduce((total, row) => total + row.chat_count, 0),
    guest.chat_count,
    'the guest roster count equals the guest catalog chat count',
  );
  for (const row of guestCatalog.rows) {
    assert.equal(row.owner_id, guest.id, 'every filtered row belongs to the guest');
    assert.equal(row.owner_name, guest.name, 'every filtered row shows the pseudonym');
    assert.equal(row.owner_type, 'guest', 'every filtered row is typed as a guest');
  }
  assert.ok(!JSON.stringify(guestCatalog).includes('guest:'), 'no raw guest identifier in the catalog payload');

  const ownerCatalog = await staffJson(`/api/v1/professor/chat-catalog?owner_id=${encodeURIComponent(learnerA.id)}`);
  const ownerRows = ownerCatalog.rows;
  assert.equal(ownerCatalog.total, ownerRows.length, 'the owner scope fits one page');
  assert.equal(
    ownerRows.reduce((total, row) => total + row.chat_count, 0),
    learnerA.chat_count,
    'the clicked count equals the sum of that owner’s catalog rows',
  );

  const folderRow = ownerRows.find((row) => row.title === FIXTURE.folder);
  assert.ok(folderRow, 'the notebook folder is a top-level row');
  assert.equal(folderRow.kind, 'notebook', 'a real notebook is a folder row');
  assert.equal(folderRow.chat_count, 3, 'the folder counts its Original chat and two linked chats');
  assert.equal(folderRow.current_stage, null, 'a folder has no single stage');
  assert.equal(folderRow.owner_name, learnerA.name);
  assert.equal(folderRow.owner_type, 'student');

  const emptyRow = ownerRows.find((row) => row.title === FIXTURE.emptyNotebook);
  assert.ok(emptyRow, 'a real empty notebook stays visible');
  assert.equal(emptyRow.kind, 'notebook');
  assert.equal(emptyRow.chat_count, 0, 'an empty notebook counts zero chats');

  const standaloneRow = ownerRows.find((row) => row.title === FIXTURE.standalone);
  assert.ok(standaloneRow, 'the standalone question is its own top-level row');
  assert.equal(standaloneRow.kind, 'standalone', 'a standalone chat is not put in a folder');
  assert.equal(standaloneRow.chat_count, 1);
  assert.equal(standaloneRow.current_stage, 'Reflection', 'a standalone row carries its stage');

  assert.ok(
    !ownerRows.some((row) => row.title === FIXTURE.draft),
    'an unsent draft is neither a chat nor a folder',
  );

  const folderChats = await staffJson(
    `/api/v1/professor/students/${learnerA.id}/notebooks/${folderRow.id}/chats`,
  );
  assert.equal(folderChats.total, 3, 'the folder expands to three selectable chats');
  assert.equal(folderChats.rows.length, 3);
  assert.ok(!JSON.stringify(folderChats).includes('chat note'), 'the folder payload carries no message body');
  const conceptChat = folderChats.rows.find((row) => row.title === FIXTURE.concept);
  const specChat = folderChats.rows.find((row) => row.title === FIXTURE.spec);
  const originalChat = folderChats.rows.find((row) => row.is_original === true);
  assert.ok(conceptChat && specChat && originalChat, 'the folder lists both linked chats and its Original chat');
  assert.equal(conceptChat.current_stage, 'Concept generation');
  assert.equal(specChat.current_stage, 'Design specification');
  assert.equal(originalChat.title, 'Original chat');
  assert.equal(originalChat.current_stage, 'Problem identification');
  assert.equal(originalChat.id, folderRow.id, 'the Original chat uses the folder’s own thread id');

  const emptyChats = await staffJson(
    `/api/v1/professor/students/${learnerA.id}/notebooks/${emptyRow.id}/chats`,
  );
  assert.equal(emptyChats.total, 0, 'an empty folder expands to no chats');
  assert.deepEqual(emptyChats.rows, []);

  // The selected chat is read a page at a time; the newest page loads first.
  const newestPage = await staffJson(
    `/api/v1/professor/students/${learnerA.id}/conversations/${conceptChat.id}/messages?limit=2`,
  );
  assert.equal(newestPage.messages.length, 2, 'the bounded page is honoured');
  assert.equal(newestPage.messages[0].role, 'user', 'a page is displayed oldest first');
  assert.equal(newestPage.messages[1].role, 'assistant');
  assert.ok(newestPage.next_cursor, 'an older page is advertised');
  const olderPage = await staffJson(
    `/api/v1/professor/students/${learnerA.id}/conversations/${conceptChat.id}/messages?limit=2&cursor=${encodeURIComponent(newestPage.next_cursor)}`,
  );
  assert.equal(olderPage.next_cursor, null, 'the oldest page ends the transcript');
  const olderIds = olderPage.messages.map((message) => message.id);
  assert.ok(
    olderPage.messages.every((message) => !newestPage.messages.some((newest) => newest.id === message.id)),
    'cursor pages never overlap',
  );
  const attachmentMessage = olderPage.messages.find((message) => (message.attachments ?? []).length > 0);
  assert.ok(attachmentMessage, 'the attachment rides on its own saved message');
  assert.deepEqual(
    {
      name: attachmentMessage.attachments[0].title,
      mime: attachmentMessage.attachments[0].mime,
      size: attachmentMessage.attachments[0].size,
    },
    { name: FIXTURE.attachmentName, mime: FIXTURE.attachmentMime, size: 2048 },
    'attachments are filename/type/size descriptors',
  );
  assert.equal(
    Object.keys(attachmentMessage.attachments[0]).sort().join(','),
    'id,kind,mime,size,title',
    'an attachment descriptor exposes no path or download field',
  );

  const fullChat = await staffJson(
    `/api/v1/professor/students/${learnerA.id}/conversations/${conceptChat.id}/messages?limit=30`,
  );
  const chatBodies = fullChat.messages.map((message) => message.content).join('\n');
  assert.ok(chatBodies.includes(FIXTURE.conceptNote), 'the selected chat’s own learner turn is present');
  assert.ok(!chatBodies.includes(FIXTURE.specNote), 'no sibling chat body in the transcript');
  assert.ok(!chatBodies.includes(FIXTURE.originalNote), 'no parent notebook body in the transcript');
  assert.ok(!JSON.stringify(fullChat).includes('/files/'), 'the transcript carries no storage path');
  assert.ok(!JSON.stringify(fullChat).includes('http'), 'the transcript carries no external URL');
  assert.ok(olderIds.length === 2, 'the first page held the two newest turns');

  // Saved summary, saved review and the notebook review are three scopes.
  const chatReview = await staffJson(
    `/api/v1/professor/students/${learnerA.id}/conversations/${conceptChat.id}/review`,
  );
  assert.equal(chatReview.summary, FIXTURE.chatSummary, 'the chat summary is the persisted one');
  assert.ok(
    chatReview.strength_sections.flatMap((section) => section.items).includes(FIXTURE.chatStrength),
    'the chat review carries its saved strength',
  );
  assert.ok(
    chatReview.improvement_sections.flatMap((section) => section.items).includes(FIXTURE.chatImprovement),
    'the chat review carries its saved improvement',
  );
  assert.ok(chatReview.has_personalized_assessment, 'a saved assessment is reported as such');

  const specReview = await staffJson(
    `/api/v1/professor/students/${learnerA.id}/conversations/${specChat.id}/review`,
  );
  assert.equal(specReview.summary, FIXTURE.specSummary, 'a sibling chat keeps its own summary');
  assert.notEqual(specReview.summary, chatReview.summary, 'chat reviews do not share one summary');

  const notebookReview = await staffJson(
    `/api/v1/professor/students/${learnerA.id}/notebooks/${folderRow.id}/review`,
  );
  assert.equal(notebookReview.summary, FIXTURE.notebookSummary, 'the notebook review is its own saved scope');
  assert.notEqual(notebookReview.summary, chatReview.summary, 'the notebook review never copies a child summary');

  const standaloneReview = await staffJson(
    `/api/v1/professor/students/${learnerA.id}/conversations/${standaloneRow.id}/review`,
  );
  assert.equal(standaloneReview.has_personalized_assessment, false, 'nothing was saved for the unanswered question');
  assert.deepEqual(Object.keys(standaloneReview.stage_reviews), [], 'no stage checkpoint exists for it');

  // 7. Every published read is no-store, role-gated and owner-scoped.
  const published = [
    '/api/v1/professor/chat-catalog',
    `/api/v1/professor/students/${learnerA.id}/notebooks/${folderRow.id}/chats`,
    `/api/v1/professor/students/${learnerA.id}/notebooks/${folderRow.id}/review`,
    `/api/v1/professor/students/${learnerA.id}/conversations/${conceptChat.id}/messages?limit=2`,
    `/api/v1/professor/students/${learnerA.id}/conversations/${conceptChat.id}/review`,
  ];
  for (const target of published) {
    const lecturer = await get(target, cookies(LECTURER_TOKEN));
    assert.equal(lecturer.status, 200, `${target} answers the lecturer`);
    assert.equal(lecturer.headers.get('cache-control'), 'no-store', `${target} must be no-store`);
    const student = await get(target, cookies(STUDENT_TOKEN));
    assert.equal(student.status, 403, `${target} is refused to a verified student`);
    const anonymous = await get(target);
    assert.ok([401, 403].includes(anonymous.status), `${target} is refused anonymously (${anonymous.status})`);
  }

  const denials = [
    [`/api/v1/professor/students/${guest.id}/notebooks/${folderRow.id}/chats`, 'Notebook not found'],
    [`/api/v1/professor/students/${guest.id}/notebooks/${folderRow.id}/review`, 'Notebook not found'],
    [`/api/v1/professor/students/${guest.id}/conversations/${conceptChat.id}/messages`, 'Conversation not found'],
    [`/api/v1/professor/students/${guest.id}/conversations/${conceptChat.id}/review`, 'Conversation not found'],
    [`/api/v1/professor/students/${learnerA.id}/notebooks/${conceptChat.id}/chats`, 'Notebook not found'],
    [`/api/v1/professor/students/${learnerA.id}/notebooks/${conceptChat.id}/review`, 'Notebook not found'],
    [`/api/v1/professor/students/${learnerA.id}/notebooks/${standaloneRow.id}/chats`, 'Notebook not found'],
  ];
  for (const [target, detail] of denials) {
    const response = await get(target, cookies(LECTURER_TOKEN));
    assert.equal(response.status, 404, `${target} fails closed`);
    const body = await response.json();
    assert.equal(body.detail, detail, `${target} does not disclose the foreign record`);
    assert.ok(!JSON.stringify(body).includes(conceptChat.id), 'the refusal repeats no record id');
  }

  // The newly published reads do not make their private siblings reachable.
  const stillForbidden = [
    [`/api/v1/professor/students/${learnerA.id}/conversations/${conceptChat.id}`, 'the full unpaged transcript'],
    [`/api/v1/professor/students/${learnerA.id}/conversations/${conceptChat.id}/workspace`, 'the workspace'],
    [`/api/v1/professor/students/${learnerA.id}/conversations/${conceptChat.id}/sources`, 'sources'],
    [
      `/api/v1/professor/students/${learnerA.id}/conversations/${conceptChat.id}/attachments/${ATTACHMENT_ID}`,
      'attachment bytes',
    ],
  ];
  for (const [target, description] of stillForbidden) {
    const response = await get(target, cookies(LECTURER_TOKEN));
    assert.equal(response.status, 404, `${description} must stay 404 at the pilot edge`);
  }
  report.checks.chat_catalog =
    `class ${catalog.total} groups, ${learnerA.name} ${learnerA.chat_count} chats / ${learnerA.project_count} projects, ` +
    `folder 3 chats (Original + 2), empty 0, guest ${guest.chat_count} chats`;
  report.checks.chat_reads =
    'no-store + lecturer 200 + student 403 + anonymous 401/403 on all five published reads';
  report.checks.chat_denials = `${denials.length} wrong-owner/standalone denials 404; unpaged transcript, workspace, sources, attachments still 404`;

  // 8. The complete read-only journey, at desktop and mobile widths.
  const fixture = {
    roster,
    catalog,
    learnerA,
    guest,
    ownerRows,
    folderRow,
    emptyRow,
    standaloneRow,
    folderChats,
  };
  const desktop = await runChatJourney(browser, {
    label: 'desktop',
    viewport: { width: 1440, height: 960 },
    fixture,
  });
  const mobile = await runChatJourney(browser, {
    label: 'mobile',
    viewport: { width: 390, height: 844 },
    fixture,
  });
  report.checks.chats_desktop = `${desktop.reads} reads, ${desktop.rows} class rows, panel overlay, no overflow`;
  report.checks.chats_mobile = `${mobile.reads} reads, ${mobile.rows} class rows, sheet overlay, no overflow`;
  report.shot_chats_desktop = desktop.shot;
  report.shot_chats_mobile = mobile.shot;

  // A staff browser that opens `/` must end on the pilot, not on Streamlit.
  const landingContext = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  await landingContext.addCookies([{ name: COOKIE, value: LECTURER_TOKEN, domain: HOST, path: '/' }]);
  const landingPage = await landingContext.newPage();
  await landingPage.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await landingPage.getByText('Lecturer', { exact: true }).waitFor();
  assert.equal(new URL(landingPage.url()).pathname, '/lecturer/');
  await landingContext.close();

  // A staff browser whose ID cookie has expired holds only the refresh and
  // hint cookies. The app's own refresh route must renew the session and still
  // land on the pilot: the student shell and Streamlit are never served.
  const refreshing = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  await refreshing.addCookies([
    { name: REFRESH_COOKIE, value: LECTURER_REFRESH, domain: HOST, path: '/api/v1/auth' },
    { name: HINT_COOKIE, value: '1', domain: HOST, path: '/' },
  ]);
  const refreshPage = await refreshing.newPage();
  const hops = [];
  refreshPage.on('response', (response) => {
    if (response.request().isNavigationRequest()) {
      const url = new URL(response.url());
      hops.push(`${url.pathname}${url.search}`);
    }
  });
  await refreshPage.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await refreshPage.getByText('Lecturer', { exact: true }).waitFor();
  assert.equal(new URL(refreshPage.url()).pathname, '/lecturer/');
  assert.ok(hops.includes('/api/v1/auth/refresh'), `refresh hop missing from ${hops.join(' -> ')}`);
  assert.ok(hops.includes('/?auth_refreshed=1'), `refresh return missing from ${hops.join(' -> ')}`);
  assert.ok(!hops.some((hop) => hop.startsWith('/streamlit')), 'a staff refresh must not touch Streamlit');
  const renewed = await refreshing.cookies();
  assert.ok(
    renewed.some((cookie) => cookie.name === COOKIE && cookie.value === LECTURER_TOKEN),
    'the refresh route must reissue the ID cookie',
  );
  await refreshing.close();
  report.checks.refresh_only = hops.join(' -> ');

  // A second tab in the same browser session keeps the same visit comparison.
  const secondTabContext = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  await secondTabContext.addCookies([{ name: COOKIE, value: LECTURER_TOKEN, domain: HOST, path: '/' }]);
  const secondTab = await secondTabContext.newPage();
  await secondTab.goto(`${ORIGIN}/lecturer/`, { waitUntil: 'domcontentloaded' });
  await secondTab.getByText(`${roster.total} students`).waitFor();
  const secondTabOverview = await fetch(`${ORIGIN}/api/v1/professor/overview`, {
    headers: cookies(LECTURER_TOKEN),
  });
  assert.deepEqual(
    (await secondTabOverview.json()).visit_comparison,
    edgeComparison,
    'a second tab keeps the same comparison',
  );
  await secondTabContext.close();

  await mkdir(SHOTS, { recursive: true });
  await browser.close();
} catch (error) {
  const tail = (lines) => lines.join('').split('\n').slice(-40).join('\n');
  console.error(JSON.stringify({ edge: tail(edge.log), api: tail(api.log) }, null, 2));
  throw error;
} finally {
  stopAll();
}

console.log(JSON.stringify(report, null, 2));
