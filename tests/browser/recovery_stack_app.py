"""Disposable recovery boundary: dropped stream plus a held save.

F13 needs a deterministic version of the real race: the browser's stream is cut
after dispatch, the worker keeps generating, and persistence happens seconds
later. The real mock provider finishes faster than a browser can observe, so
this fixture

* truncates the next ``/project/stream`` response after the ``started`` record
  (the browser sees a dropped connection, exactly like a lost network), and
* holds ``StudentStore.persist_coach_turn`` until a fixture-only control route
  releases it, so the turn stays ``pending`` for as long as the test needs.

Both controls exist only in this disposable process; they are not application
surface. Run with uvicorn on a disposable port; every workspace path must be
explicit and temporary (validated before the application imports).
"""
from __future__ import annotations

import os
import tempfile
import threading
from pathlib import Path
from typing import Any


def _require_disposable_mock() -> None:
    """Refuse to run unless mock provider and disposable temp paths are selected."""
    root = Path(os.environ.get("APP_DATA_DIR", "/invalid")).resolve()
    temporary = (Path("/tmp").resolve(), Path(tempfile.gettempdir()).resolve())
    if os.environ.get("MODEL_PROVIDER") != "mock" or not any(root.is_relative_to(p) for p in temporary):
        raise RuntimeError("Recovery fixture requires an explicit temporary mock workspace")
    for key in ("APP_DATABASE_PATH", "APP_FILES_DIR", "APP_WORKSPACES_DIR", "LECTURE_NOTES_DIR"):
        if not os.environ.get(key) or not Path(os.environ[key]).resolve().is_relative_to(root):
            raise RuntimeError("All fixture workspace paths must be explicit and temporary")


def _create_recovery_app() -> Any:
    """Validate disposable paths, then build the app with held persistence."""
    _require_disposable_mock()

    from backend.http.app import create_app
    from backend.mock_provider import DeterministicCoachProvider
    from backend.student_store import StudentStore

    release = threading.Event()
    armed = threading.Event()
    counts = {"persist": 0, "provider": 0}
    lock = threading.Lock()

    original_persist = StudentStore.persist_coach_turn
    original_assess = DeterministicCoachProvider.assess

    def held_persist(self: Any, *args: Any, **kwargs: Any) -> Any:
        """Hold the durable write until the fixture releases it."""
        if not release.is_set():
            release.wait(30)
        with lock:
            counts["persist"] += 1
        return original_persist(self, *args, **kwargs)

    def counted_assess(self: Any, request: Any) -> Any:
        """Count provider invocations without changing their output."""
        with lock:
            counts["provider"] += 1
        return original_assess(self, request)

    StudentStore.persist_coach_turn = held_persist  # type: ignore[method-assign]
    DeterministicCoachProvider.assess = counted_assess  # type: ignore[method-assign]

    app = create_app()

    @app.middleware("http")
    async def drop_next_stream(request: Any, call_next: Any) -> Any:
        """Truncate one armed coaching stream after its first NDJSON record."""
        response = await call_next(request)
        if request.url.path.endswith("/project/stream") and armed.is_set():
            armed.clear()
            iterator = response.body_iterator

            async def truncated() -> Any:
                first = await iterator.__anext__()
                yield first
                if hasattr(iterator, "aclose"):
                    await iterator.aclose()

            response.body_iterator = truncated()
        return response

    @app.post("/__fixture__/arm-drop")
    def arm_drop() -> dict[str, bool]:
        """Arm the next stream truncation; fixture-only."""
        armed.set()
        return {"armed": True}

    @app.post("/__fixture__/release-persist")
    def release_persist() -> dict[str, bool]:
        """Let the held persistence write complete; fixture-only."""
        release.set()
        return {"released": True}

    @app.get("/__fixture__/counts")
    def read_counts() -> dict[str, int]:
        """Report provider invocations and durable writes; fixture-only."""
        with lock:
            return dict(counts)

    return app


app = _create_recovery_app()
