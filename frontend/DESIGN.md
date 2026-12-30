---
name: Co-design React workspace
description: A familiar chat workspace with a visible learning path.
colors:
  accent: "#4d5fb8"
  star: "#a86900"
  ink: "#171b24"
  surface: "#ffffff"
  rail: "#eceef2"
  panel: "#eff1f5"
  muted: "#636c7e"
  line: "#e0e3e9"
  selected: "#dfe3f3"
  night-accent: "#a3b8ff"
  night-star: "#f4c65b"
  night-surface: "#292f3c"
  night-rail: "#17191e"
  night-panel: "#222b3b"
  night-ink: "#f2f4f8"
  night-muted: "#a0aabe"
  night-line: "#394253"
  night-selected: "#34405f"
typography:
  body:
    fontFamily: "Inter, IBM Plex Sans, sans-serif"
    fontSize: "15px"
    lineHeight: 1.5
  message:
    fontFamily: "Inter, IBM Plex Sans, sans-serif"
    fontSize: "16px"
    lineHeight: 1.65
  title:
    fontFamily: "Inter, IBM Plex Sans, sans-serif"
    fontSize: "34px"
    letterSpacing: "-0.02em"
rounded:
  control: "8px"
  panel: "12px"
  composer: "16px"
spacing:
  tight: "8px"
  normal: "16px"
  section: "24px"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.surface}"
    rounded: "{rounded.control}"
  composer:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.composer}"
    padding: "8px"
---
# React design system

## Overview
A chat-first student workspace based on the CDE2300 Co-Design Learning Platform Figma export. Compact navigation, a generous conversation column and a visible
Thinking Path support everyday study. This file governs the React workspace at `/` and its `/pilot/` alias;
the root design guide continues to govern the existing Streamlit surface.

## Colors
Slate navigation and progress panels frame the pale conversation. Indigo identifies actions and selection. Night mode uses blue-grey surfaces and
pale blue actions. Light, Dark and System are saved account preferences. The
header sun/moon control switches Light/Dark through the existing preferences API.

## Typography
Locally bundled Inter is the UI and conversation face, with IBM Plex Sans as fallback.
Message bodies and the composer use 16px type. Messages use 1.65 line height within a 740px column. Primary mobile controls have 44px touch targets.

## Layout
Desktop uses a 236px collapsible navigation panel and a flexible conversation
column. Review opens on the right when requested. Below 1024px, Review opens
as a modal sheet and navigation opens as a temporary drawer. Below 768px the
navigation rail gives way to a header button. Opening Review or visiting Search
preserves the mounted draft.

## Elevation & Depth
Flat surfaces and one-pixel borders separate primary regions. Drawer shadows
indicate temporary overlap. The composer uses a border and a soft shadow.

## Shapes
8–12px control corners, a 16px composer, and a compact square Send action. Numbered
stage markers express actual ordered stages, never invented scores or rewards.

## Components

Chat waiting feedback uses a compact, theme-tinted block below the composer.
Its 5px indeterminate track has 3px ends and uses the existing accent token.
Actual operation text appears alongside the composer; there are no estimated
percentages or inferred infrastructure explanations. A 12px saved label appears
only after confirmation. Screen readers receive indeterminate progress with the
real operation, and a numerical completion value only after saving. Motion is
disabled under the OS reduced-motion preference. Saved feedback disappears
after 650ms.

While the coach works and no reply text has arrived, the Coach placeholder in
the transcript shows quiet dots beside the step the server reported (Reading
your message, Looking through your sources, Preparing your reply, Waiting for
an available coaching slot). If one step lasts 10 seconds it adds one line,
"Still working on it. Thoughtful replies can take a little longer." There is
no time estimate. Streamed text replaces the placeholder under the heading
"Coach" with a quiet "writing" label and a small breathing accent dot (the text
itself does not animate, so it keeps full contrast). When no new text has
arrived for 1.2 s the label reads "finishing", because the coach is completing
its assessment before the save; new text returns it to "writing". The
heading's accessible name is "Coach writing, not saved yet" or "Coach
finishing, not saved yet" because the text is unvalidated until saved. A completed stream
keeps the reply on screen until the saved transcript replaces it, with no
read-only check in between; only a failed or interrupted stream uses recovery.

