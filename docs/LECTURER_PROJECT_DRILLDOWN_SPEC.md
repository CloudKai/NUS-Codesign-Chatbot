# Lecturer project drill-down (#38–#40)

> Historical UI spec: the lecturer pilot now uses **Chats & notebooks** and a
> **No. of chats** roster link instead of the flat Projects tab. A chat counts
> after a saved learner prompt, including guests and lecture questions. The
> Home **Projects** metric remains distinct: it counts qualifying project
> notebooks from registered learners and guests, as explicitly approved.
> Guest work does not increase registered-account or sign-up counts. The
> legacy Projects API and its model remain for compatibility, but the pilot
> does not use the flat Projects panel.

Approved brief for the React lecturer dashboard: a project count per roster row,
a click-through from that count to the Projects tab filtered to one exact owner,
and an owner column with a clearable user filter. Tracked by GitHub issues #38
(data contract), #39 (roster counts) and #40 (Projects owners and filter). This
document is the specification only; no implementation or deployment is included.

## Problem Statement

A lecturer opens the Students roster and can see who is active, but not how much
project work each student or guest has saved. The Projects tab lists projects
with a title, stage and saved date, but not who owns them, so a lecturer cannot
tell whose work a row is. There is no way to move from a person to their
projects: the roster and the project list are two unconnected views, and the
only identifier present in the project row is an internal owner id that is not
the identity the roster shows.

Guests make this worse. Learners may use the pilot without an account, so some
real project work belongs to guest-owned notebooks. Those notebooks are missing
from the project list entirely, which makes the lecturer's view of the class's
project work incomplete, while the roster already lists the same guests under
pseudonyms. A lecturer therefore cannot answer "what has this person actually
built?" for a guest at all, and cannot answer it for a student without reading
every project row.

## Solution

Each Students/Guest roster row gains a **No. of projects** count that links to
the Projects tab filtered to that exact person. The Projects tab gains a **User**
column showing each project's lecturer-safe display name and whether the owner is
a Student or a Guest, and shows a visible filter chip while it is scoped to one
person, with a **Clear user filter** action that returns to the first page of the
full, newest-first project list.

Project counts and the Projects list both come from one definition: distinct
notebooks with saved, non-error student project work on the active conversation
branch. Registered and guest-owned notebooks both qualify, because learners may
not have accounts. Guests keep their existing opaque pseudonyms; nothing new is
counted as a person, a sign-up or a cohort member.

## User Stories

