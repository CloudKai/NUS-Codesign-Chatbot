/**
 * Round 4 LIVE rerun of the HMW step (user-approved, paid). NOT part of the
 * default Playwright run: `.live.ts` is only picked up by a private config that
 * points at the disposable stack on 127.0.0.1:8150 (MODEL_PROVIDER=bedrock,
 * Haiku 4.5, synthetic text, /private/tmp/codesign-live2 workspace).
 *
 * Hard cap: 3 billable calls and US$0.10. Before each billable action the worst
 * case (16,000 in + 4,096 out) is reserved against (cap - actual spend), where
 * actual spend is summed from `generation_usage` lines de-duplicated by
 * event_id across every call kind.
 */
import { expect, test, type Page } from '@playwright/test';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const ROOT = '/private/tmp/codesign-live2';
const SERVER_LOG = `${ROOT}/logs/server.log`;
const TRACE = `${ROOT}/trace.jsonl`;
const SHOTS = `${ROOT}/shots`;
const ORIGIN = 'http://127.0.0.1:8150';
const VIEWPORT = { width: 1440, height: 900 };

const CAP_USD = 0.10;
const RATE_INPUT_PER_TOKEN = 1.00 / 1_000_000;
const RATE_OUTPUT_PER_TOKEN = 5.00 / 1_000_000;
const WORST_INPUT_TOKENS = 16_000;
const WORST_OUTPUT_TOKENS = 4_096;
const WORST_CALL_USD = WORST_INPUT_TOKENS * RATE_INPUT_PER_TOKEN
  + WORST_OUTPUT_TOKENS * RATE_OUTPUT_PER_TOKEN;
const MAX_CALLS = 3;
const HMW_TURN = 'Older residents near the market cannot cross before the light changes. '
  + 'How might we help older residents cross the market road safely so they reach the shops without rushing?';

mkdirSync(SHOTS, { recursive: true });
writeFileSync(TRACE, '');

interface UsageEvent {
  event_id: string;
  kind: string;
  role: string;
  model: string;
  success: boolean;
  input_tokens: number | null;
  output_tokens: number | null;
}

function trace(entry: Record<string, unknown>): void {
  appendFileSync(TRACE, `${JSON.stringify(entry)}\n`);
}

/** Every `generation_usage` record so far, de-duplicated by event_id. */
function usageEvents(): UsageEvent[] {
  let raw = '';
  try {
    raw = readFileSync(SERVER_LOG, 'utf8');
  } catch {
    return [];
  }
  const byId = new Map<string, UsageEvent>();
  for (const line of raw.split('\n')) {
    if (!line.includes('generation_usage')) continue;
    const start = line.indexOf('{');
    if (start < 0) continue;
    try {
      const event = JSON.parse(line.slice(start)) as UsageEvent;
      if (event.event_id) byId.set(event.event_id, event);
    } catch {
      /* ignore an interleaved line; the run still reconciles */
    }
  }
  return [...byId.values()];
}

function cost(event: UsageEvent): number {
  return (event.input_tokens ?? 0) * RATE_INPUT_PER_TOKEN
    + (event.output_tokens ?? 0) * RATE_OUTPUT_PER_TOKEN;
}

function spentUsd(events: UsageEvent[]): number {
  return events.reduce((total, event) => total + cost(event), 0);
}

/** Reserve the worst case for `calls` more provider calls, or throw a budget stop. */
function reserve(label: string, calls: number): UsageEvent[] {
  const events = usageEvents();
  const spent = spentUsd(events);
  const reserved = calls * WORST_CALL_USD;
  if (events.length + calls > MAX_CALLS) {
    trace({ step: label, budgetStop: `call cap: ${events.length} + ${calls} > ${MAX_CALLS}` });
    throw new Error(`BUDGET STOP before ${label}: call cap`);
  }
  if (spent + reserved > CAP_USD) {
    trace({ step: label, budgetStop: `spent ${spent.toFixed(5)} + reserved ${reserved.toFixed(5)} > ${CAP_USD}` });
    throw new Error(`BUDGET STOP before ${label}: $${(spent + reserved).toFixed(4)} > cap`);
  }
  trace({ step: label, reservation: { calls, worstCaseUsd: Number(reserved.toFixed(5)), spentUsd: Number(spent.toFixed(5)) } });
  return events;
}

/** Usage delta for one finished action. */
function afterAction(label: string, before: UsageEvent[]): UsageEvent[] {
  const events = usageEvents();
  const seen = new Set(before.map((event) => event.event_id));
  const fresh = events.filter((event) => !seen.has(event.event_id));
  trace({
    step: label,
    newCalls: fresh.length,
    events: fresh.map((event) => ({
      kind: event.kind, role: event.role, success: event.success,
      input: event.input_tokens, output: event.output_tokens,
      costUsd: Number(cost(event).toFixed(5)),
    })),
    cumulativeCalls: events.length,
    cumulativeUsd: Number(spentUsd(events).toFixed(5)),
  });
  return events;
}

/** Structured-output validation telemetry, field names only. */
function invalidOutputLines(): string[] {
  let raw = '';
  try {
    raw = readFileSync(SERVER_LOG, 'utf8');
  } catch {
    return [];
  }
  const found = new Set<string>();
  for (const line of raw.split('\n')) {
    const index = line.indexOf('bedrock_coach_output_invalid');
    if (index >= 0) found.add(line.slice(line.indexOf('bedrock_coach_output_invalid')).trim());
  }
  return [...found];
}