- **Icon actions:** consistent 1.6px SVG strokes; title and accessible name are
  required. Copy, edit, feedback, sources, panel toggles, theme and send use icons.
- **Navigation:** New Chat opens a standalone conversation. The plus button beside
  Notebooks opens the centered Create a notebook dialog. Chats can be dragged
  by the left grip onto a notebook or back to Chats (grips and the Ctrl K hint are
  hidden on touch screens). The right ellipsis opens Rename, Pin, Share, a per-chat
  Response detail (Concise / Detailed), Delete and Move to notebook. Nested chats keep
  their history and appear in Search. Search sits between New Chat and Library.
  Its page has one title input for notebooks and chats, and a result opens the
  matching item. The keyboard shortcut focuses the same input.
- **Notebook folders:** Selecting a folder opens its full Chats list and
  shared Sources. The sidebar shows its three most recent chats and a
  link to the full list when there are more.
- **Composer:** one fixed-height, internally scrollable chat field with a two-option
  segmented mode switch (native radios, arrow keys), in this order: Design coaching and
  Lecture help. Design coaching works through the project and may suggest moving on. Lecture
  help asks about a lecture, reading or course idea, uses its own saved lecture route and shows
  no stage starters, check-ins, HMW evaluation or Use in my project; its replies are Q&A. One
  muted line under the switch, named by the radio group through `aria-describedby`, states what
  the selected mode does: "Work through your project. The coach may suggest moving on." or
  "Answers from your course materials. Never moves your stages." That line is desktop-only and
  sits as its own block under the actions row, never inside the flex row with the radios. Below
  768px it stays in the DOM as screen-reader text only, because each mode's placeholder already
  says what it does and the phone composer keeps its one-row height.
  The group keeps 44px targets and short labels with wrapping under 430px, and two options fit a
  390px phone composer comfortably. A compact 32px outlined circle inside a 44px tap target
  is centered above coach check-ins and the suggestions area (expanded or collapsed),
  directly above the textbox when those are absent. Float it over the transcript
  with an 8px visible gap to the content below; reserve no blank row. The area
  outside the button stays transparent and passes pointer interactions through.
  Only the 32px circle is opaque: three subtle animated dots while
  watching/checking, wherever the student is reading. When idle the down arrow
  appears only away from the bottom and hides upon reaching it. Transcript and
  content resizing update visibility; following stays pinned until the student
  scrolls away (with a 4px tolerance for fractional layout). It is hidden for an untouched empty
  chat. Both states scroll smoothly to the latest content and re-enable following,
  pursuing new output after the first animation ends. Transcript wheel/pointer/key
  interaction stops that pursuit. App/OS reduced motion uses an instant move. Neither
  sends, aborts or retries work. The old moving transcript dots are replaced, while
  textual status/Stop watching/recovery remain. Preserve focus while working; the
  idle button leaves the focus order when hidden. Respect reduced motion and
  retain a meaningful accessible name in both states.
  In Design coaching it names the
  current stage. Preserve explicit intent because only project coaching can recommend
  stage progression. The explicit Start in chat action selects Design coaching.
