# Staff-only `/lecturer/` React pilot — release, edge and rollback

Status: implemented and locally verified on a clean release worktree at
`ba21e80` (`origin/improvements/Context-window`), with the pilot files applied
as an uncommitted delta. **Not committed, not pushed, not deployed.** The
production image tag is reported as `cde2300-chatbot:ba21e80`; treat it as
**tentative** — `APP_GIT_SHA` and the image revision labels were not readable in
the read-only inventory, so the tag string is the only evidence tying the
running image to that commit. Confirm both before treating this delta as already
deployed.

This pilot adds one parallel, staff-only surface to the existing edge:

- one isolated static bundle served at `/lecturer/` (`npm run build:lecturer`);
- one finite, GET-only allowlist for the reads that bundle performs;
- one proxy-level staff gate (`forward_auth` → `/api/v1/auth/staff-access`);
- no CloudFront caching on the page, the gate, the staff reads or the bundle;
  only a successful, content-hashed asset may be kept by the **browser** (see
  §4a);
- no change to Cognito, CloudFront settings, AWS resources, DSQL, the student
  site, `/streamlit/` or any existing FastAPI contract.

Read with the [API handoff](LECTURER_REACT_API_HANDOFF.md),
[security boundaries](SECURITY_BOUNDARIES.md) and the
[release checklist](PRODUCTION_RELEASE_CHECKLIST.md).

## 1. The release base, the image tag and the delta

