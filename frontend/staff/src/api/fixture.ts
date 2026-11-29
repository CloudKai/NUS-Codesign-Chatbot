/** Synthetic staff fixture. It mirrors the protected API shapes and contains no real people. */
import type {
  ContributorActivityResponse,
  CriticalThinkingResponse,
  EngagementResponse,
  FollowUpResponse,
  OverviewResponse,
  ProjectsResponse,
  ResearchSummaryResponse,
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

const attention = (reason: string) => [{ code: 'inactive', reason }];

export const SYNTHETIC_STUDENTS: StudentsResponse = {
  total: 24,
  students: [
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
  ],
};

export const SYNTHETIC_PROJECTS: ProjectsResponse = {
  rows: [
    {
      notebook_id: 'n-01',
      title: 'Night-market wayfinding',
      current_stage: 'Design specification',
      last_saved_contribution: '2026-09-13T06:00:00+00:00',
      owner_student_id: 's-01',
    },
    {
      notebook_id: 'n-03',
      title: 'Clinic waiting room calm',
      current_stage: 'Ethics & Critical Thinking',
      last_saved_contribution: '2026-09-13T09:20:00+00:00',
      owner_student_id: 's-03',
    },
    {
      notebook_id: 'n-02',
      title: 'Reusable cup return loop',
      current_stage: 'Concept generation',
      last_saved_contribution: '2026-09-12T11:10:00+00:00',
      owner_student_id: 's-02',
    },
    {
      notebook_id: 'n-06',
      title: 'Library quiet-zone study',
      current_stage: 'Concept generation',
      last_saved_contribution: '2026-08-26T07:30:00+00:00',
      owner_student_id: 's-12',
    },
    {
      notebook_id: 'n-05',
      title: 'Accessible bus boarding',
      current_stage: 'Problem identification',
      last_saved_contribution: '2026-08-27T02:15:00+00:00',
      owner_student_id: 's-11',
    },
    {
      notebook_id: 'n-04',
      title: 'Campus food waste audit',
      current_stage: 'Concept generation',
      last_saved_contribution: '2026-08-23T04:10:00+00:00',
      owner_student_id: 's-04',
    },
  ],
  total: 6,
  page: 1,
  page_size: 25,
  page_count: 1,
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
