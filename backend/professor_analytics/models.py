"""Typed public contracts for the professor analytics API.

The models deliberately expose learning aggregates, not authentication claims,
storage keys, or source contents.  Individual conversation text is available
only from the authorised student-detail endpoint.
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


class AttentionSignal(BaseModel):
    """One transparent, deterministic reason to invite staff follow-up."""

    code: str
    reason: str


class StageDistributionItem(BaseModel):
    """Class count and share at one authoritative thinking stage."""

    stage: str
    count: int
    percentage: float


class StageCountDelta(BaseModel):
    """Observed count change at one stage between two recorded Home snapshots.

    This is a difference between two saved projections, not a claim that a
    student moved between stages.
    """

    stage: str
    previous: int
    current: int
    delta: int


class HomeVisitComparison(BaseModel):
    """Current stage counts against this staff member's previous Home visit.

    ``first_visit`` is true when no earlier visit is on record, in which case
    ``previous_captured_at`` is null and ``changes`` is empty: the API never
    fabricates a zero baseline.
    """

    unit: str
    first_visit: bool
    previous_captured_at: str | None = None
    changes: list[StageCountDelta] = Field(default_factory=list)


class ScoreValue(BaseModel):
    """A score value that remains nullable when no valid assessment exists."""

    value: float | None = None
    sample_size: int = 0


class HomePopulations(BaseModel):
    """Three separate Home populations with their visible coverage definition.

    The counts answer different questions and are never summed: registered
    accounts may have no saved work, guest workspaces are not people, and saved
    project work counts registered and guest-owned notebooks with saved work.
    """

    registered_accounts: int = 0
    guest_workspaces: int = 0
    saved_project_notebooks: int = 0
    coverage: str = ""


class HomeSinceLastVisit(BaseModel):
    """Distinct event counts observed since this staff member's previous visit.

    ``since`` is the server timestamp recorded on the previous visit's last
    successful Home read and ``until`` is this response's ``generated_at``. The
    window is half-open, so a row stamped exactly at ``since`` belongs to the
    previous visit. Counts have four different units and are never summed; they
    carry no owner, notebook or account identifier.
    """

    since: str
    until: str
    new_registered_accounts: int = 0
    new_guest_workspaces: int = 0
    registered_project_contributors: int = 0
    guest_project_contributors: int = 0
    project_turns_without_timestamp: int = 0
    coverage: str = ""


class StudentListItem(BaseModel):
    """Privacy-minimised class roster row for a professor.

    ``owner_type`` names the public identity kind explicitly so callers filter by
    it instead of inferring from a display name. ``project_count`` is the number
    of distinct qualifying project notebooks this row owns, exactly the ``total``
    of ``GET /api/v1/professor/projects?owner_id=<this row's id>``; zero is a
    verified answer on the roster. ``chat_count`` is the number of selectable
    saved chats this row owns, exactly the sum of ``chat_count`` over
    ``GET /api/v1/professor/chat-catalog?owner_id=<this row's id>``: folder
    shells are not chats, so a real empty notebook still counts zero. Other
    projections that reuse this row model, such as the Overview attention list,
    do not claim either count.
    """

    id: str
    name: str
    email: str | None = None
    owner_type: Literal["student", "guest"]
    current_stage: str | None = None
    stage_progress: int = 0
    facione_overall: float | None = None
    student_messages: int = 0
    project_count: int = 0
    chat_count: int = 0
    active_days: int = 0
    last_active: str | None = None
    needs_attention: list[AttentionSignal] = Field(default_factory=list)


class OverviewResponse(BaseModel):
    """Compact class-level snapshot used by the Overview dashboard."""

    generated_at: str
    students: int
    active_students_week: int
    total_conversations: int
    median_facione: ScoreValue
    median_stage: str | None = None
    median_active_days: float | None = None
    stage_distribution: list[StageDistributionItem] = Field(default_factory=list)
    facione_profile: dict[str, ScoreValue] = Field(default_factory=dict)
    weekly_activity: list[dict[str, Any]] = Field(default_factory=list)
    attention_students: list[StudentListItem] = Field(default_factory=list)
    attention_students_count: int = 0
    summary: str
    visit_comparison: HomeVisitComparison | None = None
    populations: HomePopulations | None = None
    since_last_visit: HomeSinceLastVisit | None = None


class StudentsResponse(BaseModel):
    """Filterable roster response; filtering remains server-side and read-only."""

    students: list[StudentListItem] = Field(default_factory=list)
    total: int = 0


class ContributorWeek(BaseModel):
    """Distinct eligible registered contributors in one complete Singapore week."""

    week_start: str
    week_end: str
    distinct_contributors: int
    saved_contributions: int


class CurrentPartialWeek(BaseModel):
    """Current, incomplete week reported separately from completed weeks."""

    week_start: str
    distinct_contributors: int
    saved_contributions: int


class PromptIntentWeek(BaseModel):
    """Saved student turns by stored intent in one complete Singapore week."""

    week_start: str
    week_end: str
    counts: dict[str, int]
    total: int


class WeeklyPromptIntents(BaseModel):
    """Identity-free weekly prompt counts by stored intent, with an unknown bucket."""

    unit: str
    timezone: str
    intents: list[str] = Field(default_factory=list)
    weeks: list[PromptIntentWeek] = Field(default_factory=list)
    coverage: str


class ContributorActivityResponse(BaseModel):
    """Identity-free four-week activity aggregate with an explicit coverage note."""

    generated_at: str
    timezone: str
    weeks: list[ContributorWeek] = Field(default_factory=list)
    current_partial_week: CurrentPartialWeek
    contributions_without_timestamp: int = 0
    prompt_intents: WeeklyPromptIntents
    coverage: str


class FollowUpReason(BaseModel):
    """One factual, observable reason for staff follow-up."""

    code: str
    reason: str


class FollowUpRow(BaseModel):
    """Authorised named follow-up row; staff-only and audited on read."""

    id: str
    name: str
    last_saved_contribution: str | None = None
    days_since_saved: int = 0
    latest_project: str | None = None
    reasons: list[FollowUpReason] = Field(default_factory=list)


class FollowUpResponse(BaseModel):
    """Named follow-up worklist limited to previously active registered accounts."""

    generated_at: str
    threshold_days: int
    rows: list[FollowUpRow] = Field(default_factory=list)


class ProjectRow(BaseModel):
    """One confirmed project unit (notebook) with saved eligible student work."""

    notebook_id: str
    title: str
    current_stage: str
    last_saved_contribution: str | None = None
    owner_student_id: str
    owner_name: str
    owner_type: Literal["student", "guest"]


class ProjectsResponse(BaseModel):
    """Bounded, searchable staff browse of distinct projects."""

    rows: list[ProjectRow] = Field(default_factory=list)
    total: int = 0
    page: int = 1
    page_size: int = 25
    page_count: int = 1


class LecturerChatCatalogRow(BaseModel):
    """One compact catalog row: a real notebook folder or a standalone chat.

    ``chat_count`` is the number of selectable saved chats this row expands to;
    a folder with only empty drafts is visible with zero. ``current_stage`` is
    the selected chat's stage on a standalone row and ``None`` on a folder.
    """

    id: str
    kind: Literal["notebook", "standalone"]
    title: str
    owner_id: str
    owner_name: str
    owner_type: Literal["student", "guest"]
    last_active: str | None = None
    chat_count: int = 0
    current_stage: str | None = None


class LecturerChatCatalogResponse(BaseModel):
    """One audited page of saved notebook folders and standalone chats."""

    rows: list[LecturerChatCatalogRow] = Field(default_factory=list)
    total: int = 0
    page: int = 1
    page_size: int = 25
    page_count: int = 1


class LecturerChatRow(BaseModel):
    """One selectable chat inside a notebook folder, including its Original chat."""

    id: str
    title: str
    current_stage: str | None = None
    last_active: str | None = None
    is_original: bool = False


class LecturerChatsResponse(BaseModel):
    """One audited page of a notebook folder's selectable chats."""

    rows: list[LecturerChatRow] = Field(default_factory=list)
    total: int = 0
    page: int = 1
    page_size: int = 25
    page_count: int = 1


