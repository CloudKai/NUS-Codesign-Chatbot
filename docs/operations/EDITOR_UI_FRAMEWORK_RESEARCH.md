# Editor and canvas UI framework research

Reviewed 28 November 2026 SGT. Research only; no dependency, runtime, schema,
CSP, deployment, or paid-service change. Prices are vendor list prices on the
date checked, not this project's costs. Accessibility statements below are
vendor documentation, not measurements of this app.

Question: should the student **Documents** and **Canvas** surfaces adopt a UI
framework or SDK beyond what they use today?

## Recommendation

1. **Keep Tiptap 3 as the document engine.** Adopt selected **Tiptap UI
   Components** (MIT, copied into the repo as source by the Tiptap CLI) for
   toolbar, link, heading and list controls. Do **not** import the Simple
   Editor template wholesale: it adds extensions this editor does not register
   (image upload, task lists, text alignment, typography, highlight,
   sub/superscript, find-and-replace) on top of StarterKit types the app
   already registers (heading, lists, blockquote, code block, horizontal rule).
   Storage accepts any well-formed document either way; the binding constraints
   are the client extension set and
   [artifact_export.py](../../backend/artifact_export.py), whose Markdown/text
   renderer has branches for heading, paragraph, lists, blockquote and code
   block only. Selective adoption therefore keeps the registered types and the
   export behaviour that already works instead of widening the schema.
2. **Keep React Flow (`@xyflow/react`)** for the structured concept map. Treat
   **React Flow UI** (shadcn registry components) as an optional, later
   component source for node/edge chrome — not as a reason to re-platform.
   Reject **tldraw** (license and data model) and **Excalidraw** (freeform
   whiteboard model) for this canvas.
3. **Shared application controls are the cheapest real upgrade.** If a control
   layer is wanted, use **shadcn/ui** components installed as source on top of
   either **Base UI** or **React Aria** primitives (both are now supported by
   the shadcn CLI); **React Aria** alone if APG-correct behaviour matters more
   than visual convenience. **Mantine** only if the team deliberately wants one
   opinionated suite and accepts a second styling runtime.

The roomy responsive layout work already in progress is **independent of every
choice above** and should continue on the current engines.

## What the app already commits to

These contracts are why an engine swap is a data project, not a UI project.

| Contract | Where | Shape and bounds |
| --- | --- | --- |
| Artifact document | [artifacts.py](../../backend/persistence/store/operations/artifacts.py), [ArtifactEditor.tsx](../../frontend/src/ArtifactEditor.tsx) | Tiptap/ProseMirror JSON, root `{type:"doc", content:[…]}`, ≤ 256 KiB, depth ≤ 32, unknown extra keys preserved, `schema_version` 1. **Structural validation only**: no per-node or per-mark allowlist (unlike the canvas graph below) |
| Canvas graph | [canvases.py](../../backend/persistence/store/operations/canvases.py) | `{nodes:[{id,kind,title,description,x,y,stage?,references?}], edges:[{id,source,target,relation,explanation}], accepted_suggestion_ids?}`, ≤ 100 nodes / 200 edges, ≤ 256 KiB, 12 allowlisted node kinds, 9 allowlisted relations, unknown keys rejected |
| Revisions and history | `student_artifact_versions`, `student_canvas_versions` | Revision-guarded PUTs, 409 conflicts, 50 most recent checkpoints, restore creates a new revision |
| Autosave and drafts | [useArtifactAutosave.ts](../../frontend/src/useArtifactAutosave.ts), [CanvasEditor.tsx](../../frontend/src/CanvasEditor.tsx) | 2 s debounce, one checkpoint per burst, drafts in owner-scoped session storage, read-first recovery after an uncertain write |
| Exports | [reader_artifacts.py](../../backend/http/reader_artifacts.py), [artifact_export.py](../../backend/artifact_export.py), [canvas_export.py](../../backend/canvas_export.py) | Artifact: Markdown/text/canonical JSON. The renderer walks heading, paragraph, bulleted/ordered list, blockquote and code block, recurses into unknown containers, and skips inline images — unrendered node types are dropped rather than rejected. Canvas: JSON/outline/SVG rendered server-side from the canonical graph |
| Evidence and provenance | `references` on artifacts and nodes, `accepted_suggestion_ids`, `origin` | Coach suggestions are inert until an explicit revision-guarded save |
| Coach feedback addressing | `ArtifactFeedback.paragraph`, `base_artifact_revision` | Assumes paragraph-order addressing of a ProseMirror document |

