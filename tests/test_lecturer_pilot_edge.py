"""Production contract for the staff-only ``/lecturer/`` React pilot edge.

The pilot is a parallel staff surface: one static bundle, one finite GET
allowlist that a browser needs, and a proxy-level staff gate. These tests pin
the *deployed* artifacts rather than any helper code:

* the edge allows exactly the reads the built staff client calls, and answers
  every other staff path — including the identifiable CSV export and both
  research writes — with the existing 404 fallthrough;
* the page and every staff read are staff-gated and uncacheable, while the
  student SPA and protected Streamlit handlers survive unchanged;
* the pilot config is the production edge plus one removable block, so rollback
  is a file restore rather than an edit;
* the built bundle is isolated: no synthetic fixture, no loopback proxy, no
  development entry, and no second copy of the API surface.

Nothing here starts a server; the real-Caddy browser pass covers behaviour.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
PILOT_CADDY: Path = ROOT / "deploy" / "lecturer-pilot" / "Caddyfile"
PILOT_DOC: Path = ROOT / "docs" / "LECTURER_PILOT_RELEASE.md"
TRANSPORT: Path = ROOT / "frontend" / "staff" / "src" / "api" / "transport.ts"
PILOT_BUILD_CONFIG: Path = ROOT / "frontend" / "vite.staff-pilot.config.ts"
PILOT_DIST: Path = ROOT / "frontend" / "staff" / "dist-lecturer"

BLOCK_START = "lecturer pilot (staff-only React dashboard, read-only)"
BLOCK_END = "end lecturer pilot"


def _client_routes() -> dict[str, str]:
    """Return the staff client's read allowlist: constant name -> request path."""
    source = TRANSPORT.read_text(encoding="utf-8")
    block = re.search(r"export const STAFF_ROUTES = \{(.*?)\} as const;", source, re.S)
    assert block is not None, "transport.ts must declare STAFF_ROUTES"
    routes: dict[str, str] = {}
    for name, path in re.findall(r"(\w+):\s*'([^']+)'", block.group(1)):
        routes[name] = path
    assert routes, "STAFF_ROUTES must list the reads the pilot performs"
    return routes


def _pilot_caddyfile() -> str:
    """Return the pilot Caddyfile text, failing with a pointer if it is absent."""
    assert PILOT_CADDY.is_file(), (
        "the pilot needs a deployable edge config at deploy/lecturer-pilot/Caddyfile"
    )
    return PILOT_CADDY.read_text(encoding="utf-8")


def _pilot_block(caddyfile: str) -> str:
    """Return the single removable pilot rule block from the edge config.

    The block owns the blank line after it, so deleting it restores the shipped
    Caddyfile byte for byte.
    """
    start = caddyfile.index(BLOCK_START)
    start = caddyfile.rindex("\n", 0, start) + 1
    end = caddyfile.index("\n", caddyfile.index(BLOCK_END)) + 1
    if caddyfile[end : end + 1] == "\n":
        end += 1
    block = caddyfile[start:end]
    assert caddyfile.count(BLOCK_START) == 1, "the pilot block must appear exactly once"
    return block


def _staff_read_matcher(caddyfile: str) -> str:
    """Return the ``path_regexp`` alternation guarding the staff reads."""
    match = re.search(r"path_regexp staff (\S+)", caddyfile)
    assert match is not None, "the pilot must bound staff reads with one path_regexp"
    return match.group(1)


def _app_staff_paths() -> list[tuple[str, str]]:
    """Return every registered professor route and its methods, from the app itself."""
    from backend.api import create_app
    from backend.student_store import StudentStore

    import tempfile

    with tempfile.TemporaryDirectory() as directory:
        app = create_app(StudentStore(Path(directory) / "edge-contract.sqlite3"))
        return sorted(
            (route.path, ",".join(sorted(route.methods or ())))
            for route in app.routes
            if route.path.startswith("/api/v1/professor")
        )


