"""The staff-only gate the /lecturer/ pilot's proxy subrequest calls.

Caddy runs ``forward_auth`` against ``/api/v1/auth/staff-access`` for every
``/lecturer/`` request, so this endpoint must answer with a *status*, not a
payload: 204 for a verified staff session, 401 with no session, 403 for a
verified account whose persisted role is not staff. The route is a proxy
subrequest only — the public edge answers 404 for it — so it must never
carry session material, staff data, or a cacheable body.

Synthetic store plus the deterministic fake OIDC client; no live data.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from backend.api import create_app
from backend.settings import settings
from backend.student_store import StudentStore
from test_professor_analytics import FakeOIDC, _seed_user


@pytest.fixture()
def world(tmp_path, monkeypatch):
    """Build a mock-mode app with one lecturer, one admin and one student."""
    store = StudentStore(tmp_path / "staff-gate.sqlite3", identifier="local-student")
    _seed_user(store, "lecturer", "lecturer")
    _seed_user(store, "admin", "admin")
    _seed_user(store, "learner", "student")
    oidc = FakeOIDC(store)
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(store, oidc_client=oidc))
    return store, oidc, client


def _cookie(oidc: FakeOIDC, sub: str) -> dict[str, str]:
    """Return the Cognito ID-token cookie a browser session would send."""
    return {settings.cognito_id_token_cookie_name: oidc.add(sub)}


def test_staff_access_answers_204_for_both_staff_roles(world) -> None:
    """A lecturer and an admin both satisfy the pilot's page gate."""
    _store, oidc, client = world
    for sub, role in (("lecturer", "lecturer"), ("admin", "admin")):
        response = client.get("/api/v1/auth/staff-access", cookies=_cookie(oidc, sub))
        assert response.status_code == 204, (sub, response.text)
        assert response.headers["x-staff-role"] == role
        assert response.headers["cache-control"] == "no-store"
        assert response.content == b""


def test_staff_access_refuses_anonymous_and_forged_sessions(world) -> None:
    """No cookie and an unverifiable cookie are both 401 with no body data."""
    _store, oidc, client = world
    for cookies in ({}, {settings.cognito_id_token_cookie_name: "forged-token"}):
        response = client.get("/api/v1/auth/staff-access", cookies=cookies)
        assert response.status_code == 401, response.text
        assert response.headers["cache-control"] == "no-store"
        assert response.json() == {"detail": "Not authenticated"}
        assert "x-staff-role" not in {key.lower() for key in response.headers}


def test_staff_access_refuses_a_verified_student(world) -> None:
    """A signed-in student is a verified session but not staff: 403, no staff data."""
    _store, oidc, client = world
    response = client.get("/api/v1/auth/staff-access", cookies=_cookie(oidc, "learner"))
    assert response.status_code == 403
    assert response.json() == {"detail": "Professor access required"}
    assert "x-staff-role" not in {key.lower() for key in response.headers}


def test_staff_access_follows_the_persisted_role_not_the_token(world) -> None:
    """Revoking the stored role closes the gate on the next request with the same token."""
    store, oidc, client = world
    cookie = _cookie(oidc, "lecturer")
    assert client.get("/api/v1/auth/staff-access", cookies=cookie).status_code == 204
    profile = store.get_user_by_cognito_sub("lecturer") or {}
    with store._connect() as connection:  # noqa: SLF001 - deterministic role transition
        connection.execute("UPDATE users SET role='student' WHERE id=?", (profile["id"],))
    assert client.get("/api/v1/auth/staff-access", cookies=cookie).status_code == 403
