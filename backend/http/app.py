"""FastAPI application composition for the Co-design Chatbot."""

from __future__ import annotations

import json
import logging
import re
from contextlib import asynccontextmanager
from threading import Lock
from typing import Any, Literal
from urllib.parse import quote, urlparse
from uuid import uuid4

import anyio.to_thread
from fastapi import Depends, FastAPI, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import (
    JSONResponse,
    RedirectResponse,
    Response,
    StreamingResponse,
)
from pydantic import BaseModel, Field, PrivateAttr

from backend.auth_oidc import CognitoOIDCClient, CognitoOIDCError
from backend.auth_profiles import PROTECTED_ROLES
from backend.auth_routes import register_auth_routes
from backend.domain import (
    CoachRequest,
    CoachTurn,
    DeepReviewJob,
    DeepReviewRequest,
    MessageCreateRequest,
    MessagePage,
    NotebookCreateRequest,
    NotebookUpdateRequest,
    PendingPhaseTransition,
    PreferencePatch,
    SourceSelectAllRequest,
    SourceUpdateRequest,
)
from backend.owner_context import OwnerResolver, OwnerServices
from backend.http.lecturer_pilot import (
    STAFF_SURFACE_HEADER,
    STAFF_SURFACE_LECTURER,
    register_lecturer_pilot,
)
from backend.http.notebook_reader import register_notebook_reader
from backend.http.origin import parsed_origin, same_configured_origin, same_netloc
from backend.upload_queue import SourceUploadCoordinator
from starlette.concurrency import run_in_threadpool
from backend.persistence.guest_sessions import GUEST_SESSION_TTL
from backend.operational_metrics import (
    configure_operational_loggers,
    record_coach_rate_limit,
    record_coach_turn,
    record_http_request,
    record_stage_transition,
    started_at,
)
from backend.providers import (
    ProviderUnavailableError,
    provider_error_category,
    provider_unavailable_outcome,
)
from backend.coaching.cancellation import TurnCancellation, TurnCancelled
from backend.coaching.streaming import coach_events, stream_error
from backend.coaching.stream_events import GraphEvent, GraphSummary
from backend.generation_admission import GenerationAdmission
from backend.rate_limit import RateLimitExceeded
from backend.guest_admission import GuestAdmissionLimiter
from backend.settings import settings, validate_production_configuration
from backend.learning.hmw import hmw_scaffold_projection
from backend.learning.resume import project_resume
from backend.learning_signals import LearningSignal, LearningSignalSaved, LearningFunnel, learning_funnel
from backend.student_journey import DEFAULT_STAGE, normalize_journey
from backend.source_library import (
    CourseMaterialSyncCoordinator,
    list_visible_sources,
    read_source_bytes,
)
from backend.turn_perf import begin_coach_turn_perf, record_field
from backend.student_store import (
    CoachIdempotencyConflictError,
    CoachRequestInProgressError,
    CoachRequestLeaseLostError,
    ConversationRevisionConflictError,
    StudentStore,
)
from backend.workspace_service import WorkspaceService, public_notebook_metadata
from backend.professor_analytics.models import (
    ContributorActivityResponse,
    ConversationTranscriptResponse,
    CriticalThinkingResponse,
    EngagementResponse,
    FollowUpResponse,
    LecturerChatCatalogResponse,
    LecturerChatsResponse,
    NotebookWorkspaceResponse,
    OverviewResponse,
    ProjectsResponse,
    ProfessorJourneyProjection,
    ProfessorMessagePage,
    ProfessorReviewProjection,
    ProfessorSourcesResponse,
    StudentDetailResponse,
    StudentsResponse,
)
from backend.professor_analytics.repository import (
    ProfessorAnalyticsRepository,
    ProfessorAnalyticsUnavailable,
)
from backend.professor_analytics.service import ProfessorAnalyticsService
from backend.professor_analytics.research import (
    ProfessorResearchService,
    ResearchAdjudicationRequest,
    ResearchNotebookDetailResponse,
    ResearchQueueResponse,
    ResearchReviewRequest,
    ResearchSummaryResponse,
)
from backend.research.models import (
    ResearchAccessEventCreate,
    ResearchAdjudication,
    ResearchReview,
)

logger = logging.getLogger("backend.api")


def _provider_unavailable_detail(error: ProviderUnavailableError) -> dict[str, str]:
    """Return a structured 503 body with a category-only message."""
    return {
        "message": str(error),
        "category": provider_error_category(error),
    }


# Streamlit OIDC cookie names (and numeric chunks) cleared by the logout callback.
# Profile Logout / ui.auth_gate.app_logout_url() navigates here; not Cognito /logout.
_STREAMLIT_AUTH_COOKIES = ("_streamlit_user", "_streamlit_user_tokens")
_INLINE_SAFE_MIME_TYPES = frozenset({
    "application/pdf", "image/png", "image/jpeg", "image/webp", "image/gif", "text/plain",
})
_REQUEST_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
# Published staff reads of learner content: exact paths only, never siblings such
# as /workspace, /sources or /attachments. Applied to denied responses too.
_STAFF_PRIVATE_READ_PATHS = re.compile(
    r"^/api/v1/professor/(?:"
    r"chat-catalog"
    r"|students/[^/]+/notebooks/[^/]+/(?:chats|review)"
    r"|students/[^/]+/conversations/[^/]+/(?:messages|review)"
    r")$"
)


def _request_id_from_header(value: str | None) -> str:
    """Return a bounded correlation ID or replace untrusted input with a UUID."""
    candidate = str(value or "")
    return candidate if _REQUEST_ID_PATTERN.fullmatch(candidate) else str(uuid4())


class TransitionResolution(BaseModel):
    """Student decision submitted for one pending phase recommendation."""

    accepted: bool


class StageSelectionRequest(BaseModel):
    """Student-chosen Thinking Path stage for free selection mode."""

    stage_id: str = Field(min_length=1, max_length=64)


class MessageReviseRequest(BaseModel):
    """Edit a prior user message via append-only revision and regenerate the coach."""

    content: str = Field(min_length=1, max_length=12_000)
    idempotency_key: str = Field(
        min_length=1,
        max_length=128,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]*$",
    )
    _reader_english: bool = PrivateAttr(default=False)
    model_id: str | None = None
    reasoning_effort: str | None = None
    response_detail: str | None = Field(default=None, pattern="^(short|long)$")
    response_language: str | None = Field(default=None, min_length=1, max_length=50)


class GuestClaimConfirmRequest(BaseModel):
    """Explicit confirmation and retry key for guest workspace claim."""

    confirmed: bool = False
    operation_id: str = Field(min_length=16, max_length=80)


class GuestClaimCancelRequest(BaseModel):
    """Identify the caller's pending guest-claim operation to release."""

    operation_id: str = Field(min_length=16, max_length=80)


def _expire_streamlit_auth_cookie(response: RedirectResponse, cookie_name: str) -> None:
    """Expire one Streamlit auth cookie with attributes that match how it was set.

    Streamlit signs cookies with ``HttpOnly`` and ``SameSite=Lax`` (no Secure on
    loopback). Browsers only clear those cookies when the expiry response
    repeats the same flags — see Streamlit ``starlette_auth_routes``.
    """
    response.set_cookie(
        key=cookie_name,
        value="",
        max_age=0,
        expires=0,
        path="/",
        httponly=True,
        samesite="lax",
    )


def configure_sync_threadpool(total_tokens: int) -> int:
    """Set AnyIO's default worker-thread limiter for sync FastAPI routes.

    Must be called from an async lifespan/startup context so AnyIO can resolve
    the running backend. Call once during application lifespan, not per request.
    Returns the token count actually applied so tests can assert startup
    configuration without logging user information.

    Args:
        total_tokens: Configured ``SYNC_THREADPOOL_TOKENS`` value.

    Returns:
        The positive integer assigned to the default thread limiter.
    """
    tokens = max(1, int(total_tokens))
    limiter = anyio.to_thread.current_default_thread_limiter()
    limiter.total_tokens = tokens
    logger.info("sync_threadpool_configured tokens=%s", tokens)
    return tokens


@asynccontextmanager
async def _app_lifespan(app: FastAPI):
    """Configure process-local sync thread capacity during startup."""
    tokens = configure_sync_threadpool(settings.sync_threadpool_tokens)
    app.state.sync_threadpool_tokens = tokens
    app.state.reader_uploads = SourceUploadCoordinator()
    try:
        yield
    finally:
        # Drain bounded work on shutdown; browser departure never owns cleanup.
        await run_in_threadpool(app.state.reader_uploads.close)
        # Stop accepting Deep Review dispatches; durable envelopes recover.
        from backend.coaching.deep_review_jobs import shutdown_deep_review_executor

        shutdown_deep_review_executor()