def test_pilot_edge_allows_exactly_the_reads_the_built_client_calls() -> None:
    """Edge allowlist == client allowlist, and nothing else staff-shaped is public."""
    caddyfile = _pilot_caddyfile()
    pattern = _staff_read_matcher(caddyfile)
    routes = _client_routes()

    reads = {path.split("?", 1)[0] for name, path in routes.items() if name != "session"}
    assert reads, "the client must declare the staff reads it performs"
    for path in sorted(reads):
        assert re.fullmatch(pattern, path), f"edge would 404 a read the pilot needs: {path}"

    source = TRANSPORT.read_text(encoding="utf-8")
    private_block = re.search(r"export const PRIVATE_STAFF_ROUTE_TEMPLATES = \{(.*?)\} as const;", source, re.S)
    assert private_block is not None
    chat_routes = set(re.findall(r"'(/api/v1/professor/[^']+)'", private_block.group(1)))
    assert chat_routes == {
        "/api/v1/professor/chat-catalog",
        "/api/v1/professor/students/{student_id}/notebooks/{notebook_id}/chats",
        "/api/v1/professor/students/{student_id}/notebooks/{notebook_id}/review",
        "/api/v1/professor/students/{student_id}/conversations/{notebook_id}/messages",
        "/api/v1/professor/students/{student_id}/conversations/{notebook_id}/review",
    }
    for path in sorted(chat_routes):
        sample = path.replace("{student_id}", "guest_ab12").replace("{notebook_id}", "thread-1")
        assert re.fullmatch(pattern, sample), f"edge would 404 a selected chat read: {sample}"

    # Everything the pilot does not read stays private, even for staff.
    private = [
        "/api/v1/professor/research/export.csv",
        "/api/v1/professor/research/reviews",
        "/api/v1/professor/research/adjudications",
        "/api/v1/professor/research/queue",
        "/api/v1/professor/research/notebooks/notebook-1",
        "/api/v1/professor/students/student-1",
        "/api/v1/professor/students/student-1/conversations/notebook-1",
        "/api/v1/professor/students/student-1/conversations/notebook-1/workspace",
        "/api/v1/professor/students/student-1/conversations/notebook-1/sources",
        "/api/v1/professor/students/student-1/conversations/notebook-1/journey",
        "/api/v1/professor/students/student-1/notebooks/notebook-1/chats/extra",
        "/api/v1/professor/students/student-1/notebooks/notebook-1",
        "/api/v1/professor/chat-catalog/extra",
        "/api/v1/professor/students/student-1/conversations/notebook-1/sources/source-1",
        "/api/v1/professor/students/student-1/conversations/notebook-1/attachments/attachment-1",
    ]
    for path in private:
        assert re.fullmatch(pattern, path) is None, f"edge must not publish {path}"

    # The whole allowlist is a subset of the routes the app actually registers.
    registered = {path for path, _methods in _app_staff_paths()}
    for path in reads | chat_routes:
        assert path in registered, (
            f"{path} is not registered in the deployed app; the pilot would 404 in the browser"
        )


def test_pilot_edge_blocks_staff_writes_and_the_bulk_export() -> None:
    """The read-only pilot cannot reach a research write or the identifiable CSV."""
    caddyfile = _pilot_caddyfile()
    block = _pilot_block(caddyfile)
    assert "method GET" in block, "staff reads must be GET-only at the edge"
    assert "export.csv" not in _staff_read_matcher(caddyfile)
    assert "research/reviews" not in _staff_read_matcher(caddyfile)
    assert "research/adjudications" not in _staff_read_matcher(caddyfile)
    # A write still falls through to the existing API 404, not to a staff handle.
    api_start = caddyfile.index("handle /api/*")
    api_block = caddyfile[api_start : caddyfile.index("handle / {")]
    assert 'respond "Not Found" 404' in api_block
    assert "professor" not in api_block


def test_pilot_edge_is_staff_only_and_never_cached() -> None:
    """The page and the staff reads are gated by the proxy and marked no-store."""
    caddyfile = _pilot_caddyfile()
    block = _pilot_block(caddyfile)

    page = block[block.index("handle /lecturer/*") :]
    assert "uri /api/v1/auth/staff-access" in page
    assert page.index("forward_auth app:8000") < page.index("reverse_proxy app:8000")
    # `>` replaces the app's own header; a bare `header` appends and duplicates it.
    assert 'header >Cache-Control "no-store"' in page

    reads_at = block.index("@staff_reads")
    reads = block[reads_at:]
    assert 'header >Cache-Control "no-store"' in reads
    assert "reverse_proxy app:8000" in reads
    assert "forward_auth" not in reads  # the API still re-checks the persisted role
    assert "header_up X-Staff-Surface lecturer" in reads

    # `/lecturer` without the slash redirects to the mounted bundle root. The
    # `*` is required: without it Caddy reads the path as an inline matcher and
    # makes the literal string `308` the Location (adapted-config test below).
    assert re.search(r"handle /lecturer \{\s*redir \* /lecturer/ 308", block)


