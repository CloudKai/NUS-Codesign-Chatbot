# Lecturer guide

The lecturer workbench shows how your class uses the companion and lets
research staff validate the provisional research coding. It runs in the
protected Streamlit app. Everything here is read-only for student work: you
can inspect a student's chats, sources and progress, but not change them.

## Get access

You need a verified account (Cognito sign-in) and a persisted **lecturer**
or **admin** role in the app's user records. The app checks the role in its
own database on every request, so removing it takes effect straight away.
A signed-in student gets "Professor access required" (403); a request
without a sign-in gets "Not authenticated" (401). Details:
[security boundaries](../SECURITY_BOUNDARIES.md).

Locally, the protected Streamlit app is at `http://127.0.0.1:8080/streamlit/`
when started with `sh scripts/start.sh` (see the [README](../../README.md)).
A mock stack has no seeded staff user, so the workbench needs a real
Cognito account with the staff role.

## The five pages

| Page | What it shows |
| --- | --- |
| **Overview** | Class snapshot: students enrolled, students active in the last 7 days, students needing follow-up, and weekly active students. |
| **Students** | A roster you can search and filter by **Stage** (including Not started) and **Attention** (Needs attention). Open a student to see their notebooks, then one notebook's workspace. |
| **Critical thinking** | Descriptive critical-thinking patterns across the latest assessed responses. Trends are descriptive and do not establish cause. |
| **Participation** | Active students, student messages by week, weekly active students, the activity distribution, recently inactive students and how often coaching drew on sources. |
| **Research review** | The queue of provisional research observations, each linked to the exact student words, with human validation and an audited CSV export. |

### A student's workspace

Opening a notebook shows four tabs, the same information the student sees:

- **Chat**: the full conversation, including edits as the student left them.
- **Sources**: the student's uploaded sources and course materials used.
- **Progression**: the five stages, completed stages and the student's
  confirmed stage decisions.
- **Review**: stage feedback and the review summary.

On a phone the workbench offers Roster, Chat, Sources and Thinking Path views.

## Research coding

Each assessed student turn can carry provisional research codes: one
dominant **CLEAR** strategy, up to two **Facione** behaviour tags, and
design-ethics concepts. Each code cites a short quote from the student and a
confidence.

These codes are **observations for research, not grades**. They never change
the coaching, the student's stage or anything the student sees. Students do
not see codes or scores from this page. Method and safeguards:
[learning measures](../LEARNING_BASELINE.md).

## Validate observations

On **Research review**:

1. Filter the queue by student or notebook, coding status (coded, partial,
   uncoded) or phase.
2. Open an observation. The evidence offsets point into the unchanged student
   message.
3. Record a **validation decision**: the validated coding status, CLEAR
   strategy, up to two Facione behaviours, ethics concepts and a **review
   rationale**. A rationale is required.
4. Once an observation has two or more reviews, **Adjudicate reviews**
   records the final decision.

Reviews are append-only and attributed to your signed-in staff account. The
summary shows active observations, coded and partial counts, mean evidence
confidence and post-hoc co-occurrence counts (labelled "not a grade").

## Export

**Prepare CSV** builds an audited export of the active observations. Each
export is recorded, and cell values are made safe to open in a spreadsheet. Treat the file as research data under your approved protocol: it
contains student-derived text and identifiers.

## Privacy

- Logs and error messages never contain student text.
- Student uploads and course materials stay scoped to the student's notebook.
- Do not share exports or screenshots outside the approved research process.

## Related

- [How reviews work](../REVIEWS.md): what students see in Review and when
  stage feedback and Deep Review run.
- [Student guide](STUDENT_GUIDE.md): the student's view.
- [API overview](../API.md#lecturer-and-research): the lecturer routes.