1. As a lecturer, I want to see a project count on every roster row, so that I can judge who has saved project work without opening each person.
2. As a lecturer, I want the count to be zero rather than blank for someone with no project work, so that "no projects" is visible instead of ambiguous.
3. As a lecturer, I want the count to be a number of distinct projects, not a number of chats or messages, so that a team with several chats on one notebook is not counted twice.
4. As a lecturer, I want to click a count and land on the Projects tab already filtered to that person, so that I can move from "who" to "what" in one action.
5. As a lecturer, I want the filter to use the person's stable identity rather than their name, so that two students with the same name open different results.
6. As a lecturer, I want the count to equal the number of results in the filtered Projects list, so that the number I clicked is the number I see.
7. As a lecturer, I want that equality to hold when the person's projects span more than one page, so that the count is not just the visible page.
8. As a lecturer, I want to see each project's owner in the Projects table, so that I can tell whose work a row is without cross-referencing ids.
9. As a lecturer, I want the owner column to say Student or Guest, so that I read guest work correctly instead of assuming every row is an account holder.
10. As a lecturer, I want guest projects to appear in the Projects list under the same saved-work rule as student projects, so that the class view is complete even though some learners never signed up.
11. As a lecturer, I want guest owners to appear under the existing pseudonym, so that I can discuss their work without seeing or storing a raw guest identifier.
12. As a lecturer, I want the Home project count to include the same qualifying guest-owned notebooks, so that Home and Projects do not disagree about how much project work exists.
13. As a lecturer, I want the Home coverage note to say what the project count now includes, so that I am not reading a silently changed definition.
14. As a lecturer, I want a visible filter chip showing the person's name and type while Projects is scoped, so that I always know why the list is short.
15. As a lecturer, I want to clear the filter and get the full list from the first page, so that I can return to the class view without leaving the tab.
16. As a lecturer, I want clearing the filter to also drop any local search I had typed, so that the list is not silently narrowed after the reset.
17. As a lecturer, I want clicking a different person's count to replace the filter rather than stack a second one, so that the state stays one filter deep.
18. As a lecturer, I want opening Projects directly from the navigation to start unfiltered, so that the tab has a predictable default.
19. As a lecturer, I want projects ordered by most recent saved contribution across all pages, so that the first row is genuinely the most recently active project in the class.
20. As a lecturer, I want projects with no recorded saved time to sit last rather than at the top, so that unknown recency does not outrank known recency.
21. As a lecturer, I want equal saved times ordered deterministically, so that the same data always produces the same page.
22. As a keyboard user, I want each project count to be reachable and activatable, so that I can drill down without a mouse.
23. As a screen-reader user, I want each count to have a name such as "View 3 projects for Alex", so that the control is understandable out of context.
24. As a screen-reader user, I want the active user filter and its Clear action to have accessible names, so that I can tell the list is scoped and undo it.
25. As a lecturer, I want a clear empty state when a person has zero projects, so that landing on an empty filtered list does not look like a failure.
26. As a lecturer, I want a clear empty state when a project search matches nothing, so that I can distinguish "no match" from "no data".
27. As a lecturer, I want loading and error states on the filtered Projects read, so that a slow or failed read is visible and retryable.
28. As a lecturer, I want the existing roster search and follow-up controls to keep working, so that adding a column does not disturb how I triage.
29. As a lecturer, I want the roster's follow-up worklist, participation and research views unchanged, so that this change does not move unrelated numbers.
30. As a lecturer, I want the Home visit comparison and since-last-visit event counts unchanged, so that the only Home change is the project population definition I asked for.
31. As a lecturer, I want the navigation count on Projects to stay the whole-class total rather than the filtered total, so that the menu does not lie about cohort size.
32. As a lecturer, I want the filter to survive a tab switch away and back, so that I do not lose my place mid-review.
33. As a lecturer, I want the filter cleared rather than applied when I reload the dashboard, so that a stale scope never hides work.
34. As a staff member, I want these reads to stay behind the existing staff gate, so that no student or anonymous visitor can enumerate the roster or the project list.
35. As a lecturer, I want each filtered read to be audited like the existing project read, so that identifiable access stays traceable.
36. As a privacy reviewer, I want no raw guest owner id, session id or cookie value in any response or audit row for guest projects, so that guest anonymity is preserved.
37. As a privacy reviewer, I want guest projects never to increase a people or sign-up count, so that guest work is not reclassified as a registered account.
38. As a student, I want the student workspace and its project experience untouched, so that a staff-only change never reaches my UI.
39. As a developer, I want counts and list rows to share one projection, so that the count can never drift from the filtered list.
40. As a developer, I want the owner filter to match on the same public identity the roster returns, so that there is no second identity namespace to keep in sync.
41. As a developer, I want the owner filter applied on the server before pagination, so that a person whose projects span pages still gets a correct count and page.
42. As a developer, I want the additive contract to be parseable strictly in the staff bundle, so that a stale bundle shows an error instead of a fabricated zero.

## Implementation Decisions

### One shared project projection

All project qualification, owner identity, filtering, ordering and counting live
in one pure projection already owned by the lecturer analytics layer
(`professor_analytics.contributors.project_page` and its saved-work predicate).
The per-owner counts are produced by grouping that projection by owner; there is
no second SQL query and no second copy of the rule.

Qualifying project set: one row per notebook, owned by a registered student
account **or** an unclaimed guest owner, with at least one saved, non-error,
student-authored turn on the active conversation branch whose stored intent is
not `lecture_help`. A turn whose intent metadata is absent or unreadable stays
counted as project work, as today. Staff roles, the local demo owner and owners
the class-row query already excludes stay excluded. Notebook identity is the
canonical unit, so several chats on one notebook are one project.

Owner identity for every project row is the existing lecturer-safe projection
(`project_student_identity` / `guest_public_id`): registered owners keep their
current id and display name; guests get the existing `guest_<20 hex>` public id
and `Guest <suffix>` pseudonym. No raw `guest:` identifier, cookie or session
value may appear in a response or an audit filter.

### Additive API contract

`GET /api/v1/professor/students` — response rows gain one required field:

```text
StudentListItem
  project_count: int = 0    // distinct qualifying project notebooks owned by this row
```

Definition: exactly the `total` that
`GET /api/v1/professor/projects?owner_id=<this row's id>` returns. Zero is a
verified answer, not a default for "unknown". Rows remain keyed by the public
identity already returned as `id`.

`GET /api/v1/professor/projects` — one new optional query parameter, additive row
fields, and one clarified value:

```text
query
  search: str = ""            // unchanged
  page: int = 1               // unchanged
  page_size: int = 25         // unchanged, still capped server-side
  owner_id: str | None = None // exact public owner identity; new

ProjectRow
  notebook_id: str            // unchanged
  title: str                  // unchanged
  current_stage: str          // unchanged
  last_saved_contribution: str | None
  owner_student_id: str       // now always the lecturer-safe public identity
  owner_name: str             // new, staff-safe display name
  owner_type: "student" | "guest"   // new
```