class StudentDetailResponse(BaseModel):
    """One student learning journey, including only authorised transcript data."""

    student: StudentListItem
    completed_stages: list[str] = Field(default_factory=list)
    facione_profile: dict[str, float | None] = Field(default_factory=dict)
    class_facione_profile: dict[str, ScoreValue] = Field(default_factory=dict)
    class_median_facione: ScoreValue = Field(default_factory=ScoreValue)
    facione_trend: list[dict[str, Any]] = Field(default_factory=list)
    engagement: dict[str, Any] = Field(default_factory=dict)
    notebooks: list[dict[str, Any]] = Field(default_factory=list)
    conversations: list[dict[str, Any]] = Field(default_factory=list)


class ConversationTranscriptResponse(BaseModel):
    """One selected active-branch transcript for an authorised professor."""

    notebook_id: str
    title: str
    stage: str | None = None
    last_active: str | None = None
    messages: list[dict[str, Any]] = Field(default_factory=list)


class ProfessorNotebookSummary(BaseModel):
    """Notebook header metadata for a lecturer workspace."""

    id: str
    title: str
    current_stage: str | None = None
    last_active: str | None = None
    student_messages: int = 0
    coach_messages: int = 0
    assistant_messages: int = 0
    completed_stage_count: int = 0


class ProfessorMessageAttachment(BaseModel):
    """Allow-listed attachment descriptor on one transcript message."""

    id: str
    title: str
    mime: str
    kind: str
    size: int = 0


class ProfessorMessageCitation(BaseModel):
    """Allow-listed citation descriptor on one transcript message."""

    id: str
    label: str | None = None
    title: str | None = None