- **One prompt above the composer:** one rule decides what sits between the transcript and the
  composer. The milestone banner keeps the area to itself, then the HMW evaluation (the pending
  decision's own action, so it stays reachable), then one coach check-in, then the stage starters.
  A busy turn, a draft being typed, or a pending decision card in the transcript clears the
  check-in and starters, so the card is the only prompt. In CDE2300, the current
  stage suggestion and **More tools** sit above the composer. Other courses offer **Show suggestions**
  on phones. While the phone composer field has focus every prompt above it - the HMW
  chip included - and the composer reassurance step aside for the transcript, returning on blur.
  A tap inside the composer keeps that focused layout until its click lands, so tapping Send is
  never lost to a reflow. A stage entered by a confirmed move shows no no-work check-in until the
  student has shared something in it.
- **Home** keeps the grading reassurance separate from the reading column.
  In CDE2300, new students choose **Start my design project**, **Improve an idea**
  or **Ask a lecture question**. The five stages sit in a closed disclosure.
  Once a saved chat has a preview, show keyboard-accessible **Resume**,
  **Recent chats** and **Start new** tabs. Keep Continue available even if
  project data is missing. Show the current stage name on phones, a short
  excerpt and one next action. Omit the tool shortcut during Concept
  generation. Other stages can offer one applicable tool. Tool and
  idea prompts are editable and unsent. Review feedback opens Summary.
  A pending move replaces the feedback link with Review decision and
  defers the decision to Progression. Keep dated milestones, original-message
  links, comments and documents in the closed Project details disclosure.
  The recent list shows up to four saved chats. Other courses retain the
  original Home layout.
- **Chat header:** the title is a breadcrumb inside a notebook ("Notebook › Chat"; the notebook
  part opens the notebook and truncates first), so there is no separate folder row. One Review
  button replaces the stepper and the old Review button. In Design coaching, when the chat has project work (saved
  student work, a completed stage or a pending recommendation) it shows compact progress such
  as "2/5 · Concept generation" (stage name hidden below 768px). One dot marks a pending stage
  decision, and the button then opens Progression. Lecture help and chats without project work show plain Review.
  The stage stepper component remains on Home's Continue card only, under the same condition.
- **Chat mode on open:** a saved chat reopens in the mode of the student's latest turn when
  saved project data shows it (a Lecture help question reopens in Lecture help); otherwise Design
  coaching. A saved draft intent wins. Older Improve my design turns, drafts, pending receipts
  and stored defaults resolve to Design coaching, while a receipt already sent on the improve
  route keeps that route for recovery and retry; its messages still render normally.
- **Inline recommendation and milestone:** in Design coaching, a pending recommendation appears after the last
  message with Move to / Stay here directly after the target and rationale, then the student's saved
  work as "Your work:" and the current stage's criteria in a native, closed-by-default disclosure
  whose summary reads "What you're confirming (N)". Keeping the actions first and the criteria closed
  holds the decision near the top; the 13px sentence-case summary has a 44px target on phones.
  Stay here carries the same button weight as Move.
  When Review is docked and open the card instead reads "Your coach suggests moving to X." with one
  Decide in Review button that opens Progression, so the same pending decision never offers two Move
  controls; with Review closed, or open as a drawer or modal, the card keeps its own controls.
  The Review Progression card uses the same action-first order and closed 13px criteria disclosure. A milestone banner appears only after a confirmed move
  that the refreshed project confirms, or when all stages are observed complete.
- **Coach check-ins:** one deterministic card above the composer chosen from saved data
  (returning after 24 hours, no work in stage, last review item, skill to grow). No model
  call, never saved as a message, dismissal kept per chat and stage for the tab session,
  so a stage change shows that stage's card.
- **Stage starters:** In CDE2300 Design coaching, show one short cue and one
  action even before the first turn when starter prompts are enabled. Show
  **Draft my HMW** with “How might we … for … so that …?” before evaluation
  becomes available. Concept generation keeps the cue and **More tools**
  without featuring an activity. Later stages feature selection criteria,
  riskiest assumption and reflection in order. Put secondary
  starters and relevant fieldwork follow-ups in **More tools**. On phones,
  leave the keyboard closed when a new CDE2300 design chat opens.
  Other courses keep up to three chips for the current stage.
  All scaffold buttons (chips, Work on this, Build on this, Practice,
  Use in my project, check-in actions) insert editable text through one helper and never send.
- **HMW evaluation:** the **Evaluate my HMW** button replaces suggestions above the
  composer in Design coaching once the saved Problem Identification draft is
  workable. It sends a standalone evaluation request and preserves unsent text
  and attachments. **Stay here** dismisses the move recommendation while the
  evaluation button remains available for the saved draft. The button uses
  the suggestion chip style and keeps a 44px target on phones.
- **Reasoning starters:** short labeled buttons append editable scaffolds while
  preserving existing text. Mobile shows two starters and expands the rest on request.
- **Review Summary.** In CDE2300, lead with **Facione critical-thinking skills**
  immediately followed by **Stage feedback**. Show all six rows by default.
  Each row has four segments and a score out of four with a level, or
  **Not yet assessed**. **Show tips** reveals suggestions and definitions.
  List all five stages with counts for **Going well** and **To work on**
  or an empty state. Allow students to open stages independently and
  collapse either feedback group. Enclose the heading and comments in one
  green border for strengths and a separate amber border for improvements.
  Keep the labels and icons visible so colour is never the only cue. Address
  the student once, on the first action, when a personal name is available.
  Otherwise start with the action. End CDE2300 Summary after stage feedback.
  Other courses start with the tinted **Your next step** card and
  keep skills and stage feedback under their project disclosures.
  **Practice this** inserts an editable exercise for a skill to develop
  based on saved ratings. Use a linked excerpt when available and a general
  exercise otherwise. **Find this message** returns to the original work.
  Use a single column in the 320 px dock and phone modal. Preserve visible
  keyboard focus and 44 px phone targets.
  Outside CDE2300, the brief keeps its five
  categories, explicit generation and retry, and version-bound saved result.
  Confirmed decisions stay newest first, with dates and saved-message links.
  Green labels mark what's going well and amber labels mark what to work on.
  Outside CDE2300, Stage feedback shows one stage at a time. It starts
  on the current stage when feedback exists, otherwise the furthest stage
  with feedback. The two-column skill selector opens on the practice skill.
  In CDE2300, Summary opens first unless a stage decision is pending.
  The crossing sample includes an editable interview prompt.
  Other courses first open Design coaching Review on Progression.
  All courses remember the view and open/closed choice
  per verified owner/chat in this browser tab. Visibility changes still clear
  private content and verify the owner before restoring it. Display preferences
  contain no transcript or feedback; sign-out clears them. Close/header toggle,
  Escape and drawer backdrop dismiss Review. Jump returns to the original chat
  message. Mobile Practice/scaffold insertion keeps Review open with a draft status.
  Coach Markdown remains safe, without raw HTML or inline images.
- **Settings:** a centered page uses the Figma groups Profile, Appearance,
  Learning, and Your data. Rows align on desktop and stack at narrow widths.
  Theme and appearance switches use owner-scoped preferences. There is no default-mode setting:
  every new chat opens in Design coaching, and a stored default mode is left untouched and simply
  ignored. Per-chat response detail lives in the chat's ⋯ menu, not here.
- **Sources and Library:** students manage shared sources in the notebook’s
  Sources tab. Chats can attach files and inspect citations. Upload and Add
  from Library lead the notebook Sources toolbar. Added sources show their
  current use state, with official course materials in a separate section.
  File rows open previews and disclose secondary actions on demand. The
  drawer title is 24px, section headings are 17px, and compact controls use
  13–14px text with 44px touch targets.
- **In-place edit:** replace the original student text and action row with a text-sized
  editor in that same bubble; never duplicate the saved text below it. Measure
  the longest edited line with the field font: short bubbles start at 260px,
  longer lines widen up to the available chat width, aligned to the right. Keep the
  exact original value, a compact 52–360px automatically growing field constrained to the viewport,
  with automatic shrinking and no manual resize/expand control,
  and bottom-right bordered 44px cross/up-arrow controls inside its shared textbox
  border. Reserve a footer beneath the editable text to prevent overlap; the short
  consequence note stays below the box. Keep an accessible
  label and the short replacement/draft consequence note. Enter is a newline,
  Escape/cross cancels with focus returned to Edit, and the up arrow submits
  through the existing revision operation. Theme hover colours distinguish chat
  icons and edit actions; saved stars stay gold. Preserve the separate composer
  draft, stable edit request keys and read-first failed-save recovery.
- **Recovery:** preserve actionable errors, pending-write checks, disabled states
  and unsaved streaming labels even when simplifying ordinary status copy.
  A pending question or edit is wordless progress: bouncing dots only, no note,
  no buttons. A new message leaves the composer at Send and shows in the
  transcript as "You" with a static "sending" marker until the saved copy
  replaces it; the persisted receipt holds its text and attachments, so a
  reload shows it again. A check that finds nothing saved, or a stopped send,
  returns the text and attachments to the composer automatically under the safety of that check, so nothing is sent twice and no
  controls are needed. A check that cannot complete keeps the receipt, keeps the
  dots, and rechecks when the chat reopens. In-progress words are suppressed
  while dots show; terminal outcomes (saved, busy, budget) still announce.
  A pending receipt is recovery state and an in-flight coach turn is recoverable
  through its persisted receipt: neither locks the workspace navigation, so the
  sidebar, other chats and New chat stay clickable while the coach is queuing,
  streaming or awaiting recovery.
  Start my design project and Ask a lecture question on Home also set the mode of an empty chat that is
  already open. Transcript recovery, edit and citation buttons, the mode switch, suggestion chips, the wordmark and
  the drawer's section, Settings, Refresh and Sign out controls keep 44px targets below 768px. Request keys use
  `crypto.randomUUID` when it exists and a `getRandomValues` UUID on plain-HTTP origins, so sending never throws.
  A newer Review status replaces the short "Project summary downloaded." note.

- **Course tools:** in CDE2300, the suggestion above the composer, **More tools**
  and **Tools from the course** in Review insert editable course templates.
  These cover the
  job statement (WHEN I, BUT, HELP ME, SO I), persona, How Might We,
  Crazy 8, Powers of Ten, selection criteria, prioritisation matrix, goals, values and
  features, prototyping plan, test questions and the story arc. Review shows the lecture week when available.
  In an opened Review stage the list stays folded behind a "Tools from the course" button.
  Design coaching Review has three tabs in this order: Progression (stages, next action, tools), Summary
  (skills and stage feedback, plus the next step, decisions and brief outside CDE2300)
  and My work (only messages the owner explicitly starred). Bookmarks keep the original saved stage and author;
  only Lecture Help has a mode tag. The five stage groups stay in canonical order,
  with counts and guidance for empty groups. The current group opens first. A
  populated No stage group follows them and starts collapsed. An opened Progression stage shows its
  criteria, then its latest saved work with Find this message, its coach summary and the folded
  course tools; criteria stay a guide, never ticks or completion. Stage links in
  Progression open that stage's starred messages. Each preview offers Jump to message
  and Remove star; jumps load older history if needed, close Review, focus the exact
  original and highlight it for six seconds. These controls keep 44px phone targets.
  Save failures appear inside My work as well as the Chat status. Feedback remains
  in Summary; My work does not automatically collect transcript or feedback.
  Lecture help opens directly to My work with one list of starred messages.
  Jump to message returns to the saved reply and its citations. Switching back to
  Design coaching restores the saved stage, any pending decision, and project summary export.
  Do not add frameworks that are not in the notes. The empathy map is included at the owner's
  request. The Week 3 slides are not in `lecture_notes/`, so it uses the standard Says, Thinks,
  Does, Feels quadrants (see `COURSE_CONTENT.md`).
- **Hints and reflection:** the **Hint** button beside Send inserts one request: the student
  notes what they tried, and asks for one question back and a lecture tool if one fits,
  never the answer. Templates and hints never ask the coach to do the student's thinking.
  After a confirmed stage move, the milestone banner offers an optional **Add a
  reflection**. Everything inserts editable text and never sends. The row shows two chips
  plus the hint chip, scrolls sideways on phones, and hides while a check-in or milestone
  is showing so only one prompt competes for attention at a time.
- **Scaffold insertion:** an empty draft or an untouched earlier scaffold is replaced.
  Words the student typed are kept and the scaffold is added below them.
- **Home excerpt** in CDE2300 uses the current stage's latest work or the
  newest confirmed milestone's saved excerpt. If neither exists, label
  the saved chat preview as conversation context.
- **Project summary:** the Review header has a download button that saves a Markdown
  copy of the summary, strengths, areas to improve, scores and each stage's work.
  It is built in the browser from the project view; nothing is invented.

## Saved-message presentation

Saved stars use the semantic gold token (`--star`) with a solid fill in Chat and
My work, plus a subtle gold tint behind selected Chat actions. Outline vs solid,
pressed state, accessible names and colour work together. The saved-star selector
must outrank the shared pressed-action style; changing the icon fill alone leaves
it indigo. Useful-answer feedback retains its existing accent styling.

My work has one containing surface. Each stage is an accent-coloured disclosure
with a saved-count badge; expanded content is inset below it along a subtle 1px
guide. Flat message entries use author → content → actions hierarchy and fine
separators, with a larger gap before the next stage. Jump is a quiet text action;
the gold star removes that saved item. Previews are server-limited to 320 characters
and visually limited to six lines, with a height bound for nested Markdown. A
newline-heavy entry must not turn into a wall of text. Full originals remain
available through Jump. Preview links render as text so clipping cannot leave
invisible keyboard links; original chat links stay active. There are no nested
message cards or new
stage-colour legends. Named stage regions/lists and count descriptions convey
parentage without relying on colour. All stage/action controls are at least 44px.

## Do's and Don'ts
- Do use icons for familiar actions and text for ambiguous learning choices.
- Do preserve focus, keyboard names and reduced-motion preferences.
- Do keep stage labels and next actions authoritative to the backend.
- Don't add Streamlit links or decorative status copy.
- Contribution counts, check-ins and milestone copy are allowed when derived from saved API data.
- Don't present image generation, folder CRUD or fabricated achievements (invented streaks,
  badges, scores or milestones) as working. Keep at most one check-in and one milestone visible.

