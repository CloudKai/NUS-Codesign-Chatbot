"""Static mount for the staff-only ``/lecturer/`` React pilot.

The pilot ships as one prebuilt artifact (``frontend/staff/dist-lecturer``) at
one path. This module serves exactly that directory: ``/lecturer/`` returns the
entry page, ``/lecturer/assets/<file>`` returns a built asset, and every other
path is a 404. It is not a general file server and not an SPA catch-all.

One narrow exception to ``no-store``: the content-hashed JavaScript and CSS that
the built entry page actually references are declared immutable for a year, so a
returning viewer reuses the bundle instead of re-downloading it. That exception
is safe only because it is proven at serve time — the file must exist in the
shipped build, be named with a build hash, be one of the two script/style
suffixes, and be referenced by the entry page — and because the bundle carries
no cohort data. The page, every other path and every error remain ``no-store``.

Access control is not implemented here. The public edge gates every
``/lecturer/`` request with a proxy ``forward_auth`` subrequest to
``/api/v1/auth/staff-access`` (verified session plus persisted staff role), and
every staff API route re-checks ``current_professor``. The bundle itself carries
no cohort data: without those API responses it can only render its signed-out or
forbidden state.
"""

from __future__ import annotations

import re
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, Response

PILOT_MOUNT = "/lecturer"
PILOT_ENTRY = "lecturer.html"
STAFF_SURFACE_HEADER = "X-Staff-Surface"
"""Trusted request header the edge sets on the staff reads it proxies.

The browser cannot choose this value: the pilot edge overwrites it on the one
GET allowlist it proxies, and the Streamlit server calls the app on loopback
without the header. Only ``STAFF_SURFACE_LECTURER`` selects the pilot Home
visit record; every other value or an absent header is the ordinary read.
"""
STAFF_SURFACE_LECTURER = "lecturer"
"""Value marking a read as the React pilot surface."""
IMMUTABLE_CACHE = "public, max-age=31536000, immutable"
_ALLOWED_SUFFIXES = {".html", ".js", ".css", ".svg", ".ico", ".woff2"}
# Vite emits `assets/<name>-<8 char content hash>.<js|css>`; only those two
# suffixes are script/style the browser can safely keep for a year.
_CACHEABLE_SUFFIXES = {".js", ".css"}
_CONTENT_HASH = re.compile(r"-[A-Za-z0-9_-]{8}$")
_ENTRY_ASSET = re.compile(r"/lecturer/(assets/[^\"'\s)]+)")
_PILOT_SECURITY_HEADERS = {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow",
    "Content-Security-Policy": (
        "default-src 'self'; script-src 'self'; style-src 'self'; "
        "connect-src 'self'; img-src 'self' data:; object-src 'none'; "
        "base-uri 'none'; frame-ancestors 'none'"
    ),
}


def pilot_dist_dir() -> Path:
    """Return the built pilot bundle directory for this checkout or image."""
    return Path(__file__).resolve().parents[2] / "frontend" / "staff" / "dist-lecturer"


def _entry_file() -> Path:
    """Return the built entry page, or 404 when the pilot has not been built.

    Returns:
        The resolved ``lecturer.html`` inside the bundle directory.

    Raises:
        HTTPException: ``404`` when the build is absent, so a missing artifact
            never breaks application startup.
    """
    path = (pilot_dist_dir() / PILOT_ENTRY).resolve()
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Not found")
    return path


def _referenced_assets() -> frozenset[str]:
    """Return the bundle-relative asset paths the built entry page references.

    Returns:
        ``assets/<file>`` strings found in ``lecturer.html``. Empty when the
        build is absent, so nothing is cacheable without a shipped page.
    """
    entry = pilot_dist_dir() / PILOT_ENTRY
    if not entry.is_file():
        return frozenset()
    html = entry.read_text(encoding="utf-8", errors="ignore")
    return frozenset(_ENTRY_ASSET.findall(html))


def _is_cacheable_asset(relative: str, path: Path) -> bool:
    """Return whether one served asset is a shipped, content-hashed script/style.

    Args:
        relative: Path segment as requested under ``/lecturer/``.
        path: The resolved file inside the bundle.

    Returns:
        True only for an existing ``assets/<name>-<hash>.js|.css`` file that the
        built entry page references. Everything else keeps ``no-store``.
    """
    if path.suffix not in _CACHEABLE_SUFFIXES:
        return False
    if _CONTENT_HASH.search(path.stem) is None:
        return False
    return relative in _referenced_assets()


