/** Synthetic staff fixture. It mirrors the protected API shapes and contains no real people. */
import type {
  ContributorActivityResponse,
  CriticalThinkingResponse,
  EngagementResponse,
  FollowUpResponse,
  LecturerChatCatalogResponse,
  LecturerChatRow,
  OverviewResponse,
  ProfessorNotebookSummary,
  ProfessorReviewProjection,
  ProfessorTranscriptMessage,
  ProjectsResponse,
  ResearchSummaryResponse,
  StudentListItem,
  StudentsResponse,
} from './types';

const GENERATED_AT = '2026-09-13T08:40:00+08:00';

/*
 * Sample visit record. The current counts below are the fixture's own stage and
 * population numbers; the earlier snapshot is invented so the preview shows a
 * returning visit with real signs. It is never used in real mode.
 */
export const SYNTHETIC_OVERVIEW: OverviewResponse = {
  generated_at: GENERATED_AT,
  students: 24,
  active_students_week: 7,
  total_conversations: 18,
  median_facione: { value: 2.35, sample_size: 20 },
  median_stage: 'Concept generation',
  median_active_days: 2,
  stage_distribution: [
    { stage: 'Problem identification', count: 6, percentage: 25 },
    { stage: 'Concept generation', count: 5, percentage: 20.8 },
    { stage: 'Design specification', count: 7, percentage: 29.2 },
    { stage: 'Ethics & Critical Thinking', count: 3, percentage: 12.5 },
    { stage: 'Reflection', count: 3, percentage: 12.5 },
    { stage: 'Not started', count: 0, percentage: 0 },
  ],
  facione_profile: {},
  weekly_activity: [],
  attention_students: [],
  attention_students_count: 0,
  summary: '',
  visit_comparison: {
    unit: 'workspace accounts',
    first_visit: false,
    previous_captured_at: '2026-09-06T08:40:00+08:00',
    changes: [
      { stage: 'Problem identification', previous: 8, current: 6, delta: -2 },
      { stage: 'Concept generation', previous: 5, current: 5, delta: 0 },
      { stage: 'Design specification', previous: 5, current: 7, delta: 2 },
      { stage: 'Ethics & Critical Thinking', previous: 3, current: 3, delta: 0 },
      { stage: 'Reflection', previous: 2, current: 3, delta: 1 },
      { stage: 'Not started', previous: 1, current: 0, delta: -1 },
    ],
  },
  populations: {
    registered_accounts: 20,
    guest_workspaces: 4,
    saved_project_notebooks: 6,
    coverage:
      'Three separate populations, not a total. Registered accounts may have no saved work; guest workspaces are not people; saved project work counts registered notebooks only.',
  },
  since_last_visit: {
    since: '2026-09-06T08:40:00+08:00',
    until: GENERATED_AT,
    new_registered_accounts: 3,
    new_guest_workspaces: 1,
    registered_project_contributors: 2,
    guest_project_contributors: 1,
    project_turns_without_timestamp: 0,
    coverage:
      'Four separate counts, never added together. A project contributor is a distinct owner with at least one saved, non-error student turn whose stored intent is a readable project intent.',
  },
};

