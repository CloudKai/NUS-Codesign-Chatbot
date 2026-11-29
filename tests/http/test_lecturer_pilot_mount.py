"""The static mount that serves the built staff pilot at ``/lecturer/``.

The mount must be exactly one page plus its built assets: no directory listing,
no SPA catch-all, no bundle traversal, and no file type the build does not emit.
Every response is uncacheable and ``noindex``. Access control is the edge's
``forward_auth`` gate, so these routes answer without a session — the assertions
below pin that they still hand back no cohort data of any kind.
"""

from __future__ import annotations

import re

import pytest
from fastapi.testclient import TestClient

from backend.api import create_app
from backend.http.lecturer_pilot import pilot_dist_dir
from backend.student_store import StudentStore

pytestmark = pytest.mark.skipif(
    not (pilot_dist_dir() / "lecturer.html").is_file(),
    reason="build the pilot bundle with `npm run build:lecturer` first",
)


@pytest.fixture()
def client(tmp_path) -> TestClient:
    """Build a mock-mode app over a throwaway store."""
    return TestClient(create_app(StudentStore(tmp_path / "pilot-mount.sqlite3")))


def test_the_mount_serves_the_built_entry_page(client: TestClient) -> None:
    """`/lecturer/` returns the production page, uncached and noindex."""
    response = client.get("/lecturer/")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-robots-tag"] == "noindex, nofollow"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert "frame-ancestors 'none'" in response.headers["content-security-policy"]
    assert "/lecturer/assets/" in response.text
    assert "noindex, nofollow" in response.text


def test_the_mount_serves_the_built_assets_it_references(client: TestClient) -> None:
    """Every asset the entry page references is served, hashed and unguessable."""
    page = client.get("/lecturer/")
    referenced = re.findall(r'/lecturer/(assets/[^"]+)', page.text)
    assert referenced, page.text
    for asset in referenced:
        response = client.get(f"/lecturer/{asset}")
        assert response.status_code == 200, asset
        assert response.headers["cache-control"] == IMMUTABLE, asset
        assert response.headers["x-content-type-options"] == "nosniff"


IMMUTABLE = "public, max-age=31536000, immutable"


def test_the_mount_caches_only_the_built_hashed_assets(client: TestClient) -> None:
    """The content-hashed JS/CSS the page references is immutable for a year."""
    page = client.get("/lecturer/")
    referenced = re.findall(r'/lecturer/(assets/[^"]+\.(?:js|css))', page.text)
    assert referenced, page.text
    for asset in referenced:
        response = client.get(f"/lecturer/{asset}")
        assert response.status_code == 200, asset
        assert response.headers["cache-control"] == IMMUTABLE, asset
        head = client.head(f"/lecturer/{asset}")
        assert head.status_code == 200, asset
        assert head.headers["cache-control"] == IMMUTABLE, asset
    # The page itself is never cacheable.
    assert page.headers["cache-control"] == "no-store"


def test_a_conditional_asset_request_keeps_the_immutable_header(client: TestClient) -> None:
    """A 304 revalidates to the same immutable policy, not to a default one."""
    page = client.get("/lecturer/")
    asset = re.findall(r'/lecturer/(assets/[^"]+\.js)', page.text)[0]
    first = client.get(f"/lecturer/{asset}")
    etag = first.headers.get("etag")
    assert etag, "a cacheable asset must be revalidatable"
    second = client.get(f"/lecturer/{asset}", headers={"If-None-Match": etag})
    assert second.status_code == 304
    assert second.headers["cache-control"] == IMMUTABLE


@pytest.mark.parametrize(
    "path",
    [
        "/lecturer/assets/",
        "/lecturer/assets",
        "/lecturer/assets/lecturer.html",
        "/lecturer/assets/lecturer-Bgysa3nr.js.map",
        "/lecturer/assets/lecturer-Bgysa3nr.css.css",
        "/lecturer/assets/not-hashed.js",
        "/lecturer/assets/lecturer-abcdefgh.js",
    ],
)
def test_nonexistent_or_malformed_assets_are_never_cacheable(
    client: TestClient, path: str
) -> None:
    """Anything the build did not emit, or did not name with a hash, stays off-cache."""
    response = client.get(path)
    assert response.status_code == 404, path
    assert response.headers["cache-control"] == "no-store", path


@pytest.mark.parametrize(
    "path",
    [
        "/lecturer/lecturer.html",
        "/lecturer/../Caddyfile",
        "/lecturer/assets/../lecturer.html",
        "/lecturer/assets/missing.js",
        "/lecturer/index.html",
        "/lecturer/real.html",
        "/lecturerx",
    ],
)
def test_the_mount_is_not_a_file_server_or_spa_catch_all(client: TestClient, path: str) -> None:
    """Anything outside the entry page and its `assets/` files is a 404."""
    assert client.get(path).status_code == 404, path


def test_the_mount_does_not_shadow_student_deep_links(client: TestClient) -> None:
    """A student deep link stays with the app; the pilot adds no catch-all.

    The release base serves the student SPA deep links from the same FastAPI
    app, so whether the built student bundle exists is not this test's
    question: the pilot page must not answer for them.
    """
    body = client.get("/library").text
    assert "CDE2300 Design Thinking — Staff dashboard" not in body
    assert "/lecturer/assets/" not in body


def test_the_mount_redirects_the_bare_path_inside_the_app(client: TestClient) -> None:
    """`/lecturer` resolves to the mounted directory; the public edge 308s it."""
    response = client.get("/lecturer", follow_redirects=False)
    assert response.status_code in {307, 308}
    assert response.headers["location"].endswith("/lecturer/")


def test_the_mount_returns_no_cohort_data_without_a_session(client: TestClient) -> None:
    """The shell is inert: no staff payload, identifier or student text."""
    body = client.get("/lecturer/").text
    for forbidden in ("Synthetic Learner", "observation_id", "student_email", "example.edu"):
        assert forbidden not in body
