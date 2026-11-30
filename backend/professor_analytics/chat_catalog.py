"""Pure classification of saved notebooks and chats for the lecturer catalog.

Input is one compact row per owned thread from
``ProfessorAnalyticsRepository.load_chat_catalog_rows``: public owner identity
fields, the persisted notebook settings blob used only for server-side
classification, active-branch learner/coach counts, and saved activity
timestamps. Message bodies never cross this boundary and never leave it.

Classification mirrors the student reader's persisted markers without calling
student routes:

* A real notebook is a thread whose settings carry the reader notebook marker
  (and not the quick-chat marker). It is a top-level folder and stays visible
  even when it has no chats.
* A thread whose messages are saved in its own notebook thread is the folder's
  single **Original chat**; it qualifies only when that thread has at least one
  saved, non-error learner prompt. Nothing is synthesised for an empty folder.
* A chat is any other thread. It belongs to a folder only when its stored
  parent is an existing real notebook of the same owner; a null, missing,
  non-notebook or cross-owner parent makes it standalone without disclosing the
  bad parent.
* Source-library storage containers are not notebooks or chats.

Every selectable chat has at least one saved, non-error learner prompt on the
active branch, even without a coach reply. Guest and lecture-question chats are
included; empty drafts and coach-only records are not.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Iterable, Literal

from backend.persistence.store.contracts import is_reader_notebook

from .guest_identity import project_student_identity

ORIGINAL_CHAT_TITLE = "Original chat"
"""Display title for the notebook's own saved conversation thread."""

CATALOG_PAGE_DEFAULT = 25
CATALOG_PAGE_MAX = 50
_PARENT_NOTEBOOK_KEY = "reader_parent_notebook_id"
_UNRENAMED_CHAT_TITLE = "New assignment chat"
_RENAMED_CHAT_TITLE = "New Chat"
_INELIGIBLE_ROLES = frozenset({"lecturer", "admin"})


@dataclass(frozen=True)
class CatalogChat:
    """One selectable chat inside a folder, or a standalone chat."""

    id: str
    title: str
    current_stage: str | None
    last_active: str | None
    is_original: bool = False


@dataclass(frozen=True)
class CatalogGroup:
    """One top-level catalog row: a real notebook folder or a standalone chat."""

    id: str
    kind: Literal["notebook", "standalone"]
    title: str
    owner_id: str
    owner_name: str
    owner_type: Literal["student", "guest"]
    last_active: str | None
    current_stage: str | None
    chats: tuple[CatalogChat, ...]

    @property
    def chat_count(self) -> int:
        """Return the number of selectable chats this row expands to."""
        return len(self.chats)

    def row_payload(self) -> dict[str, Any]:
        """Return the frozen public catalog row fields."""
        return {
            "id": self.id,
            "kind": self.kind,
            "title": self.title,
            "owner_id": self.owner_id,
            "owner_name": self.owner_name,
            "owner_type": self.owner_type,
            "last_active": self.last_active,
            "chat_count": self.chat_count,
            "current_stage": self.current_stage,
        }


@dataclass(frozen=True)
class ChatCatalogSnapshot:
    """One classified snapshot shared by the catalog, folders and roster counts."""

    groups: tuple[CatalogGroup, ...]
    chat_counts: dict[str, int]


@dataclass(frozen=True)
class _Thread:
    """Internal classification record for one owned thread."""

    id: str
    owner_key: str
    owner_id: str
    owner_name: str
    owner_type: Literal["student", "guest"]
    title: str
    current_stage: str | None
    last_active: str | None
    is_folder: bool
    has_learner_prompt: bool
    parent_id: str | None