export const SYNTHETIC_CONTRIBUTORS: ContributorActivityResponse = {
  generated_at: GENERATED_AT,
  timezone: 'Asia/Singapore',
  weeks: [
    { week_start: '2026-08-17', week_end: '2026-08-23', distinct_contributors: 3, saved_contributions: 3 },
    { week_start: '2026-08-24', week_end: '2026-08-30', distinct_contributors: 0, saved_contributions: 0 },
    { week_start: '2026-08-31', week_end: '2026-09-06', distinct_contributors: 4, saved_contributions: 5 },
    { week_start: '2026-09-07', week_end: '2026-09-13', distinct_contributors: 6, saved_contributions: 9 },
  ],
  current_partial_week: {
    week_start: '2026-09-14',
    distinct_contributors: 2,
    saved_contributions: 3,
  },
  contributions_without_timestamp: 0,
  coverage:
    'Distinct registered accounts with at least one saved student turn. Guest workspaces are excluded. Each account counts once per week; do not add weekly counts to make a people total.',
  /*
   * Explicitly synthetic prompt stack: invented counts that reconcile with the
   * saved_contributions above (3, 0, 5, 9), including a recorded zero week and a
   * populated Unknown bucket. No real student, prompt or workspace data.
   */
  prompt_intents: {
    unit: 'saved student turns',
    timezone: 'Asia/Singapore',
    intents: ['lecture_help', 'improve_design', 'project_coaching', 'unknown'],
    weeks: [
      {
        week_start: '2026-08-17',
        week_end: '2026-08-23',
        counts: { lecture_help: 2, improve_design: 1, project_coaching: 0, unknown: 0 },
        total: 3,
      },
      {
        week_start: '2026-08-24',
        week_end: '2026-08-30',
        counts: { lecture_help: 0, improve_design: 0, project_coaching: 0, unknown: 0 },
        total: 0,
      },
      {
        week_start: '2026-08-31',
        week_end: '2026-09-06',
        counts: { lecture_help: 1, improve_design: 2, project_coaching: 1, unknown: 1 },
        total: 5,
      },
      {
        week_start: '2026-09-07',
        week_end: '2026-09-13',
        counts: { lecture_help: 4, improve_design: 2, project_coaching: 2, unknown: 1 },
        total: 9,
      },
    ],
    coverage:
      'Registered accounts only. Each count is a saved student turn grouped by its stored intent for that complete Monday-start Asia/Singapore week. Turns with no stored or recognised intent stay in Unknown and are never inferred from prompt text.',
  },
};

export const SYNTHETIC_FOLLOW_UP: FollowUpResponse = {
  generated_at: GENERATED_AT,
  threshold_days: 14,
  rows: [
    {
      id: 's-04',
      name: 'Dara Silva',
      last_saved_contribution: '2026-08-23T04:10:00+00:00',
      days_since_saved: 21,
      latest_project: 'Campus food waste audit',
      reasons: [{ code: 'inactive', reason: 'Last saved contribution 21 days ago.' }],
    },
    {
      id: 's-12',
      name: 'Lila Moreau',
      last_saved_contribution: '2026-08-26T07:30:00+00:00',
      days_since_saved: 18,
      latest_project: 'Library quiet-zone study',
      reasons: [{ code: 'inactive', reason: 'Last saved contribution 18 days ago.' }],
    },
    {
      id: 's-11',
      name: 'Kabir Nair',
      last_saved_contribution: '2026-08-27T02:15:00+00:00',
      days_since_saved: 17,
      latest_project: 'Accessible bus boarding',
      reasons: [{ code: 'inactive', reason: 'Last saved contribution 17 days ago.' }],
    },
    {
      id: 's-06',
      name: 'Farid Haddad',
      last_saved_contribution: '2026-08-28T09:05:00+00:00',
      days_since_saved: 16,
      latest_project: 'Library quiet-zone study',
      reasons: [{ code: 'inactive', reason: 'Last saved contribution 16 days ago.' }],
    },
  ],
};

/**
 * The synthetic projects list; declared before the roster so each roster row's
 * project count is derived from the same rows the Projects tab lists.
 */
export const SYNTHETIC_PROJECTS: ProjectsResponse = {
  rows: [
    {
      notebook_id: 'n-01',
      title: 'Night-market wayfinding',
      current_stage: 'Design specification',
      last_saved_contribution: '2026-09-13T06:00:00+00:00',
      owner_student_id: 's-01',
      owner_name: 'Aiko Tan',
      owner_type: 'student',
    },
    {
      notebook_id: 'n-03',
      title: 'Clinic waiting room calm',
      current_stage: 'Ethics & Critical Thinking',
      last_saved_contribution: '2026-09-13T09:20:00+00:00',
      owner_student_id: 's-03',
      owner_name: 'Chen Wei',
      owner_type: 'student',
    },
    {
      notebook_id: 'n-02',
      title: 'Reusable cup return loop',
      current_stage: 'Concept generation',
      last_saved_contribution: '2026-09-12T11:10:00+00:00',
      owner_student_id: 's-02',
      owner_name: 'Ben Okafor',
      owner_type: 'student',
    },
    {
      notebook_id: 'n-06',
      title: 'Library quiet-zone study',
      current_stage: 'Concept generation',
      last_saved_contribution: '2026-08-26T07:30:00+00:00',
      owner_student_id: 's-12',
      owner_name: 'Lila Moreau',
      owner_type: 'student',
    },
    {
      notebook_id: 'n-05',
      title: 'Accessible bus boarding',
      current_stage: 'Problem identification',
      last_saved_contribution: '2026-08-27T02:15:00+00:00',
      owner_student_id: 's-11',
      owner_name: 'Kabir Nair',
      owner_type: 'student',
    },
    {
      notebook_id: 'n-04',
      title: 'Campus food waste audit',
      current_stage: 'Concept generation',
      last_saved_contribution: '2026-08-23T04:10:00+00:00',
      owner_student_id: 's-04',
      owner_name: 'Dara Silva',
      owner_type: 'student',
    },
  ],
  total: 6,
  page: 1,
  page_size: 25,
  page_count: 1,
};