## Workspace layout and panel sizing

`src/workspaceLayout.tsx` decides where the sidebar and Review sit. It uses the window width and the
saved panel widths, not one fixed breakpoint. The chat column stays at 600 px or wider while panels are docked.

1. **Room for everything:** full sidebar and Review sit beside the chat.
2. **Review would squeeze the chat:** the sidebar becomes a 60 px icon rail first. The saved preference stays
   "expanded", so the full sidebar returns when Review closes or the window grows.
3. **Still too narrow:** Review shrinks toward its 320 px minimum. The saved width is never overwritten.
4. **Still no room:** Review becomes a dismissible right-hand drawer (tablet, 768 px and wider) or a full-screen view
   (phones, under 768 px). Click the dimmed page or press Escape to close it. The sidebar is then as it would be with Review closed.
5. **Sidebar without Review:** docked when `width - sidebar >= 600`, otherwise a rail. The expanded list opens as an overlay drawer
   from the rail or, on phones, the header menu. Escape and the backdrop close the overlay.

**Drag handles** (`ResizeHandle`) sit on the sidebar's right edge and Review's left edge. They exist only while that panel is docked and expanded.
Pointer drag updates the width live inside the limits (sidebar 200 to 360, Review 320 to 640) and never takes the chat below 600 px. Arrow keys
move 16 px (Shift: 64), Home or double-click resets to the defaults (236 and 380). The handle has `role="separator"` with
`aria-valuenow`, a visible hover and focus state and a 14 px hit area. Widths and the user's collapse choice are stored in
`localStorage` under `codesign-layout:v1`. Collapsing the sidebar yourself is remembered. Automatic collapsing is not.

