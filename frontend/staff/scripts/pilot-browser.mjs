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
 *   - a verified lecturer gets the shell, lazy reads and fresh (no-store) responses;
 *   - both research writes, the CSV export, the drill-down and the queue are 404;
 *   - the gate subrequest itself is not a public route;
 *   - `/streamlit/` still runs its own entitlement gate;
 *   - `/` sends a verified staff session to the gated pilot, while a student or
 *     a signed-out visitor keeps the student shell;
 *   - a staff browser holding only the refresh and hint cookies is renewed by
 *     the app's refresh route and still lands on the pilot.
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
const STUDENT_TOKEN = 'id-token-staff-preview-learner-c';
const REFRESH_COOKIE = process.env.COGNITO_REFRESH_COOKIE_NAME ?? 'co_design_refresh';
const HINT_COOKIE = process.env.COGNITO_SESSION_HINT_COOKIE_NAME ?? 'co_design_session';
const PILOT_CADDY = path.join(REPO, 'deploy/lecturer-pilot/Caddyfile');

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

try {
  await waitFor(`http://${HOST}:${API_PORT}/api/v1/ready`);
  await waitFor(`${ORIGIN}/api/v1/health`);

  const get = (path, headers = {}) => fetch(`${ORIGIN}${path}`, { headers, redirect: 'manual' });
  const cookies = (token) => ({ cookie: `${COOKIE}=${token}` });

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

  // 3. Read-only: writes, bulk export, drill-down and queue are not public.
  const blocked = [
    ['POST', '/api/v1/professor/research/reviews'],
    ['POST', '/api/v1/professor/research/adjudications'],
    ['GET', '/api/v1/professor/research/export.csv'],
    ['GET', '/api/v1/professor/research/queue'],
    ['GET', '/api/v1/professor/students/student/conversations/notebook'],
  ];
  for (const [method, target] of blocked) {
    const response = await fetch(`${ORIGIN}${target}`, { method, headers: cookies(LECTURER_TOKEN), redirect: 'manual' });
    assert.equal(response.status, 404, `${method} ${target} must be 404 at the pilot edge`);
  }
  const stillReadable = await get('/api/v1/professor/overview', cookies(LECTURER_TOKEN));
  assert.equal(stillReadable.status, 200, 'the allowlisted reads still work');
  const publicGate = await get('/api/v1/auth/staff-access');
  assert.equal(publicGate.status, 404, 'the gate subrequest is not a public route');
  report.checks.read_only = 'writes, export, drill-down, queue and gate are 404';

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
  for (const path of [
    '/api/v1/professor/critical-thinking',
    '/api/v1/professor/research/summary',
  ]) {
    const response = await get(path, cookies(LECTURER_TOKEN));
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get('cache-control'), 'no-store', `${path} must be no-store`);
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
  await browserPage.getByText('3 students').waitFor();
  const initial = [...reads];
  assert.deepEqual(initial, ['/api/v1/professor/overview', '/api/v1/professor/contributors']);
  await browserPage.getByRole('tab', { name: /Students/ }).click();
  await browserPage.getByRole('cell', { name: 'Synthetic Learner A' }).waitFor();
  assert.ok(reads.includes('/api/v1/professor/students'));
  assert.ok(reads.includes('/api/v1/professor/follow-up'));
  assert.equal(await browserPage.getByText('Synthetic data').count(), 0, 'live mode must not claim synthetic data');
  assert.deepEqual(errors, [], 'no console errors through the edge');
  for (const read of reads) {
    assert.ok(
      !read.includes('export.csv') && !read.includes('/research/'),
      `the pilot must not call ${read}`,
    );
  }
  await mkdir(SHOTS, { recursive: true });
  await browserPage.screenshot({ path: path.join(SHOTS, 'pilot-lecturer.png'), fullPage: true });
  report.shot = path.join(SHOTS, 'pilot-lecturer.png');

  // A staff browser that opens `/` must end on the pilot, not on Streamlit.
  const landingPage = await context.newPage();
  await landingPage.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await landingPage.getByText('Lecturer', { exact: true }).waitFor();
  assert.equal(new URL(landingPage.url()).pathname, '/lecturer/');
  await landingPage.close();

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
  const secondTab = await context.newPage();
  await secondTab.goto(`${ORIGIN}/lecturer/`, { waitUntil: 'domcontentloaded' });
  await secondTab.getByText('3 students').waitFor();
  const secondTabOverview = await fetch(`${ORIGIN}/api/v1/professor/overview`, {
    headers: cookies(LECTURER_TOKEN),
  });
  assert.deepEqual(
    (await secondTabOverview.json()).visit_comparison,
    edgeComparison,
    'a second tab keeps the same comparison',
  );
  await secondTab.close();

  report.checks.browser = `lecturer badge, ${reads.length} reads, no console errors`;
  await context.close();
  await browser.close();
} catch (error) {
  console.error(JSON.stringify({ edge: edge.log.join(''), api: api.log.join('') }, null, 2));
  throw error;
} finally {
  stopAll();
}

console.log(JSON.stringify(report, null, 2));