def create_app(
    store: StudentStore | None = None,
    *,
    auto_advance_stages: bool | None = None,
    workspace: WorkspaceService | None = None,
    oidc_client: CognitoOIDCClient | None = None,
    guest_admission: GuestAdmissionLimiter | None = None,
    generation_admission: GenerationAdmission | None = None,
) -> FastAPI:
    """Create a local API with injectable progression and Guest admission.

    Application CRUD/coach routes resolve the owner from a verified Cognito
    ID-token cookie. Injected *store* / *workspace* remain the local-demo and
    test default when no Cognito cookie is present (SQLite + local/memory only).
    ``guest_admission`` replaces the process-local new-workspace limiter for
    deterministic clocks or a future shared adapter; valid sessions bypass it.
    """
    from backend.persistence.factory import (
        create_student_store,
        get_file_storage,
        validate_storage_configuration,
    )

    configure_operational_loggers()
    validate_storage_configuration()
    validate_production_configuration()
    if store is not None:
        active_store = store
    elif settings.database_provider == "dsql":
        # Production bootstrap store is for auth/OAuth helpers and readiness only.
        # It must not insert a shared local-student user row into DSQL.
        active_store = create_student_store(
            identifier="__auth_bootstrap__",
            ensure_owner=False,
        )
    else:
        active_store = create_student_store()
    course_sync = CourseMaterialSyncCoordinator()
    # Optional injected workspace is only used as the anonymous/local default.
    # Authenticated Cognito requests always receive a freshly owner-scoped
    # WorkspaceService from OwnerResolver (never the shared local-student one).
    if workspace is not None and workspace.store is not active_store:
        raise ValueError("Injected workspace must use the same store instance")
    advance = (
        settings.effective_auto_advance_stages
        if auto_advance_stages is None
        else bool(auto_advance_stages) and not settings.student_stage_selection
    )
    oidc = oidc_client or CognitoOIDCClient(store=active_store)
    admission = guest_admission or GuestAdmissionLimiter(
        per_minute=settings.guest_starts_per_minute,
        per_hour=settings.guest_starts_per_hour,
    )
    resolver = OwnerResolver(
        active_store,
        oidc=oidc,
        course_sync=course_sync,
        auto_advance_stages=bool(advance),
        generation_admission=generation_admission,
    )
    if workspace is not None:
        # Replace the cached default workspace with the injected instance so
        # tests that assert on a shared WorkspaceService keep working.
        cached = resolver._cache[active_store.identifier]  # noqa: SLF001
        resolver._cache[active_store.identifier] = OwnerServices(  # noqa: SLF001
            store=cached.store,
            workspace=workspace,
            coach=cached.coach,
            learning=cached.learning,
            workflow=cached.workflow,
            transitions=cached.transitions,
            identifier=cached.identifier,
            user_id=cached.user_id,
        )

    app = FastAPI(
        title="Co-design local API",
        version="0.1.0",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        lifespan=_app_lifespan,
    )
    register_auth_routes(
        app,
        store=active_store,
        oidc=oidc,
    )

    def current_owner(request: Request) -> OwnerServices:
        """FastAPI dependency: Cognito-verified owner or local-student default."""
        return resolver.resolve(request)


    def current_professor(
        request: Request,
        owner: OwnerServices = Depends(current_owner),
    ) -> OwnerServices:
        """Require a verified, persisted lecturer/admin role for analytics.

        This is intentionally separate from navigation visibility: a student
        who calls a professor URL directly receives 403.  Role claims are not
        trusted; the application reloads the database profile after Cognito
        verification so staff access can be revoked without waiting for token
        expiry.
        """
        if not str(request.cookies.get(settings.cognito_id_token_cookie_name) or "").strip():
            raise HTTPException(status_code=401, detail="Not authenticated")
        profile = owner.store.get_user_by_id(owner.user_id)
        role = str((profile or {}).get("role") or "student").strip().lower()
        if role not in PROTECTED_ROLES:
            raise HTTPException(status_code=403, detail="Professor access required")
        return owner

    @app.get("/api/v1/auth/staff-access", include_in_schema=False)
    def staff_access(request: Request) -> Response:
        """Authorize the proxy subrequest that guards the staff React pilot page.

        Caddy calls this for every ``/lecturer/`` request, so it answers with a
        status only: ``204`` plus the persisted role when the session has staff
        authority, ``401`` without a verified session, ``403`` for a verified
        non-staff account. It is a proxy subrequest, not a browser route: the
        public edge still answers ``404`` for the path.

        Staff authority is the same ``current_professor`` check every staff
        route uses, called directly so the refusal carries ``no-store`` as well.
        ``has_streamlit_access`` is not re-applied because it already returns true
        for both protected roles, so conjoining it adds no check, and its
        subject-allowlist arm is not staff authority (see
        ``SECURITY_BOUNDARIES.md``). No payload, token or cohort data is returned.

        Args:
            request: The proxy's GET request, carrying the browser cookies.

        Returns:
            An empty ``204`` with ``X-Staff-Role`` and ``Cache-Control: no-store``.

        Raises:
            HTTPException: ``401`` without a verified session, ``403`` when the
                persisted role is not staff.
        """
        headers = {"Cache-Control": "no-store"}
        try:
            owner = current_professor(request, current_owner(request))
        except HTTPException as error:
            raise HTTPException(
                status_code=error.status_code, detail=error.detail, headers=headers
            ) from None
        return Response(
            status_code=204,
            headers={**headers, "X-Staff-Role": _professor_role(owner)},
        )

    @app.middleware("http")
    async def reject_cross_site_writes(request: Request, call_next):
        """Refuse browser-originated cross-origin writes on the owner-scoped API.

        Reader and guest/auth routes enforce their own same-origin checks. The
        remaining ``/api/v1`` writes are called by Streamlit's server-side
        client, which sends neither ``Origin`` nor fetch metadata, so a request
        that carries either must be same-origin or it is a browser CSRF attempt.
        """
        path = request.url.path
        if (
            request.method in {"POST", "PUT", "PATCH", "DELETE"}
            and path.startswith("/api/v1/")
            and not path.startswith(("/api/v1/reader/", "/api/v1/auth/"))
        ):
            site = str(request.headers.get("sec-fetch-site") or "").strip().lower()
            origin = str(request.headers.get("origin") or "").strip()
            if (site and site not in {"same-origin", "none"}) or (
                origin and not same_configured_origin(
                    origin, settings.public_api_base_url, settings.api_base_url,
                )
            ):
                return JSONResponse(
                    status_code=403, content={"detail": "Same-origin request required"}
                )
        return await call_next(request)

    @app.middleware("http")
    async def attach_request_id(request: Request, call_next):
        """Stamp responses and emit privacy-safe latency/status telemetry."""
        request_id = _request_id_from_header(request.headers.get("x-request-id"))
        request.state.request_id = request_id
        started = started_at()
        try:
            response = await call_next(request)
        except Exception:
            route = getattr(request.scope.get("route"), "path", None) or "<unmatched>"
            record_http_request(
                method=request.method,
                route=route,
                status_code=500,
                started=started,
                request_id=request_id,
            )
            raise
        response.headers["X-Request-ID"] = request_id
        if request.url.path.startswith("/api/v1/reader/"):
            response.headers["Cache-Control"] = "no-store"
            response.headers["Vary"] = "Cookie"
        elif _STAFF_PRIVATE_READ_PATHS.match(request.url.path):
            response.headers["Cache-Control"] = "no-store"
            response.headers["Vary"] = "Cookie"
        route = getattr(request.scope.get("route"), "path", None) or "<unmatched>"
        record_http_request(
            method=request.method,
            route=route,
            status_code=response.status_code,
            started=started,
            request_id=request_id,
        )
        return response

    @app.exception_handler(ProfessorAnalyticsUnavailable)
    async def professor_analytics_unavailable(
        request: Request, _error: ProfessorAnalyticsUnavailable
    ) -> JSONResponse:
        """Return a privacy-safe temporary failure without driver or SQL detail."""
        cause = _error.__cause__ or _error
        logger.warning(
            "Professor analytics snapshot unavailable request_id=%s error_type=%s",
            getattr(request.state, "request_id", "unknown"),
            type(cause).__name__,
        )
        return JSONResponse(
            status_code=503,
            content={"detail": "Professor analytics is temporarily unavailable"},
        )

    def _value_error(error: ValueError) -> HTTPException:
        detail = str(error)
        status = int(getattr(error, "status_code", 0) or 0)
        if status not in {400, 404, 409}:
            status = 404 if "not found" in detail.lower() else 400
        return HTTPException(status_code=status, detail=detail)

    def _with_idempotency_header(
        coach_request: CoachRequest,
        http_request: Request,
    ) -> CoachRequest:
        """Merge the standard retry header into the typed request body."""
        header_key = http_request.headers.get("idempotency-key")
        if header_key is None:
            return coach_request
        if (
            coach_request.idempotency_key
            and coach_request.idempotency_key != header_key
        ):
            raise HTTPException(
                status_code=400,
                detail="Idempotency-Key header does not match the request body",
            )
        try:
            return CoachRequest.model_validate(
                {
                    **coach_request.model_dump(mode="json"),
                    "idempotency_key": header_key,
                }
            )
        except ValueError as error:
            raise HTTPException(
                status_code=400,
                detail="Idempotency-Key header is invalid",
            ) from error

    def _rate_limit_http_error(error: RateLimitExceeded) -> HTTPException:
        """Build a 429 response with Retry-After for coach rate limits."""
        return HTTPException(
            status_code=429,
            detail=({"message": error.detail, "category": error.category}
                    if error.category.startswith("generation_") else error.detail),
            headers={"Retry-After": str(max(1, int(error.retry_after_seconds)))},
        )

    def _record_coach_rate_limit(
        error: RateLimitExceeded,
        *,
        selected_source_count: int,
        request_id: str = "-",
    ) -> None:
        """Emit privacy-safe rate-limit telemetry without student identifiers."""
        category = str(getattr(error, "category", "") or "throttled")
        record_coach_rate_limit(category=category)
        _emit_coach_metric(
            outcome=f"rate_limited_{category}",
            selected_source_count=selected_source_count,
        )
        logger.info(
            "coach_turn rate_limited request_id=%s category=%s",
            request_id,
            category,
        )

    def _selected_source_count(owner: OwnerServices, thread_id: str) -> int:
        """Return the notebook's selected-source count for aggregate metrics.

        Streamlit leaves ``CoachRequest.source_ids`` empty so the application
        service can load the authoritative selection. Metrics must therefore
        read the store, not the client payload, or every UI turn looks
        ungrounded.
        """
        try:
            return len(
                list_visible_sources(
                    owner.store,
                    thread_id,
                    selected_only=True,
                    include_extracted_text=False,
                )
            )
        except Exception:
            return 0

    def _recommendation_metric_value(turn: CoachTurn) -> str:
        """Return a privacy-safe recommendation label for operational metrics.

        Q&A turns persist ``recommendation=None``. Metrics must not assume a
        stay/advance enum.
        """
        decision = turn.assessment.recommendation
        if decision is None:
            return "none"
        return str(decision.value)

    def _emit_coach_metric(
        *,
        outcome: str,
        selected_source_count: int,
        turn: CoachTurn | None = None,
    ) -> None:
        """Record one privacy-safe coach metric for success or failure paths."""
        if turn is None:
            record_coach_turn(
                provider=settings.model_provider,
                outcome=outcome,
                selected_source_count=selected_source_count,
            )
            return
        record_coach_turn(
            provider=settings.model_provider,
            outcome=outcome,
            selected_source_count=selected_source_count,
            citation_count=len(turn.assessment.citations),
            recommendation=_recommendation_metric_value(turn),
            transition_outcome=(
                "auto_advanced"
                if turn.auto_advanced_to
                else ("pending" if turn.pending_transition else "none")
            ),
        )

    @app.get("/api/v1/health")
    def health() -> dict[str, str]:
        """Return a lightweight process-health response.

        ``mode`` reflects ``APP_ENV`` only (no secrets, no dependency checks).
        Use ``/api/v1/ready`` for production fail-closed readiness.
        """
        env = (settings.app_env or "").strip().lower() or "development"
        mode = "production" if env == "production" else "local"
        return {"status": "ok", "mode": mode}

    @app.post("/api/v1/auth/guest/renew")
    def renew_guest_session(request: Request, response: Response) -> dict[str, bool]:
        """Renew a valid guest cookie through a same-origin browser request.

        Streamlit's server-side API client cannot update the browser cookie, so
        the browser calls this route directly. The bearer value is never
        returned in the response body.
        """
        if not settings.guest_access_enabled:
            raise HTTPException(status_code=404, detail="Not found")

        origin = str(request.headers.get("origin") or "").strip()
        expected = parsed_origin(settings.public_api_base_url)
        supplied = parsed_origin(origin)
        request_host = str(request.headers.get("host") or "").strip()
        if (
            supplied is None or expected is None
            or not origin
            or supplied.scheme not in {"http", "https"}
            or not same_configured_origin(
                origin, settings.public_api_base_url, settings.api_base_url,
            )
            or supplied.netloc.lower() != request_host.lower()
            or supplied.scheme != expected.scheme
        ):
            raise HTTPException(status_code=403, detail="Same-origin request required")

        secret = str(
            request.cookies.get(settings.guest_session_cookie_name) or ""
        ).strip()
        if not secret or active_store.validate_guest_session(secret) is None:
            raise HTTPException(status_code=401, detail="Not authenticated")
        if not active_store.renew_guest_session(secret):
            raise HTTPException(status_code=401, detail="Not authenticated")

        response.set_cookie(
            key=settings.guest_session_cookie_name,
            value=secret,
            max_age=int(GUEST_SESSION_TTL.total_seconds()),
            path="/",
            secure=settings.auth_cookie_secure
            or str(request.url.hostname or "").lower()
            not in {"localhost", "127.0.0.1", "::1"},
            httponly=True,
            samesite="lax",
        )
        response.headers["Cache-Control"] = "no-store"
        return {"renewed": True}

    def _require_guest_browser_origin(request: Request) -> None:
        """Validate the public Origin from browsers and the configured API Host for server calls."""
        origin = str(request.headers.get("origin") or "").strip()
        expected = parsed_origin(settings.public_api_base_url)
        supplied = parsed_origin(origin)
        request_host = str(request.headers.get("host") or "").strip()
        internal_api = parsed_origin(settings.api_base_url)
        request_scheme = str(request.url.scheme or "").lower()
        trusted_host = (
            supplied is not None
            and request_host.lower() == supplied.netloc.lower()
        ) or (
            internal_api is not None
            and request_host.lower() == internal_api.netloc.lower()
            and request_scheme == internal_api.scheme.lower()
        )
        if (
            supplied is None or expected is None
            or not origin
            or supplied.scheme not in {"http", "https"}
            or supplied.username
            or supplied.password
            or supplied.path not in {"", "/"}
            or supplied.query
            or supplied.fragment
            or not same_configured_origin(
                origin, settings.public_api_base_url, settings.api_base_url,
            )
            or not trusted_host
            or supplied.scheme != expected.scheme
        ):
            raise HTTPException(status_code=403, detail="Same-origin request required")

    def _reject_cognito_precedence(request: Request) -> None:
        """Prevent an explicit guest start from downgrading a Cognito session."""
        id_token = str(
            request.cookies.get(settings.cognito_id_token_cookie_name) or ""
        ).strip()
        refresh_token = str(
            request.cookies.get(settings.cognito_refresh_cookie_name) or ""
        ).strip()
        if id_token:
            try:
                oidc.verify_id_token(id_token)
            except CognitoOIDCError as error:
                raise HTTPException(
                    status_code=401, detail="Not authenticated"
                ) from error
            raise HTTPException(status_code=409, detail="Cognito session already active")
        if refresh_token:
            try:
                oidc.refresh(refresh_token)
            except CognitoOIDCError as error:
                raise HTTPException(
                    status_code=401, detail="Not authenticated"
                ) from error
            raise HTTPException(status_code=409, detail="Cognito session already active")

    @app.post("/api/v1/auth/guest/start")
    def start_guest_session(request: Request, response: Response) -> dict[str, Any]:
        """Explicitly create a guest owner or reuse the presented valid session."""
        if not settings.guest_access_enabled:
            raise HTTPException(status_code=404, detail="Not found")
        _require_guest_browser_origin(request)
        _reject_cognito_precedence(request)
        existing_secret = str(
            request.cookies.get(settings.guest_session_cookie_name) or ""
        ).strip()
        owner_user_id = (
            active_store.validate_guest_session(existing_secret)
            if existing_secret
            else None
        )
        if owner_user_id is None:
            try:
                admission.admit()
            except RateLimitExceeded as error:
                logger.info(
                    "guest_start_rejected request_id=%s category=%s",
                    request.state.request_id, error.category,
                )
                raise HTTPException(
                    status_code=429, detail=error.detail,
                    headers={"Retry-After": str(error.retry_after_seconds),
                             "Cache-Control": "no-store"},
                ) from error
            owner_user_id, existing_secret = active_store.create_guest_session()
        user = active_store.get_user_by_id(owner_user_id)
        if user is None:
            raise HTTPException(status_code=503, detail="Guest session unavailable")
        response.set_cookie(
            key=settings.guest_session_cookie_name,
            value=existing_secret,
            max_age=int(GUEST_SESSION_TTL.total_seconds()),
            path="/",
            secure=settings.auth_cookie_secure
            or str(request.url.hostname or "").lower()
            not in {"localhost", "127.0.0.1", "::1"},
            httponly=True,
            samesite="lax",
        )
        response.headers["Cache-Control"] = "no-store"
        return {"started": True, "guest_id": str(user.get("identifier") or "")}

    @app.post("/api/v1/auth/guest/probe")
    def probe_guest_session(request: Request) -> JSONResponse:
        """Verify the browser's guest cookie without creating or renewing it."""
        if not settings.guest_access_enabled:
            raise HTTPException(status_code=404, detail="Not found")
        origin = str(request.headers.get("origin") or "").strip()
        expected_origin = parsed_origin(settings.public_api_base_url)
        api_origin = parsed_origin(settings.api_base_url)
        request_host = str(request.headers.get("host") or "").strip()
        supplied_origin = parsed_origin(origin)
        if (
            supplied_origin is None or expected_origin is None or api_origin is None
            or not origin
            or supplied_origin.scheme != expected_origin.scheme
            or not same_configured_origin(
                origin, settings.public_api_base_url, settings.api_base_url,
            )
            or not same_netloc(request_host, api_origin.netloc)
        ):
            raise HTTPException(status_code=403, detail="Same-origin request required")
        _reject_cognito_precedence(request)
        secret = str(request.cookies.get(settings.guest_session_cookie_name) or "").strip()
        owner_user_id = active_store.validate_guest_session(secret) if secret else None
        if owner_user_id is None:
            return JSONResponse({"authenticated": False}, headers={"Cache-Control": "no-store"})
        user = active_store.get_user_by_id(owner_user_id)
        if user is None:
            return JSONResponse({"authenticated": False}, headers={"Cache-Control": "no-store"})
        return JSONResponse(
            {"authenticated": True, "guest_id": str(user.get("identifier") or "")},
            headers={"Cache-Control": "no-store"},
        )

    @app.post("/api/v1/auth/guest/claim/preview")
    def preview_guest_claim(request: Request) -> dict[str, Any]:
        """Preview guest data for a verified Cognito account, without mutation."""
        if not settings.guest_access_enabled:
            raise HTTPException(status_code=404, detail="Not found")
        _require_guest_browser_origin(request)
        owner = current_owner(request)
        profile = owner.store.get_user_by_id(owner.user_id)
        if not profile or not str(profile.get("identifier") or "").startswith("cognito:"):
            raise HTTPException(status_code=401, detail="Cognito account required")
        secret = str(request.cookies.get(settings.guest_session_cookie_name) or "").strip()
        preview = active_store.create_guest_claim_preview(
            secret=secret, target_user_id=owner.user_id
        )
        if preview is None:
            raise HTTPException(status_code=401, detail="Guest session unavailable")
        if preview.get("already_claimed"):
            from backend.guest_claims import cleanup_guest_objects
            from backend.persistence.factory import get_file_storage
            cleanup = active_store.guest_claim_cleanup_info(
                secret=secret, target_user_id=owner.user_id,
                operation_id=str(preview.get("operation_id") or ""),
            )
            if cleanup:
                cleanup_guest_objects(
                    storage=get_file_storage(), guest_user_id=cleanup[0],
                    notebook_ids=cleanup[1],
                )
        return {
            "account": {
                "display_name": str(profile.get("display_name") or "Student")[:80],
                "email": str(profile.get("email") or "")[:254],
            },
            **preview,
        }

    @app.post("/api/v1/auth/guest/claim/confirm")
    def confirm_guest_claim(
        payload: GuestClaimConfirmRequest,
        request: Request,
    ) -> dict[str, Any]:
        """Copy and atomically claim a guest workspace after explicit consent."""
        if not settings.guest_access_enabled:
            raise HTTPException(status_code=404, detail="Not found")
        _require_guest_browser_origin(request)
        owner = current_owner(request)
        profile = owner.store.get_user_by_id(owner.user_id)
        if not profile or not str(profile.get("identifier") or "").startswith("cognito:"):
            raise HTTPException(status_code=401, detail="Cognito account required")
        if not payload.confirmed:
            raise HTTPException(status_code=400, detail="Explicit confirmation required")
        try:
            from uuid import UUID
            operation_id = str(UUID(payload.operation_id.strip()))
        except (ValueError, AttributeError):
            raise HTTPException(status_code=422, detail="Invalid claim operation") from None
        secret = str(request.cookies.get(settings.guest_session_cookie_name) or "").strip()
        if not secret:
            raise HTTPException(status_code=401, detail="Guest session unavailable")
        from backend.guest_claims import complete_guest_claim
        from backend.persistence.factory import get_file_storage
        try:
            result = complete_guest_claim(
                store=active_store, storage=get_file_storage(), secret=secret,
                target_user_id=owner.user_id, operation_id=operation_id,
            )
        except ValueError as error:
            if "Guest workspace changed" in str(error):
                raise HTTPException(
                    status_code=409,
                    detail="Guest workspace changed. Refresh the preview before confirming.",
                ) from None
            logger.warning(
                "Guest claim failed before ownership commit (%s)", type(error).__name__
            )
            raise HTTPException(
                status_code=409, detail="Guest claim failed; retry the confirmation"
            ) from None
        except Exception as error:
            logger.warning(
                "Guest claim failed before ownership commit (%s)", type(error).__name__
            )
            raise HTTPException(
                status_code=409, detail="Guest claim failed; retry the confirmation"
            ) from None
        if result is None:
            raise HTTPException(status_code=409, detail="Guest claim unavailable")
        return {"claimed": True, **result}

    @app.post("/api/v1/auth/guest/claim/cancel")
    def cancel_guest_claim(
        payload: GuestClaimCancelRequest,
        request: Request,
    ) -> dict[str, bool]:
        """Release a pending claim fence for this Cognito owner and guest cookie."""
        if not settings.guest_access_enabled:
            raise HTTPException(status_code=404, detail="Not found")
        _require_guest_browser_origin(request)
        owner = current_owner(request)
        profile = owner.store.get_user_by_id(owner.user_id)
        if not profile or not str(profile.get("identifier") or "").startswith("cognito:"):
            raise HTTPException(status_code=401, detail="Cognito account required")
        try:
            from uuid import UUID
            operation_id = str(UUID(payload.operation_id.strip()))
        except (ValueError, AttributeError):
            raise HTTPException(status_code=422, detail="Invalid claim operation") from None
        secret = str(request.cookies.get(settings.guest_session_cookie_name) or "").strip()
        if not secret:
            raise HTTPException(status_code=401, detail="Guest session unavailable")
        released = active_store.release_guest_claim(
            secret=secret, target_user_id=owner.user_id, operation_id=operation_id
        )
        return {"released": released}

    def _professor_service(owner: OwnerServices) -> ProfessorAnalyticsService:
        """Build a read-only analytics service for one authorised request."""
        return ProfessorAnalyticsService(ProfessorAnalyticsRepository(owner.store))

    def _resolve_professor_student_id(owner: OwnerServices, public_id: str) -> str | None:
        """Resolve a roster ID to its internal owner before auditing or reads."""
        return ProfessorAnalyticsRepository(owner.store).resolve_public_student_id(
            public_id
        )

    def _research_service(owner: OwnerServices) -> ProfessorResearchService:
        """Build the research application service over its narrow repository."""
        from backend import api as api_facade
        from backend.professor_analytics.guest_identity import (
            guest_public_id,
            is_guest_identity,
        )

        repository_cls = api_facade.StudentStoreResearchRepository

        def project_actor_id(actor_user_id: str) -> str | None:
            """Preserve signed-in actor IDs and pseudonymize persisted guests."""
            profile = owner.store.get_user_by_id(actor_user_id)
            if profile is None:
                return None
            if is_guest_identity(
                profile.get("identifier"), profile.get("cognito_sub")
            ):
                return guest_public_id(actor_user_id)
            return actor_user_id

        return ProfessorResearchService(
            repository_cls(owner.store), actor_id_projector=project_actor_id
        )

    def _professor_role(owner: OwnerServices) -> str:
        """Reload the already-authorised persisted staff role for audit context."""
        profile = owner.store.get_user_by_id(owner.user_id) or {}
        return str(profile.get("role") or "student").strip().lower()

    def _audit_owner_filter(owner: OwnerServices, value: str | None) -> str | None:
        """Return an owner filter safe to persist, never a raw guest owner id.

        The pure shape check keeps only public identities. A registered-looking
        UUID still needs one primary-key lookup, because a guest owner's internal
        id has the same shape as a registered id and must never be stored.
        """
        from backend.professor_analytics.guest_identity import (
            audit_safe_owner_filter,
            is_guest_identity,
        )

        candidate = audit_safe_owner_filter(value)
        if candidate is None or candidate.startswith("guest_"):
            return candidate
        try:
            profile = owner.store.get_user_by_id(candidate)
        except Exception:  # noqa: BLE001 - audit must never echo an unresolved id
            return None
        if profile is not None and is_guest_identity(
            profile.get("identifier"), profile.get("cognito_sub")
        ):
            return None
        return candidate

    def _audit_professor_read(
        request: Request,
        owner: OwnerServices,
        *,
        action: str,
        scope: str,
        target_user_id: str | None = None,
        notebook_id: str | None = None,
        filters: dict[str, Any] | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> None:
        """Persist an attributable analytics-read audit before loading data.

        The access-audit repository is synchronous by design: an identifiable
        lecturer read must fail closed when its audit insert cannot commit.
        Only bounded route filters and stable identifiers cross this boundary;
        prompt text, source contents, and storage paths never do.
        """
        safe_filters = dict(filters or {})
        safe_metadata = dict(metadata or {})
        try:
            from backend import api as api_facade

            api_facade.StudentStoreResearchRepository(owner.store).record_access_event(
                ResearchAccessEventCreate(
                    actor_user_id=str(owner.user_id),
                    action=action,
                    scope=scope,
                    request_id=str(getattr(request.state, "request_id", "unknown")),
                    target_user_id=(str(target_user_id) if target_user_id else None),
                    notebook_id=(str(notebook_id) if notebook_id else None),
                    filters=safe_filters,
                    metadata={"actor_role": _professor_role(owner), **safe_metadata},
                )
            )
        except Exception as error:
            logger.warning(
                "Professor analytics access audit unavailable request_id=%s action=%s",
                getattr(request.state, "request_id", "unknown"),
                action,
            )
            raise HTTPException(
                status_code=503,
                detail="Professor analytics is temporarily unavailable",
                headers={"Cache-Control": "no-store"},
            ) from error

    def _research_unavailable(request: Request) -> HTTPException:
        """Log only correlation context and return a privacy-safe 503."""
        logger.warning(
            "Professor research operation unavailable request_id=%s",
            getattr(request.state, "request_id", "unknown"),
        )
        return HTTPException(
            status_code=503,
            detail="Professor research data is temporarily unavailable",
            headers={"Cache-Control": "no-store"},
        )

    @app.get('/api/v1/professor/learning-funnel', response_model=LearningFunnel)
    def professor_learning_funnel(
        request: Request, owner: OwnerServices = Depends(current_professor),
    ) -> LearningFunnel:
        """Return audited aggregate lecture and project measures without identities."""
        _audit_professor_read(request, owner, action='professor.learning_funnel', scope='aggregate_learning')
        return learning_funnel(ProfessorAnalyticsRepository(owner.store).load_learning_rows())

    @app.post('/api/v1/threads/{thread_id}/messages/{message_id}/learning-signal', response_model=LearningSignalSaved)
    def record_learning_signal(
        thread_id: str, message_id: str, signal: LearningSignal,
        owner: OwnerServices = Depends(current_owner),
    ) -> LearningSignalSaved:
        """Accept a bounded owner-scoped answer receipt, without private text."""
        try:
            receipts = owner.workspace.record_learning_signal(thread_id, message_id, signal.kind)
        except ValueError as error:
            raise HTTPException(status_code=404, detail='Answer not found') from error
        return LearningSignalSaved(signals=receipts)

    @app.get("/api/v1/professor/overview", response_model=OverviewResponse)
    def professor_overview(
        request: Request,
        owner: OwnerServices = Depends(current_professor),
    ) -> OverviewResponse:
        """Return a compact class snapshot for teaching staff only.

        The pilot Home visit record is advanced only when the trusted pilot edge
        marks the request with ``X-Staff-Surface: lecturer``. Streamlit calls the
        app on loopback without that header, so opening the Streamlit overview
        never moves the React Home baseline; a browser cannot forge the value
        because the edge overwrites it on the proxied staff reads.
        """
        _audit_professor_read(
            request,
            owner,
            action="professor.overview",
            scope="identifiable_overview",
        )
        pilot_surface = (
            request.headers.get(STAFF_SURFACE_HEADER, "").strip().lower()
            == STAFF_SURFACE_LECTURER
        )
        return _professor_service(owner).overview_for_visit(
            str(owner.user_id) if pilot_surface else ""
        )

    @app.get(
        "/api/v1/professor/contributors",
        response_model=ContributorActivityResponse,
    )
    def professor_contributors(
        request: Request,
        owner: OwnerServices = Depends(current_professor),
    ) -> ContributorActivityResponse:
        """Return audited, identity-free four-week registered contributor counts."""
        _audit_professor_read(
            request,
            owner,
            action="professor.contributors",
            scope="aggregate_contributors",
        )
        return _professor_service(owner).contributor_activity()

    @app.get("/api/v1/professor/follow-up", response_model=FollowUpResponse)
    def professor_follow_up(
        request: Request,
        owner: OwnerServices = Depends(current_professor),
    ) -> FollowUpResponse:
        """Return the audited named worklist of previously active accounts."""
        _audit_professor_read(
            request,
            owner,
            action="professor.follow_up",
            scope="identifiable_follow_up",
        )
        return _professor_service(owner).follow_up()

    @app.get("/api/v1/professor/projects", response_model=ProjectsResponse)
    def professor_projects(
        request: Request,
        search: str = "",
        page: int = 1,
        page_size: int = 25,
        owner_id: str | None = None,
        owner: OwnerServices = Depends(current_professor),
    ) -> ProjectsResponse:
        """Return an audited, bounded staff browse of distinct projects.

        ``owner_id`` is the exact public owner identity a roster row returns. It
        is recorded in the audit only when it is already a public identity that
        is not a guest's internal owner id, so a raw guest identifier, owner id
        or cookie value can never reach the audit row.
        """
        _audit_professor_read(
            request,
            owner,
            action="professor.projects",
            scope="identifiable_projects",
            filters={
                "search": str(search or "").strip()[:120] or None,
                "page": int(page),
                "page_size": int(page_size),
                "owner_id": _audit_owner_filter(owner, owner_id),
            },
        )
        return _professor_service(owner).projects(
            search=search, page=page, page_size=page_size, owner_id=owner_id
        )

    @app.get(
        "/api/v1/professor/chat-catalog",
        response_model=LecturerChatCatalogResponse,
    )
    def professor_chat_catalog(
        request: Request,
        search: str = "",
        page: int = 1,
        page_size: int = 25,
        owner_id: str | None = None,
        owner: OwnerServices = Depends(current_professor),
    ) -> LecturerChatCatalogResponse:
        """Return an audited, bounded page of saved notebooks and chats.

        ``owner_id`` is the exact public owner identity a roster row returns and
        is applied before ordering and paging. Only that public shape may reach
        the audit row: a raw guest identifier, internal guest owner id or cookie
        value is dropped rather than stored.
        """
        _audit_professor_read(
            request,
            owner,
            action="professor.chat_catalog",
            scope="identifiable_chat_catalog",
            filters={
                "search": str(search or "").strip()[:120] or None,
                "page": int(page),
                "page_size": int(page_size),
                "owner_id": _audit_owner_filter(owner, owner_id),
            },
        )
        return _professor_service(owner).chat_catalog(
            search=search, page=page, page_size=page_size, owner_id=owner_id
        )

    @app.get("/api/v1/professor/students", response_model=StudentsResponse)
    def professor_students(
        request: Request,
        search: str = "",
        stage: str | None = None,
        attention_only: bool = False,
        min_score: float | None = None,
        max_score: float | None = None,
        owner: OwnerServices = Depends(current_professor),
    ) -> StudentsResponse:
        """List privacy-minimised student rows with safe server-side filters."""
        _audit_professor_read(
            request,
            owner,
            action="professor.students",
            scope="identifiable_roster",
            filters={
                "search": str(search or "").strip()[:120] or None,
                "stage": str(stage or "").strip()[:80] or None,
                "attention_only": bool(attention_only),
                "min_score": min_score,
                "max_score": max_score,
            },
        )
        return _professor_service(owner).students(
            search=search,
            stage=stage,
            attention_only=attention_only,
            min_score=min_score,
            max_score=max_score,
        )

    @app.get(
        "/api/v1/professor/students/{student_id}",
        response_model=StudentDetailResponse,
    )
    def professor_student_detail(
        request: Request,
        student_id: str,
        owner: OwnerServices = Depends(current_professor),
    ) -> StudentDetailResponse:
        """Return one student's active learning journey and authorised transcript."""
        resolved_student_id = _resolve_professor_student_id(owner, student_id)
        if resolved_student_id is None:
            raise HTTPException(status_code=404, detail="Student not found")
        _audit_professor_read(
            request,
            owner,
            action="professor.student_detail",
            scope="identifiable_student",
            target_user_id=resolved_student_id,
        )
        detail = _professor_service(owner).student_detail(resolved_student_id)
        if detail is None:
            raise HTTPException(status_code=404, detail="Student not found")
        return detail

    @app.get(
        "/api/v1/professor/students/{student_id}/notebooks/{notebook_id}/chats",
        response_model=LecturerChatsResponse,
    )
    def professor_notebook_chats(
        request: Request,
        student_id: str,
        notebook_id: str,
        page: int = 1,
        page_size: int = 25,
        owner: OwnerServices = Depends(current_professor),
    ) -> LecturerChatsResponse:
        """Return one owned notebook folder's selectable chats.

        The selected ID is the folder's immutable notebook ID, never a chat ID.
        A wrong owner, a standalone chat ID, a foreign folder or an unknown ID
        are all the same 404, so nothing about the other record leaks.
        """
        resolved_student_id = _resolve_professor_student_id(owner, student_id)
        if resolved_student_id is None:
            raise HTTPException(status_code=404, detail="Notebook not found")
        _audit_professor_read(
            request,
            owner,
            action="professor.notebook_chats",
            scope="identifiable_notebook_chats",
            target_user_id=resolved_student_id,
            notebook_id=notebook_id,
            metadata={"page": int(page), "page_size": int(page_size)},
        )
        payload = _professor_service(owner).notebook_chats(
            resolved_student_id, notebook_id, page=page, page_size=page_size
        )
        if payload is None:
            raise HTTPException(status_code=404, detail="Notebook not found")
        return payload

    @app.get(
        "/api/v1/professor/students/{student_id}/conversations/{notebook_id}",
        response_model=ConversationTranscriptResponse,
    )
    def professor_conversation_transcript(
        request: Request,
        student_id: str,
        notebook_id: str,
        owner: OwnerServices = Depends(current_professor),
    ) -> ConversationTranscriptResponse:
        """Return one selected student's active notebook transcript only."""
        resolved_student_id = _resolve_professor_student_id(owner, student_id)
        if resolved_student_id is None:
            raise HTTPException(status_code=404, detail="Conversation not found")
        _audit_professor_read(
            request,
            owner,
            action="professor.transcript",
            scope="identifiable_transcript",
            target_user_id=resolved_student_id,
            notebook_id=notebook_id,
        )
        transcript = _professor_service(owner).conversation_transcript(
            resolved_student_id, notebook_id
        )
        if transcript is None:
            raise HTTPException(status_code=404, detail="Conversation not found")
        return transcript

    @app.get(
        "/api/v1/professor/students/{student_id}/conversations/{notebook_id}/workspace",
        response_model=NotebookWorkspaceResponse,
    )
    def professor_notebook_workspace(
        request: Request,
        student_id: str,
        notebook_id: str,
        owner: OwnerServices = Depends(current_professor),
    ) -> NotebookWorkspaceResponse:
        """Return one authorised read-only notebook workspace for lecturers."""
        resolved_student_id = _resolve_professor_student_id(owner, student_id)
        if resolved_student_id is None:
            raise HTTPException(status_code=404, detail="Conversation not found")
        _audit_professor_read(
            request,
            owner,
            action="professor.workspace",
            scope="identifiable_workspace",
            target_user_id=resolved_student_id,
            notebook_id=notebook_id,
        )
        workspace = _professor_service(owner).notebook_workspace(
            resolved_student_id, notebook_id
        )
        if workspace is None:
            raise HTTPException(status_code=404, detail="Conversation not found")
        return workspace

    @app.get(
        "/api/v1/professor/students/{student_id}/conversations/{notebook_id}/messages",
        response_model=ProfessorMessagePage,
    )
    def professor_notebook_messages(
        request: Request,
        student_id: str,
        notebook_id: str,
        limit: int = Query(default=30, ge=1),
        cursor: str | None = None,
        owner: OwnerServices = Depends(current_professor),
    ) -> ProfessorMessagePage:
        """Return one paginated active-branch transcript page for lecturers."""
        resolved_student_id = _resolve_professor_student_id(owner, student_id)
        if resolved_student_id is None:
            raise HTTPException(status_code=404, detail="Conversation not found")
        _audit_professor_read(
            request,
            owner,
            action="professor.transcript",
            scope="identifiable_transcript",
            target_user_id=resolved_student_id,
            notebook_id=notebook_id,
            metadata={"paginated": True, "limit": limit, "cursor": bool(cursor)},
        )
        try:
            page = _professor_service(owner).notebook_messages(
                resolved_student_id,
                notebook_id,
                limit=limit,
                cursor=cursor,
            )
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid cursor") from None
        if page is None:
            raise HTTPException(status_code=404, detail="Conversation not found")
        return page

    @app.get(
        "/api/v1/professor/students/{student_id}/conversations/{notebook_id}/sources",
        response_model=ProfessorSourcesResponse,
    )
    def professor_notebook_sources(
        request: Request,
        student_id: str,
        notebook_id: str,
        owner: OwnerServices = Depends(current_professor),
    ) -> ProfessorSourcesResponse:
        """Return allow-listed library sources for one owned notebook."""
        resolved_student_id = _resolve_professor_student_id(owner, student_id)
        if resolved_student_id is None:
            raise HTTPException(status_code=404, detail="Conversation not found")
        _audit_professor_read(
            request,
            owner,
            action="professor.sources",
            scope="identifiable_sources",
            target_user_id=resolved_student_id,
            notebook_id=notebook_id,
        )
        payload = _professor_service(owner).notebook_sources(resolved_student_id, notebook_id)
        if payload is None:
            raise HTTPException(status_code=404, detail="Conversation not found")
        return payload

    @app.get(
        "/api/v1/professor/students/{student_id}/conversations/{notebook_id}/journey",
        response_model=ProfessorJourneyProjection,
    )
    def professor_notebook_journey(
        request: Request,
        student_id: str,
        notebook_id: str,
        owner: OwnerServices = Depends(current_professor),
    ) -> ProfessorJourneyProjection:
        """Return persisted journey state without transcript bodies."""
        resolved_student_id = _resolve_professor_student_id(owner, student_id)
        if resolved_student_id is None:
            raise HTTPException(status_code=404, detail="Conversation not found")
        _audit_professor_read(
            request,
            owner,
            action="professor.journey",
            scope="identifiable_journey",
            target_user_id=resolved_student_id,
            notebook_id=notebook_id,
        )
        payload = _professor_service(owner).notebook_journey(resolved_student_id, notebook_id)
        if payload is None:
            raise HTTPException(status_code=404, detail="Conversation not found")
        return payload

    @app.get(
        "/api/v1/professor/students/{student_id}/conversations/{notebook_id}/review",
        response_model=ProfessorReviewProjection,
    )
    def professor_notebook_review(
        request: Request,
        student_id: str,
        notebook_id: str,
        owner: OwnerServices = Depends(current_professor),
    ) -> ProfessorReviewProjection:
        """Return persisted review projection without regeneration."""
        resolved_student_id = _resolve_professor_student_id(owner, student_id)
        if resolved_student_id is None:
            raise HTTPException(status_code=404, detail="Conversation not found")
        _audit_professor_read(
            request,
            owner,
            action="professor.review",
            scope="identifiable_review",
            target_user_id=resolved_student_id,
            notebook_id=notebook_id,
        )
        payload = _professor_service(owner).notebook_review(resolved_student_id, notebook_id)
        if payload is None:
            raise HTTPException(status_code=404, detail="Conversation not found")
        return payload

    @app.get(
        "/api/v1/professor/students/{student_id}/notebooks/{notebook_id}/review",
        response_model=ProfessorReviewProjection,
    )
    def professor_notebook_folder_review(
        request: Request,
        student_id: str,
        notebook_id: str,
        owner: OwnerServices = Depends(current_professor),
    ) -> ProfessorReviewProjection:
        """Return a notebook folder's own saved review without any fallback.

        The folder's persisted review source is its own thread settings, which a
        legacy Original chat shares. Nothing is generated, and a linked child's
        saved review is never substituted for the folder's.
        """
        resolved_student_id = _resolve_professor_student_id(owner, student_id)
        if resolved_student_id is None:
            raise HTTPException(status_code=404, detail="Notebook not found")
        _audit_professor_read(
            request,
            owner,
            action="professor.notebook_review",
            scope="identifiable_notebook_review",
            target_user_id=resolved_student_id,
            notebook_id=notebook_id,
        )
        payload = _professor_service(owner).notebook_review_for_folder(
            resolved_student_id, notebook_id
        )
        if payload is None:
            raise HTTPException(status_code=404, detail="Notebook not found")
        return payload

    @app.get(
        "/api/v1/professor/students/{student_id}/conversations/{notebook_id}/sources/{source_id}"
    )
    def professor_notebook_source(
        request: Request,
        student_id: str,
        notebook_id: str,
        source_id: str,
        owner: OwnerServices = Depends(current_professor),
    ) -> Response:
        """Stream one library source after lecturer ownership checks."""
        resolved_student_id = _resolve_professor_student_id(owner, student_id)
        if resolved_student_id is None:
            raise HTTPException(status_code=404, detail="Source not found")
        _audit_professor_read(
            request,
            owner,
            action="professor.source",
            scope="identifiable_source",
            target_user_id=resolved_student_id,
            notebook_id=notebook_id,
            metadata={"source_id": str(source_id)[:160]},
        )
        repository = ProfessorAnalyticsRepository(owner.store)
        source = repository.read_library_source(resolved_student_id, notebook_id, source_id)
        if source is None:
            raise HTTPException(status_code=404, detail="Source not found")
        payload = read_source_bytes(source)
        if payload is None:
            raise HTTPException(status_code=404, detail="Source is unavailable")
        filename = quote(str(source.get("title") or "source"), safe="")
        return Response(
            content=payload,
            media_type=str(source.get("mime") or "application/octet-stream"),
            headers={"Content-Disposition": f"inline; filename*=UTF-8''{filename}"},
        )

    @app.get(
        "/api/v1/professor/students/{student_id}/conversations/{notebook_id}/attachments/{attachment_id}"
    )
    def professor_conversation_attachment(
        request: Request,
        student_id: str,
        notebook_id: str,
        attachment_id: str,
        owner: OwnerServices = Depends(current_professor),
    ) -> Response:
        """Stream one message-associated attachment after lecturer checks."""
        resolved_student_id = _resolve_professor_student_id(owner, student_id)
        if resolved_student_id is None:
            raise HTTPException(status_code=404, detail="Attachment not found")
        _audit_professor_read(
            request,
            owner,
            action="professor.attachment",
            scope="identifiable_attachment",
            target_user_id=resolved_student_id,
            notebook_id=notebook_id,
            metadata={"attachment_id": str(attachment_id)[:160]},
        )
        repository = ProfessorAnalyticsRepository(owner.store)
        source = repository.read_attachment(resolved_student_id, notebook_id, attachment_id)
        if source is None:
            raise HTTPException(status_code=404, detail="Attachment not found")
        payload = read_source_bytes(source)
        if payload is None:
            raise HTTPException(status_code=404, detail="Attachment is unavailable")
        filename = quote(str(source.get("title") or "attachment"), safe="")
        return Response(
            content=payload,
            media_type=str(source.get("mime") or "application/octet-stream"),
            headers={"Content-Disposition": f"inline; filename*=UTF-8''{filename}"},
        )

    @app.get(
        "/api/v1/professor/critical-thinking",
        response_model=CriticalThinkingResponse,
    )
    def professor_critical_thinking(
        request: Request,
        response: Response,
        owner: OwnerServices = Depends(current_professor),
    ) -> CriticalThinkingResponse:
        """Return current, non-causal Facione assessment aggregates.

        This is a published staff read: the access audit commits before any
        aggregate is loaded and the response is never cacheable.
        """
        _audit_professor_read(
            request,
            owner,
            action="professor.critical_thinking",
            scope="aggregate_critical_thinking",
        )
        response.headers["Cache-Control"] = "no-store"
        return _professor_service(owner).critical_thinking()

    @app.get(
        "/api/v1/professor/engagement",
        response_model=EngagementResponse,
    )
    def professor_engagement(
        request: Request,
        owner: OwnerServices = Depends(current_professor),
    ) -> EngagementResponse:
        """Return usage/session analytics, kept distinct from performance."""
        _audit_professor_read(
            request,
            owner,
            action="professor.engagement",
            scope="identifiable_engagement",
        )
        return _professor_service(owner).engagement()

    @app.get(
        "/api/v1/professor/research/summary",
        response_model=ResearchSummaryResponse,
    )
    def professor_research_summary(
        request: Request,
        response: Response,
        owner: OwnerServices = Depends(current_professor),
    ) -> ResearchSummaryResponse:
        """Return aggregate research-coding counts without identities.

        This is a published staff read: the access audit commits before the
        aggregate is loaded and the response is never cacheable.
        """
        _audit_professor_read(
            request,
            owner,
            action="professor.research_summary",
            scope="aggregate_research",
        )
        response.headers["Cache-Control"] = "no-store"
        try:
            return _research_service(owner).summary()
        except Exception as error:
            raise _research_unavailable(request) from error

    @app.get(
        "/api/v1/professor/research/queue",
        response_model=ResearchQueueResponse,
    )
    def professor_research_queue(
        request: Request,
        coding_status: str | None = Query(default=None, max_length=16),
        phase: str | None = Query(default=None, max_length=80),
        search: str = Query(default="", max_length=120),
        limit: int = Query(default=25, ge=1, le=100),
        offset: int = Query(default=0, ge=0, le=10_000),
        owner: OwnerServices = Depends(current_professor),
    ) -> ResearchQueueResponse:
        """Return an audited, filtered page of identifiable observations."""
        try:
            return _research_service(owner).queue(
                actor_user_id=owner.user_id,
                actor_role=_professor_role(owner),
                request_id=str(getattr(request.state, "request_id", "unknown")),
                coding_status=coding_status,
                phase=phase,
                search=search,
                limit=limit,
                offset=offset,
            )
        except ValueError as error:
            raise _value_error(error) from error
        except Exception as error:
            raise _research_unavailable(request) from error

    @app.get(
        "/api/v1/professor/research/notebooks/{notebook_id}",
        response_model=ResearchNotebookDetailResponse,
    )
    def professor_research_notebook(
        notebook_id: str,
        request: Request,
        observation_limit: int = Query(default=100, ge=1, le=100),
        observation_offset: int = Query(default=0, ge=0, le=10_000),
        owner: OwnerServices = Depends(current_professor),
    ) -> ResearchNotebookDetailResponse:
        """Return one audited transcript with automated and human coding."""
        try:
            resolved_student_id = ProfessorAnalyticsRepository(
                owner.store
            ).resolve_notebook_owner(notebook_id)
            if resolved_student_id is None:
                raise HTTPException(status_code=404, detail="Research notebook not found")
            detail = _research_service(owner).notebook_detail(
                notebook_id,
                actor_user_id=owner.user_id,
                actor_role=_professor_role(owner),
                request_id=str(getattr(request.state, "request_id", "unknown")),
                target_user_id=resolved_student_id,
                transcript_loader=_professor_service(owner).conversation_transcript,
                observation_limit=observation_limit,
                observation_offset=observation_offset,
            )
        except HTTPException:
            raise
        except Exception as error:
            raise _research_unavailable(request) from error
        if detail is None:
            raise HTTPException(status_code=404, detail="Research notebook not found")
        return detail

    @app.post(
        "/api/v1/professor/research/reviews",
        response_model=ResearchReview,
        status_code=201,
    )
    def professor_research_review(
        payload: ResearchReviewRequest,
        request: Request,
        owner: OwnerServices = Depends(current_professor),
    ) -> ResearchReview:
        """Append a review with reviewer identity derived from authentication."""
        try:
            return _research_service(owner).submit_review(
                payload, reviewer_user_id=owner.user_id
            )
        except ValueError as error:
            raise _value_error(error) from error
        except Exception as error:
            raise _research_unavailable(request) from error

    @app.post(
        "/api/v1/professor/research/adjudications",
        response_model=ResearchAdjudication,
        status_code=201,
    )
    def professor_research_adjudication(
        payload: ResearchAdjudicationRequest,
        request: Request,
        owner: OwnerServices = Depends(current_professor),
    ) -> ResearchAdjudication:
        """Append an adjudication with server-derived staff identity."""
        try:
            return _research_service(owner).submit_adjudication(
                payload, adjudicator_user_id=owner.user_id
            )
        except ValueError as error:
            raise _value_error(error) from error
        except Exception as error:
            raise _research_unavailable(request) from error

    @app.get("/api/v1/professor/research/export.csv")
    def professor_research_export(
        request: Request,
        coding_status: str | None = Query(default=None, max_length=16),
        phase: str | None = Query(default=None, max_length=80),
        owner: OwnerServices = Depends(current_professor),
    ) -> Response:
        """Return an audited, formula-safe CSV export of active observations."""
        try:
            content = _research_service(owner).export_csv(
                actor_user_id=owner.user_id,
                actor_role=_professor_role(owner),
                request_id=str(getattr(request.state, "request_id", "unknown")),
                coding_status=coding_status,
                phase=phase,
            )
        except ValueError as error:
            raise _value_error(error) from error
        except Exception as error:
            raise _research_unavailable(request) from error
        return Response(
            content=content,
            media_type="text/csv; charset=utf-8",
            headers={
                "Content-Disposition": 'attachment; filename="research-observations.csv"',
                "X-Content-Type-Options": "nosniff",
            },
        )

    @app.get("/api/v1/auth/logout/callback")
    def auth_logout_callback(request: Request) -> RedirectResponse:
        """Deprecated Streamlit-cookie clear path kept for migration only.

        Prefer ``GET/POST /api/v1/auth/logout``, which clears Cognito auth
        cookies (and best-effort revokes the refresh token). This legacy route
        still expires old Streamlit OIDC cookies and redirects to the gate.
        """
        target = str(settings.ui_base_url or "").rstrip("/")
        parsed = urlparse(target)
        local_http = parsed.scheme == "http" and parsed.hostname in {
            "127.0.0.1",
            "localhost",
        }
        if (
            not parsed.netloc
            or parsed.username
            or parsed.password
            or parsed.query
            or parsed.fragment
            or (parsed.scheme != "https" and not local_http)
        ):
            raise HTTPException(status_code=500, detail="Invalid configured UI URL")

        # Land on the login gate; ui.auth_gate.render_login_gate consumes signed_out.
        response = RedirectResponse(f"{target}/?signed_out=1", status_code=302)
        for cookie_name in _STREAMLIT_AUTH_COOKIES:
            _expire_streamlit_auth_cookie(response, cookie_name)
        for cookie_name in request.cookies:
            is_auth_chunk = any(
                cookie_name.startswith(f"{base}_")
                and cookie_name[len(base) + 1 :].isdigit()
                for base in _STREAMLIT_AUTH_COOKIES
            )
            if is_auth_chunk:
                _expire_streamlit_auth_cookie(response, cookie_name)
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.get("/api/v1/ready")
    def ready() -> dict[str, str]:
        """Return readiness once dependencies and production config are usable."""
        # Dual-gate: explicit APP_ENV=production plus legacy dsql/s3 inference so
        # existing readiness probes keep Cognito HTTPS checks during cutover.
        production_mode = (
            settings.is_production
            or settings.database_provider == "dsql"
            or settings.file_storage_provider == "s3"
        )
        try:
            validate_production_configuration()
        except ValueError as error:
            raise HTTPException(status_code=503, detail=str(error)) from error
        try:
            active_store.ping()
        except Exception as error:  # pragma: no cover - defensive startup guard
            logger.warning("Database readiness check failed")
            raise HTTPException(
                status_code=503,
                detail=(
                    "Database not ready"
                    if production_mode
                    else f"Database not ready: {error}"
                ),
            ) from error
        try:
            get_file_storage().ping()
        except Exception as error:  # pragma: no cover - defensive startup guard
            logger.warning("File storage readiness check failed")
            raise HTTPException(
                status_code=503,
                detail=(
                    "File storage not ready"
                    if production_mode
                    else f"File storage not ready: {error}"
                ),
            ) from error
        provider = settings.model_provider
        if provider not in {"mock", "openai", "bedrock", "agentcore"}:
            raise HTTPException(
                status_code=503, detail=f"Unsupported MODEL_PROVIDER: {provider}"
            )
        if provider == "openai" and not settings.openai_api_key and not settings.mock_openai:
            raise HTTPException(
                status_code=503, detail="OPENAI_API_KEY is not configured"
            )
        if provider == "bedrock" and not settings.bedrock_model_id:
            raise HTTPException(
                status_code=503, detail="BEDROCK_MODEL_ID is not configured"
            )
        if provider == "agentcore" and not settings.resolved_agentcore_runtime_arn:
            raise HTTPException(
                status_code=503, detail="AGENTCORE_RUNTIME_ARN is not configured"
            )
        if production_mode:
            try:
                # Preserve the historical backend.api monkeypatch seam while
                # the implementation is owned by this extracted module.
                from backend import api as api_facade

                api_facade.validate_cognito_readiness(require_https=True)
            except ValueError as error:
                # Validation never does OIDC discovery and error text is
                # category-only, so readiness cannot disclose auth secrets.
                raise HTTPException(status_code=503, detail=str(error)) from error
            except Exception as error:  # pragma: no cover - defensive config guard
                logger.warning("Cognito readiness validation failed", exc_info=True)
                raise HTTPException(
                    status_code=503,
                    detail="Cognito authentication configuration is unavailable",
                ) from error
        return {
            "status": "ready",
            "mode": "production" if production_mode else "local",
            "app_env": settings.app_env,
            "provider": provider,
            "database_provider": settings.database_provider,
            "file_storage_provider": settings.file_storage_provider,
            "course_material_sync_enabled": (
                "true" if settings.course_material_sync_enabled else "false"
            ),
            "cognito_configured": "true" if production_mode else "not_required",
        }

    @app.get("/api/v1/preferences")
    def get_preferences(owner: OwnerServices = Depends(current_owner)) -> dict[str, Any]:
        """Return preferences for the authenticated (or local demo) owner."""
        return owner.workspace.get_preferences()

    @app.patch("/api/v1/preferences")
    def patch_preferences(
        request: PreferencePatch,
        owner: OwnerServices = Depends(current_owner),
    ) -> dict[str, Any]:
        """Merge preference keys for the authenticated owner."""
        patch = request.model_dump(exclude_none=True)
        return owner.workspace.update_preferences(patch)

    @app.get("/api/v1/threads")
    def list_threads(
        search: str = "",
        owner: OwnerServices = Depends(current_owner),
    ) -> list[dict[str, Any]]:
        """List notebooks owned by the authenticated user."""
        return owner.workspace.list_threads(search)

    @app.post("/api/v1/threads")
    def create_thread(
        request: NotebookCreateRequest,
        owner: OwnerServices = Depends(current_owner),
    ) -> dict[str, Any]:
        """Create a notebook owned by the authenticated user."""
        try:
            return owner.workspace.create_thread(
                name=request.name,
                model_id=request.model_id,
                support_mode=request.support_mode,
                assignment=request.assignment,
                metadata=request.metadata.model_dump(exclude_none=True) or None,
            )
        except ValueError as error:
            raise _value_error(error) from error

    @app.get("/api/v1/threads/{thread_id}")
    def get_thread(
        thread_id: str,
        owner: OwnerServices = Depends(current_owner),
    ) -> dict[str, Any]:
        """Return one owned notebook."""
        thread = owner.workspace.get_thread(thread_id)
        if not thread:
            raise HTTPException(status_code=404, detail="Notebook not found")
        return thread

    @app.patch("/api/v1/threads/{thread_id}")
    def update_thread(
        thread_id: str,
        request: NotebookUpdateRequest,
        owner: OwnerServices = Depends(current_owner),
    ) -> dict[str, Any]:
        """Rename an owned notebook and/or merge metadata."""
        try:
            return owner.workspace.update_thread(
                thread_id,
                name=request.name,
                metadata=(
                    request.metadata.model_dump(exclude_none=True)
                    if request.metadata is not None
                    else None
                ),
            )
        except ValueError as error:
            raise _value_error(error) from error

    @app.delete("/api/v1/threads/{thread_id}")
    def delete_thread(
        thread_id: str,
        owner: OwnerServices = Depends(current_owner),
    ) -> dict[str, str]:
        """Delete an owned notebook."""
        try:
            owner.workspace.delete_thread(thread_id)
        except ValueError as error:
            raise _value_error(error) from error
        return {"status": "deleted"}

    @app.get("/api/v1/threads/{thread_id}/messages")
    def list_messages(
        thread_id: str,
        owner: OwnerServices = Depends(current_owner),
    ) -> list[dict[str, Any]]:
        """Return canonical chat history for an owned notebook."""
        try:
            return owner.workspace.get_messages(thread_id)
        except ValueError as error:
            raise _value_error(error) from error

    @app.get(
        "/api/v1/threads/{thread_id}/messages/exists",
        response_model=bool,
    )
    def has_messages(
        thread_id: str,
        owner: OwnerServices = Depends(current_owner),
    ) -> bool:
        """Return whether an owned notebook has a visible active message."""
        try:
            return owner.workspace.has_messages(thread_id)
        except ValueError as error:
            raise _value_error(error) from error

    @app.get(
        "/api/v1/threads/{thread_id}/messages/page",
        response_model=MessagePage,
    )
    def list_message_page(
        thread_id: str,
        limit: int = Query(6, ge=1, le=100),
        cursor: str | None = Query(default=None, max_length=2048),
        owner: OwnerServices = Depends(current_owner),
    ) -> MessagePage:
        """Return a bounded newest-first page of an owned notebook transcript.

        The response is chronological for straightforward rendering.  Cursor
        validation, revision binding, visibility filtering, and source-owner
        checks are performed by the persistence adapter.
        """
        try:
            return MessagePage.model_validate(
                owner.workspace.get_message_page(
                    thread_id,
                    limit=limit,
                    cursor=cursor,
                )
            )
        except ValueError as error:
            raise _value_error(error) from error

    @app.get("/api/v1/threads/{thread_id}/messages/title-context")
    def title_context(
        thread_id: str,
        limit: int = Query(2, ge=1, le=2),
        owner: OwnerServices = Depends(current_owner),
    ) -> list[str]:
        """Return only the bounded oldest user prompts used for title migration."""
        try:
            return owner.workspace.get_oldest_user_messages(thread_id, limit=limit)
        except ValueError as error:
            raise _value_error(error) from error

    @app.get("/api/v1/threads/{thread_id}/transcript.txt")
    def download_transcript(
        thread_id: str,
        owner: OwnerServices = Depends(current_owner),
    ) -> Response:
        """Return a student-readable .txt projection of persisted messages."""
        try:
            transcript = owner.workspace.export_transcript(thread_id)
        except ValueError as error:
            raise _value_error(error) from error
        disposition = "attachment; filename*=UTF-8''" + quote(transcript.filename)
        return Response(
            content=transcript.data,
            media_type=transcript.mime,
            headers={"Content-Disposition": disposition},
        )

    @app.get("/api/v1/threads/{thread_id}/deep-analysis.pdf")
    def download_deep_analysis_pdf(
        thread_id: str,
        owner: OwnerServices = Depends(current_owner),
    ) -> Response:
        """Return a PDF built from the notebook's completed Sonnet Deep Review."""
        try:
            export = owner.workspace.export_deep_analysis_pdf(thread_id)
        except ValueError as error:
            raise _value_error(error) from error
        disposition = "attachment; filename*=UTF-8''" + quote(export.filename)
        return Response(
            content=export.data,
            media_type=export.mime,
            headers={"Content-Disposition": disposition},
        )

    @app.post("/api/v1/threads/{thread_id}/messages")
    def create_message(
        thread_id: str,
        request: MessageCreateRequest,
        owner: OwnerServices = Depends(current_owner),
    ) -> dict[str, str]:
        """Persist one message on an owned notebook."""
        try:
            message_id = owner.workspace.add_message(
                thread_id,
                request.role,
                request.content,
                metadata=request.metadata.model_dump(),
            )
        except ValueError as error:
            raise _value_error(error) from error
        return {"id": message_id}

    @app.get("/api/v1/threads/{thread_id}/sources")
    def list_sources(
        thread_id: str,
        selected_only: bool = False,
        owner: OwnerServices = Depends(current_owner),
    ) -> list[dict[str, Any]]:
        """List owned notebook sources without filesystem paths."""
        try:
            return owner.workspace.list_sources(
                thread_id, selected_only=selected_only
            )
        except ValueError as error:
            raise _value_error(error) from error

    @app.get("/api/v1/threads/{thread_id}/sources/{source_id}")
    def get_source(
        thread_id: str,
        source_id: str,
        owner: OwnerServices = Depends(current_owner),
    ) -> dict[str, Any]:
        """Return one owned source without a filesystem path."""
        source = owner.workspace.get_source(thread_id, source_id)
        if not source:
            raise HTTPException(status_code=404, detail="Source not found")
        return source

    @app.post("/api/v1/threads/{thread_id}/sources")
    async def upload_sources(
        thread_id: str,
        files: list[UploadFile] = File(...),
        owner: OwnerServices = Depends(current_owner),
    ) -> list[dict[str, Any]]:
        """Upload files into an owned notebook's source library."""
        if len(files) > settings.max_files:
            raise HTTPException(
                status_code=400,
                detail=(
                    f"Upload at most {settings.max_files} files per message."
                ),
            )
        max_bytes = max(1, int(settings.max_file_size_mb)) * 1024 * 1024
        uploads: list[tuple[str, bytes, str | None]] = []
        for upload in files:
            # Read at most one byte past the limit so oversized bodies are rejected
            # without buffering an arbitrary upload into memory.
            payload = await upload.read(max_bytes + 1)
            name = upload.filename or "upload.bin"
            if len(payload) > max_bytes:
                raise HTTPException(
                    status_code=400,
                    detail=(
                        f"{name} exceeds the {settings.max_file_size_mb} MB limit."
                    ),
                )
            uploads.append((name, payload, upload.content_type))
        try:
            # Blocking file/SQLite work stays off the event loop (measured in
            # ticket 39: on-loop placement stalls every concurrent request).
            return await run_in_threadpool(
                owner.workspace.upload_sources, thread_id, uploads
            )
        except ValueError as error:
            raise _value_error(error) from error

    @app.post("/api/v1/threads/{thread_id}/attachments")
    async def upload_attachments(
        thread_id: str,
        files: list[UploadFile] = File(...),
        owner: OwnerServices = Depends(current_owner),
    ) -> list[dict[str, Any]]:
        """Store private files used only by one submitted coaching turn."""
        if len(files) > settings.max_files:
            raise HTTPException(
                status_code=400,
                detail=f"Upload at most {settings.max_files} files per message.",
            )
        max_bytes = max(1, int(settings.max_file_size_mb)) * 1024 * 1024
        uploads: list[tuple[str, bytes, str | None]] = []
        for upload in files:
            payload = await upload.read(max_bytes + 1)
            name = upload.filename or "upload.bin"
            if len(payload) > max_bytes:
                raise HTTPException(
                    status_code=400,
                    detail=f"{name} exceeds the {settings.max_file_size_mb} MB limit.",
                )
            uploads.append((name, payload, upload.content_type))
        try:
            # Blocking file/SQLite work stays off the event loop (measured in
            # ticket 39: on-loop placement stalls every concurrent request).
            return await run_in_threadpool(
                owner.workspace.upload_attachments, thread_id, uploads
            )
        except ValueError as error:
            raise _value_error(error) from error

    @app.patch("/api/v1/threads/{thread_id}/sources/{source_id}")
    def update_source(
        thread_id: str,
        source_id: str,
        request: SourceUpdateRequest,
        owner: OwnerServices = Depends(current_owner),
    ) -> dict[str, Any]:
        """Rename and/or change selection for one owned source."""
        try:
            if request.title is not None:
                owner.workspace.rename_source(thread_id, source_id, request.title)
            if request.selected is not None:
                owner.workspace.set_source_selected(
                    thread_id, source_id, request.selected
                )
            source = owner.workspace.get_source(thread_id, source_id)
            if not source:
                raise ValueError("Source not found")
            return source
        except ValueError as error:
            raise _value_error(error) from error

    @app.post("/api/v1/threads/{thread_id}/sources/select-all")
    def select_all_sources(
        thread_id: str,
        request: SourceSelectAllRequest,
        owner: OwnerServices = Depends(current_owner),
    ) -> list[dict[str, Any]]:
        """Select or deselect every source in an owned notebook."""
        try:
            return owner.workspace.set_all_sources_selected(
                thread_id, request.selected
            )
        except ValueError as error:
            raise _value_error(error) from error

    @app.delete("/api/v1/threads/{thread_id}/sources/{source_id}")
    def delete_source(
        thread_id: str,
        source_id: str,
        owner: OwnerServices = Depends(current_owner),
    ) -> dict[str, str]:
        """Delete a non-locked owned source."""
        try:
            owner.workspace.delete_source(thread_id, source_id)
        except ValueError as error:
            raise _value_error(error) from error
        return {"status": "deleted"}

    @app.get("/api/v1/threads/{thread_id}/sources/{source_id}/content")
    def source_content(
        thread_id: str,
        source_id: str,
        owner: OwnerServices = Depends(current_owner),
    ) -> Response:
        """Return owned source file bytes for preview or download."""
        try:
            content = owner.workspace.read_source_content(thread_id, source_id)
        except ValueError as error:
            raise _value_error(error) from error
        # Uploads are student-controlled. Only passive types may render inline;
        # anything else (HTML, XML, script, SVG) downloads so it cannot run on
        # the application origin.
        mime = str(content.mime or "").split(";")[0].strip().lower()
        passive = mime in _INLINE_SAFE_MIME_TYPES
        disposition = (
            ("inline" if passive else "attachment")
            + "; filename*=UTF-8''"
            + quote(content.filename, safe="")
        )
        return Response(
            content=content.data,
            media_type=content.mime if passive else "application/octet-stream",
            headers={
                "Content-Disposition": disposition,
                "X-Content-Type-Options": "nosniff",
            },
        )

    @app.post("/api/v1/threads/{thread_id}/sources/backfill-legacy")
    def backfill_legacy(
        thread_id: str,
        owner: OwnerServices = Depends(current_owner),
    ) -> dict[str, int]:
        """Import legacy message attachments into the owned source library."""
        try:
            created = owner.workspace.backfill_legacy_sources(thread_id)
        except ValueError as error:
            raise _value_error(error) from error
        return {"created": created}

    @app.post("/api/v1/threads/{thread_id}/sources/sync-course-materials")
    def sync_course_materials(
        thread_id: str,
        owner: OwnerServices = Depends(current_owner),
    ) -> dict[str, Any]:
        """Synchronize lecture-note folder materials into the owned notebook."""
        try:
            result = owner.workspace.sync_course_materials(thread_id)
        except ValueError as error:
            raise _value_error(error) from error
        return {
            "added": result.added,
            "updated": result.updated,
            "removed": result.removed,
            "unchanged": result.unchanged,
            "skipped": result.skipped,
            "errors": list(result.errors),
        }

    @app.get("/api/v1/threads/{thread_id}/learning-state")
    def learning_state(
        thread_id: str,
        owner: OwnerServices = Depends(current_owner),
    ) -> dict:
        """Return persisted notebook learning metadata for the owned thread.

        Includes a read-only ``hmw_scaffold`` projection derived from the
        authoritative stage and active conversation. Clients cannot set it.
        """
        thread = owner.store.get_thread(thread_id)
        if not thread:
            raise HTTPException(status_code=404, detail="Notebook not found")
        payload = public_notebook_metadata(thread.get("metadata"))
        journey = normalize_journey(payload.get("learning_journey"))
        messages = owner.store.get_messages(thread_id)
        payload["project_resume"] = project_resume(payload, messages).model_dump(mode="json")
        payload["hmw_scaffold"] = hmw_scaffold_projection(
            str(journey.get("current_stage") or DEFAULT_STAGE),
            messages,
            enabled=settings.hmw_scaffold_enabled,
            response_detail=str(journey.get("response_detail") or ""),
        )
        return payload

    @app.post("/api/v1/threads/{thread_id}/learning-state/select-stage")
    def select_learning_stage(
        thread_id: str,
        request: StageSelectionRequest,
        owner: OwnerServices = Depends(current_owner),
    ) -> dict:
        """Move the owned notebook to a student-chosen Thinking Path stage.

        Requires ``STUDENT_STAGE_SELECTION=true``. Returns updated notebook
        metadata including ``learning_journey``.
        """
        try:
            metadata = owner.learning.select_stage(thread_id, request.stage_id)
        except ValueError as error:
            message = str(error)
            status = 404 if "not found" in message.lower() else 400
            raise HTTPException(status_code=status, detail=message) from error
        record_stage_transition(outcome="selected")
        return public_notebook_metadata(metadata)

    @app.post(
        "/api/v1/threads/{thread_id}/messages/{message_id}/revise",
        response_model=CoachTurn,
    )
    def revise_user_message(
        thread_id: str,
        message_id: str,
        request: MessageReviseRequest,
        http_request: Request,
        owner: OwnerServices = Depends(current_owner),
    ) -> CoachTurn:
        """Revise an owned user message via append-only supersede, then coach again.

        Uses a new idempotency key. Conversation revision is server-owned.
        Historical revision snapshots are not exposed on this student route.
        """
        if not owner.store.get_thread(thread_id):
            raise HTTPException(status_code=404, detail="Notebook not found")
        selected_source_count = _selected_source_count(owner, thread_id)
        try:
            turn = owner.coach.revise_and_resubmit(
                thread_id,
                message_id,
                request.content,
                idempotency_key=request.idempotency_key,
                model_id=request.model_id,
                reasoning_effort=request.reasoning_effort,
                response_detail=request.response_detail,
                response_language=request.response_language,
                reader_english=request._reader_english,
            )
        except RateLimitExceeded as error:
            _record_coach_rate_limit(
                error,
                selected_source_count=selected_source_count,
            )
            raise _rate_limit_http_error(error) from error
        except CoachIdempotencyConflictError as error:
            _emit_coach_metric(
                outcome="idempotency_conflict",
                selected_source_count=selected_source_count,
            )
            raise HTTPException(status_code=409, detail=str(error)) from error
        except ConversationRevisionConflictError as error:
            _emit_coach_metric(
                outcome="revision_conflict",
                selected_source_count=selected_source_count,
            )
            raise HTTPException(status_code=409, detail=str(error)) from error
        except (CoachRequestInProgressError, CoachRequestLeaseLostError) as error:
            _emit_coach_metric(
                outcome="idempotency_in_progress",
                selected_source_count=selected_source_count,
            )
            raise HTTPException(status_code=409, detail=str(error)) from error
        except ProviderUnavailableError as error:
            _emit_coach_metric(
                outcome=provider_unavailable_outcome(error),
                selected_source_count=selected_source_count,
            )
            raise HTTPException(
                status_code=503, detail=_provider_unavailable_detail(error)
            ) from error
        except ValueError as error:
            message = str(error)
            status = 404 if "not found" in message.lower() else 400
            _emit_coach_metric(
                outcome="rejected",
                selected_source_count=selected_source_count,
            )
            raise HTTPException(status_code=status, detail=message) from error
        _emit_coach_metric(
            outcome="ok",
            selected_source_count=selected_source_count,
            turn=turn,
        )
        return turn

    @app.get("/api/v1/threads/{thread_id}/phase-transitions/pending")
    def pending_transition(
        thread_id: str,
        owner: OwnerServices = Depends(current_owner),
    ) -> PendingPhaseTransition | None:
        """Return the student's unresolved stage transition recommendation."""
        if not owner.store.get_thread(thread_id):
            raise HTTPException(status_code=404, detail="Notebook not found")
        return owner.transitions.get_pending(thread_id)

    @app.post("/api/v1/coach/turn", response_model=CoachTurn)
    def coach_turn(
        request: CoachRequest,
        http_request: Request,
        owner: OwnerServices = Depends(current_owner),
    ) -> CoachTurn:
        """Run the typed coaching workflow for an owned notebook."""
        # Canvas and artifact contexts and their origins are server-resolved
        # only (reader dispatch); clients cannot inject them. The reader
        # dispatch marks its own server-resolved request so the resolved
        # context survives.
        if not request._context_server_resolved:
            request.canvas_context = ""
            request.canvas_context_origin = None
            request.artifact_context = ""
            request.artifact_feedback_origin = None
        request = _with_idempotency_header(request, http_request)
        if not owner.store.get_thread(request.thread_id):
            raise HTTPException(status_code=404, detail="Notebook not found")
        selected_source_count = _selected_source_count(owner, request.thread_id)
        request_id = str(getattr(http_request.state, "request_id", None) or "-")
        logger.info(
            "coach_turn request request_id=%s stage=%s sources=%s",
            request_id,
            request.current_stage,
            selected_source_count,
        )
        try:
            # Rate limits apply inside CoachApplicationService only when a new
            # provider execution is claimed, so same-key waiters can converge.
            begin_coach_turn_perf()
            record_field("request_id", request_id)
            auth_ms = getattr(http_request.state, "auth_context_ms", None)
            if auth_ms is not None:
                record_field("auth_context_ms", auth_ms)
            turn = owner.coach.submit(request)
        except RateLimitExceeded as error:
            _record_coach_rate_limit(
                error,
                selected_source_count=selected_source_count,
                request_id=request_id,
            )
            raise _rate_limit_http_error(error) from error
        except CoachIdempotencyConflictError as error:
            _emit_coach_metric(
                outcome="idempotency_conflict",
                selected_source_count=selected_source_count,
            )
            raise HTTPException(status_code=409, detail=str(error)) from error
        except ConversationRevisionConflictError as error:
            _emit_coach_metric(
                outcome="revision_conflict",
                selected_source_count=selected_source_count,
            )
            raise HTTPException(status_code=409, detail=str(error)) from error
        except (CoachRequestInProgressError, CoachRequestLeaseLostError) as error:
            _emit_coach_metric(
                outcome="idempotency_in_progress",
                selected_source_count=selected_source_count,
            )
            raise HTTPException(status_code=409, detail=str(error)) from error
        except ProviderUnavailableError as error:
            _emit_coach_metric(
                outcome=provider_unavailable_outcome(error),
                selected_source_count=selected_source_count,
            )
            logger.warning(
                "coach_turn provider unavailable request_id=%s", request_id
            )
            raise HTTPException(
                status_code=503, detail=_provider_unavailable_detail(error)
            ) from error
        except ValueError as error:
            _emit_coach_metric(
                outcome="rejected",
                selected_source_count=selected_source_count,
            )
            logger.info(
                "coach_turn rejected request_id=%s", request_id
            )
            raise HTTPException(status_code=400, detail=str(error)) from error
        except Exception:
            _emit_coach_metric(
                outcome="failed",
                selected_source_count=selected_source_count,
            )
            raise
        logger.info(
            "coach_turn ok request_id=%s recommendation=%s auto_advanced=%s",
            request_id,
            _recommendation_metric_value(turn),
            bool(turn.auto_advanced_to),
        )
        _emit_coach_metric(
            outcome="ok",
            selected_source_count=selected_source_count,
            turn=turn,
        )
        return turn

    @app.post("/api/v1/threads/{thread_id}/deep-review", response_model=DeepReviewJob)
    def start_deep_review(
        thread_id: str,
        http_request: Request,
        payload: DeepReviewRequest | None = None,
        owner: OwnerServices = Depends(current_owner),
    ) -> DeepReviewJob:
        """Enqueue one server-owned explicit Deep Review for the owned notebook.

        Returns immediately after the job is persisted. The browser cannot
        choose Sonnet by sending ``specialist=review`` on
        ``POST /api/v1/coach/turn``. Eligibility is loaded from authenticated
        notebook state. Overlapping coaching turns are allowed.
        """
        body = payload or DeepReviewRequest()
        header_key = http_request.headers.get("idempotency-key")
        idempotency_key = body.idempotency_key
        if header_key is not None:
            if idempotency_key and idempotency_key != header_key:
                raise HTTPException(
                    status_code=400,
                    detail="Idempotency-Key header does not match the request body",
                )
            idempotency_key = header_key
        if not owner.store.get_thread(thread_id):
            raise HTTPException(status_code=404, detail="Notebook not found")
        selected_source_count = _selected_source_count(owner, thread_id)
        request_id = str(getattr(http_request.state, "request_id", None) or "-")
        logger.info(
            "deep_review enqueue request_id=%s sources=%s",
            request_id,
            selected_source_count,
        )
        try:
            job = owner.coach.enqueue_deep_review(
                thread_id, idempotency_key=idempotency_key
            )
        except ConversationRevisionConflictError as error:
            _emit_coach_metric(
                outcome="revision_conflict",
                selected_source_count=selected_source_count,
            )
            raise HTTPException(status_code=409, detail=str(error)) from error
        except ValueError as error:
            _emit_coach_metric(
                outcome="rejected",
                selected_source_count=selected_source_count,
            )
            logger.info("deep_review rejected request_id=%s", request_id)
            raise HTTPException(status_code=400, detail=str(error)) from error
        except Exception:
            _emit_coach_metric(
                outcome="failed",
                selected_source_count=selected_source_count,
            )
            raise
        logger.info(
            "deep_review enqueued request_id=%s review_id=%s status=%s",
            request_id,
            job.review_id,
            job.status.value,
        )
        _emit_coach_metric(
            outcome="enqueued",
            selected_source_count=selected_source_count,
        )
        return job

    @app.get("/api/v1/threads/{thread_id}/deep-review", response_model=DeepReviewJob)
    def get_deep_review(
        thread_id: str,
        owner: OwnerServices = Depends(current_owner),
    ) -> DeepReviewJob:
        """Return the owner-scoped Deep Review job, including a completed snapshot.

        Stale queued/running jobs are fail-closed to ``failed`` /
        ``review_timeout``; a job whose billable invocation started but never
        committed is surfaced as ``ambiguous`` (``review_outcome_unknown``)
        and is never silently re-run. Another student cannot read this
        notebook's job.
        """
        if not owner.store.get_thread(thread_id):
            raise HTTPException(status_code=404, detail="Notebook not found")
        try:
            job = owner.coach.get_deep_review_job(thread_id)
        except ValueError as error:
            raise HTTPException(status_code=404, detail=str(error)) from error
        if job is None:
            raise HTTPException(status_code=404, detail="Deep Review job not found")
        return job

    @app.post(
        "/api/v1/threads/{thread_id}/deep-review/cancel",
        response_model=DeepReviewJob,
    )
    def cancel_deep_review(
        thread_id: str,
        expected_review_id: str | None = Query(default=None, min_length=1, max_length=64),
        owner: OwnerServices = Depends(current_owner),
    ) -> DeepReviewJob:
        """Request cancellation of the owned notebook's Deep Review job.

        A queued job is cancelled immediately; a claimed job records
        ``cancel_requested`` and its live worker decides at the next phase
        boundary. Cancelling a terminal job answers the unchanged job. The
        response is the current owner-scoped job envelope.
        """
        if not owner.store.get_thread(thread_id):
            raise HTTPException(status_code=404, detail="Notebook not found")
        try:
            job = owner.coach.cancel_deep_review(thread_id, expected_review_id=expected_review_id)
        except ValueError as error:
            raise HTTPException(status_code=404, detail=str(error)) from error
        if job is None:
            raise HTTPException(status_code=404, detail="Deep Review job not found")
        return job

    @app.get("/api/v1/threads/{thread_id}/journey-stage-reviews")
    def get_journey_stage_reviews(
        thread_id: str,
        owner: OwnerServices = Depends(current_owner),
    ) -> dict[str, Any]:
        """Return Journey stage-completion review checkpoints for one notebook."""
        if not owner.store.get_thread(thread_id):
            raise HTTPException(status_code=404, detail="Notebook not found")
        try:
            return owner.coach.get_journey_stage_reviews(thread_id)
        except ValueError as error:
            raise HTTPException(status_code=404, detail=str(error)) from error

    @app.post("/api/v1/threads/{thread_id}/journey-stage-reviews/read")
    def mark_journey_stage_reviews_read(
        thread_id: str,
        owner: OwnerServices = Depends(current_owner),
    ) -> dict[str, Any]:
        """Clear the Journey unread notification after the student views Journey."""
        if not owner.store.get_thread(thread_id):
            raise HTTPException(status_code=404, detail="Notebook not found")
        try:
            return owner.coach.mark_journey_stage_reviews_read(thread_id)
        except ValueError as error:
            raise HTTPException(status_code=404, detail=str(error)) from error

    @app.post("/api/v1/coach/turn/stream")
    def coach_turn_stream(
        request: CoachRequest,
        http_request: Request,
        owner: OwnerServices = Depends(current_owner),
    ) -> StreamingResponse:
        """Stream progress, a validated reply preview, and the saved turn.

        Progress phases correspond to execution boundaries. ``reply_ready``
        contains the final validated text before persistence and is ephemeral.
        This endpoint does not emit fake token slices of a completed reply.

        A client that sends ``X-Coach-Reply-Deltas: 1`` while
        ``COACH_STREAM_REPLY_DELTAS_ENABLED`` is on also receives
        ``reply_delta`` fragments the provider produced while generating, and
        ``reply_discard`` when they are withdrawn. Fragments are unvalidated
        and ephemeral; only ``done`` acknowledges a saved turn. Clients that
        do not send the header get the original event set.
        """

        # Canvas and artifact contexts and their origins are server-resolved
        # only (reader dispatch); clients cannot inject them. The reader
        # dispatch marks its own server-resolved request so the resolved
        # context survives.
        if not request._context_server_resolved:
            request.canvas_context = ""
            request.canvas_context_origin = None
            request.artifact_context = ""
            request.artifact_feedback_origin = None
        return _stream_coach_turn(request, http_request, owner)

    active_turns: dict[tuple[str, str, str], TurnCancellation] = {}
    active_turns_lock = Lock()

    def cancel_stream_turn(
        owner: OwnerServices, thread_id: str, key: str,
    ) -> Literal["stopping", "saving", "finished"]:
        """Stop only a stream matching this authenticated owner and exact turn."""
        with active_turns_lock:
            active = active_turns.get((owner.user_id, thread_id, key))
        if active is None:
            return "finished"
        return "stopping" if active.stop() else "saving"

    def _stream_coach_turn(
        request: CoachRequest, http_request: Request, owner: OwnerServices,
        revision_message_id: str | None = None,
    ) -> StreamingResponse:
        """Share dispatch, partial text, validation, metrics and save events for sends/edits."""
        request = _with_idempotency_header(request, http_request)
        if not owner.store.get_thread(request.thread_id):
            raise HTTPException(status_code=404, detail="Notebook not found")
        selected_source_count = _selected_source_count(owner, request.thread_id)
        reply_deltas = bool(
            settings.coach_stream_reply_deltas_enabled
            and http_request.headers.get("x-coach-reply-deltas", "").strip() == "1"
        )

        stream_request_id = str(
            getattr(http_request.state, "request_id", None) or "-"
        )

        def _log_stream_failure(outcome: str, error: BaseException) -> None:
            """Log one terminal streaming failure without student content.

            The streaming route is the only path the UI uses, so a failure
            that is reported solely as an NDJSON ``error`` event would other-
            wise leave no server-side trace to diagnose. Provider errors wrap
            an operator-actionable root cause (expired credentials, throttling,
            timeouts) in a generic student-facing message, so the chained cause
            types are logged as well. Only exception type names are recorded.

            Args:
                outcome: Privacy-safe outcome label already sent to metrics.
                error: Terminal exception raised by the worker thread.
            """
            causes: list[str] = []
            cause = error.__cause__
            while cause is not None and len(causes) < 4:
                causes.append(type(cause).__name__)
                cause = cause.__cause__
            logger.warning(
                "coach_turn_stream failed request_id=%s outcome=%s "
                "category=%s exception=%s caused_by=%s",
                stream_request_id,
                outcome,
                str(getattr(error, "category", "") or "-"),
                type(error).__name__,
                "<-".join(causes) or "-",
            )

        def events():
            key = (owner.user_id, request.thread_id, request.idempotency_key) if request.idempotency_key else None
            cancellation = TurnCancellation() if key else None
            if key and cancellation is not None:
                with active_turns_lock:
                    if key in active_turns:
                        yield_error = True
                    else:
                        active_turns[key] = cancellation
                        yield_error = False
                if yield_error:
                    yield json.dumps(stream_error(CoachRequestInProgressError("This turn is already processing."))) + "\n"
                    return

            def unregister() -> None:
                if key:
                    with active_turns_lock:
                        active_turns.pop(key, None)

            def initialize() -> None:
                begin_coach_turn_perf()
                record_field("request_id", stream_request_id)
                auth_ms = getattr(http_request.state, "auth_context_ms", None)
                if auth_ms is not None:
                    record_field("auth_context_ms", auth_ms)

            for item in coach_events(
                owner.coach, request, before_submit=initialize, reply_deltas=reply_deltas,
                revision_message_id=revision_message_id, cancellation=cancellation, on_finish=unregister,
            ):
                if isinstance(item, BaseException):
                    if isinstance(item, RateLimitExceeded):
                        _record_coach_rate_limit(
                            item, selected_source_count=selected_source_count,
                            request_id=stream_request_id,
                        )
                    elif isinstance(item, TurnCancelled):
                        _emit_coach_metric(outcome="cancelled", selected_source_count=selected_source_count)
                    else:
                        _log_stream_failure("failed", item)
                        outcome = (
                            provider_unavailable_outcome(item)
                            if isinstance(item, ProviderUnavailableError)
                            else "idempotency_conflict"
                            if isinstance(item, CoachIdempotencyConflictError)
                            else "revision_conflict"
                            if isinstance(item, ConversationRevisionConflictError)
                            else "idempotency_in_progress"
                            if isinstance(item, (CoachRequestInProgressError, CoachRequestLeaseLostError))
                            else "rejected" if isinstance(item, ValueError) else "failed"
                        )
                        _emit_coach_metric(outcome=outcome, selected_source_count=selected_source_count)
                    yield json.dumps(stream_error(item)) + "\n"
                    return
                if item.get("event") == "done":
                    turn = CoachTurn.model_validate(item["turn"])
                    _emit_coach_metric(outcome="ok", selected_source_count=selected_source_count, turn=turn)
                    graph = owner.workflow.inspect_thread(request.thread_id) or {}
                    yield GraphEvent(steps=graph.get("steps") or [], mode=graph.get("mode")).model_dump_json() + "\n"
                yield json.dumps(item) + "\n"

        return StreamingResponse(events(), media_type="application/x-ndjson")
    @app.post("/api/v1/threads/{thread_id}/messages/{message_id}/revise/stream")
    def revise_user_message_stream(
        thread_id: str, message_id: str, request: MessageReviseRequest, http_request: Request,
        owner: OwnerServices = Depends(current_owner),
    ) -> StreamingResponse:
        """Stream an append-only edit without changing the legacy JSON endpoint."""
        thread = owner.store.get_thread(thread_id)
        if thread is None:
            raise HTTPException(status_code=404, detail="Notebook not found")
        journey = normalize_journey((thread.get("metadata") or {}).get("learning_journey"))
        turn_request = CoachRequest(
            thread_id=thread_id, student_message=request.content, current_stage=journey["current_stage"],
            idempotency_key=request.idempotency_key, model_id=request.model_id,
            reasoning_effort=request.reasoning_effort, response_detail=request.response_detail or journey["response_detail"],
            response_language=request.response_language or str((thread.get("metadata") or {}).get("response_language") or "English"),
        )
        turn_request._reader_english = request._reader_english
        return _stream_coach_turn(turn_request, http_request, owner, revision_message_id=message_id)

    @app.get("/api/v1/threads/{thread_id}/coach-turn", response_model=CoachTurn | None)
    def completed_coach_turn(
        thread_id: str,
        idempotency_key: str = Query(min_length=1, max_length=200),
        owner: OwnerServices = Depends(current_owner),
    ) -> CoachTurn | None:
        """Recover only the saved turn identified by the owner's exact retry key."""
        if not owner.store.get_thread(thread_id):
            raise HTTPException(status_code=404, detail="Notebook not found")
        return owner.coach.completed_turn(thread_id, idempotency_key)

    @app.get("/api/v1/threads/{thread_id}/graph", response_model=GraphSummary)
    def graph_inspection(
        thread_id: str,
        owner: OwnerServices = Depends(current_owner),
    ) -> GraphSummary:
        """Return the latest inspectable coach-graph summary for a notebook."""
        if not owner.store.get_thread(thread_id):
            raise HTTPException(status_code=404, detail="Notebook not found")
        return owner.coach.graph_summary(thread_id)

    @app.post(
        "/api/v1/threads/{thread_id}/phase-transitions/{transition_id}/resolve",
        response_model=PendingPhaseTransition,
    )
    def resolve_transition(
        thread_id: str,
        transition_id: str,
        request: TransitionResolution,
        owner: OwnerServices = Depends(current_owner),
    ) -> PendingPhaseTransition:
        """Persist the student's accept/reject decision for a transition."""
        logger.info(
            "resolve_transition accepted=%s",
            request.accepted,
        )
        try:
            resolved = owner.learning.resolve(
                thread_id, transition_id, request.accepted
            )
        except ValueError as error:
            raise HTTPException(status_code=404, detail=str(error)) from error
        record_stage_transition(
            outcome="accepted" if request.accepted else "rejected"
        )
        return resolved

    def reader_revise(
        thread_id: str, message_id: str, content: str, key: str, request: Request, owner: OwnerServices,
    ) -> CoachTurn:
        """Bind the existing edit endpoint to the credential-guarded student browser adapter."""
        payload = MessageReviseRequest(content=content, idempotency_key=key)
        payload._reader_english = True
        return revise_user_message(thread_id, message_id, payload, request, owner)

    def reader_revise_stream(
        thread_id: str, message_id: str, content: str, key: str, request: Request, owner: OwnerServices,
    ) -> StreamingResponse:
        """Bind credential-guarded browser revisions to the shared streamed lifecycle."""
        payload = MessageReviseRequest(content=content, idempotency_key=key)
        payload._reader_english = True
        return revise_user_message_stream(thread_id, message_id, payload, request, owner)

    register_notebook_reader(app, current_owner, coach_turn_stream, reader_revise, reader_revise_stream, cancel_stream_turn)
    register_lecturer_pilot(app)
    return app


app = create_app()
