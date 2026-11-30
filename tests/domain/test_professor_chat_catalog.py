"""Contract for the compact lecturer chat/notebook catalog projection.

Every fixture is a synthetic row dictionary shaped like
``ProfessorAnalyticsRepository.load_chat_catalog_rows`` output: one row per
owned thread with active-branch learner/coach counts and no message bodies.
No live data and no database.
"""

from __future__ import annotations

import json

from backend.professor_analytics.chat_catalog import (
    ORIGINAL_CHAT_TITLE,
    build_chat_catalog,
    catalog_page,
    notebook_chat_page,
)
from backend.professor_analytics.guest_identity import guest_public_id


def _row(
    *,
    user_id: str = "u1",
    identifier: str = "cognito:u1",
    cognito_sub: str | None = "sub-u1",
    role: str = "student",
    display_name: str = "Ada Lovelace",
    email: str | None = "ada@example.edu",
    notebook_id: str = "n1",
    title: str = "Bus stop",
    stage: str | None = "problem_identification",
    settings: dict | None = None,
    learner_prompts: int = 1,
    coach_messages: int = 1,
    last_saved_activity: str | None = "2026-03-01T02:00:00+00:00",
) -> dict:
    """Return one compact catalog loader row with a persisted settings blob."""
    return {
        "user_id": user_id,
        "display_name": display_name,
        "email": email,
        "role": role,
        "identifier": identifier,
        "cognito_sub": cognito_sub,
        "notebook_id": notebook_id,
        "title": title,
        "current_stage": stage,
        "notebook_settings_text": json.dumps(settings or {}),
        "notebook_updated_at": last_saved_activity,
        "learner_prompts": learner_prompts,
        "coach_messages": coach_messages,
        "last_saved_activity": last_saved_activity,
    }


NOTEBOOK = {"reader_notebook": True}


def _linked(parent: str, **extra: object) -> dict:
    """Return a linked-chat settings blob under ``parent``."""
    return {"quick_chat": True, "reader_parent_notebook_id": parent, **extra}


def test_catalog_groups_original_linked_and_standalone_chats():
    """One folder per notebook, its Original chat plus linked chats, and standalones.

    The notebook stores its own saved messages in its own thread, so that thread
    appears exactly once as the folder's Original chat, never as a second group.
    """
    rows = [
        _row(notebook_id="n1", title="Bus stop", settings=NOTEBOOK,
             last_saved_activity="2026-03-01T02:00:00+00:00"),
        _row(notebook_id="c2", title="Shelter sketch", settings=_linked("n1"),
             stage="concept_generation", last_saved_activity="2026-03-02T02:00:00+00:00"),
        _row(notebook_id="c1", title="Route map", settings=_linked("n1"),
             stage="ideation", last_saved_activity="2026-03-03T02:00:00+00:00"),
        _row(notebook_id="c3", title="Standalone thought",
             settings={"quick_chat": True}, stage="problem_identification",
             last_saved_activity="2026-03-04T02:00:00+00:00"),
        _row(notebook_id="n2", title="Empty notebook", settings=NOTEBOOK,
             stage=None, learner_prompts=0, coach_messages=0,
             last_saved_activity=None),
    ]
    snapshot = build_chat_catalog(rows)

    assert [group["kind"] for group in catalog_page(snapshot)["rows"]] == [
        "standalone",
        "notebook",
        "notebook",
    ]
    page = catalog_page(snapshot)
    assert [row["id"] for row in page["rows"]] == ["c3", "n1", "n2"]
    assert page["total"] == 3
    standalone, bus_stop, empty = page["rows"]
    assert standalone["chat_count"] == 1
    assert standalone["current_stage"] == "Problem identification"
    assert standalone["last_active"] == "2026-03-04T02:00:00+00:00"
    assert standalone["owner_id"] == "u1"
    assert standalone["owner_name"] == "Ada Lovelace"
    assert standalone["owner_type"] == "student"

    assert bus_stop["chat_count"] == 3
    assert bus_stop["current_stage"] is None
    # Folder recency is the newest saved activity of its visible chats.
    assert bus_stop["last_active"] == "2026-03-03T02:00:00+00:00"
    assert empty["chat_count"] == 0
    assert empty["last_active"] is None
    assert empty["current_stage"] is None

    children = notebook_chat_page(snapshot, "n1")
    assert children["total"] == 3
    assert [
        (row["id"], row["title"], row["current_stage"], row["is_original"])
        for row in children["rows"]
    ] == [
        ("c1", "Route map", "Ideation", False),
        ("c2", "Shelter sketch", "Concept generation", False),
        ("n1", ORIGINAL_CHAT_TITLE, "Problem identification", True),
    ]
    assert children["rows"][2]["last_active"] == "2026-03-01T02:00:00+00:00"

    assert notebook_chat_page(snapshot, "n2") == {
        "rows": [], "total": 0, "page": 1, "page_size": 25, "page_count": 1,
    }
    # A standalone chat ID is not a folder.
    assert notebook_chat_page(snapshot, "c3") is None
    # Only a creating learner prompt makes the notebook's own thread selectable.
    no_original = build_chat_catalog([
        _row(notebook_id="n1", settings=NOTEBOOK, learner_prompts=0),
    ])
    assert notebook_chat_page(no_original, "n1")["rows"] == []
    assert catalog_page(no_original)["rows"][0]["chat_count"] == 0

    # Every group and chat uses the frozen public wire fields only.
    assert set(page["rows"][0]) == {
        "id", "kind", "title", "owner_id", "owner_name", "owner_type",
        "last_active", "chat_count", "current_stage",
    }
    assert set(children["rows"][0]) == {
        "id", "title", "current_stage", "last_active", "is_original",
    }