The canvas is a **typed concept map**: node kinds, labelled relations, per-node
evidence, an optional Thinking Path stage, and coach-draft provenance. The
coach context builder, all three export formats, and stale-link checks read
that structure. Nothing in the current design depends on freeform geometry
beyond `x`/`y`.

## Separate the three layers

| Layer | Examples | Swap risk here |
| --- | --- | --- |
| UI components (buttons, popovers, panels) | Tiptap UI, React Flow UI, shadcn/ui, Mantine | Low: presentational, no stored data |
| Editor engine (owns the document model) | Tiptap/ProseMirror, React Flow | High: changes the canonical JSON and its validation |
| Whiteboard data model | tldraw records, Excalidraw `elements` | Very high: different domain object entirely |

## Document editor

### Keep Tiptap + official UI Components (recommended)

Verified from the official docs and repository:

- The Simple Editor template and every component in the public UI Components
  repository are **MIT licensed**, delivered as editable source copied by
  `npx @tiptap/cli@latest add <component>`, not as a sealed package.
  [Template](https://tiptap.dev/docs/ui-components/templates/simple-editor),
  [overview](https://tiptap.dev/docs/ui-components/getting-started/overview),
  [repository](https://github.com/ueberdosis/tiptap-ui-components).
  Paid items are marked per component and require a Tiptap Pro plan.
- Available primitives include `toolbar`, `button`, `spacer`, `mark-button`,
  `heading-dropdown-menu`, `list-dropdown-menu`, `link-popover`,
  `undo-redo-button`, plus node components. The template also supplies a
  compact small-screen toolbar, light/dark support and keyboard undo/redo.
- The template goes **beyond this app's editor**: it adds Image, TaskList,
  TaskItem, TextAlign, Typography, Highlight, Subscript, Superscript, Selection
  and FindAndReplace, and ships a horizontal-rule node component for a type
  StarterKit already registers
  ([feature list](https://tiptap.dev/docs/ui-components/templates/simple-editor)).
  Importing the template wholesale would add every one of those extensions to
  the editor's ProseMirror schema; storage would still accept the JSON.
- Components are styled with SCSS and CSS variables, using a `.dark` class
  convention ([toolbar.scss](https://github.com/ueberdosis/tiptap-ui-components/blob/main/apps/web/src/components/tiptap-ui-primitive/toolbar/toolbar.scss)),
  and the demo app depends on `@radix-ui/react-dropdown-menu`,
  `@radix-ui/react-popover` and `@floating-ui/react`
  ([package.json](https://github.com/ueberdosis/tiptap-ui-components/blob/main/apps/web/package.json)).
- Tiptap core is MIT and runs without the paid platform; only managed cloud
  documents and platform features are priced
  ([feature comparison](https://tiptap.dev/feature-comparison),
  [pricing](https://tiptap.dev/pricing)).
- `@tiptap/react` 3.35.1 declares React 17–19 peer support and is MIT
  ([npm metadata](https://registry.npmjs.org/@tiptap/react/latest)). The UI
  repository's demo app still pins React 18, so **React 19 compatibility of the
  copied components is inference from the peer range, not a documented
  guarantee** — confirm during the spike.

Selective adoption that fits the current schema:

- `toolbar`, `button`, `spacer` primitives, `undo-redo-button`,
  `heading-dropdown-menu`, `list-dropdown-menu`, `mark-button`,
  `link-popover`.
- Safe to expose because [StarterKit](https://tiptap.dev/docs/editor/extensions/functionality/starterkit)
  already registers them: paragraph, heading, blockquote, code block,
  bulleted/ordered lists, horizontal rule, and bold/italic/strike/code/
  underline/link marks. The current toolbar uses only part of that set.
- Keeping that set also means keeping its export behaviour: the Markdown/text
  renderer covers heading, paragraph, lists, blockquote and code block, and has
  no branch for the already-registered horizontal rule, so surfacing it is a
  separate export decision rather than a schema one.
- Skip: image upload, task lists, tables, text alignment, typography,
  highlight, sub/superscript, find-and-replace. Storage would accept a
  well-formed document containing them — the cost is that the installed Tiptap
  extension set, the export renderers and every later reader must keep rendering
  them. A missing extension drops that content on load; a missing export branch
  drops it from the download.

Costs to plan for: a SCSS build step (`sass`), a theme bridge from
`[data-appearance="Dark"]` and `light-dark()` tokens in
[styles.css](../../frontend/src/styles.css) to the components' `.dark` class
and `--tt-*` variables, new Radix/floating-ui dependencies, and replacing the
current `ToolButton` pressed-state semantics
([ArtifactEditor.tsx](../../frontend/src/ArtifactEditor.tsx)).

### BlockNote — a data migration, not a UI upgrade

- Core packages are **MPL-2.0**; the XL packages (AI, multi-column, PDF/DOCX/
  ODT/email exporters) are GPL-3.0 or paid via a Business subscription
  ([pricing](https://www.blocknotejs.org/pricing),
  [LICENSE](https://github.com/TypeCellOS/BlockNote/blob/main/LICENSE.txt)).
- The native format is an **array of `Block` objects**, which the docs recommend
  for storage. Their table lists **BlockNote JSON and full BlockNote HTML
  (`blocksToFullHTML`) as lossless** in both directions, while standard HTML,
  Markdown and the document exporters are marked lossy
  ([format interoperability](https://www.blocknotejs.org/docs/foundations/supported-formats),
  [document structure](https://www.blocknotejs.org/docs/foundations/document-structure)).
  That is not the `{type:"doc", content:[…]}` contract the backend stores.
- `@blocknote/shadcn` 0.57.0 requires Tailwind `^4.1.12` plus `@base-ui/react`
  and is still pre-1.0 ([npm metadata](https://registry.npmjs.org/@blocknote/shadcn/latest)).
- Adopting BlockNote as the stored format would change the document shape the
  validator accepts, version previews, all three exports, paragraph-indexed
  coach feedback and every existing document. Keeping the current canonical JSON
  instead means a bidirectional adapter on every read and write, plus export
  support for whatever BlockNote adds. Not justified by a better toolbar.

### Plate and Lexical — not relevant here

Plate is a **Slate** framework — "the editor is still a Slate editor"
([Plate editor](https://platejs.org/docs/api/core/plate-editor),
[Slate layer](https://platejs.org/docs/api/slate)) — and its UI is also
shadcn-based source you copy in ([docs](https://platejs.org/docs)). Lexical
serialises its own editor-state node tree
([serialization](https://lexical.dev/docs/serialization)). Both are MIT
([platejs](https://registry.npmjs.org/platejs/latest),
[lexical](https://registry.npmjs.org/lexical/latest)), both would re-implement
a working schema and migrate stored documents, and neither contributes UI this
app does not already have.

## Canvas

### Keep React Flow (recommended)

- `@xyflow/react` 13.0.3 is **MIT**, peer React ≥ 18
  ([npm](https://registry.npmjs.org/@xyflow%2Freact/latest),
  [repository](https://github.com/xyflow/xyflow)).
- Documented keyboard and screen-reader behaviour: Tab through nodes and edges,
  Enter/Space to select, arrow-key movement, `ariaRole`, `ariaLabelConfig`,
  pan-on-focus and an assertive live region for moves
  ([accessibility](https://reactflow.dev/learn/advanced-use/accessibility)).
  That is vendor documentation; the app still needs its own keyboard and
  screen-reader pass.
- React Flow 13 shipped days before this review with breaking changes (styles
  moved into `@layer xyflow`, system colour mode by default, split stores)
  ([what's new](https://reactflow.dev/whats-new)). The manifest already pins
  13.0.3.
- **React Flow UI** components are "built with shadcn/ui components and
  Tailwind CSS", support React 19 and Tailwind 4, require shadcn and Tailwind
  to be configured, and are **copied in** with
  `npx shadcn@latest add https://ui.reactflow.dev/<component>`
  ([React Flow UI](https://reactflow.dev/ui)). With Tailwind 4 the docs require
  importing React Flow's stylesheet inside a CSS layer after Tailwind's base
  layer — this repo currently imports `@xyflow/react/dist/style.css` directly
  from [CanvasEditor.tsx](../../frontend/src/CanvasEditor.tsx).
  The page does not state a separate licence for the UI components and does not
  mention React Flow 13; treat both as **unknowns to verify at install time**.
- React Flow Pro is optional support and examples; the library stays MIT
  ([pro](https://reactflow.dev/pro)).

### tldraw — reject

- Source-available under the **tldraw license**, not open source. The default
  permits development only; production needs a trial, commercial or hobby
  licence key, and a trial install pings tldraw's servers
  ([licence](https://tldraw.dev/community/license)).
- Assets (fonts, icons, translations) are served from a public CDN by default
  and must be bundled or self-hosted for offline use
  ([installation](https://tldraw.dev/installation)).
- Persistence is its own record store: a snapshot of `document`
  (shapes/pages/bindings) plus `session`
  ([persistence](https://tldraw.dev/docs/persistence)). Typed concept-map
  semantics would have to be rebuilt as custom shapes inside that store,
  leaving this repo's canonical validator, exports and coach context with
  nothing to read.
- The SDK "does not follow semantic versioning" ([installation](https://tldraw.dev/installation)),
  and `tldraw` 5.6.2 is not MIT
  ([npm](https://registry.npmjs.org/tldraw/latest)).

### Excalidraw — reject for this canvas

- MIT and genuinely good, but it models a **freeform scene**: `elements`,
  `appState`, `files` ([JSON schema](https://plus.excalidraw.com/docs/sdk/codebase/json-schema)).
  Shapes, free-draw and arrow bindings carry no node kind, relation type,
  evidence or stage.
- Fonts download from a CDN unless `window.EXCALIDRAW_ASSET_PATH` is configured
  ([installation](https://plus.excalidraw.com/docs/sdk/excalidraw/installation)).
- `@excalidraw/excalidraw` 0.18.1, MIT, peer React 17–19
  ([npm](https://registry.npmjs.org/@excalidraw%2Fexcalidraw/latest)).
- If students later want a sketch pad, that is a **separate** surface next to
  the concept map, not a replacement for it.

**Structured map versus whiteboard:** the pedagogical value here is that a
student must choose a node kind and name a relationship, and that the coach,
exports and provenance can read those choices. Whiteboard SDKs optimise for
geometry and latency; adopting one would trade a 100-node validated graph for an
unbounded scene that the backend cannot interpret.

## Shared application controls

| Option | Verified facts | Fit here |
| --- | --- | --- |
| **shadcn/ui** | MIT ([repo](https://github.com/shadcn-ui/ui)); components are copied source; the CLI now ships Base UI, React Aria and Radix variants "across all eight styles" ([changelog, Oct 2026](https://ui.shadcn.com/docs/changelog)) | Best default for new dialogs, menus and popovers. Needs `components.json` (absent today) plus its CSS-variable token layer |
| **Base UI** | MIT; current package `@base-ui/react` 1.9.0 ([npm](https://registry.npmjs.org/@base-ui%2Freact/latest)), and shadcn/ui uses it as its unstyled foundation ([quick start](https://base-ui.com/react/overview/quick-start)). The older `@base-ui-components/react` name is deprecated and renamed | Stable 1.x primitive set; the basis of shadcn's Base UI variants |
| **Radix primitives** | MIT, `radix-ui` 1.8.1 ([npm](https://registry.npmjs.org/radix-ui/latest)) | Stable, already a transitive dependency of Tiptap UI |
| **React Aria** | Apache-2.0 ([npm](https://registry.npmjs.org/react-aria/latest)); unstyled, style with any solution, state via data attributes; shadcn-installable (`@react-aria/css`) ([getting started](https://react-aria.adobe.com/getting-started)) | Strongest behaviour and i18n story; least visual help |
| **Mantine** | MIT; `@mantine/core` 9.8.2 peers React `^19.2.0`; needs `postcss-preset-mantine`, `@mantine/core/styles.css` and `MantineProvider` ([getting started](https://mantine.dev/getting-started/)) | A second design system beside the existing CSS; only if one opinionated suite is wanted |

Integration constraint specific to this repo: [tailwind.css](../../frontend/src/tailwind.css)
imports only `tailwindcss/theme.css` and `tailwindcss/utilities.css` — **no
Preflight** — and the palette lives in `light-dark()` tokens switched by
`[data-appearance]` in [styles.css](../../frontend/src/styles.css). The earlier
stack note already warns that Preflight resets margins and borders
([FRONTEND_STACK_RESEARCH.md](FRONTEND_STACK_RESEARCH.md)). Adding shadcn or
Mantine means adding a token/global layer beside that CSS, which is where
visual regressions would come from.

## Keep-versus-replace matrix

| Layer | Today | Verdict | Cheapest real upgrade | Migration cost | Blocking contract |
| --- | --- | --- | --- | --- | --- |
| Document editing engine | Tiptap 3 + StarterKit + Link | **Keep** | — | none | ProseMirror JSON |
| Document toolbar/controls | Hand-written `ToolButton`s | **Upgrade in place** | Tiptap UI components (MIT, copied source) | low–medium: SCSS, theme bridge, extra deps | Registered extension plus export-renderer support, not storage rejection |
| Whole document editor | Tiptap | **Keep** | — | BlockNote/Plate/Lexical = adapter or document-serialization migration | Canonical doc JSON, versions, exports, paragraph feedback |
| Canvas engine | React Flow 13 | **Keep** | — | none | Canvas graph JSON |
| Canvas node/edge chrome | Hand-written CSS nodes | **Optional upgrade** | React Flow UI components (shadcn registry) | medium: shadcn init, Tailwind layering, CSP review | Node `data` mapping stays ours |
| Canvas re-platform | React Flow | **Reject** | — | tldraw: licence + new record model + rebuild semantics; Excalidraw: freeform scene | Graph JSON, exports, coach context, evidence |
| App controls (dialogs, menus, popovers) | Hand-written | **Adopt selectively** | shadcn/ui over Base UI or React Aria | low per component | None (presentational) |
| Whole app UI kit | Custom CSS | **Reject** | Mantine only on explicit decision | high: duplicate design system | Existing tokens, both themes, 44 px targets |

## Migration risks

1. **Stored JSON is the product.** Any engine replacement changes which model
   owns the document. Existing rows are not inherently invalidated: if the
   canonical `{type:"doc", content:[…]}` serialization is retained, the change is
   an adapter plus import/export conversion, exercised against real saved
   documents. If the serialization itself changes, it becomes a schema migration:
   additive schema version, dual-read window, backfill with backup, rollback path,
   and matching updates to the validator, 50-revision history, three export
   formats and stale-link checks — not a PR.
2. **Schema growth binds the client, not the validator.** The artifact validator
   is structural — any well-formed doc JSON is stored. The real constraint is the
   installed extension set: ProseMirror only reads content matching the active
   schema, so an extension that is later removed drops its nodes on load, and an
   export branch that is missing drops them from Markdown/text. Add extensions
   only with an educational need, keep them registered, and extend
   [artifact_export.py](../../backend/artifact_export.py) in the same change.
   This differs from the canvas graph, which *is* allowlisted server-side.
3. **Theme bridging.** Tiptap UI components key off `.dark` and `--tt-*`;
   this app keys off `[data-appearance="Dark"]` and `light-dark()`. Both themes
   must be checked after every component copy.
4. **Tailwind layering and Preflight.** React Flow UI requires the `xyflow`
   layer after Tailwind's base layer; the repo currently imports the stylesheet
   directly. shadcn tokens assume a global reset the repo deliberately omits.
5. **CSP.** [ArtifactEditor.tsx](../../frontend/src/ArtifactEditor.tsx) disables
   `injectCSS` because production enforces `style-src 'self'`. Any library that
   injects styles or relies on inline styles needs a CSP review first —
   **unverified for Tiptap UI, React Flow UI, tldraw and Excalidraw in this
   deployment**.
6. **Offline purity.** The Simple Editor sample loads an image from
   `template.tiptap.dev`; tldraw and Excalidraw fetch fonts from CDNs by
   default. Sample content must not ship.
7. **Dependency duplication.** Tiptap UI and shadcn can each pull Radix/
   floating-ui; pin one copy and check the bundle measurement script.
8. **A11y claims stay unproven.** React Flow and Tiptap document keyboard and
   ARIA behaviour; nothing here measures this app. Wire the outcome to the
   existing manual checks (keyboard-only canvas editing, 390 px, both themes).

## What the current layout work should reuse

Independent of any SDK decision, keep:

- [workspaceLayout.tsx](../../frontend/src/workspaceLayout.tsx) breakpoint and
  panel-resize logic, including the 600 px chat floor and 44 px targets.
- [useArtifactAutosave.ts](../../frontend/src/useArtifactAutosave.ts) debounce,
  dedupe, conflict and draft-recovery states — the hardest behaviour to
  re-earn, and engine-agnostic.
- The accessible **Outline** in [CanvasEditor.tsx](../../frontend/src/CanvasEditor.tsx):
  it is the keyboard and no-drag path, and it survives any renderer swap.
- [canvasPlacement.ts](../../frontend/src/canvasPlacement.ts) deterministic
  placement; do not let a new library's auto-layout write positions.
- Evidence panels, export groups, history previews and the inert
  accept-before-save flow for coach suggestions.

## Optional future spike (research only, not implemented)

Nothing in this section has been run. Commands are the documented CLI forms, to
be re-checked with `--dry-run` before use.

Scope: one component family at a time, on a branch, mock data only, no schema
change.

1. **Document controls.** Component choices from the public registry:
   `toolbar`, `button`, `spacer`, `mark-button`, `heading-dropdown-menu`,
   `list-dropdown-menu`, `link-popover`, `undo-redo-button`. The documented form
   accepts several install names and a dry run, e.g.
   `npx @tiptap/cli@latest add mark-button heading-dropdown-menu --dry-run`
   ([CLI docs](https://tiptap.dev/docs/ui-components/getting-started/cli)).
   Install into `frontend/src/components/tiptap-ui/…`; register no extension
   beyond `StarterKit` + `Link`; keep the current `ToolButton` code until parity
   is proven.
2. **Canvas chrome (optional).** If and only if step 1 lands cleanly, add one
   React Flow UI node component and re-map the existing `data` fields.

Acceptance criteria:

- `npm run build`, `npm run lint`, `npm test`, `npm run test:browser` pass.
- Open → edit → autosave → reload on an existing document produces a document
  that re-validates unchanged in structure; export Markdown/JSON are identical
  in content to today for untouched controls.
- Toolbar keyboard order, pressed states, focus return, both themes, 390 px and
  desktop layouts verified by hand; no new CSP violation in the browser console.
- No new node/mark type enters the editor unless a named extension is registered
  and [artifact_export.py](../../backend/artifact_export.py) renders it; a test
  pins the registered extension set and round-trips a document containing one
  unsupported node to prove it is neither rejected nor silently reshaped.
- Bundle delta recorded with `npm run measure:bundle`.
- Rollback: revert the copied component directory and the toolbar wiring; no
  database or API change.

## Proposed index and status entry (for coordinated integration)

For `docs/README.md`, under "Run the classroom" beside the frontend stack note:

```markdown
- [Editor and canvas UI framework research](operations/EDITOR_UI_FRAMEWORK_RESEARCH.md)
  (keep Tiptap and React Flow; optional Tiptap UI/React Flow UI/shared controls)
```

For `docs/IMPLEMENTATION_STATUS.md`, a single line in the current phase:

```markdown
Editor/canvas framework research recorded in
docs/operations/EDITOR_UI_FRAMEWORK_RESEARCH.md: keep Tiptap 3 + React Flow,
selective MIT Tiptap UI components, no engine or schema change. Future spike
(not implemented) defined there. Unverified: UI-component CSP behaviour, React 19 in
the Tiptap UI demo, React Flow UI against React Flow 13.
```

## Validation and next action

Verified against primary sources only: Tiptap UI docs, template page, repository
and npm metadata; Tiptap feature comparison and pricing; BlockNote docs,
pricing, licence file and npm metadata; Plate and Lexical docs and npm
metadata; React Flow UI page, accessibility page, what's-new timeline, Pro page
and npm metadata; tldraw licence, installation and persistence docs; Excalidraw
repository, JSON-schema docs and npm metadata; shadcn changelog and repository
licence; React Aria getting-started and npm metadata; Mantine getting-started
and npm metadata. Local claims were checked against the named files, and every
relative link in this note resolves. No tests were run because no runtime code
changed; this note does not establish any usability, latency or accessibility
improvement.

Unknowns: whether the copied Tiptap UI and React Flow UI components work under
this CSP; React 19 behaviour of the Tiptap UI template (demo pins React 18);
React Flow UI compatibility with React Flow 13; the licence of the React Flow UI
components; real bundle and maintenance cost of the SCSS and shadcn layers.

Next action: leave Documents and Canvas on Tiptap and React Flow, finish the
current layout work, and only then decide whether to approve the spike above.
Rollback for this note is deleting the file.

## Implementation status addendum (2026-11-28, after approval)

The research above is preserved as the dated findings it was. It is no longer
"not implemented": the selective spike was approved and built in the same
checkout, on top of the layout work, with mock data only and no schema change.

- **Adopted:** official MIT Tiptap UI Components (toolbar, button, separator,
  mark/heading/list/undo-redo controls) copied as source, and the shadcn
  `base-nova` registry wrappers over Base UI 1.9.0 for dropdown menu, popover
  and tooltip, all behind `frontend/src/components/editor-ui.ts`. The document
  toolbar and Link control now use them; the canvas uses the menu/popover
  wrappers for its Filters popover and Export menu. Dependencies added:
  `@base-ui/react` 1.9.0, `@floating-ui/react` 0.27.20, `@tiptap/pm` 3.35.0,
  `clsx` 2.1.1, `cn` 0.5.2 and `sass` 1.108.2 (dev). All MIT; notices are in
  `frontend/src/components/THIRD_PARTY_NOTICES.md`.
- **Not adopted:** the Simple Editor template and any new ProseMirror
  extension; React Flow UI. No React Flow UI component was installed because
  the shared menu/popover primitives already covered the canvas grouping need
  and the candidate components (MiniMap, Panel, NodeToolbar/NodeResizer,
  NodeSearch) either duplicated the new toolbar or would have changed node
  chrome/geometry and the deterministic placement estimate. React Flow stays
  `@xyflow/react` 13.0.3 and Tiptap stays 3.35.x.
- **Theme and layering:** the components' `.dark` / `--tt-*` conventions were
  bridged to this app's `light-dark()` tokens and `[data-appearance]` switch by
  `frontend/src/styles/editor-ui-tokens.css`, with no Preflight and no global
  reset. Portal content inherits `:root`; canvas-owned portal classes are
  namespaced in `canvasEditor.css`.
- **Toolbar focus-guard correction:** the copied toolbar primitive's roving
  navigation now filters out Base UI focus-guard sentinels, so an open Link
  popover keeps focus and is not dismissed under an ordinary "Add link" click.
  One local modification, recorded in
  `frontend/src/components/THIRD_PARTY_NOTICES.md`; no styling, manifest or
  data change.
- **Schema/export boundary held:** the registered extension set is still
  `StarterKit` + configured `Link`; the structural artifact validator, canvas
  allowlist, three export renderers, revision history, autosave/recovery and
  evidence references are untouched. No existing document, canvas, version or
  export is rewritten.
- **Evidence and residual unknowns:** final local validation is recorded in the
  phase entry of `docs/IMPLEMENTATION_STATUS.md`: unit 235 passed / 3 skipped, lint
  and production build exit 0, backend focused 37 passed and `compileall` exit 0;
  browser coverage 24 of 26 tests across 15 spec files (full run 23/3; corrected
  editor spec 6/6 green), with the two remaining chat-recovery failures reproduced
  at pristine `ba21e80`; the local production build's CSP for portals was clean in
  that run. Real-device touch and the 1024 px document toolbar wrap remain manual
  follow-ups. This addendum records implementation status, not a measured usability
  or accessibility improvement.