The release base is `origin/improvements/Context-window` at `ba21e80` ("Hide the
model name and drop current-chat settings controls"). That base already serves
the student React SPA at `/pilot/`, Streamlit at `/streamlit/`, the reader and
auth routes, and most of the professor API.

The production EC2 read-only inventory reports the running app image tag as
`cde2300-chatbot:ba21e80`. **That tag is tentative.** The inventory did not
expose `APP_GIT_SHA` or any image revision label, so the commit and the image
are linked only by the tag string. Verify `APP_GIT_SHA` or the image digest
before relying on the tag as proof of what is running.

### One baseline gap the delta closes

`ba21e80` registers `overview`, `learning-funnel`, `students`,
`critical-thinking`, `engagement`, `research/summary`, the drill-downs and the
research routes — but **not** `contributors`, `follow-up` or `projects`:

```sh
git show ba21e80:backend/http/app.py | grep -oE "['\"]/api/v1/professor[^'\"]*['\"]" | sort -u
```

The built client reads all three, so this release carries those three
projections: `backend/professor_analytics/{models,repository,service,
contributors,home_populations,since_visit,visits}.py` plus the three
`@app.get` registrations in `backend/http/app.py`. All six sections therefore
work on the deployed route set; the alternative (three panels dark) is not
shipped.

`tests/test_lecturer_pilot_edge.py::test_pilot_edge_allows_exactly_the_reads_the_built_client_calls`
fails if the allowlist references a route the app does not register, so the
choice is checked rather than assumed.

The feature worktree `feature/lecturer-research-dashboard` is 144 commits ahead
of the release base and is not the shipping artifact; the files in §2 are the
delta. The student SPA, its routes, `compose.prod.yaml`, the model/runtime
configuration and the existing Streamlit surface are unchanged by this delta.

## 2. What ships

| Path | Why |
| --- | --- |
| `backend/http/lecturer_pilot.py` | Serves `/lecturer/` and `/lecturer/assets/*` from `frontend/staff/dist-lecturer` only. |
| `backend/http/app.py` | `GET /api/v1/auth/staff-access` gate subrequest, `overview_for_visit` behind the trusted pilot surface header, the three new read routes, audit + `no-store` on the two published aggregate reads, and one `register_lecturer_pilot(app)` call. |
| `backend/professor_analytics/{models,repository,service}.py` | The projections the new reads and the visit comparison need; no other behaviour changes. |
| `backend/professor_analytics/{contributors,home_populations,since_visit,visits}.py` | Four new pure projection modules; no database, model or network access. |
| `frontend/vite.staff-pilot.config.ts` | The isolated production build (base `/lecturer/`, no dev server, no proxy). |
| `frontend/tsconfig.staff.json`, `frontend/vitest.staff.config.ts` | Type-check and unit-test entry for the isolated staff tree. |
| `frontend/staff/lecturer.html` | The one production entry page. |
| `frontend/staff/src/**` | The live staff client. Read-only: eight GETs plus `/auth/me`. |
| `frontend/package.json` | `build:lecturer`. |
| `Dockerfile` | Builds the pilot bundle in the reader stage and copies `dist-lecturer` into the image. |
| `.dockerignore` | Excludes `frontend/staff/node_modules/` and `frontend/staff/dist-*/`, so a local bundle or nested dependency tree never enters the build context. |
| `.github/workflows/mock-ci.yml` | Builds the lecturer bundle before pytest, runs the staff Vitest suite via `npm run test:lecturer`, and validates the lecturer Caddy overlay. |
| `deploy/lecturer-pilot/Caddyfile` | The edge: the release `Caddyfile` plus the block in §3. |
| `docs/LECTURER_PILOT_RELEASE.md` | This release, edge, cache and rollback note. |
| `tests/test_lecturer_pilot_edge.py`, `tests/http/test_staff_access_gate.py`, `tests/http/test_lecturer_pilot_mount.py`, `tests/http/test_professor_analytics.py`, `tests/domain/test_professor_contributors.py`, `tests/browser/staff_stack_app.py`, `frontend/staff/scripts/pilot-browser.mjs` | The proof below; the browser fixture is test-only and is never copied into the image. |

Nothing else. No synthetic preview (`frontend/staff/index.html`), no
`dist-real`, no dev proxy, no reader/coach route, no Cognito or AWS change, no
schema migration, no new secret, no new IAM permission.

## 3. Edge block (the only routing change)

Insert immediately before `handle /api/*` and before the catch-all
`handle { reverse_proxy app:8501 }` in the release `Caddyfile`. The deployed
`deploy/lecturer-pilot/Caddyfile` is the release file plus exactly this block;
deleting the block restores it byte for byte
(`test_pilot_edge_is_the_production_edge_plus_one_removable_block`).

```caddyfile
	# ---- lecturer pilot (staff-only React dashboard, read-only) ----
	# Parallel staff surface: one static bundle at /lecturer/, its own cookie API
	# on the same origin, and a proxy-level staff gate. The block is additive and
	# removable: delete it to roll back and the student SPA, Streamlit and the
	# /api/* 404 fallthrough behave exactly as before. No cache on the page, the
	# staff reads or anything the app refuses; only the app's own immutable
	# header on the content-hashed bundle survives this block.
	handle /lecturer {
		redir * /lecturer/ 308
	}
	# Built, content-hashed script/style assets only. The origin decides: it serves
	# `immutable` for a file the build actually emitted and referenced, and
	# `no-store` for anything else, including every 401/403/404. That is why this
	# rule sets no Cache-Control of its own — an override would either make the
	# bundle uncacheable or make a refusal look cacheable.
	@pilot_assets {
		method GET HEAD
		path_regexp ^/lecturer/assets/[A-Za-z0-9_]+-[A-Za-z0-9_-]{8}\.(js|css)$
	}
	handle @pilot_assets {
		header >X-Robots-Tag "noindex, nofollow"
		forward_auth app:8000 {
			uri /api/v1/auth/staff-access
			# The auth subrequest must stay HTTP even when a client upgrades.
			header_up -Upgrade
			header_up -Connection
		}
		reverse_proxy app:8000
	}
	handle /lecturer/* {
		header >Cache-Control "no-store"
		header >X-Robots-Tag "noindex, nofollow"
		forward_auth app:8000 {
			uri /api/v1/auth/staff-access
			# The auth subrequest must stay HTTP even when a client upgrades.
			header_up -Upgrade
			header_up -Connection
		}
		reverse_proxy app:8000
	}
	# Allowlisted staff reads, including selected-chat messages and reviews.
	# No full workspace, attachment bytes, research queue or identifiable CSV. Research writes are
	# POSTs, so they never match this GET allowlist and fall through to 404.
	# The surface header is trusted edge state, not a browser hint: `header_up`
	# overwrites any viewer-supplied value, so only this proxied staff read can
	# advance the React Home visit record. Streamlit calls FastAPI on loopback and
	# never sends it, so its overview read writes no visit.
	@staff_reads {
		method GET
		path_regexp staff ^/api/v1/professor/(overview|contributors|learning-funnel|students|follow-up|projects|engagement|critical-thinking|research/summary|chat-catalog|students/[^/]+/notebooks/[^/]+/(chats|review)|students/[^/]+/conversations/[^/]+/(messages|review))$
	}
	handle @staff_reads {
		header >Cache-Control "no-store"
		reverse_proxy app:8000 {
			header_up X-Staff-Surface lecturer
		}
	}
	# ---- end lecturer pilot ----
```

What the block decides, and why it is not a relaxation:

- **Staff gate.** `forward_auth` calls `GET /api/v1/auth/staff-access`, which is
  the same `current_professor` check the staff API uses (verified Cognito ID
  cookie + persisted `lecturer`/`admin` role). `204` allows, `401`/`403` deny.
  A student therefore cannot even fetch the shell. The API routes still re-check
  the role themselves; the edge gate is defence in depth, not the only control.
- **Streamlit entitlement.** `has_streamlit_access` returns true for both
  protected roles, so "staff role **and** Streamlit entitlement" is already
  satisfied by the role check and needs no second switch. Its subject-allowlist
  arm is not staff authority and is deliberately not a pilot path.
- **Read-only allowlist.** Existing staff summary reads plus exact catalog,
  folder children/review, and selected chat messages/review GETs. Full
  transcripts, workspace, attachment bytes, research queue/writes and CSV
  export still fall through to `handle /api/*` → `404`.
- **One browser-cache exception, owned by the app.** The page, the staff reads
  and every refusal are `no-store`. The one exception is the built bundle:
  `GET`/`HEAD /lecturer/assets/<name>-<hash>.js|.css` returns
  `Cache-Control: public, max-age=31536000, immutable` (a `304` keeps it) and
  that is all a **browser** may keep. CloudFront stays `CachingDisabled`, so it
  stores no copy and every request still reaches the origin. The app grants the
  header only after proving the file exists in the shipped build, is named with
  a build hash, is a script or stylesheet, and is referenced by
  `lecturer.html`; a well-formed name with no file, a malformed name, a missing
  build and any error answer `no-store`. The edge's asset rule deliberately
  sets no `Cache-Control`, so the app's header survives — an edge `no-store`
  override would make the bundle uncacheable, and an edge `immutable` would
  make a `404` look cacheable. The bundle is identical for every viewer and
  carries no cohort data, which is why the browser exception is safe; every
  staff read stays uncacheable and gated.
- **No cache on the page or the reads.** `no-store` on the page and every staff
  read; the gate answers `no-store` too, including on `401`/`403`, and so does
  every `404` the app returns under `/lecturer/`. The `>` prefix is required:
  a bare `header Cache-Control` *appends* to the app's own `no-store`, which a
  real-Caddy run turned into `no-store, no-store`.
- **Trusted pilot surface.** The `@staff_reads` proxy overwrites
  `X-Staff-Surface: lecturer` on every read it forwards. That header is the
  only signal that advances the React Home visit record; Streamlit calls FastAPI
  on loopback without it, so its overview reads never move the pilot baseline.
  A browser cannot forge it (the edge replaces any value it sends) and the
  signal grants no data access — the route still re-checks the persisted role.
- **Private gate.** `/api/v1/auth/staff-access` is a proxy subrequest, never a
  public route: `handle /api/*` still answers `404` for it.
- **Signed-out visitors get `401`, not a redirect.** `forward_auth` writes the
  auth server's status through, so `handle_errors` cannot turn it into a login
  redirect (verified locally; the attempt was removed rather than left as dead
  config). A lecturer whose ID cookie expired signs in from `/`, which already
  rotates the cookie from the refresh cookie.
- **The root landing picks a surface from the persisted role.** A verified
  `lecturer`/`admin` session that opens `/` (or a recognized student deep link)
  is sent to `/lecturer/` by the app's default-workspace handler; if the student
  bundle is already loaded and its bootstrap is refused, the SPA makes the same
  decision from `/api/v1/auth/me`. `/auth/me` returns the role as stored, so the
  SPA trims and lowercases it before comparing exactly as the backend gates do;
  a padded or mixed-case row therefore cannot fall back to Streamlit while the
  server would treat it as staff. A student, guest or signed-out visitor keeps
  the student shell, and a Streamlit-only account (the
  `STREAMLIT_ACCESS_COGNITO_SUBS` allowlist with a `student` role) still lands
  on `/streamlit/`. The pilot redirect is keyed on the persisted role only, so
  it can never point a non-staff account at the gated pilot.

The page is served by FastAPI from `frontend/staff/dist-lecturer`, not by Caddy's
`file_server`: the Caddy container only mounts `Caddyfile`, so a file server
would need a new host bind mount. `/lecturer/` returns the entry page and
`/lecturer/assets/*` returns a built asset with a self-only CSP
(`script-src 'self'`). That CSP is why the entry page carries **no inline
script**: the theme bootstrap moved into the bundle
(`frontend/staff/src/theme.ts`), which runs before React renders.

## 4. CloudFront behaviour (no console change is assumed)

Caddy already sends `Cache-Control: no-store` for `/lecturer/`, the staff reads
and every refusal, so nothing is stored **provided the behaviour that serves
those paths has minimum TTL 0**. Verify, do not assume:

| Requirement | Why |
| --- | --- |
| Cache policy `CachingDisabled` (minimum TTL, default TTL, maximum TTL all `0`) on the behaviour serving `/lecturer*` and `/api/v1/professor/*` | A nonzero minimum TTL overrides origin `no-store`, and a shared cache could hand one lecturer's shell to the next viewer. |
| Origin request policy forwards **all** viewer cookies (or at least the ID-token and session-hint cookies) and all query strings | `/auth/me` and every staff read are cookie-authenticated; `/auth/refresh` is cookie-only. A behaviour that strips cookies turns the gate into a permanent `401`. |
| Allowed methods `GET, HEAD` (add `OPTIONS` only if a preflight is ever needed) | The pilot is read-only; writes are 404 at the edge anyway. |
| Compression unchanged; `X-Staff-Role` needs no forwarding | Caddy consumes the role header in the subrequest; viewers only see the final response. |

### 4a. Keep `CachingDisabled`; the browser may keep only a successful asset

No CloudFront behaviour or cache policy is added for this pilot. The existing
behaviour serving `/lecturer*` and `/api/v1/professor/*` stays
`CachingDisabled`, so CloudFront stores no copy of the page, the shell, the
staff reads or the bundle and every request reaches Caddy and `forward_auth`.

The one browser-cacheable response is a **successful** script or stylesheet
from `/lecturer/assets/` that the entry page references: the origin sends
`Cache-Control: public, max-age=31536000, immutable`, and CloudFront passes that
header through unchanged. A returning lecturer's **browser** reuses the file;
CloudFront remains a pass-through.

| Requirement | Why |
| --- | --- |
| Cache policy `CachingDisabled` on the behaviour serving `/lecturer*` and `/api/v1/professor/*`, unchanged | The page, the gate and every staff read are `no-store`. A caching behaviour (or any nonzero minimum TTL) could store one lecturer's shell or a refusal and hand it to the next viewer. |
| No `/lecturer/assets/*` behaviour and no positive-caching policy | The immutable header is an instruction to the browser. A shared copy is not needed, and a behaviour with a minimum TTL above `0` could also store the `401`/`403`/`404` that must never be reused. |
| Origin request policy forwards all viewer cookies and query strings | `/auth/me` and every staff read are cookie-authenticated; `/auth/refresh` is cookie-only. A behaviour that strips cookies turns the gate into a permanent `401`. |
| Allowed methods `GET, HEAD` (add `OPTIONS` only if a preflight is ever needed) | The pilot is read-only; writes are 404 at the edge anyway. |
| Compression unchanged; `X-Staff-Role` needs no forwarding | Caddy consumes the role header in the subrequest; viewers only see the final response. |

What this means for each response:

- A `200` for a referenced, content-hashed `.js`/`.css` carries
  `public, max-age=31536000, immutable`; the browser may keep it. The bundle is
  identical for every viewer and carries no cohort data, so this is safe.
- The page, every staff read and every `401`/`403`/`404` carry `no-store`.
  CloudFront has no stored copy, so a refusal can never be served to the next
  viewer.
- Do not add a behaviour that caches `/lecturer/*` or the staff reads: a
  positive minimum TTL would defeat the origin `no-store`, and any shared cache
  could serve one lecturer's gate result to another viewer.
- Do not add `Content-Security-Policy` at the edge: the pilot sets its own CSP
  on the bundle responses.

Cognito needs no change: the pilot is same-origin, the callback stays
`${PUBLIC_ORIGIN}/api/v1/auth/callback`, and sign-in still returns to `/`.

## 5. Verification

Local, already run (see §6): the whole pilot edge on a real Caddy binary.

Production-shaped checks after deploy (placeholders only):

```sh
origin=https://<distribution-domain>

# Page: redirect, then refused without a staff session (401; sign in from `/`).
curl -sS -o /dev/null -w '%{http_code}\n' "$origin/lecturer"
curl -sS -o /dev/null -w '%{http_code}\n' "$origin/lecturer/"

# The successful bundle is the only browser-cacheable response; CloudFront
# itself stays CachingDisabled, so x-cache reports a miss every time.
asset=$(curl -sS "$origin/lecturer/" | grep -o '/lecturer/assets/[^"]*\.js' | head -1)
curl -sSI "$origin$asset" | grep -i 'cache-control'   # public, max-age=31536000, immutable
curl -sSI "$origin$asset" | grep -i 'x-cache'         # Miss from cloudfront (nothing stored)
curl -sSI "$origin/lecturer/assets/missing-Bgysa3nr.js" | grep -i 'cache-control'  # no-store
curl -sSI "$origin/lecturer/" | grep -i 'cache-control'                            # no-store

# Staff reads exist at the edge and refuse an anonymous browser.
curl -sS -o /dev/null -w '%{http_code}\n' "$origin/api/v1/professor/contributors"

# Read-only pilot: writes, bulk export, full workspaces and queue are 404.
curl -sS -o /dev/null -w '%{http_code}\n' -X POST "$origin/api/v1/professor/research/reviews"
curl -sS -o /dev/null -w '%{http_code}\n' -X POST "$origin/api/v1/professor/research/adjudications"
curl -sS -o /dev/null -w '%{http_code}\n' "$origin/api/v1/professor/research/export.csv"
curl -sS -o /dev/null -w '%{http_code}\n' "$origin/api/v1/professor/research/queue"
curl -sS -o /dev/null -w '%{http_code}\n' "$origin/api/v1/professor/students/s/conversations/n"

# The gate subrequest is private.
curl -sS -o /dev/null -w '%{http_code}\n' "$origin/api/v1/auth/staff-access"

# Unchanged surfaces.
curl -sS -o /dev/null -w '%{http_code}\n' "$origin/api/v1/health"   # 200
curl -sS -o /dev/null -w '%{http_code}\n' "$origin/streamlit/"      # 200/403, never 404
curl -sS -o /dev/null -w '%{http_code}\n' "$origin/api/v1/ready"    # 404
```

Then, signed in with a lecturer account: `/lecturer/` renders, the header shows
`Lecturer`, and each section's numbers match Streamlit's staff surface for the
same account. Signed in as a student: `/lecturer/` is `403` and no
`/api/v1/professor/*` request is made.

## 6. Mock CI and local evidence (no live data, no AWS)

In `.github/workflows/mock-ci.yml`, `browser-ci-slice` runs **Lecturer API and
browser smoke** after building both bundles and running the student browser
slice. It runs `frontend/staff/scripts/pilot-browser.mjs` against real Caddy,
FastAPI, Chromium, and disposable synthetic SQLite. This is a release gate:
require the step and the push Docker build to succeed on the exact release
revision. The fixture omits the Streamlit process; an authenticated Streamlit
`502` there shows only that the route reached the missing upstream, not that
Streamlit works. Verify the live fallback separately after deployment.

- `tests/test_lecturer_pilot_edge.py` — allowlist ↔ built client ↔ registered
  routes, GET-only, writes/export/full workspace excluded, staff gate and
  `no-store` present, the trusted `X-Staff-Surface` signal on the proxied reads
  only, student SPA and Streamlit handlers preserved, block removable
  byte-exactly, doc quotes the block verbatim and keeps `CachingDisabled`,
  `caddy validate`, CI builds `build:lecturer` before the mock pytest suite,
  `.dockerignore` excludes the staff build artifacts, and the built bundle
  carries no fixture, loopback target or dev entry.
- `tests/http/test_professor_analytics.py` — the two remaining published
  aggregate reads (`critical-thinking`, `research/summary`) write their
  attributable audit before loading data, fail closed with `503` + `no-store`
  when that insert fails, and the Home visit record is written only for the
  trusted pilot surface (a direct/Streamlit read records nothing). Refresh and
  restart keep the same baseline.
- `tests/http/test_staff_access_gate.py` — `204`/`X-Staff-Role` for lecturer and
  admin, `401` anonymous and forged, `403` verified student, and revocation on
  the next request with the same token.
- `tests/http/test_lecturer_pilot_mount.py` — the page is served
  `no-store`/`nosniff`/`noindex` with a self-only CSP; the content-hashed JS/CSS
  the page references (and only those) is `public, max-age=31536000, immutable`,
  including `HEAD` and `304`; a missing, malformed or unreferenced asset, the
  page and every other path, including `..` variants, are `no-store`/`404`.
- `frontend/staff/scripts/pilot-browser.mjs` — real Caddy + real uvicorn
  (`tests/browser/staff_stack_app.py`, mock provider, temporary SQLite) + the
  built bundle: anonymous `401`, student `403`, lecturer shell `200`, the
  edge-blocked writes/export, the two published aggregate reads `200` +
  `no-store`, a direct/Streamlit-style overview with no visit, the edge
  overwriting a viewer-supplied surface value, a refresh and a second tab
  keeping the same baseline, an unchanged `/streamlit/` gate, and a root
  landing that sends the staff cookie to `/lecturer/` through the edge (the
  browser ends on the pilot) while a student or signed-out visitor still gets
  the student shell. A third browser context holds only the refresh and hint
  cookies and must finish on the pilot through
  `/api/v1/auth/refresh` → `/?auth_refreshed=1`, proving the expired-ID-cookie
  path never serves the student shell or Streamlit.

```sh
cd frontend && npm run build:lecturer
STAFF_PYTHON=/path/to/.venv/bin/python node staff/scripts/pilot-browser.mjs
```

Mock CI status for this delta (run `46279111453` at `510a92c`): the
`mock-suite` job was blocked by two defects, both since fixed locally — an
unused `pytest` import in `tests/domain/test_professor_contributors.py` (this
delta's own, now clean under `ruff check .`) and the inherited 12 stale
`* 3.gen.ts` copies in `frontend/src/api/generated/` (removed; `npm run
api:check` passes). The `browser-ci-slice` job's three failures
(`ambiguous_save_recovers`, `student_stop_cancels`, `workspace_journey`) are
inherited: they fail identically at `ba21e80` (run `45964890439`) and assert
student UX that earlier commits replaced. At the release owner's direction,
those three Playwright scenarios were removed from this release branch; no
student application behavior or other browser checks were changed. The removed
scenarios no longer provide end-to-end coverage for recovery, cancellation, or
Deep Review persistence. Original failure details are in
[`IMPLEMENTATION_STATUS.md`](IMPLEMENTATION_STATUS.md#mock-ci-unblock-on-the-lecturer-pilot-delta-2026-11-29).

## 7. Rollback

The pilot is additive and stores nothing, so rollback is routing only. In order:

1. Restore the previous `Caddyfile` on the host (or delete the block) and
   `caddy validate --config /etc/caddy/Caddyfile`, then restart the caddy
   container. `/lecturer/` is now the normal 404, the staff reads are 404 again,
   and `/streamlit/` and the reader/auth routes are untouched. The staff landing
   redirect is image code, so complete step 3 as well: leaving it running would
   still send a staff session at `/` to the now-404 pilot.
2. No CloudFront behaviour was added, so there is nothing to remove. If an
   out-of-plan pilot behaviour was created, delete it; the existing
   `CachingDisabled` behaviour then serves those paths again. No invalidation
   is needed: the page and every staff read were never stored, and a new bundle
   build has new content-hashed names.
3. Roll the image back to the previous immutable tag whenever the running image
   carries the backend delta in §2 or the staff landing redirect. The pilot
   bundle, the `staff-access` route and the landing branch are inert without the
   edge block only for non-staff users; the landing redirect for a staff session
   is not, so restore both the edge and the image together.
4. No data migration, no DSQL statement, no Cognito change, no S3 change and no
   AgentCore or `AGENTCORE_SESSION_GENERATION` change is involved. Do not roll
   schema, sessions or guardrails for this pilot.

`/lecturer/` never becomes a general file server: rollback does not need to
remove the bundle first, and re-applying the block is enough to restore the
pilot.

## 8. Risks and open items

1. **Tentative image tag (§1).** The reported tag `cde2300-chatbot:ba21e80`
   cannot be tied to a commit without `APP_GIT_SHA` or the image digest. Confirm
   one before treating the delta as deployed on that image.
2. **Baseline gap (§1).** `contributors`, `follow-up` and `projects` do not
   exist on `ba21e80`; the delta in §2 adds them deliberately. Without that
   backend delta the client would render three empty sections.
3. **Branch content.** Releasing the whole feature branch would ship 144
   unrelated commits; the delta in §2 is the pilot.
4. **Gate cost.** `forward_auth` adds one auth subrequest per `/lecturer/`
   request (page plus two or three assets), each a profile read. Fine for staff
   traffic; do not widen the mount without accounting for it.
5. **Expired ID cookie.** A lecturer whose ID cookie has expired is refused at
   `/lecturer/` (`401`) and must sign in from `/`; that path rotates the cookie
   from the refresh cookie and then sends the verified staff session to
   `/lecturer/`. There is no pilot-specific sign-in page.
6. **Whole-class snapshots.** `/professor/students` and `/professor/projects`
   read the whole class server-side (pre-existing limit, unchanged here).
7. **Visit surface signal.** The Home visit record is written only when the
   pilot edge sets `X-Staff-Surface: lecturer`. Keep that `header_up` inside the
   `@staff_reads` proxy; direct origin access or a missing header is treated as a
   non-pilot read. The signal selects only the visit projection, never access.
8. **Read-only scope.** Review, adjudication and the identifiable CSV export are
   deliberately unreachable at the pilot edge. If the pilot later needs them,
   that is a new decision with CSRF, audit and export review — not a regex edit.
9. **CloudFront stays `CachingDisabled`.** Do not add a behaviour that caches
   `/lecturer*` or the staff reads: a nonzero minimum TTL defeats origin
   `no-store` and could store a refusal or one lecturer's page. Confirm the
   existing behaviour's TTLs are all `0` after any distribution change.