def test_catalog_invalid_parent_is_standalone_and_library_is_hidden():
    """A bad parent is a standalone chat; storage containers never appear."""
    rows = [
        _row(notebook_id="n1", title="Real notebook", settings=NOTEBOOK,
             last_saved_activity="2026-03-05T02:00:00+00:00"),
        # Null parent, missing parent, a non-folder parent and a foreign parent
        # all fail closed to standalone, revealing nothing about the bad parent.
        _row(notebook_id="p-null", title="No parent",
             settings={"quick_chat": True}, last_saved_activity="2026-03-06T02:00:00+00:00"),
        _row(notebook_id="p-missing", title="Gone parent",
             settings=_linked("deleted-thread"), last_saved_activity="2026-03-07T02:00:00+00:00"),
        _row(notebook_id="quick-parent", title="Just a chat",
             settings={"quick_chat": True}, last_saved_activity="2026-03-08T02:00:00+00:00"),
        _row(notebook_id="p-chat-parent", title="Chat under a chat",
             settings=_linked("quick-parent"), last_saved_activity="2026-03-09T02:00:00+00:00"),
        _row(notebook_id="foreign", title="Other owner notebook", user_id="u2",
             identifier="cognito:u2", cognito_sub="sub-u2", display_name="Grace Hopper",
             settings=NOTEBOOK, last_saved_activity="2026-03-10T02:00:00+00:00"),
        _row(notebook_id="p-foreign", title="Chat under foreign notebook",
             settings=_linked("foreign"), last_saved_activity="2026-03-11T02:00:00+00:00"),
        # Legacy unmarked conversation: standalone, not a folder.
        _row(notebook_id="legacy", title="Legacy conversation", settings=None,
             last_saved_activity="2026-03-12T02:00:00+00:00"),
        # Source library and internal containers are excluded entirely.
        _row(notebook_id="library", title="Library storage",
             settings={"reader_library": True}, last_saved_activity="2026-03-13T02:00:00+00:00"),
        _row(notebook_id="p-library", title="Chat under the library",
             settings=_linked("library"), last_saved_activity="2026-03-14T02:00:00+00:00"),
        # Staff rows never enter a staff projection even if a caller passes them.
        _row(notebook_id="staff-nb", title="Staff thread", role="lecturer",
             settings=NOTEBOOK, last_saved_activity="2026-03-15T02:00:00+00:00"),
    ]
    snapshot = build_chat_catalog(rows)
    page = catalog_page(snapshot)
    rows_by_id = {row["id"]: row for row in page["rows"]}

    assert rows_by_id["n1"]["kind"] == "notebook"
    assert rows_by_id["n1"]["chat_count"] == 1
    for chat_id in ("p-null", "p-missing", "p-chat-parent", "p-foreign", "legacy",
                    "p-library"):
        assert rows_by_id[chat_id]["kind"] == "standalone", chat_id
        assert rows_by_id[chat_id]["chat_count"] == 1, chat_id
    assert rows_by_id["quick-parent"]["kind"] == "standalone"  # a parent chat is itself selectable
    assert set(rows_by_id) == {
        "n1", "p-null", "p-missing", "p-chat-parent", "p-foreign", "legacy",
        "p-library", "quick-parent", "foreign",
    }
    assert "library" not in rows_by_id and "staff-nb" not in rows_by_id
    assert notebook_chat_page(snapshot, "library") is None
    assert "deleted-thread" not in json.dumps(page)

    # Newest activity first, then title, then stable ID.
    order = [row["id"] for row in page["rows"]]
    assert order[:3] == ["p-library", "legacy", "p-foreign"]
    assert order[-1] == "n1"
    assert order.index("p-chat-parent") < order.index("quick-parent")  # child chat is newer
    assert catalog_page(snapshot, page=1, page_size=4)["rows"][0]["id"] == "p-library"

    # An unrenamed chat keeps the student-facing title, not the internal one.
    unrenamed = build_chat_catalog([
        _row(notebook_id="c-new", title="New assignment chat", settings={"quick_chat": True}),
    ])
    assert catalog_page(unrenamed)["rows"][0]["title"] == "New Chat"


def test_catalog_projects_guest_identity_without_raw_owner_ids():
    """Guest owners keep their opaque pseudonym; raw identifiers never leak."""
    raw_identifier = "guest:9f2c7c4e-1d3a-4b6e-8c5f-7a1b2c3d4e5f"
    rows = [
        _row(user_id="g1", identifier=raw_identifier, cognito_sub=None,
             display_name="Guest display", email=None, notebook_id="g-chat",
             title="Guest chat", settings={"quick_chat": True}),
    ]
    snapshot = build_chat_catalog(rows)
    page = catalog_page(snapshot)
    public_id = guest_public_id("g1")
    assert page["rows"][0]["owner_id"] == public_id
    assert page["rows"][0]["owner_name"].startswith("Guest ")
    assert page["rows"][0]["owner_type"] == "guest"
    assert snapshot.chat_counts == {public_id: 1}
    serialized = json.dumps(page)
    assert raw_identifier not in serialized
    assert "g1" not in serialized