/**
 * The synthetic chats and notebooks, built from one tree so a folder's
 * `chat_count`, the chats it expands to, and the roster's chat count can never
 * disagree. No real person, title, message or review appears here.
 */
const SYNTHETIC_OWNERS = {
  aiko: { owner_id: 's-01', owner_name: 'Aiko Tan', owner_type: 'student' as const },
  ben: { owner_id: 's-02', owner_name: 'Ben Okafor', owner_type: 'student' as const },
  guest: {
    owner_id: 'guest_0123456789abcdef0123',
    owner_name: 'Guest 0123',
    owner_type: 'guest' as const,
  },
};

/** Notebook header of one synthetic chat or folder. */
function notebookSummary(
  id: string,
  title: string,
  currentStage: string | null,
  lastActive: string | null,
): ProfessorNotebookSummary {
  return {
    id,
    title,
    current_stage: currentStage,
    last_active: lastActive,
    student_messages: 0,
    coach_messages: 0,
    assistant_messages: 0,
    completed_stage_count: 0,
  };
}

/** A projection with nothing saved: the explicit empty review state. */
function emptyReview(notebook: ProfessorNotebookSummary): ProfessorReviewProjection {
  return {
    notebook,
    summary: '',
    facione_scores: {},
    strength_sections: [],
    improvement_sections: [],
    conclusion: '',
    stage_reviews: {},
    has_personalized_assessment: false,
  };
}

interface SyntheticChat {
  id: string;
  owner: (typeof SYNTHETIC_OWNERS)[keyof typeof SYNTHETIC_OWNERS];
  /** Parent notebook id for a linked or Original chat; null when standalone. */
  parent_id: string | null;
  is_original: boolean;
  title: string;
  current_stage: string | null;
  last_active: string | null;
  messages: ProfessorTranscriptMessage[];
  review: ProfessorReviewProjection;
}

interface SyntheticNotebook {
  id: string;
  owner: (typeof SYNTHETIC_OWNERS)[keyof typeof SYNTHETIC_OWNERS];
  title: string;
  own_review: ProfessorReviewProjection;
}

const SYNTHETIC_NOTEBOOK_RECORDS: SyntheticNotebook[] = [
  {
    id: 'n-01',
    owner: SYNTHETIC_OWNERS.aiko,
    title: 'Night-market wayfinding',
    own_review: {
      notebook: notebookSummary('n-01', 'Night-market wayfinding', null, '2026-09-13T06:00:00+00:00'),
      summary: 'Notebook review: three chats on night-market wayfinding.',
      facione_scores: { analysis: 2 },
      strength_sections: [
        {
          stage_id: 'problem_identification',
          stage: 'Problem identification',
          items: ['Two chats agree on the visitor’s first ten steps.'],
        },
      ],
      improvement_sections: [],
      conclusion: 'Enough shared evidence to compare concepts next.',
      stage_reviews: {},
      has_personalized_assessment: true,
    },
  },
  {
    id: 'n-04',
    owner: SYNTHETIC_OWNERS.aiko,
    title: 'Campus food waste audit',
    own_review: emptyReview(notebookSummary('n-04', 'Campus food waste audit', null, null)),
  },
];