`owner_id` matching is exact string equality against the projected public id —
never a display name, never a substring, never the internal owner id. It is
applied before ordering and pagination, so `total` is the full filtered count.
An unknown or empty-match id is a normal `200` with `rows: []`, `total: 0`,
`page: 1`, `page_count: 1`; it is not a 404 and not an error.

Ordering (full set and filtered set alike): `last_saved_contribution`
descending; rows without a parsable timestamp last; ties broken by lowercased
title, then notebook id. Ordering is computed on the whole qualifying set before
slicing, so page one is globally newest-first.

No new route, no new response envelope, no removed or renamed field. Existing
consumers of `owner_student_id` keep working; only guest rows change value, and
those rows did not previously exist.

### Home population

`populations.saved_project_notebooks` becomes the same qualifying-set total as
the unfiltered Projects `total` (registered **and** guest-owned notebooks).
`populations.coverage` is updated to disclose that: registered and guest-owned
notebooks with saved project work, guest workspaces are not people, and missing
data is unknown rather than zero. `registered_accounts`, `guest_workspaces`,
the visit comparison and every `since_last_visit` count are unchanged; research
and contributor metrics remain registered-only.

### Roster UI (Students)

- Keep the existing roster table, search, sort and follow-up controls, and the
  follow-up worklist.
- Add a **No. of projects** column between the existing turn count and
  last-active columns.
- Each cell is a native button showing the count (including `0`), with an
  accessible name `View N projects for <display name>`; the visible display
  name is also the label used in the Projects filter chip.
- Activating a button switches the shell to the Projects tab and sets the
  project owner filter to that row's `{id, name, type}`.
- Counts come from the roster payload only; the roster does not load project
  rows to render them.

### Projects UI

- Add a **User** column between Project and Stage showing `owner_name` plus a
  Student or Guest tag derived from `owner_type`.
- While a filter is set, show a chip reading `<name> · Student|Guest` and an
  accessible **Clear user filter** button; the chip is the only filter surface.
- Activating a different count replaces the filter (single filter, never a
  stack).
- Changing or clearing the filter resets the panel's local title search and the
  page to one, and triggers a fresh server read.
- Clearing keeps the Projects tab active and returns the unfiltered page-one
  list; opening Projects from the navigation starts unfiltered; switching tabs
  preserves an active filter in shell state.