## Editor surfaces (Documents and Canvas)

Both authoring surfaces keep their engines: Tiptap 3 (`StarterKit` plus the configured `Link`) owns the document; React Flow 13
(`@xyflow/react`) owns the typed canvas graph. The UI layer around them is the shared foundation in
`src/components/editor-ui.ts`: MIT Tiptap UI Components copied as source (toolbar, button, separator, mark/heading/list/undo-redo
controls) and shadcn `base-nova` registry wrappers over Base UI 1.9.0 for menu, popover and tooltip. Components are imported only
from that barrel. The Simple Editor template is deliberately not used, and no ProseMirror extension is added.

- **Theme bridge:** `src/styles/editor-ui-tokens.css` maps the components' `--tt-*` variables and semantic colours onto the existing
  `--surface`, `--foreground`, `--line`, `--accent`, `--hover`, `--soft`, `--muted` and `--secondary` tokens. Those tokens already use
  `light-dark()` and `[data-appearance]`, so both appearances are correct without a `.dark` class. Menu and popover content render in a
  portal under `body` and inherit `:root`; a portal container may also carry `ui-theme`. Tailwind utilities stay in their layers and
  Preflight is still not imported, so existing element styles and Markdown are untouched.
- **Scoping:** document styles live under `.doc-editor` (and `.canvas-draft` for the coach draft card); canvas styles under
  `.canvas-editor`. Portal content escapes that ancestor, so canvas-owned popover/menu classes (`.canvas-filter-popover`,
  `.canvas-export-menu`) are top-level but canvas-namespaced. Shared `.artifact-header` / `.artifact-export` definitions are not
  redefined by either surface.