const SYNTHETIC_CHAT_RECORDS: SyntheticChat[] = [
  {
    id: 'c-12',
    owner: SYNTHETIC_OWNERS.aiko,
    parent_id: 'n-01',
    is_original: false,
    title: 'Interview synthesis',
    current_stage: 'Concept generation',
    last_active: '2026-09-13T06:00:00+00:00',
    messages: [
      {
        id: 'm-c12-1',
        role: 'user',
        content: 'We interviewed six night-market vendors.',
        created_at: '2026-09-13T05:58:00+00:00',
        attachments: [
          {
            id: 'a-c12-1',
            title: 'vendor-notes.pdf',
            mime: 'application/pdf',
            kind: 'document',
            size: 51200,
          },
        ],
        citations: [],
      },
      {
        id: 'm-c12-2',
        role: 'assistant',
        content: 'What pattern repeats across vendors?',
        created_at: '2026-09-13T05:59:00+00:00',
        attachments: [],
        citations: [{ id: 'src-1', label: 'S1', title: 'Night-market observation notes' }],
      },
      {
        id: 'm-c12-3',
        role: 'user',
        content: 'Lighting matters more than signage.',
        created_at: '2026-09-13T06:00:00+00:00',
        attachments: [],
        citations: [],
      },
    ],
    review: {
      notebook: notebookSummary('c-12', 'Interview synthesis', 'Concept generation', '2026-09-13T06:00:00+00:00'),
      summary: 'The learner compared vendor interviews and found a lighting theme.',
      facione_scores: { analysis: 2 },
      strength_sections: [
        {
          stage_id: 'concept_generation',
          stage: 'Concept generation',
          items: ['Compares three vendors before concluding.'],
        },
      ],
      improvement_sections: [],
      conclusion: '',
      stage_reviews: {
        concept_generation: {
          stage_id: 'concept_generation',
          stage: 'Concept generation',
          summary: 'Synthesised interviews into one theme.',
          strengths: ['Groups repeated needs.'],
          areas_to_revisit: ['Lighting evidence from more stalls.'],
          reasoning_progress: 'From notes to themes.',
          facione_scores: { analysis: 2 },
        },
      },
      has_personalized_assessment: true,
    },
  },
  {
    id: 'c-11',
    owner: SYNTHETIC_OWNERS.aiko,
    parent_id: 'n-01',
    is_original: false,
    title: 'Night-market sign audit',
    current_stage: 'Problem identification',
    last_active: '2026-09-12T09:30:00+00:00',
    // A saved learner prompt with no coach reply: a real, readable chat.
    messages: [
      {
        id: 'm-c11-1',
        role: 'user',
        content: 'The signs point away from the stalls.',
        created_at: '2026-09-12T09:30:00+00:00',
        attachments: [],
        citations: [],
      },
    ],
    review: emptyReview(notebookSummary('c-11', 'Night-market sign audit', 'Problem identification', '2026-09-12T09:30:00+00:00')),
  },
  {
    id: 'n-01',
    owner: SYNTHETIC_OWNERS.aiko,
    parent_id: 'n-01',
    is_original: true,
    title: 'Original chat',
    current_stage: 'Design specification',
    last_active: '2026-09-11T02:00:00+00:00',
    messages: [
      {
        id: 'm-n01-1',
        role: 'user',
        content: 'How might we help visitors find the stalls?',
        created_at: '2026-09-11T01:58:00+00:00',
        attachments: [],
        citations: [],
      },
      {
        id: 'm-n01-2',
        role: 'assistant',
        content: 'Start from the visitor’s first ten steps.',
        created_at: '2026-09-11T02:00:00+00:00',
        attachments: [],
        citations: [],
      },
    ],
    review: {
      notebook: notebookSummary('n-01', 'Original chat', 'Design specification', '2026-09-11T02:00:00+00:00'),
      summary: 'The learner framed the walk from the station to the first stall.',
      facione_scores: {},
      strength_sections: [],
      improvement_sections: [],
      conclusion: '',
      stage_reviews: {},
      has_personalized_assessment: false,
    },
  },
  {
    id: 'c-21',
    owner: SYNTHETIC_OWNERS.ben,
    parent_id: null,
    is_original: false,
    title: 'Reusable cup return loop',
    current_stage: 'Concept generation',
    last_active: '2026-09-12T11:10:00+00:00',
    messages: [
      {
        id: 'm-c21-1',
        role: 'user',
        content: 'Cups pile up after 9pm.',
        created_at: '2026-09-12T11:08:00+00:00',
        attachments: [],
        citations: [],
      },
      {
        id: 'm-c21-2',
        role: 'assistant',
        content: 'Which return point is closest to the exit?',
        created_at: '2026-09-12T11:10:00+00:00',
        attachments: [],
        citations: [],
      },
    ],
    review: {
      notebook: notebookSummary('c-21', 'Reusable cup return loop', 'Concept generation', '2026-09-12T11:10:00+00:00'),
      summary: 'The learner located the return point at the exit.',
      facione_scores: {},
      strength_sections: [],
      improvement_sections: [],
      conclusion: '',
      stage_reviews: {},
      has_personalized_assessment: false,
    },
  },
  {
    id: 'c-31',
    owner: SYNTHETIC_OWNERS.guest,
    parent_id: null,
    is_original: false,
    title: 'Accessible bus boarding',
    current_stage: 'Problem identification',
    last_active: '2026-09-10T04:00:00+00:00',
    messages: [
      {
        id: 'm-c31-1',
        role: 'user',
        content: 'Wheelchair users queue at the narrow door.',
        created_at: '2026-09-10T03:58:00+00:00',
        attachments: [],
        citations: [],
      },
      {
        id: 'm-c31-2',
        role: 'assistant',
        content: 'Where does the queue block the ramp?',
        created_at: '2026-09-10T04:00:00+00:00',
        attachments: [],
        citations: [],
      },
    ],
    review: emptyReview(notebookSummary('c-31', 'Accessible bus boarding', 'Problem identification', '2026-09-10T04:00:00+00:00')),
  },
];