class ProfessorTranscriptMessage(BaseModel):
    """One active-branch transcript row for lecturer pagination."""

    id: str
    role: str
    content: str
    created_at: str | None = None
    attachments: list[ProfessorMessageAttachment] = Field(default_factory=list)
    citations: list[ProfessorMessageCitation] = Field(default_factory=list)


class ProfessorMessagePage(BaseModel):
    """One paginated active-branch transcript page for lecturers."""

    notebook: ProfessorNotebookSummary
    messages: list[ProfessorTranscriptMessage] = Field(default_factory=list)
    next_cursor: str | None = None


class ProfessorSourcesResponse(BaseModel):
    """Grouped library sources for one authorised notebook."""

    notebook: ProfessorNotebookSummary
    sources: list[ProfessorSourceSummary] = Field(default_factory=list)


class ProfessorJourneyStage(BaseModel):
    """One thinking-path stage with persisted completion state."""

    id: str
    label: str
    state: str


class ProfessorJourneyProjection(BaseModel):
    """Read-only journey projection without transcript bodies."""

    notebook: ProfessorNotebookSummary
    current_stage: str | None = None
    completed_stages: list[str] = Field(default_factory=list)
    stages: list[ProfessorJourneyStage] = Field(default_factory=list)
    hmw_scaffold: dict[str, Any] = Field(default_factory=dict)


class ProfessorReviewStage(BaseModel):
    """One safe, normalized Thinking Path checkpoint for lecturer Review."""

    stage_id: str
    stage: str
    summary: str = ""
    strengths: list[str] = Field(default_factory=list)
    areas_to_revisit: list[str] = Field(default_factory=list)
    reasoning_progress: str = ""
    facione_scores: dict[str, int] = Field(default_factory=dict)


class ProfessorReviewProjection(BaseModel):
    """Safe read-only Review projection for one lecturer-visible notebook.

    ``stage_reviews`` is keyed by the persisted Thinking Path stage id and
    contains only normalized checkpoint copy, not worker leases or message
    linkage.  The established summary, score, section, and conclusion fields
    remain present for older lecturer clients.
    """

    notebook: ProfessorNotebookSummary
    summary: str = ""
    facione_scores: dict[str, Any] = Field(default_factory=dict)
    strength_sections: list[dict[str, Any]] = Field(default_factory=list)
    improvement_sections: list[dict[str, Any]] = Field(default_factory=list)
    conclusion: str = ""
    stage_reviews: dict[str, ProfessorReviewStage] = Field(default_factory=dict)
    has_personalized_assessment: bool = False


class ProfessorWorkspaceTranscript(BaseModel):
    """Active-branch transcript messages without duplicated notebook metadata."""

    messages: list[dict[str, Any]] = Field(default_factory=list)


class ProfessorSourceSummary(BaseModel):
    """Allow-listed source metadata for lecturer workspace lists."""

    id: str
    title: str
    kind: str | None = None
    mime: str | None = None
    size: int = 0
    group: str | None = None
    selected: bool = False
    origin: str | None = None
    locked: bool = False
    has_file: bool = False


class ProfessorLearningState(BaseModel):
    """Read-only journey, HMW, and Review projections for one notebook."""

    journey: dict[str, Any] = Field(default_factory=dict)
    hmw_scaffold: dict[str, Any] = Field(default_factory=dict)
    review: dict[str, Any] = Field(default_factory=dict)


class NotebookWorkspaceResponse(BaseModel):
    """Read-only student notebook workspace for lecturer review."""

    notebook: ProfessorNotebookSummary
    transcript: ProfessorWorkspaceTranscript
    sources: list[ProfessorSourceSummary] = Field(default_factory=list)
    learning: ProfessorLearningState = Field(default_factory=ProfessorLearningState)


class CriticalThinkingResponse(BaseModel):
    """Teaching-focused assessment aggregates, not a claim of causal impact."""

    dimensions: dict[str, ScoreValue] = Field(default_factory=dict)
    stage_distribution: list[StageDistributionItem] = Field(default_factory=list)
    distribution: list[dict[str, Any]] = Field(default_factory=list)
    stage_comparison: list[dict[str, Any]] = Field(default_factory=list)
    trend: list[dict[str, Any]] = Field(default_factory=list)


class EngagementResponse(BaseModel):
    """Usage measures kept distinct from critical-thinking performance."""

    weekly_active_students: list[dict[str, Any]] = Field(default_factory=list)
    weekly_messages: list[dict[str, Any]] = Field(default_factory=list)
    active_day_distribution: list[dict[str, Any]] = Field(default_factory=list)
    estimated_active_time_distribution: list[dict[str, Any]] = Field(default_factory=list)
    assessed_coach_responses: int = 0
    source_grounded_responses: int = 0
    source_grounded_percentage: float | None = None
    inactive_students: list[StudentListItem] = Field(default_factory=list)
    definition: str
