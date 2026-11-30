"""Separate Home populations for the lecturer Overview.

Three questions with three different denominators, deliberately never added
together:

* **Registered accounts** are persisted registered student accounts (not
  staff, not the local demo owner, not guests). An account with no notebook and
  no saved turn is still a registered account, which is why this count is not a
  contributor count.
* **Guest workspaces** are guest owners that own at least one notebook. A guest
  cookie is not a person: several workspaces can belong to one visitor, and one
  visitor can hold several workspaces.
* **Saved project notebooks** are registered- or guest-owned notebooks with at
  least one saved, non-error student turn that is not stored as general
  lecture-help Q&A. Notebook identity is the canonical project unit; extra chats
  never duplicate a row, and a turn with unreadable intent metadata stays
  counted as project work rather than being guessed from its text.

The module reads only bounded row metadata from
``ProfessorAnalyticsRepository.load_class_rows(include_intent_metadata=True)``.
It never opens a database, never calls a model, and never joins a guest identity
to a person.
"""

from __future__ import annotations

from typing import Any, Iterable

from .contributors import is_registered_account, project_page
from .guest_identity import is_guest_identity

REGISTERED_ACCOUNTS = "registered_accounts"
"""Count of persisted registered student accounts, with or without saved work."""

GUEST_WORKSPACES = "guest_workspaces"
"""Count of guest owners that own at least one notebook."""

SAVED_PROJECT_NOTEBOOKS = "saved_project_notebooks"
"""Count of registered and guest-owned notebooks with saved eligible student work."""

COVERAGE = (
    "Three separate populations, not a total. Registered accounts are persisted "
    "student accounts and may have no saved work; guest workspaces are not "
    "people. Saved project work counts registered and guest-owned notebooks with "
    "at least one saved, non-error student turn that is not stored as general "
    "lecture-help Q&A; a turn with unreadable intent metadata stays counted as "
    "project work rather than being guessed from its text. Missing data is "
    "unknown, not zero."
)
"""Visible definition shown beside the Home counts."""


def population_counts(rows: Iterable[dict[str, Any]]) -> dict[str, Any]:
    """Count the three Home populations from one active-branch row snapshot.

    Args:
        rows: Rows from ``load_class_rows(include_intent_metadata=True)``. Each
            row carries owner metadata and, when saved, one active message.

    Returns:
        A mapping with the three integer counts plus ``coverage``. No names,
        emails, account identifiers, notebook ids or titles are included.

    Side effects:
        None. The projection is pure and deterministic for a given row set.
    """
    registered: set[str] = set()
    guests: set[str] = set()
    rows = list(rows)
    for row in rows:
        user_id = str(row.get("user_id") or "").strip()
        if not user_id:
            continue
        if is_registered_account(row):
            registered.add(user_id)
            continue
        owns_notebook = str(row.get("notebook_id") or "").strip() != ""
        if owns_notebook and is_guest_identity(
            row.get("identifier"), row.get("cognito_sub")
        ):
            guests.add(user_id)
    return {
        REGISTERED_ACCOUNTS: len(registered),
        GUEST_WORKSPACES: len(guests),
        SAVED_PROJECT_NOTEBOOKS: int(project_page(rows)["total"]),
        "coverage": COVERAGE,
    }