/** Parse a saved timestamp for ordering; an unparsable value sorts last. */
function fixtureTime(value: string | null): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/** Newest activity first, then title, then stable id: the server's rule. */
function newestFirst<T extends { last_active: string | null; title: string; id: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const aTime = fixtureTime(a.last_active);
    const bTime = fixtureTime(b.last_active);
    if (aTime !== null && bTime !== null && aTime !== bTime) return bTime - aTime;
    if (aTime === null && bTime !== null) return 1;
    if (aTime !== null && bTime === null) return -1;
    const byTitle = a.title.toLowerCase().localeCompare(b.title.toLowerCase());
    return byTitle !== 0 ? byTitle : a.id.localeCompare(b.id);
  });
}

/** Newest saved activity among a folder's chats, or null when it has none. */
function newestActivity(chats: SyntheticChat[]): string | null {
  const dated = chats.filter((chat) => fixtureTime(chat.last_active) !== null);
  if (dated.length === 0) return null;
  return newestFirst(dated.map(chatRow))[0].last_active;
}

/** One chat row exactly as the folder route returns it. */
function chatRow(chat: SyntheticChat): LecturerChatRow {
  return {
    id: chat.id,
    title: chat.title,
    current_stage: chat.current_stage,
    last_active: chat.last_active,
    is_original: chat.is_original,
  };
}

const chatsOf = (notebookId: string): SyntheticChat[] =>
  newestFirst(SYNTHETIC_CHAT_RECORDS.filter((chat) => chat.parent_id === notebookId));

/** Each notebook folder's chats, ordered as the folder route returns them. */
export const SYNTHETIC_NOTEBOOK_CHATS: Record<string, LecturerChatRow[]> = Object.fromEntries(
  SYNTHETIC_NOTEBOOK_RECORDS.map((notebook) => [
    notebook.id,
    chatsOf(notebook.id).map(chatRow),
  ]),
);

/** Each chat's transcript and saved review, keyed by the selected chat id. */
export const SYNTHETIC_CONVERSATIONS: Record<
  string,
  { messages: ProfessorTranscriptMessage[]; review: ProfessorReviewProjection }
> = Object.fromEntries(
  SYNTHETIC_CHAT_RECORDS.map((chat) => [chat.id, { messages: chat.messages, review: chat.review }]),
);

/** The public owner of each synthetic chat, keyed by chat id. */
export const SYNTHETIC_CONVERSATION_OWNERS: Record<string, string> = Object.fromEntries(
  SYNTHETIC_CHAT_RECORDS.map((chat) => [chat.id, chat.owner.owner_id]),
);

/** Each notebook folder's own saved review, keyed by the immutable folder id. */
export const SYNTHETIC_NOTEBOOK_REVIEWS: Record<string, ProfessorReviewProjection> =
  Object.fromEntries(
    SYNTHETIC_NOTEBOOK_RECORDS.map((notebook) => [notebook.id, notebook.own_review]),
  );