- **CSP:** no runtime stylesheet injection. Tiptap's `injectCSS` stays disabled, component CSS is static, and floating-ui positions
  portals through style properties rather than generated `<style>` elements. Production-build verification of portals is still a
  release check.

**Documents.** A centered reading page at roughly 70 characters (690 px shell, 576 px text at 1440 px) uses 16 px/1.7 body text and
restrained heading steps. One bar holds back, the title, the truthful autosave state, History, Evidence and Save. Formatting is one
grouped ARIA toolbar in the page flow built from the official Tiptap controls — undo/redo, bold/italic, H2/H3, bulleted/numbered
lists — with recognisable glyphs and exact accessible names. A Link popover labelled "Edit link" accepts only `http(s)` or
site-relative addresses and returns focus to its trigger on Escape; coach actions (Ask coach, This paragraph, To canvas) sit at the
trailing edge. Toolbar navigation is roving (arrow keys inside the toolbar, not Tab), and its roving list deliberately ignores Base UI
focus guards so an open Link popover keeps focus and stays open while "Add link" is used. Evidence and version-history panels open
above the page; exports sit in a quiet footer below it, not in the toolbar. Below 600 px the page keeps a 12 px gutter, every format,
link and coach target is 44x44 px, and the formatting run takes three short rows. Focus inside the page is shown by a 2 px accent ring.
List controls toggle both ways: pressing an active bulleted or ordered control returns the text to paragraphs, leaving typed text intact
(an ordered toggle-off can leave one empty item to remove with Backspace).