async function signIn(page: Page): Promise<void> {
  await page.goto(ORIGIN);
  const guest = page.getByRole('button', { name: 'Continue as Guest' });
  await guest.waitFor();
  if (await guest.isVisible()) await guest.click();
  await expect.poll(async () => page.evaluate(async () => {
    const response = await fetch('/api/v1/reader/session', { cache: 'no-store' });
    return response.ok ? Boolean((await response.json())?.owner_id) : false;
  }), { timeout: 60_000 }).toBe(true);
}

test.use({ viewport: VIEWPORT });

test('live rerun: one HMW turn then the student confirms the move', async ({ page }) => {
  test.setTimeout(900_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error'
      && !message.text().includes('status of 401')
      && !message.text().includes('Failed to load resource')) errors.push(message.text());
  });
  const summary: Record<string, unknown> = {};

  await signIn(page);
  const chatId: string = await page.evaluate(async () => {
    const response = await fetch('/api/v1/reader/threads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'chat' }),
    });
    if (!response.ok) throw new Error(`Synthetic chat creation failed: ${response.status}`);
    return (await response.json()).notebook.id as string;
  });
  await page.goto(`${ORIGIN}/chats/${chatId}`);
  await page.getByRole('radio', { name: 'Design coaching', exact: true }).check();

  // Step 1 — one combined problem + HMW turn.
  let before = reserve('step1-hmw-turn', 1);
  const draft = page.getByRole('textbox', { name: 'Your project contribution' });
  const outgoing = page.getByRole('article', { name: 'You, sending' });
  const savedStudent = page.locator('.message.student:not(.outgoing)');
  const savedCoach = page.locator('.message.coach .message-content');

  await draft.fill(HMW_TURN);
  const startedAt = Date.now();
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const outgoingSeen = await outgoing.isVisible().catch(() => false);
  let firstTextMs: number | null = null;
  try {
    await expect(page.locator('.message.preview')).toContainText(/\S/, { timeout: 120_000 });
    firstTextMs = Date.now() - startedAt;
    await page.screenshot({ path: `${SHOTS}/1-hmw-streaming.png` });
  } catch {
    firstTextMs = null;
  }

  let savedMs: number | null = null;
  let saved = false;
  try {
    await expect(savedStudent).toHaveCount(1, { timeout: 240_000 });
    await expect(savedCoach).toHaveCount(1, { timeout: 240_000 });
    savedMs = Date.now() - startedAt;
    saved = true;
  } catch {
    saved = false;
  }
  await page.screenshot({ path: `${SHOTS}/1-hmw-after.png` });
  const status = (await page.locator('.turn-status').innerText()).trim();
  const invalid = invalidOutputLines();
  const card = page.locator('.stage-card').first();
  const cardVisible = await card.isVisible().catch(() => false);
  summary.step1 = {
    saved,
    firstTextMs,
    savedMs,
    outgoingSeen,
    status,
    savedStudent: await savedStudent.count(),
    savedCoach: await savedCoach.count(),
    reply: saved ? (await savedCoach.first().innerText()).trim().slice(0, 500) : null,
    cardVisible,
    cardText: cardVisible ? (await card.innerText()).slice(0, 600) : null,
    invalidOutput: invalid,
  };
  before = afterAction('step1-hmw-turn', before);
  await page.screenshot({ path: `${SHOTS}/1-hmw-card.png` });

  if (!saved) {
    // The reply was lost: capture the field-level telemetry and stop spending.
    summary.stopped = 'step1 reply not saved';
  } else {
    // The confirmation card must show the student's work and the criteria first.
    expect(cardVisible, 'a move suggestion is shown').toBe(true);
    await expect(card).toContainText('Your work:');
    await expect(card).toContainText("What you're confirming");
    const move = card.getByRole('button', { name: /^Move to / });
    await expect(move).toBeVisible();

    // Step 2 — the student confirms the move (stage_checkpoint call).
    before = reserve('step2-move-confirm', 1);
    await move.click();
    await expect(page.locator('.path-toggle')).toContainText('2/5', { timeout: 240_000 });
    summary.step2 = {
      stageAfter: (await page.locator('.path-toggle').innerText()).replace(/\s+/g, ' ').trim(),
      savedStudent: await savedStudent.count(),
      savedCoach: await savedCoach.count(),
    };
    await page.screenshot({ path: `${SHOTS}/2-moved.png` });

    // Review Summary lists the confirmed decision.
    await page.locator('.path-toggle').click();
    const dialog = page.getByRole('dialog', { name: 'Review' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('tab', { name: 'Summary' }).click();
    const recaps = dialog.getByRole('list', { name: 'Confirmed stage decisions' });
    await expect(recaps).toBeVisible({ timeout: 60_000 });
    await expect(recaps.locator('.recap-entry')).toHaveCount(1, { timeout: 60_000 });
    summary.step2.recap = (await recaps.innerText()).replace(/\s+/g, ' ').trim().slice(0, 400);
    await page.screenshot({ path: `${SHOTS}/2-recap.png` });
    before = afterAction('step2-move-confirm', before);
  }

  const events = usageEvents();
  summary.totals = {
    calls: events.length,
    usd: Number(spentUsd(events).toFixed(5)),
    events: events.map((event) => ({
      kind: event.kind, role: event.role, success: event.success,
      input: event.input_tokens, output: event.output_tokens,
    })),
  };
  summary.invalidOutput = invalid;
  summary.consoleErrors = errors;
  summary.scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  writeFileSync(`${ROOT}/summary.json`, JSON.stringify(summary, null, 2));

  expect(events.length, 'billable calls stay inside the cap').toBeLessThanOrEqual(MAX_CALLS);
  expect(spentUsd(events), 'spend stays inside the cap').toBeLessThanOrEqual(CAP_USD);
  expect(errors, 'no unexpected console or page errors').toEqual([]);
  expect(summary.scrollWidth as number).toBeLessThanOrEqual(VIEWPORT.width);
});
