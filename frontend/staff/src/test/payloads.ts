/**
 * Live-shaped payloads for the real-client tests.
 *
 * These are deliberately different numbers from the synthetic fixture so a test
 * can prove live data is rendered and no fixture leaks into real mode. They are
 * test-only: no application module imports this file.
 */

const GENERATED_AT = '2026-11-20T09:00:00+08:00';

export const LIVE_OVERVIEW = {
  generated_at: GENERATED_AT,
  students: 3,
  active_students_week: 2,
  total_conversations: 5,
  median_facione: { value: 2.5, sample_size: 2 },
  median_stage: 'Design specification',
  median_active_days: 1.5,
  stage_distribution: [
    { stage: 'Problem identification', count: 1, percentage: 33.3 },
    { stage: 'Concept generation', count: 0, percentage: 0 },
    { stage: 'Design specification', count: 1, percentage: 33.3 },
    { stage: 'Ethics & Critical Thinking', count: 0, percentage: 0 },
    { stage: 'Reflection', count: 0, percentage: 0 },
    { stage: 'Not started', count: 1, percentage: 33.3 },
  ],
  facione_profile: { analysis: { value: 2.5, sample_size: 2 } },
  weekly_activity: [{ week: '2026-11-09', active_students: 2 }],
  attention_students: [],
  attention_students_count: 0,
  summary: 'Synthetic-but-live-shaped summary.',
  visit_comparison: {
    unit: 'workspace accounts',
    first_visit: false,
    previous_captured_at: '2026-11-13T01:00:00+00:00',
    changes: [
      { stage: 'Problem identification', previous: 3, current: 1, delta: -2 },
      { stage: 'Concept generation', previous: 0, current: 0, delta: 0 },
      { stage: 'Design specification', previous: 0, current: 1, delta: 1 },
      { stage: 'Ethics & Critical Thinking', previous: 0, current: 0, delta: 0 },
      { stage: 'Reflection', previous: 0, current: 0, delta: 0 },
      { stage: 'Not started', previous: 0, current: 1, delta: 1 },
    ],
  },
  populations: {
    registered_accounts: 2,
    guest_workspaces: 1,
    saved_project_notebooks: 1,
    coverage: 'Three separate populations, not a total.',
  },
  since_last_visit: {
    since: '2026-11-13T01:00:00+00:00',
    until: GENERATED_AT,
    new_registered_accounts: 1,
    new_guest_workspaces: 1,
    registered_project_contributors: 1,
    guest_project_contributors: 0,
    project_turns_without_timestamp: 2,
    coverage: 'Four separate counts, never added together.',
  },
};

export const LIVE_CONTRIBUTORS = {
  generated_at: GENERATED_AT,
  timezone: 'Asia/Singapore',
  weeks: [
    { week_start: '2026-10-19', week_end: '2026-10-25', distinct_contributors: 4, saved_contributions: 7 },
    { week_start: '2026-10-26', week_end: '2026-11-01', distinct_contributors: 0, saved_contributions: 0 },
    { week_start: '2026-11-02', week_end: '2026-11-08', distinct_contributors: 2, saved_contributions: 3 },
    { week_start: '2026-11-09', week_end: '2026-11-15', distinct_contributors: 5, saved_contributions: 6 },
  ],
  current_partial_week: { week_start: '2026-11-16', distinct_contributors: 1, saved_contributions: 2 },
  contributions_without_timestamp: 0,
  coverage: 'Distinct registered accounts with at least one saved student turn.',
};

export const LIVE_FOLLOW_UP = {
  generated_at: GENERATED_AT,
  threshold_days: 10,
  rows: [
    {
      id: 'live-s1',
      name: 'Live Learner One',
      last_saved_contribution: '2026-11-01T03:00:00+00:00',
      days_since_saved: 19,
      latest_project: 'Live project',
      reasons: [{ code: 'inactive', reason: 'Last saved contribution 19 days ago.' }],
    },
  ],
};

