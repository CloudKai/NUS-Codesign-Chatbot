"""Protected Streamlit branding follows the server-controlled course label.

Default (no module env) stays byte-identical to the legacy CDE2300 wording; a
configured module label replaces the authored course name and is HTML-escaped
wherever it is interpolated into Streamlit markup. Mock only.
"""

from __future__ import annotations

from html import escape

import pytest
from streamlit.testing.v1 import AppTest

from backend.settings import settings
from ui import auth_gate, constants


def test_default_branding_keeps_legacy_cde2300_wording() -> None:
    """Unset module settings keep the exact previous Streamlit copy."""
    assert constants.product_course_label() == "CDE2300"
    assert constants.product_title() == "CDE2300 Design Thinking Companion"
    assert constants.product_subtitle() == "Product Design and Innovation"
    assert constants.PRODUCT_TITLE == "CDE2300 Design Thinking Companion"
    assert constants.PRODUCT_SUBTITLE == "Product Design and Innovation"


def test_configured_module_label_replaces_course_branding(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A module title (or key) drives the Streamlit course branding."""
    monkeypatch.setattr(settings, "course_module_title", "CDE5311")
    assert constants.product_course_label() == "CDE5311"
    assert constants.product_title() == "CDE5311 Design Thinking Companion"
    # The CDE2300 course subtitle must not leak into another module.
    assert constants.product_subtitle() == ""

    monkeypatch.setattr(settings, "course_module_title", "")
    monkeypatch.setattr(settings, "course_module_key", "cde5311")
    assert constants.product_course_label() == "CDE5311"


def _logged_out(monkeypatch: pytest.MonkeyPatch) -> None:
    """Force the signed-out authentication gate for an AppTest run."""
    monkeypatch.setattr(auth_gate, "is_logged_in", lambda: False)
    monkeypatch.setattr(auth_gate, "authenticated_user", lambda: None)
    monkeypatch.setattr(auth_gate, "current_user_claims", lambda _user=None: {})
    monkeypatch.setattr(auth_gate, "should_attempt_session_refresh", lambda: False)
    monkeypatch.setattr(
        auth_gate,
        "auth_login_url",
        lambda: "http://127.0.0.1:8000/api/v1/auth/login",
    )


def _rendered_markdown(app: AppTest) -> str:
    """Join every rendered markdown block for text assertions."""
    return "\n".join(markdown.value or "" for markdown in app.markdown)


def test_auth_gate_renders_the_module_label_escaped(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The signed-out gate uses the module label and escapes HTML characters."""
    _logged_out(monkeypatch)
    monkeypatch.setattr(settings, "course_module_title", "CDE5311 <b>&")
    app = AppTest.from_file("streamlit_app.py", default_timeout=30).run()
    assert not app.exception
    rendered = _rendered_markdown(app)
    assert "CDE5311 &lt;b&gt;&amp; Design Thinking Companion" in rendered
    assert "CDE5311 <b>&" not in rendered
    assert "CDE2300 Design Thinking Companion" not in rendered
    assert "<b>" not in rendered


def test_professor_sidebar_renders_the_module_label_escaped(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The lecturer sidebar uses the module label and drops the legacy subtitle."""

    def sidebar() -> None:
        from ui import professor

        professor._render_sidebar()

    default = AppTest.from_function(sidebar, default_timeout=30).run()
    assert not default.exception
    rendered_default = _rendered_markdown(default)
    assert "CDE2300" in rendered_default
    assert "Product Design and Innovation" in rendered_default

    monkeypatch.setattr(settings, "course_module_title", "CDE5311 <b>&")
    custom = AppTest.from_function(sidebar, default_timeout=30).run()
    assert not custom.exception
    rendered_custom = _rendered_markdown(custom)
    assert "CDE5311 &lt;b&gt;&amp;" in rendered_custom
    assert "CDE5311 <b>&" not in rendered_custom
    assert "CDE2300" not in rendered_custom
    assert "Product Design and Innovation" not in rendered_custom