/** The top-level catalog rows, newest activity first, with counted chats. */
export const SYNTHETIC_CHAT_CATALOG: LecturerChatCatalogResponse = {
  rows: newestFirst([
    ...SYNTHETIC_NOTEBOOK_RECORDS.map((notebook) => ({
      id: notebook.id,
      kind: 'notebook' as const,
      title: notebook.title,
      owner_id: notebook.owner.owner_id,
      owner_name: notebook.owner.owner_name,
      owner_type: notebook.owner.owner_type,
      last_active: newestActivity(
        SYNTHETIC_CHAT_RECORDS.filter((chat) => chat.parent_id === notebook.id),
      ),
      chat_count: SYNTHETIC_CHAT_RECORDS.filter((chat) => chat.parent_id === notebook.id).length,
      current_stage: null,
    })),
    ...SYNTHETIC_CHAT_RECORDS.filter((chat) => chat.parent_id === null).map((chat) => ({
      id: chat.id,
      kind: 'standalone' as const,
      title: chat.title,
      owner_id: chat.owner.owner_id,
      owner_name: chat.owner.owner_name,
      owner_type: chat.owner.owner_type,
      last_active: chat.last_active,
      chat_count: 1,
      current_stage: chat.current_stage,
    })),
  ]),
  total: SYNTHETIC_NOTEBOOK_RECORDS.length
    + SYNTHETIC_CHAT_RECORDS.filter((chat) => chat.parent_id === null).length,
  page: 1,
  page_size: 25,
  page_count: 1,
};

/** Selectable chats owned by one public identity, matching the roster count. */
function syntheticChatCount(ownerId: string): number {
  return SYNTHETIC_CHAT_CATALOG.rows
    .filter((row) => row.owner_id === ownerId)
    .reduce((total, row) => total + row.chat_count, 0);
}

const attention = (reason: string) => [{ code: 'inactive', reason }];

/** Roster rows before the additive project fields. */
const SYNTHETIC_ROSTER: StudentListItem[] = [
    {
      id: 's-01',
      name: 'Aiko Tan',
      current_stage: 'Design specification',
      stage_progress: 3,
      facione_overall: 2.9,
      student_messages: 4,
      active_days: 3,
      last_active: '2026-09-13T06:00:00+00:00',
      needs_attention: [],
    },
    {
      id: 's-03',
      name: 'Chen Wei',
      current_stage: 'Ethics & Critical Thinking',
      stage_progress: 4,
      facione_overall: 3.1,
      student_messages: 5,
      active_days: 4,
      last_active: '2026-09-13T09:20:00+00:00',
      needs_attention: [],
    },
    {
      id: 's-07',
      name: 'Grace Lim',
      current_stage: 'Design specification',
      stage_progress: 3,
      facione_overall: 2.6,
      student_messages: 3,
      active_days: 2,
      last_active: '2026-09-13T03:40:00+00:00',
      needs_attention: [],
    },
    {
      id: 's-02',
      name: 'Ben Okafor',
      current_stage: 'Concept generation',
      stage_progress: 2,
      facione_overall: 2.2,
      student_messages: 2,
      active_days: 2,
      last_active: '2026-09-12T11:10:00+00:00',
      needs_attention: [],
    },
    {
      id: 's-09',
      name: 'Ibrahim Yusuf',
      current_stage: 'Ethics & Critical Thinking',
      stage_progress: 4,
      facione_overall: 2.4,
      student_messages: 2,
      active_days: 1,
      last_active: '2026-09-12T05:25:00+00:00',
      needs_attention: [],
    },
    {
      id: 's-05',
      name: 'Elif Kaya',
      current_stage: 'Problem identification',
      stage_progress: 1,
      facione_overall: null,
      student_messages: 0,
      active_days: 1,
      last_active: '2026-09-08T02:00:00+00:00',
      needs_attention: [],
    },
    {
      id: 's-06',
      name: 'Farid Haddad',
      current_stage: 'Concept generation',
      stage_progress: 2,
      facione_overall: 2.0,
      student_messages: 2,
      active_days: 2,
      last_active: '2026-08-28T09:05:00+00:00',
      needs_attention: attention('Last saved contribution 16 days ago.'),
    },
    {
      id: 's-11',
      name: 'Kabir Nair',
      current_stage: 'Problem identification',
      stage_progress: 1,
      facione_overall: 1.8,
      student_messages: 1,
      active_days: 1,
      last_active: '2026-08-27T02:15:00+00:00',
      needs_attention: attention('Last saved contribution 17 days ago.'),
    },
    {
      id: 's-12',
      name: 'Lila Moreau',
      current_stage: 'Concept generation',
      stage_progress: 2,
      facione_overall: null,
      student_messages: 0,
      active_days: 1,
      last_active: '2026-08-26T07:30:00+00:00',
      needs_attention: attention('Last saved contribution 18 days ago.'),
    },
    {
      id: 's-04',
      name: 'Dara Silva',
      current_stage: 'Concept generation',
      stage_progress: 2,
      facione_overall: 2.1,
      student_messages: 1,
      active_days: 1,
      last_active: '2026-08-23T04:10:00+00:00',
      needs_attention: attention('Last saved contribution 21 days ago.'),
    },
    {
      id: 's-08',
      name: 'Hana Sato',
      current_stage: 'Concept generation',
      stage_progress: 2,
      facione_overall: null,
      student_messages: 0,
      active_days: 0,
      last_active: null,
      needs_attention: [],
    },
    {
      id: 's-10',
      name: 'Joan Park',
      current_stage: 'Problem identification',
      stage_progress: 1,
      facione_overall: null,
      student_messages: 0,
      active_days: 0,
      last_active: null,
      needs_attention: [],
    },
];