export const LIVE_PROJECTS = {
  rows: [
    {
      notebook_id: 'live-n1',
      title: 'Live project',
      current_stage: 'Concept generation',
      last_saved_contribution: '2026-11-01T03:00:00+00:00',
      owner_student_id: 'live-s1',
      owner_name: 'Live Learner One',
      owner_type: 'student',
    },
  ],
  total: 1,
  page: 1,
  page_size: 25,
  page_count: 1,
};

export const LIVE_CHAT_CATALOG = {
  rows: [
    {
      id: 'live-n1',
      kind: 'notebook',
      title: 'Live project',
      owner_id: 'live-s1',
      owner_name: 'Live Learner One',
      owner_type: 'student',
      last_active: '2026-11-17T01:00:00+00:00',
      chat_count: 2,
      current_stage: null,
    },
    {
      id: 'live-c2',
      kind: 'standalone',
      title: 'Bus stop pilot',
      owner_id: 'guest_0123456789abcdef0123',
      owner_name: 'Guest 0123',
      owner_type: 'guest',
      last_active: null,
      chat_count: 1,
      current_stage: 'Problem identification',
    },
  ],
  total: 2,
  page: 1,
  page_size: 25,
  page_count: 1,
};

export const LIVE_NOTEBOOK_CHATS = {
  rows: [
    {
      id: 'live-c1',
      title: 'Clinic calm',
      current_stage: 'Concept generation',
      last_active: '2026-11-17T01:00:00+00:00',
      is_original: false,
    },
    {
      id: 'live-n1',
      title: 'Original chat',
      current_stage: 'Design specification',
      last_active: '2026-11-16T02:00:00+00:00',
      is_original: true,
    },
  ],
  total: 2,
  page: 1,
  page_size: 25,
  page_count: 1,
};

const LIVE_NOTEBOOK_SUMMARY = {
  id: 'live-c1',
  title: 'Clinic calm',
  current_stage: 'Concept generation',
  last_active: '2026-11-17T01:00:00+00:00',
  student_messages: 2,
  coach_messages: 1,
  assistant_messages: 1,
  completed_stage_count: 1,
};

export const LIVE_MESSAGE_PAGE = {
  notebook: LIVE_NOTEBOOK_SUMMARY,
  messages: [
    {
      id: 'live-m1',
      role: 'user',
      content: 'Patients wait in silence.',
      created_at: '2026-11-17T01:00:00+00:00',
      attachments: [
        { id: 'live-a1', title: 'waiting-room.jpg', mime: 'image/jpeg', kind: 'image', size: 2048 },
      ],
      citations: [],
    },
    {
      id: 'live-m2',
      role: 'assistant',
      content: 'What would make the wait feel shorter?',
      created_at: '2026-11-17T01:00:05+00:00',
      attachments: [],
      citations: [{ id: 'live-s1', label: 'S1', title: 'Waiting room study' }],
    },
    {
      id: 'live-m3',
      role: 'user',
      content: 'A visible queue number.',
      created_at: '2026-11-17T01:02:00+00:00',
      attachments: [],
      citations: [],
    },
  ],
  next_cursor: 'eyJ0IjoiMjAyNi0xMS0xN1QwMTowMDowMCswMDowMCIsImkiOiJsaXZlLW0xIn0',
};

export const LIVE_CHAT_REVIEW = {
  notebook: LIVE_NOTEBOOK_SUMMARY,
  summary: 'The learner mapped waiting-room friction.',
  facione_scores: { analysis: 2, evaluation: 1 },
  strength_sections: [
    {
      stage_id: 'problem_identification',
      stage: 'Problem identification',
      items: ['Names the queue as a signal.'],
    },
  ],
  improvement_sections: [
    {
      stage_id: 'problem_identification',
      stage: 'Problem identification',
      items: ['Would benefit from observation notes.'],
    },
  ],
  conclusion: 'Continue to concept generation.',
  stage_reviews: {
    problem_identification: {
      stage_id: 'problem_identification',
      stage: 'Problem identification',
      summary: 'Framed the wait as a problem.',
      strengths: ['Clear stakeholder.'],
      areas_to_revisit: ['Evidence from patients.'],
      reasoning_progress: 'Moves from symptom to cause.',
      facione_scores: { analysis: 2 },
    },
  },
  has_personalized_assessment: true,
};