def _metadata(value: Any) -> dict[str, Any]:
    """Return the persisted settings blob as a mapping, or an empty mapping."""
    if isinstance(value, dict):
        return value
    try:
        parsed = json.loads(value) if value else {}
    except (TypeError, ValueError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _eligible_owner(row: dict[str, Any]) -> bool:
    """Mirror the roster exclusion so staff and demo rows never classify."""
    if str(row.get("role") or "student").strip().lower() in _INELIGIBLE_ROLES:
        return False
    identifier = str(row.get("identifier") or "").strip()
    return identifier != "local-student" or bool(str(row.get("cognito_sub") or "").strip())


def _parse_time(value: Any) -> datetime | None:
    """Parse a persisted ISO timestamp, treating a naive value as UTC."""
    raw = str(value or "").strip()
    if not raw:
        return None
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _stage_label(stage: Any) -> str | None:
    """Return the lecturer-facing stage label, or ``None`` when unrecorded."""
    raw = str(stage or "").strip()
    if not raw:
        return None
    from backend.learning.stages import STAGE_BY_ID

    spec = STAGE_BY_ID.get(raw)
    return spec.label if spec is not None else raw.replace("_", " ").title()


def _display_title(title: Any, *, quick_chat: bool) -> str:
    """Return the stored title, with the reader's untitled fallbacks."""
    cleaned = " ".join(str(title or "").split()).strip()
    if quick_chat and cleaned == _UNRENAMED_CHAT_TITLE:
        return _RENAMED_CHAT_TITLE
    if cleaned:
        return cleaned
    return "Untitled chat" if quick_chat else "Untitled notebook"


def _threads(rows: Iterable[dict[str, Any]]) -> list[_Thread]:
    """Classify loader rows into folders, chats and their stored parent links."""
    threads: list[_Thread] = []
    for row in rows:
        notebook_id = str(row.get("notebook_id") or "").strip()
        if not notebook_id or not _eligible_owner(row):
            continue
        metadata = _metadata(row.get("notebook_settings_text"))
        if metadata.get("reader_library") is True:
            continue
        is_folder = is_reader_notebook(metadata)
        quick_chat = not is_folder
        parent = metadata.get(_PARENT_NOTEBOOK_KEY)
        identity = project_student_identity(
            owner_id=str(row.get("user_id") or ""),
            identifier=row.get("identifier"),
            cognito_sub=row.get("cognito_sub"),
            display_name=row.get("display_name"),
            email=row.get("email"),
        )
        try:
            learner_prompts = int(row.get("learner_prompts") or 0)
        except (TypeError, ValueError):
            learner_prompts = 0
        last_active = str(row.get("last_saved_activity") or "").strip() or None
        threads.append(
            _Thread(
                id=notebook_id,
                owner_key=str(row.get("user_id") or ""),
                owner_id=identity.id,
                owner_name=identity.name,
                owner_type="guest" if identity.is_guest else "student",
                title=_display_title(row.get("title"), quick_chat=quick_chat),
                current_stage=_stage_label(row.get("current_stage")),
                last_active=last_active,
                is_folder=is_folder,
                has_learner_prompt=learner_prompts > 0,
                parent_id=(
                    parent.strip()
                    if quick_chat and isinstance(parent, str) and parent.strip()
                    else None
                ),
            )
        )
    return threads


def _newest(values: Iterable[str | None]) -> str | None:
    """Return the newest parseable timestamp string, preferring parsed order."""
    best: tuple[datetime, str] | None = None
    for value in values:
        parsed = _parse_time(value)
        if parsed is None:
            continue
        if best is None or parsed > best[0]:
            best = (parsed, str(value))
    return best[1] if best else None


def _chat_sort_key(chat: CatalogChat) -> tuple[bool, float, str, str]:
    """Order chats newest saved activity first, then title, then stable ID."""
    parsed = _parse_time(chat.last_active)
    return (parsed is None, -(parsed.timestamp() if parsed else 0.0),
            chat.title.casefold(), chat.id)


def _group_sort_key(group: CatalogGroup) -> tuple[bool, float, str, str]:
    """Order groups newest saved activity first, then title, then stable ID."""
    parsed = _parse_time(group.last_active)
    return (parsed is None, -(parsed.timestamp() if parsed else 0.0),
            group.title.casefold(), group.id)


def build_chat_catalog(rows: Iterable[dict[str, Any]]) -> ChatCatalogSnapshot:
    """Classify compact saved-thread rows into folders, chats and owner counts.

    Args:
        rows: ``load_chat_catalog_rows`` output; one row per owned thread with
            no message bodies and an unused-elsewhere settings blob.

    Returns:
        A snapshot whose groups are ordered for display and whose
        ``chat_counts`` map each public owner identity to the number of
        selectable chats it owns, including empty-room folders as zero.
    """
    threads = _threads(rows)
    folders = {thread.id: thread for thread in threads if thread.is_folder}
    children: dict[str, list[CatalogChat]] = {}
    standalone: list[CatalogGroup] = []
    for thread in threads:
        if thread.is_folder:
            continue
        if not thread.has_learner_prompt:
            # Empty drafts, coach-only records and internal rows are not chats.
            continue
        parent = folders.get(thread.parent_id or "")
        if parent is not None and parent.owner_key == thread.owner_key:
            children.setdefault(parent.id, []).append(
                CatalogChat(
                    id=thread.id,
                    title=thread.title,
                    current_stage=thread.current_stage,
                    last_active=thread.last_active,
                )
            )
            continue
        chat = CatalogChat(
            id=thread.id,
            title=thread.title,
            current_stage=thread.current_stage,
            last_active=thread.last_active,
        )
        standalone.append(
            CatalogGroup(
                id=thread.id,
                kind="standalone",
                title=thread.title,
                owner_id=thread.owner_id,
                owner_name=thread.owner_name,
                owner_type=thread.owner_type,
                last_active=thread.last_active,
                current_stage=thread.current_stage,
                chats=(chat,),
            )
        )

    groups = list(standalone)
    for folder in folders.values():
        chats = list(children.get(folder.id, ()))
        if folder.has_learner_prompt:
            chats.append(
                CatalogChat(
                    id=folder.id,
                    title=ORIGINAL_CHAT_TITLE,
                    current_stage=folder.current_stage,
                    last_active=folder.last_active,
                    is_original=True,
                )
            )
        # A real notebook stays visible even when it expands to no chats.
        chats.sort(key=_chat_sort_key)
        groups.append(
            CatalogGroup(
                id=folder.id,
                kind="notebook",
                title=folder.title,
                owner_id=folder.owner_id,
                owner_name=folder.owner_name,
                owner_type=folder.owner_type,
                # Folder recency is the newest saved activity of its visible chats.
                last_active=_newest(chat.last_active for chat in chats),
                current_stage=None,
                chats=tuple(chats),
            )
        )
    groups.sort(key=_group_sort_key)

    counts: dict[str, int] = {}
    for group in groups:
        counts[group.owner_id] = counts.get(group.owner_id, 0) + group.chat_count
    return ChatCatalogSnapshot(groups=tuple(groups), chat_counts=counts)


def _page(numbers: int, page: int, page_size: int) -> tuple[int, int, int]:
    """Return ``(page, page_size, page_count)`` with the contract clamps."""
    size = min(max(int(page_size or CATALOG_PAGE_DEFAULT), 1), CATALOG_PAGE_MAX)
    count = max((numbers + size - 1) // size, 1)
    number = min(max(int(page or 1), 1), count)
    return number, size, count


def catalog_page(
    snapshot: ChatCatalogSnapshot,
    *,
    owner_id: str | None = None,
    search: str = "",
    page: int = 1,
    page_size: int = CATALOG_PAGE_DEFAULT,
) -> dict[str, Any]:
    """Return one page of top-level groups.

    The exact public owner filter and title search run before ordering and
    slicing, so ``total`` is the whole filtered group set. A title search
    matches a folder title or any child title and keeps the whole folder.
    """
    owner = str(owner_id or "").strip()
    selected = [
        group for group in snapshot.groups if not owner or group.owner_id == owner
    ]
    needle = str(search or "").strip().casefold()
    if needle:
        selected = [
            group for group in selected
            if needle in group.title.casefold()
            or any(needle in chat.title.casefold() for chat in group.chats)
        ]
    selected.sort(key=_group_sort_key)
    number, size, count = _page(len(selected), page, page_size)
    start = (number - 1) * size
    return {
        "rows": [group.row_payload() for group in selected[start:start + size]],
        "total": len(selected),
        "page": number,
        "page_size": size,
        "page_count": count,
    }


def notebook_chat_page(
    snapshot: ChatCatalogSnapshot,
    notebook_id: str,
    *,
    page: int = 1,
    page_size: int = CATALOG_PAGE_DEFAULT,
) -> dict[str, Any] | None:
    """Return one folder's chats, or ``None`` when it is not a folder.

    The snapshot is already scoped to one owner, so a foreign, standalone or
    unknown ID is indistinguishable and fails closed.
    """
    wanted = str(notebook_id or "").strip()
    group = next(
        (item for item in snapshot.groups
         if item.id == wanted and item.kind == "notebook"),
        None,
    )
    if group is None:
        return None
    chats = sorted(group.chats, key=_chat_sort_key)
    number, size, count = _page(len(chats), page, page_size)
    start = (number - 1) * size
    return {
        "rows": [
            {
                "id": chat.id,
                "title": chat.title,
                "current_stage": chat.current_stage,
                "last_active": chat.last_active,
                "is_original": chat.is_original,
            }
            for chat in chats[start:start + size]
        ],
        "total": len(chats),
        "page": number,
        "page_size": size,
        "page_count": count,
    }


def chat_count_for_owner(snapshot: ChatCatalogSnapshot, owner_id: str) -> int:
    """Return one public owner's selectable chat count; absent owners are zero."""
    return snapshot.chat_counts.get(str(owner_id or "").strip(), 0)