- Empty copy distinguishes: no filter and no data ("No projects with saved work
  yet."), filtered empty ("No saved projects for <name>."), and no search match.
- Loading and error states reuse the existing section status chrome with retry.
- The client still enforces newest-first ordering for the loaded page, but the
  server's global order is the source of truth.

### Shared wiring (integration owner)

- `StaffClient.projects` takes an optional owner id and the transport builds the
  query string with `encodeURIComponent`; the route allow-list stays explicit.
- The section loader keys the projects result by its owner filter, so a filtered
  and an unfiltered read are distinct cached results, a filter change forces a
  new audited read, and `retry` still clears only the key it names.
- The staff adapters parse `owner_name` and `owner_type` strictly (unknown
  `owner_type` is a contract error) and parse `project_count` as a required
  integer rather than defaulting it, so a stale bundle cannot show a fabricated
  zero.
- Shell state holds `{id, name, type} | null`; it survives tab switches, is not
  persisted across reloads, and is cleared by the clear action.
- The navigation badge keeps the unfiltered Projects total.
- The synthetic client and shared test payloads gain the additive fields so both
  preview and test fixtures stay valid.

### Compatibility and rollback

No schema change, no migration, no new table and no new route. The backend and
the `/lecturer/` bundle ship together in one image, so there is no expected
cross-version window; strict adapter parsing surfaces a mismatch as an explicit
error. Rollback is a code revert; persisted data is untouched either way.

## Testing Decisions

A good test asserts only externally observable behaviour: the HTTP JSON for the
two staff routes, and rendered, accessible output for the panels driven through
a fake staff client. Tests must not assert private helpers, SQL text, component
internals or CSS. Every guest assertion must also assert the absence of a raw
`guest:` identifier.

### Seams (existing, highest first)

1. **Pure projection seam** — the project projection and its per-owner counts are
   exercised directly through the existing pure-projection tests
   (`tests/domain/test_professor_contributors.py`). This is the single behaviour
   seam: qualification, guest inclusion, counting, filtering, ordering and the
   Home population total are all proven here. Prior art: the existing
   `project_page` cases in that file.
2. **HTTP contract seam** — the existing professor analytics route tests
   (`tests/http/test_professor_analytics.py`) prove the additive payloads, the
   owner filter applied before pagination, the `200` zero-match case, staff-only
   access, audit filters and no-store behaviour, plus the unchanged research and
   contributor endpoints. Prior art: the existing projects/students cases there.
3. **Panel seam** — `frontend/staff/src/App.test.tsx` and
   `frontend/staff/src/panels/tabs.test.tsx` render the real panels through a
   fake `StaffClient`, which is where accessible names, the count-to-tab
   navigation, distinct same-name users, the filter chip and the clear reset are
   asserted. Prior art: existing roster search, sort and follow-up cases.
4. **Bundle contract seam** — `frontend/staff/src/api/httpClient.test.ts` proves
   the query string, the strict additive-field parsing and the rejection of an
   unknown owner type. Prior art: existing transport/adaptor tests.
5. **End-to-end seam** — the disposable staff pilot stack
   (`tests/browser/staff_stack_app.py` seeding plus
   `frontend/staff/scripts/pilot-browser.mjs` driving the built bundle through
   the real Caddy edge) proves Students → count → filtered Projects → clear →
   full newest-first list with a guest row present.

### Cases to cover

- Zero project counts appear for rows with no qualifying work.
- Two owners with the same display name produce different counts, different
  filtered lists and different owners in their rows.
- Multiple chats on one notebook count once; notebook identity wins.
- `lecture_help` turns, error turns, superseded turns and coach turns do not
  qualify; unreadable intent metadata still qualifies.
- Guest-owned notebooks qualify and surface under the existing pseudonym; no raw
  guest identifier is present anywhere in the payload or audit filter.
- A per-owner count equals the filtered `total` when that total exceeds
  `page_size`, and page-one rows of the filtered list are a subset of the
  globally ordered list.
- Ordering: newest first, missing timestamps last, ties deterministic across two
  runs.
- Unknown owner id returns an empty `200`; a non-staff caller still gets `403`;
  every staff read remains no-store and audited.
- Home `saved_project_notebooks` equals the unfiltered Projects `total` and its
  coverage text names guest-owned notebooks; contributor, follow-up,
  participation and research numbers are unchanged.
- Roster: count column present for students and guests, `0` rendered and still
  activatable, accessible name includes the count and the display name,
  keyboard activation works, existing search/follow-up/sort still pass.
- Projects: owner column shows name plus type; filter chip and Clear have
  accessible names; clearing returns to page one unfiltered and drops the typed
  search; opening the tab directly is unfiltered; loading, error and both empty
  states render.

## Out of Scope

- Any student-facing, Streamlit or reader change; student behaviour and copy stay
  identical.
- Any new sign-up, account, cohort or people count; guests are never counted as
  people, accounts or contributors.
- Contributor, participation, follow-up, research and CSV export metrics.
- Home visit comparison, since-last-visit event counts and stage deltas.
- Authentication, guest claim/session handling, and the opaque guest id scheme.
- A page-size control, project ordering controls, project detail views, export
  from the Projects tab, or per-project drill-down beyond the existing row.
  Basic Previous/Next navigation is in scope so users can reach the full list.
- CSV/JSON export of the filtered project list.
- Schema, migration or storage changes.
- Deployment, release tagging or production rollout.

## Further Notes

Lanes (non-overlapping; one writer per lane, integrated after backend lands):

- **Backend lane** — the shared project projection (guest inclusion, public owner
  fields, exact owner filter, ordering, per-owner counts), the additive Pydantic
  models, the service wiring that fills `project_count` on the roster from the
  same rows, the route parameter and audit filter, and the Home population
  coverage text. Tests: pure projection and HTTP contract suites, plus the seed
  additions in the disposable staff stack fixture.
- **Roster UI lane** — the Students panel count column and its count control,
  including accessible names and colSpan updates. Consumes `project_count` and
  calls an injected `onOpenProjectsForUser` callback. Tests: panel/App cases for
  the column, zero state and keyboard activation.
- **Projects UI lane** — the Projects panel owner column, filter chip, clear
  action, local search reset and empty/loading/error copy. Consumes
  `owner_name`, `owner_type` and the injected filter state. Tests: panel/App
  cases for the chip, clear-to-page-one, and both empty states.
- **Integration owner** — shared wiring only: types, adapters, transport route
  construction, section-loader keying and cache behaviour, shell filter state
  and tab navigation, synthetic client and payload fixtures, and the end-to-end
  browser scenario. This lane owns the seams the other three lanes attach to and
  should land first as a thin contract change if it wants the panels unblocked.

Backend lands before the two panel lanes; the Projects panel depends on the
owner fields and the roster panel on `project_count`. The integration owner
coordinates the merge order and is the only lane editing shared files.

Existing GitHub issues #38, #39 and #40 track this work; no new issue was
published from this spec.