/**
 * The roster with one verified project count, one counted chat total and an
 * explicit owner kind per row.
 *
 * Project counts come from the same synthetic project rows the Projects tab
 * lists; chat counts come from the same catalog rows the Chats tab pages, so
 * both always reconcile with the filtered totals those views show.
 */
export const SYNTHETIC_STUDENTS: StudentsResponse = {
  total: 24,
  students: SYNTHETIC_ROSTER.map((row) => ({
    ...row,
    owner_type: 'student',
    project_count: SYNTHETIC_PROJECTS.rows.filter((project) => project.owner_student_id === row.id).length,
    chat_count: syntheticChatCount(row.id),
  })),
};

export const SYNTHETIC_CRITICAL_THINKING: CriticalThinkingResponse = {
  dimensions: {
    Analysis: { value: 2.7, sample_size: 20 },
    Interpretation: { value: 2.1, sample_size: 20 },
    Inference: { value: 2.4, sample_size: 20 },
    Evaluation: { value: 1.8, sample_size: 18 },
    Explanation: { value: 2.2, sample_size: 19 },
    'Self-Regulation': { value: 1.9, sample_size: 17 },
  },
  stage_distribution: SYNTHETIC_OVERVIEW.stage_distribution,
  distribution: [
    { band: '1.0–1.5', count: 2 },
    { band: '1.5–2.0', count: 5 },
    { band: '2.0–2.5', count: 7 },
    { band: '2.5–3.0', count: 4 },
    { band: '3.0–3.5', count: 2 },
    { band: '3.5–4.0', count: 0 },
  ],
  stage_comparison: [
    { stage: 'Problem identification', median: 2.1, sample_size: 3 },
    { stage: 'Concept generation', median: 2.6, sample_size: 5 },
    { stage: 'Design specification', median: 2.4, sample_size: 4 },
  ],
  trend: [],
};

export const SYNTHETIC_ENGAGEMENT: EngagementResponse = {
  weekly_active_students: [
    { week: '2026-08-17', active_students: 3 },
    { week: '2026-08-24', active_students: 0 },
    { week: '2026-08-31', active_students: 4 },
    { week: '2026-09-07', active_students: 6 },
  ],
  weekly_messages: [
    { week: '2026-08-17', student_messages: 3 },
    { week: '2026-08-24', student_messages: 0 },
    { week: '2026-08-31', student_messages: 5 },
    { week: '2026-09-07', student_messages: 9 },
  ],
  active_day_distribution: [
    { days: 1, students: 6 },
    { days: 2, students: 9 },
    { days: 3, students: 5 },
    { days: 4, students: 3 },
    { days: 5, students: 1 },
  ],
  estimated_active_time_distribution: [],
  assessed_coach_responses: 20,
  source_grounded_responses: 12,
  source_grounded_percentage: 60,
  inactive_students: [],
  definition:
    'Saved student turns and active days only. Volume is not a measure of learning quality.',
};

export const SYNTHETIC_RESEARCH: ResearchSummaryResponse = {
  total_observations: 0,
  active_observations: 0,
  coding_status: { coded: 0, partial: 0, uncoded: 0 },
  phases: {},
  mean_confidence: null,
  co_occurrence: [],
  co_absence: [],
  co_occurrence_note: '',
};