def test_pilot_edge_marks_only_the_staff_reads_with_the_trusted_surface_signal() -> None:
    """Only the proxied staff reads carry the edge-owned Home visit signal."""
    caddyfile = _pilot_caddyfile()
    block = _pilot_block(caddyfile)
    reads = block[block.index("@staff_reads") :]
    # `header_up` on the upstream overwrites a viewer-supplied value, so the
    # browser cannot choose the surface the app sees.
    assert "reverse_proxy app:8000 {\n\t\t\theader_up X-Staff-Surface lecturer\n\t\t}" in reads
    assert block.count("X-Staff-Surface") == 1, "the signal belongs to the staff reads only"
    assert "X-Staff-Surface" not in block[: block.index("@staff_reads")]


def test_pilot_edge_caches_only_the_built_hashed_assets() -> None:
    """One anchored, GET/HEAD asset rule; the app owns its cache header."""
    caddyfile = _pilot_caddyfile()
    block = _pilot_block(caddyfile)
    match = re.search(r"@(\w+)\s*\{\n(.*?)\n\t\}", block, re.S)
    assert match is not None, "the edge needs one asset matcher"
    matcher = match.group(2)
    assert re.search(r"method GET\s+HEAD", matcher), "assets are GET/HEAD only"
    pattern_match = re.search(r"path_regexp (\S+)", matcher)
    assert pattern_match is not None, "the asset matcher needs a path_regexp"
    pattern = pattern_match.group(1)
    for served in (
        "/lecturer/assets/lecturer-Bgysa3nr.js",
        "/lecturer/assets/lecturer-CmB2cdZs.css",
    ):
        assert re.fullmatch(pattern, served), served
    # The pattern is anchored to the one directory and the two emitted suffixes.
    for refused in (
        "/lecturer/assets/lecturer-Bgysa3nr.js.map",
        "/lecturer/assets/not-hashed.js",
        "/lecturer/assets/../lecturer.html",
        "/lecturer/lecturer.html",
        "/lecturer/assets/x-Bgysa3nr.svg",
        "/lecturer/assets/x-Bgysa3nr.js?cache=1",
    ):
        assert re.fullmatch(pattern, refused) is None, refused

    asset_handle = block[match.end() : block.index("handle /lecturer/*")]
    assert "forward_auth app:8000" in asset_handle, "cached assets stay staff-gated"
    assert "reverse_proxy app:8000" in asset_handle
    # The edge never overrides the app's header here: a `no-store` override would
    # make every asset uncacheable, and a hardcoded `immutable` would hide a 404.
    assert "Cache-Control" not in asset_handle
    assert "no-store" not in asset_handle

    page = block[block.index("handle /lecturer/*") :]
    assert 'header >Cache-Control "no-store"' in page, "the page and 404s stay no-store"
    # The origin alone owns the cacheable header, and only for these assets: no
    # edge rule may set a cacheable or a max-age Cache-Control.
    assert re.search(r"header\s+>?Cache-Control[^\n]*(immutable|public|max-age)", caddyfile) is None