def _served_asset(relative: str) -> Path:
    """Resolve one asset path inside the bundle, refusing anything else.

    Args:
        relative: Path segment requested under ``/lecturer/``.

    Returns:
        The resolved file inside the bundle's ``assets/`` directory.

    Raises:
        HTTPException: ``404`` when the path escapes the bundle, is not a built
            asset suffix, or does not exist.
    """
    root = pilot_dist_dir().resolve()
    segments = Path(relative).parts
    # The build emits exactly `assets/<hashed file>`; anything else is not a
    # served path, and `..` is refused before resolution rather than after.
    if not segments or segments[0] != "assets" or ".." in segments:
        raise HTTPException(status_code=404, detail="Not found")
    path = (root / relative).resolve()
    if not path.is_relative_to(root) or path.suffix not in _ALLOWED_SUFFIXES:
        raise HTTPException(status_code=404, detail="Not found")
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Not found")
    return path


def _asset_headers(relative: str, path: Path) -> dict[str, str]:
    """Return the response headers for one built asset.

    Args:
        relative: Path segment as requested under ``/lecturer/``.
        path: The resolved file inside the bundle.

    Returns:
        The pilot security headers, with ``Cache-Control`` replaced by the
        immutable policy only for a verified content-hashed script or stylesheet.
    """
    headers = dict(_PILOT_SECURITY_HEADERS)
    if _is_cacheable_asset(relative, path):
        headers["Cache-Control"] = IMMUTABLE_CACHE
    return headers


def _not_found() -> Response:
    """Return the pilot's 404 with the same uncacheable headers as every refusal.

    Returns:
        A plain-text ``404`` carrying ``no-store`` and ``noindex``, so a missing
        asset can never be cached by a browser or a shared cache.
    """
    return Response(
        "Not found",
        status_code=404,
        media_type="text/plain",
        headers=dict(_PILOT_SECURITY_HEADERS),
    )


def _not_modified(request: Request, response: FileResponse) -> bool:
    """Return whether the client already holds this exact file.

    Starlette's ``FileResponse`` does not answer conditional requests itself, so
    a cacheable asset must revalidate here.

    Args:
        request: The incoming request, read for ``If-None-Match``/``If-Modified-Since``.
        response: The file response about to be sent, carrying its ETag.

    Returns:
        True when the client's validator matches the file, meaning ``304``.
    """
    etag = response.headers.get("etag")
    if_none_match = request.headers.get("if-none-match")
    if if_none_match is not None and etag is not None:
        tags = {tag.strip() for tag in if_none_match.split(",")}
        if etag in tags or "*" in tags:
            return True
    if_modified_since = request.headers.get("if-modified-since")
    last_modified = response.headers.get("last-modified")
    return bool(if_modified_since and last_modified and if_modified_since == last_modified)


def register_lecturer_pilot(app: FastAPI) -> None:
    """Mount the pilot's entry page and its built assets on the app.

    Args:
        app: The application that also owns the student and staff APIs.

    Returns:
        None. Two read-only routes are registered.
    """

    @app.get(f"{PILOT_MOUNT}/", include_in_schema=False)
    def lecturer_pilot_page() -> Response:
        """Serve the pilot entry page; the proxy gate already ran."""
        try:
            entry = _entry_file()
        except HTTPException:
            return _not_found()
        return FileResponse(entry, headers=dict(_PILOT_SECURITY_HEADERS))

    @app.api_route(
        f"{PILOT_MOUNT}/{{asset_path:path}}", methods=["GET", "HEAD"], include_in_schema=False
    )
    def lecturer_pilot_asset(asset_path: str, request: Request) -> Response:
        """Serve one built pilot asset, or 404 for anything outside the build."""
        try:
            path = _served_asset(asset_path)
        except HTTPException:
            return _not_found()
        response = FileResponse(
            path, headers=_asset_headers(asset_path, path), stat_result=path.stat()
        )
        if _is_cacheable_asset(asset_path, path) and _not_modified(request, response):
            # A 304 must repeat the cache policy, or a revalidation would look
            # like a fresh default-cached response.
            headers = dict(response.headers)
            headers.pop("content-length", None)
            headers.pop("content-type", None)
            return Response(status_code=304, headers=headers)
        return response