**Canvas.** The map is the working surface. A title row (back, title, undo, redo, Save) and an action row (autosave status, History, Ask
the coach, Develop into artifact) precede a bordered map card whose toolbar holds Search, a Filters popover and an Export menu. The
surface itself is `clamp(420px, 56vh, 620px)` tall on desktop and `clamp(360px, 52vh, 520px)` below 760 px. The Outline panel follows
with a derived node/connection count; type, title and Add node stay visible, optional description/stage and connection authoring use
native disclosures, and node/edge editing keeps its existing details rows.

- **Filters** are one popover at every width (no responsive reparenting, no duplicate ids). The trigger shows a text count badge; its
  accessible name and the status line spell out the selection ("Filters, 2 active: Type Problem, Stage Problem identification").
  With nothing set it says "No type or stage filters active." — never a claim about Search, which narrows the outline independently.
  Type/Stage state survives closing and reopening; Reset clears both; the dialog carries `aria-label="Filter canvas nodes"`.
- **Exports** are one menu with JSON, outline and SVG items, disabled while saving or in conflict, replacing the former button row.
- **Placement:** `canvasPlacement.ts` gives an outline-added node the first free slot on a fixed grid from (60, 60), using the
  surface's 190 px maximum node width, a 64 px minimum height that grows with wrapped label text, 24 px clear space, and every
  existing node's stored position — including manually dragged ones. It is deterministic, reuses a deleted node's slot, and never
  moves or rewrites existing coordinates; duplication keeps its own offset. There is no automatic graph rearrangement.
- **Access:** every canvas action remains reachable from the Outline without dragging; React Flow keeps its native map keyboard support, pan, zoom and Locate.
At narrow widths controls are 44x44 px by viewport width, not only under a coarse pointer. Popovers and menus close on Escape and return focus to their
trigger. Enter or Space on a focused map node selects it in both the map and the Outline (the same single selection), without editing, autosaving or
adding history. The map's zoom/fit controls use the theme's foreground, surface and line tokens in both appearances.

**Type steps used by these surfaces.** Documents add 20 px titles, 19 px H2, 16.5 px body-adjacent labels and 26/23 px mobile display
steps. Canvas adds a 20 px editor title (16 px under 760 px), 13–14 px compact controls, 12 px field labels and an 11 px count badge.
Radii are 9–10 px for fields and the count pill, 12 px for panels, with 5 px reserved for inline code. These intermediate steps are
intentional; the Impeccable detector reports the literal sizes and radii outside its short documented ramp as advisories, not errors.