def test_pilot_edge_orders_the_asset_rule_before_the_page_rule() -> None:
    """Adapt the deployed config and prove the asset matcher wins for an asset."""
    caddy = shutil.which("caddy")
    if caddy is None:
        pytest.skip("caddy binary not installed")
    assert caddy is not None
    result = subprocess.run(
        [caddy, "adapt", "--config", str(PILOT_CADDY), "--adapter", "caddyfile"],
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr
    adapt = json.loads(result.stdout)
    routes = adapt["apps"]["http"]["servers"]["srv0"]["routes"]
    pilot = [route for route in routes if _is_pilot_route(route)]
    assert len(pilot) >= 3, "page redirect, asset rule and page rule"
    asset_index = next(
        index
        for index, route in enumerate(pilot)
        if "path_regexp" in json.dumps(route["match"]) and "assets" in json.dumps(route["match"])
    )
    page_index = next(
        index
        for index, route in enumerate(pilot)
        if '"/lecturer/*"' in json.dumps(route["match"])
    )
    assert asset_index < page_index, "the asset rule must be evaluated first"

    # The bare path must be a real 308 to the bundle root, not a 302 to "308".
    redirect = next(route for route in pilot if '"/lecturer"]' in json.dumps(route["match"]))
    handler = json.loads(json.dumps(redirect))["handle"][0]["routes"][0]["handle"][0]
    assert handler["status_code"] == 308, handler
    assert handler["headers"]["Location"] == ["/lecturer/"], handler


def _is_pilot_route(route: dict) -> bool:
    """Return whether an adapted route belongs to the pilot block."""
    return "/lecturer" in json.dumps(route.get("match", []))


def test_pilot_edge_keeps_the_student_site_and_streamlit_intact() -> None:
    """Pilot routing is additive: the student SPA and Streamlit handlers survive."""
    caddyfile = _pilot_caddyfile()
    block = _pilot_block(caddyfile)
    assert block.index("handle /lecturer") < caddyfile.index("handle /api/*")
    assert block.index("handle /lecturer") < caddyfile.index("handle / {")

    for preserved in (
        "handle @reader {",
        "handle @lecture {",
        "handle @streamlit {",
        "reverse_proxy app:8501",
        "uri /api/v1/auth/streamlit-access",
        "handle /api/v1/auth/me {\n\t\treverse_proxy app:8000",
        "handle /api/v1/health {",
    ):
        assert preserved in caddyfile, preserved
    # Streamlit stays the staff surface: the pilot does not redirect it.
    assert "redir /streamlit" not in block


def test_pilot_edge_serves_nothing_local_and_mounts_nothing_remote() -> None:
    """No fixture entry, no localhost target, no second API surface in the block."""
    caddyfile = _pilot_caddyfile()
    block = _pilot_block(caddyfile)
    for forbidden in (
        "127.0.0.1",
        "localhost",
        "5177",
        "4177",
        "dist-real",
        "index.html",
        "coach/turn",
        "/api/v1/reader/threads",
        "handle_path",
    ):
        assert forbidden not in block, forbidden
    # The deployed edge never proxies to a developer machine.
    assert re.search(r"reverse_proxy\s+(127\.0\.0\.1|localhost|\[::1\])", caddyfile) is None
    assert "handle_path" not in caddyfile


def test_pilot_edge_is_the_production_edge_plus_one_removable_block() -> None:
    """Rollback is a file restore: removing the block yields the shipped Caddyfile."""
    caddyfile = _pilot_caddyfile()
    block = _pilot_block(caddyfile)
    production = (ROOT / "Caddyfile").read_text(encoding="utf-8")
    assert caddyfile.replace(block, "", 1) == production, (
        "the pilot Caddyfile must be Caddyfile plus the pilot block and nothing else"
    )


def test_pilot_release_doc_carries_the_verbatim_block_and_edge_config() -> None:
    """The deployment doc must quote the exact block so it can be pasted onto the edge."""
    assert PILOT_DOC.is_file(), "the pilot needs docs/LECTURER_PILOT_RELEASE.md"
    doc = PILOT_DOC.read_text(encoding="utf-8")
    block = _pilot_block(_pilot_caddyfile()).strip("\n")
    assert block in doc, "the release doc must contain the pilot edge block verbatim"
    for required in (
        "CloudFront",
        "Rollback",
        "staff-access",
        "ba21e80",
        "tentative",
        "no-store",
    ):
        assert required in doc, required


def test_pilot_release_doc_keeps_cloudfront_caching_disabled() -> None:
    """The doc keeps CachingDisabled and allows only successful browser assets."""
    doc = PILOT_DOC.read_text(encoding="utf-8")
    for required in (
        "/lecturer/assets/*",
        "CachingDisabled",
        "public, max-age=31536000, immutable",
        "browser",
        "no-store",
    ):
        assert required in doc, required
    # No managed caching behaviour and no positive/negative shared-cache story:
    # CloudFront stores nothing; only a successful asset may be kept by a browser.
    for forbidden in ("CachingOptimized", "Negative caching TTL", "AllViewer", "Hit from cloudfront"):
        assert forbidden not in doc, forbidden
    assets_section = doc[doc.index("### 4a.") : doc.index("## 5. Verification")]
    assert "No CloudFront behaviour or cache policy is added" in assets_section
    assert "A `200` for a referenced, content-hashed `.js`/`.css`" in assets_section
    assert "401" in assets_section and "403" in assets_section and "404" in assets_section


def test_ci_builds_the_pilot_bundle_before_the_mount_tests() -> None:
    """CI must build the gitignored dist-lecturer before the mock pytest steps."""
    workflow = (
        ROOT / ".github" / "workflows" / "mock-ci.yml"
    ).read_text(encoding="utf-8")
    build_at = workflow.index("npm run build:lecturer --prefix frontend")
    assert build_at < workflow.index("name: Compile sources")
    assert build_at < workflow.index("Run complete mock pytest suite")
    # It runs after the dependency install/build and before any pytest step.
    assert workflow.index("npm run build --prefix frontend") < build_at
    assert "test_lecturer_pilot_mount.py" not in workflow, (
        "the mount tests are part of the full suite, which now follows the build"
    )


def test_docker_context_excludes_staff_build_artifacts() -> None:
    """A local staff bundle or nested dependency tree never enters the context."""
    ignore = (ROOT / ".dockerignore").read_text(encoding="utf-8")
    for required in (
        "frontend/staff/node_modules/",
        "frontend/staff/dist-*/",
    ):
        assert required in ignore, required
    # The image stage builds dist-lecturer itself; excluding it cannot break the
    # Dockerfile's COPY --from=reader-build.
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    assert "COPY --from=reader-build --chown=app:app /reader/staff/dist-lecturer" in dockerfile


def test_pilot_edge_config_is_valid_caddy() -> None:
    """`caddy validate` accepts the deployed pilot config."""
    caddy = shutil.which("caddy")
    if caddy is None:
        pytest.skip("caddy binary not installed")
    result = subprocess.run(
        [caddy, "validate", "--config", str(PILOT_CADDY), "--adapter", "caddyfile"],
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr + result.stdout
    assert "Valid configuration" in result.stdout


def test_pilot_build_is_a_separate_artifact_at_the_lecturer_path() -> None:
    """The pilot build is isolated: own config, own outDir, /lecturer/ base."""
    assert PILOT_BUILD_CONFIG.is_file(), "the pilot needs its own Vite config"
    config = PILOT_BUILD_CONFIG.read_text(encoding="utf-8")
    assert "base: '/lecturer/'" in config
    assert "dist-lecturer" in config
    assert "lecturer.html" in config, "the pilot entry must be its own production page"
    assert "/api" not in config, "a production build must not proxy a local API"
    assert "server:" not in config and "preview:" not in config
    assert "STAFF_API_TARGET" not in config
    assert "127.0.0.1" not in config and "localhost" not in config

    package = json.loads((ROOT / "frontend" / "package.json").read_text(encoding="utf-8"))
    scripts = package["scripts"]
    assert "build:lecturer" in scripts
    assert "vite.staff-pilot.config.ts" in scripts["build:lecturer"]

    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    assert "build:lecturer" in dockerfile
    assert "dist-lecturer" in dockerfile


def test_pilot_bundle_contains_no_fixture_loopback_or_development_entry() -> None:
    """The built artifact carries the live entry only, with no synthetic fallback."""
    index = PILOT_DIST / "lecturer.html"
    assert index.is_file(), "build the pilot bundle with `npm run build:lecturer` first"
    html = index.read_text(encoding="utf-8")
    assert 'src="/lecturer/assets/' in html
    assert "src=\"/src/" not in html
    assert "real.html" not in html
    assert "/src/real.tsx" not in html
    assert 'name="robots" content="noindex, nofollow"' in html
    # The mount sends `script-src 'self'`, so the page must carry no inline script.
    assert "<script>" not in html, "inline script would be blocked by the pilot CSP"

    assets = sorted(PILOT_DIST.rglob("*.js"))
    assert assets, "the pilot build must emit a script bundle"
    files = sorted(path for path in PILOT_DIST.rglob("*") if path.is_file())
    assert {path.suffix for path in files} <= {".html", ".js", ".css", ".svg", ".woff2", ".ico"}

    markers = (
        "127.0.0.1",
        "localhost",
        "STAFF_API_TARGET",
        "5177",
        "/real.html",
        "Synthetic Learner",
        "staff-preview",
        "/api/v1/auth/guest",
        "syntheticClient",
        "dist-real",
    )
    offenders: list[str] = []
    for path in files:
        text = path.read_text(encoding="utf-8", errors="ignore")
        offenders.extend(f"{path.name}: {marker}" for marker in markers if marker in text)
    assert offenders == [], offenders

    client = _client_routes()
    reads = sorted({path.split("?", 1)[0] for name, path in client.items() if name != "session"})
    bundle = "\n".join(path.read_text(encoding="utf-8", errors="ignore") for path in assets)
    for path in reads:
        assert path in bundle, f"the built client no longer calls {path}"
    for path in (
        "/api/v1/professor/research/export.csv",
        "/api/v1/professor/research/reviews",
        "/api/v1/professor/research/adjudications",
    ):
        assert path not in bundle, f"the read-only pilot must not call {path}"