/** The notebook's own saved review: different copy from any child chat. */
export const LIVE_NOTEBOOK_REVIEW = {
  notebook: { ...LIVE_NOTEBOOK_SUMMARY, id: 'live-n1', title: 'Live project' },
  summary: 'Notebook-level synthesis of two chats.',
  facione_scores: {},
  strength_sections: [],
  improvement_sections: [],
  conclusion: '',
  stage_reviews: {},
  has_personalized_assessment: false,
};

export const LIVE_STUDENTS = {
  students: [
    {
      id: 'live-s1',
      name: 'Live Learner One',
      email: 'live-s1@example.edu',
      current_stage: 'Concept generation',
      stage_progress: 2,
      facione_overall: 2.5,
      student_messages: 4,
      active_days: 2,
      last_active: '2026-11-01T03:00:00+00:00',
      needs_attention: [],
      project_count: 1,
      chat_count: 2,
      owner_type: 'student',
    },
  ],
  total: 1,
};

export const LIVE_CRITICAL_THINKING = {
  dimensions: { Analysis: { value: 2.5, sample_size: 2 } },
  stage_distribution: [{ stage: 'Concept generation', count: 1, percentage: 100 }],
  distribution: [
    { band: '2.0–2.5', count: 1 },
    { band: '2.5–3.0', count: 1 },
  ],
  stage_comparison: [{ stage: 'Concept generation', median: 2.5, sample_size: 3 }],
  trend: [{ date: '2026-11-02', median: 2.5, sample_size: 2 }],
};

export const LIVE_ENGAGEMENT = {
  weekly_active_students: [{ week: '2026-11-09', active_students: 2 }],
  weekly_messages: [
    { week: '2026-10-19', student_messages: 7 },
    { week: '2026-10-26', student_messages: 0 },
    { week: '2026-11-02', student_messages: 3 },
    { week: '2026-11-09', student_messages: 6 },
  ],
  active_day_distribution: [{ days: 2, students: 1 }],
  estimated_active_time_distribution: [{ band: '5–15 min', students: 1 }],
  assessed_coach_responses: 2,
  source_grounded_responses: 1,
  source_grounded_percentage: 50,
  inactive_students: [],
  definition: 'Estimated active time groups student messages into sessions.',
};

export const LIVE_RESEARCH = {
  total_observations: 0,
  active_observations: 0,
  coding_status: { coded: 0, partial: 0, uncoded: 0 },
  phases: {},
  mean_confidence: null,
  co_occurrence: [{ left: 'evaluation', right: 'logical', count: 0 }],
  co_absence: [{ code: 'analysis', family: 'facione', observations_without: 0, active_coded: 0 }],
  co_occurrence_note: 'Co-occurrence is descriptive only.',
};

/** Map a staff route to its live-shaped payload for the fake transport. */
export const LIVE_RESPONSES: Record<string, unknown> = {
  '/api/v1/professor/overview': LIVE_OVERVIEW,
  '/api/v1/professor/contributors': LIVE_CONTRIBUTORS,
  '/api/v1/professor/follow-up': LIVE_FOLLOW_UP,
  '/api/v1/professor/projects?page=1&page_size=25': LIVE_PROJECTS,
  '/api/v1/professor/students': LIVE_STUDENTS,
  '/api/v1/professor/critical-thinking': LIVE_CRITICAL_THINKING,
  '/api/v1/professor/engagement': LIVE_ENGAGEMENT,
  '/api/v1/professor/research/summary': LIVE_RESEARCH,
};

export const LECTURER_ME = {
  authenticated: true,
  user: {
    id: 'u-lecturer',
    cognito_sub: 'lecturer-sub',
    email: 'lecturer@example.edu',
    display_name: 'Lecturer Example',
    role: 'lecturer',
    streamlit_access: true,
  },
};

export const STUDENT_ME = {
  authenticated: true,
  user: {
    id: 'u-student',
    cognito_sub: 'student-sub',
    email: 'student@example.edu',
    display_name: 'Student Example',
    role: 'student',
    streamlit_access: true,
  },
};
