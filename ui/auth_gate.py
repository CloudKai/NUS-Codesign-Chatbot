"""Guest entry and Cognito cookie-session authentication for Streamlit.

With guest access enabled, a new visitor receives a browser guest cookie and
then enters the workspace. The signed-out login gate remains the fallback when
guest access is disabled. Protected notebook/source data is loaded only after
FastAPI verifies the active owner.

Authentication authority is FastAPI ``/api/v1/auth/me``. Streamlit receives
only the short-lived HttpOnly Cognito ID-token cookie; the refresh cookie is
scoped to FastAPI's auth path and never reaches Streamlit or browser
JavaScript. Tokens are never stored in ``st.session_state`` or localStorage.
"""

from __future__ import annotations

import json
import math
import time
from html import escape
from typing import Any
from urllib.parse import ParseResult, urlparse

import streamlit as st

from backend.settings import settings
from ui.auth.cookies import cookie_value
from ui.constants import product_title
from ui.runtime import rerun_app


_SIGNIN_COOLDOWN_SECONDS = 5.0
_SIGNIN_COOLDOWN_QUERY_PARAM = "signin_cooldown_until"
_SIGNIN_COOLDOWN_RESTORE_GRACE_SECONDS = 30.0


class AuthServiceUnavailable(RuntimeError):
    """Signal that session verification failed without proving sign-out."""


def _is_allowed_http_origin(parsed: ParseResult) -> bool:
    """Return whether *parsed* is https or loopback http with a host."""
    if not parsed.netloc:
        return False
    if parsed.scheme == "https":
        return True
    return parsed.scheme == "http" and parsed.hostname in {
        "127.0.0.1",
        "localhost",
    }


_cookie_value = cookie_value


def authenticated_user() -> dict[str, Any] | None:
    """Return the FastAPI ``/auth/me`` user for the current Cognito cookies.

    Always revalidates against FastAPI on each Streamlit rerun. Cookie values
    are read from the browser context and never stored in ``st.session_state``.
    FastAPI remains the authentication authority for expiry and refresh.
    Raises ``AuthServiceUnavailable`` when a present cookie cannot be verified
    due to a transport/server error or malformed success response.
    """
    id_token = _cookie_value(
        str(getattr(settings, "cognito_id_token_cookie_name", "co_design_id"))
    )
    if not id_token:
        return None
    try:
        from ui.runtime import local_api_client

        user = local_api_client().auth_me(id_token)
    except Exception as exc:
        raise AuthServiceUnavailable("Session verification is unavailable") from exc
    if user is None:
        return None
    if not isinstance(user, dict) or not str(user.get("cognito_sub") or "").strip():
        raise AuthServiceUnavailable("Session verification returned an invalid profile")
    st.session_state.pop("_auth_refresh_attempted", None)
    _clear_signin_pending_state()
    return user


def is_logged_in() -> bool:
    """Return whether FastAPI validates the Cognito auth cookies."""
    return authenticated_user() is not None


def authenticated_guest() -> dict[str, Any] | None:
    """Return the verified guest owner from FastAPI, without creating a session."""
    if not bool(getattr(settings, "guest_access_enabled", False)) or not bool(
        getattr(settings, "use_local_api", False)
    ):
        return None
    try:
        from ui.runtime import local_api_client

        result = local_api_client().guest_session_probe()
    except Exception:
        return None
    guest_id = str((result or {}).get("guest_id") or "").strip()
    if not result or not result.get("authenticated") or not guest_id:
        return None
    return {"guest_id": guest_id}


def guest_access_available() -> bool:
    """Return whether browser guest entry can use the API-backed workspace."""
    return bool(getattr(settings, "guest_access_enabled", False)) and bool(
        getattr(settings, "use_local_api", False)
    )


def _guest_cookie_present() -> bool:
    """Detect an existing browser guest credential without retaining its value."""
    return bool(
        _cookie_value(
            str(getattr(settings, "guest_session_cookie_name", "co_design_guest"))
        )
    )


def clear_identity_session_state() -> None:
    """Discard the previous owner's Streamlit state before binding a new owner."""
    st.session_state.clear()


def current_user_claims(user: dict[str, Any] | None = None) -> dict[str, Any]:
    """Return identity claims derived from the FastAPI session user (no tokens)."""
    user = user or authenticated_user()
    if not user:
        return {}
    claims: dict[str, Any] = {"sub": str(user.get("cognito_sub") or "").strip()}
    email = str(user.get("email") or "").strip()
    if email:
        claims["email"] = email
    display_name = str(user.get("display_name") or "").strip()
    if display_name:
        claims["name"] = display_name
        claims["given_name"] = display_name
    return claims


def display_name_from_claims(claims: dict[str, Any]) -> str:
    """Build a safe profile display name from session-backed claims."""
    for key in ("given_name", "name", "preferred_username", "cognito:username"):
        value = str(claims.get(key) or "").strip()
        if value:
            return value[:80]
    email = str(claims.get("email") or "").strip()
    if email and "@" in email:
        return email.split("@", 1)[0][:80]
    if email:
        return email[:80]
    return "Student"


def auth_login_url() -> str | None:
    """Return the public FastAPI Cognito login URL."""
    base = str(
        getattr(settings, "public_api_base_url", "")
        or getattr(settings, "api_base_url", "")
        or ""
    ).rstrip("/")
    parsed = urlparse(base)
    if (
        not _is_allowed_http_origin(parsed)
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
    ):
        return None
    return f"{base}/api/v1/auth/login"


def auth_refresh_url() -> str | None:
    """Return the browser-only Cognito refresh bridge URL."""
    base = str(
        getattr(settings, "public_api_base_url", "")
        or getattr(settings, "api_base_url", "")
        or ""
    ).rstrip("/")
    parsed = urlparse(base)
    if (
        not _is_allowed_http_origin(parsed)
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
    ):
        return None
    return f"{base}/api/v1/auth/refresh"


def consume_auth_refresh_marker() -> None:
    """Drop ``/?auth_refreshed=1`` after the FastAPI refresh bridge returns.

    FastAPI redirects here so Streamlit does not immediately re-enter the
    refresh bridge when the ID cookie is not yet readable. The login dialog
    used to be the only consumer, so a successful refresh left the marker in
    the address bar. Call this on every entry, signed-in or signed-out.
    """
    try:
        present = st.query_params.get("auth_refreshed") == "1"
    except Exception:
        present = False
    if not present:
        return
    st.session_state["_auth_refresh_attempted"] = True
    try:
        del st.query_params["auth_refreshed"]
    except Exception:
        try:
            st.query_params.pop("auth_refreshed", None)
        except Exception:
            pass
    _strip_auth_refreshed_from_address_bar()


def _strip_auth_refreshed_from_address_bar() -> None:
    """Remove the refresh marker from the visible URL without a navigation."""
    st.html(
        """
<script>
(() => {
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.get("auth_refreshed") !== "1") return;
    url.searchParams.delete("auth_refreshed");
    const query = url.searchParams.toString();
    const next = url.pathname + (query ? "?" + query : "") + url.hash;
    window.history.replaceState({}, "", next);
  } catch (error) {
  }
})();
</script>
""",
        unsafe_allow_javascript=True,
    )


def should_attempt_session_refresh() -> bool:
    """Return whether a signed-out render should try the browser refresh bridge.

    Full-page navigation clears Streamlit ``session_state``, so loop prevention
    relies on query markers returned by FastAPI (``auth_required``,
    ``auth_refreshed``, ``auth_error``, ``signed_out``) as well as the in-tab
    ``_auth_refresh_attempted`` flag.

    The refresh cookie is path-scoped to ``/api/v1/auth`` and invisible here.
    The non-sensitive Path=/ session hint identifies browsers that may have a
    refresh session after the short-lived ID cookie expires. Cold visitors go
    directly to the login gate instead of making a pointless refresh round trip.
    """
    if any(
        bool(st.session_state.get(key))
        for key in (
            "_auth_refresh_attempted",
            "_auth_launch_cognito",
            "_auth_signin_redirecting",
        )
    ):
        return False
    try:
        if any(
            st.query_params.get(key) == "1"
            for key in (
                "auth_required",
                "auth_refreshed",
                "auth_error",
                "signed_out",
            )
        ):
            return False
    except Exception:
        return False
    session_hint = _cookie_value(
        str(
            getattr(
                settings,
                "cognito_session_hint_cookie_name",
                "co_design_session",
            )
        )
    )
    if session_hint == "1":
        return True
    # Retain compatibility with sessions created before the hint cookie was
    # introduced. A rejected ID cookie may still accompany a valid refresh
    # cookie, and the bridge remains loop-safe through the markers above.
    return bool(
        _cookie_value(
            str(getattr(settings, "cognito_id_token_cookie_name", "co_design_id"))
        )
    )


def redirect_to_session_refresh() -> bool:
    """Navigate to FastAPI refresh without exposing the refresh token to JS.

    The signed-out app skeleton is already present when this renders. A centered
    progress indicator covers that shell while a trusted same-document link and
    direct-location fallback navigate to the refresh endpoint.

    Returns:
        ``True`` when the bridge UI was armed and the caller should ``st.stop()``.
    """
    url = auth_refresh_url()
    if not url:
        return False
    st.session_state["_auth_refresh_attempted"] = True
    st.markdown(
        '<div class="cd-auth-session-loading" role="status" aria-live="polite" '
        'aria-label="Checking your session">'
        '<span class="cd-auth-session-spinner" aria-hidden="true"></span>'
        '<span class="cd-auth-visually-hidden">Checking your session</span>'
        "</div>",
        unsafe_allow_html=True,
    )
    st.markdown(
        f'<a class="cd-auth-refresh-link" data-cd-auth-refresh="1" '
        f'href="{_escape_attr(url)}" target="_self" rel="noopener" '
        'aria-hidden="true" tabindex="-1">Continue</a>',
        unsafe_allow_html=True,
    )
    _click_refresh_link(url)
    return True


def _click_refresh_link(refresh_url: str) -> None:
    """Navigate to refresh after a short paint delay.

    Streamlit can mount the script before the preceding Markdown link. Direct
    navigation is therefore required when the link is not visible to the first
    DOM query; omitting that fallback caused the production session-check page
    to remain indefinitely.
    """
    safe_url = json.dumps(refresh_url)
    st.html(
        f"""
<script>
(() => {{
  const url = {safe_url};
  const go = () => {{
    try {{
      const link = document.querySelector(
        'a.cd-auth-refresh-link[data-cd-auth-refresh="1"]'
      );
      if (link) {{
        link.click();
        return;
      }}
    }} catch (error) {{
    }}
    if (!url) {{
      return;
    }}
    try {{
      window.location.replace(url);
    }} catch (error) {{
    }}
  }};
  setTimeout(go, 120);
}})();
</script>
""",
        unsafe_allow_javascript=True,
    )


def auth_credentials_configured() -> tuple[bool, str | None]:
    """Return whether a login URL can be built for Cognito via FastAPI."""
    if auth_login_url():
        return True, None
    return False, "Authentication is not configured."


def _escape_attr(value: str) -> str:
    """Escape a value for safe use inside an HTML attribute."""
    return (
        str(value)
        .replace("&", "&amp;")
        .replace('"', "&quot;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
    )


def start_login() -> None:
    """Start Cognito sign-in and arm the 5s button cooldown.

    The next dialog render keeps the original Sign in button in place,
    disables it for ``_SIGNIN_COOLDOWN_SECONDS``, and auto-clicks a hidden
    same-document link for reliable same-tab Cognito navigation.
    """
    url = auth_login_url()
    if not url:
        st.session_state["_auth_config_error"] = (
            "Sign-in is temporarily unavailable. Ask the course team to check "
            "the authentication configuration."
        )
        _clear_signin_pending_state()
        return
    st.session_state.pop("_auth_config_error", None)
    deadline = time.time() + _SIGNIN_COOLDOWN_SECONDS
    st.session_state["_auth_launch_cognito"] = True
    st.session_state["_auth_signin_redirecting"] = True
    st.session_state["_auth_signin_cooldown_until"] = deadline
    _set_signin_cooldown_query_marker(deadline)


def _clear_signin_pending_state() -> None:
    """Remove one-shot redirect and cooldown state from this browser session."""
    for key in (
        "_auth_launch_cognito",
        "_auth_signin_cooldown_until",
        "_auth_signin_redirecting",
    ):
        st.session_state.pop(key, None)
    _clear_signin_cooldown_query_marker()


def _set_signin_cooldown_query_marker(deadline: float) -> None:
    """Keep a non-sensitive deadline in this tab's URL for one Back recovery."""
    try:
        st.query_params[_SIGNIN_COOLDOWN_QUERY_PARAM] = f"{deadline:.6f}"
    except Exception:
        # A missing query-parameter context only loses the optional Back
        # recovery; the in-session, server-rendered cooldown remains intact.
        return


def _clear_signin_cooldown_query_marker() -> None:
    """Remove the one-tab cooldown marker without touching other query state."""
    try:
        if _SIGNIN_COOLDOWN_QUERY_PARAM in st.query_params:
            del st.query_params[_SIGNIN_COOLDOWN_QUERY_PARAM]
    except Exception:
        return


def _restore_signin_pending_state_from_query_marker() -> None:
    """Restore a signed-out cooldown after Cognito navigation starts a new session.

    The marker is UI-only and holds a server-created epoch deadline. Invalid,
    stale, or implausibly future values are ignored. It never authorizes a user
    or affects the Cognito/OAuth flow, and is consumed after one fresh render.
    """
    if any(
        key in st.session_state
        for key in (
            "_auth_launch_cognito",
            "_auth_signin_cooldown_until",
            "_auth_signin_redirecting",
        )
    ):
        return
    try:
        raw_deadline = st.query_params.get(_SIGNIN_COOLDOWN_QUERY_PARAM)
    except Exception:
        return
    _clear_signin_cooldown_query_marker()
    try:
        deadline = float(raw_deadline)
    except (TypeError, ValueError):
        return
    now = time.time()
    if (
        not math.isfinite(deadline)
        or deadline < now - _SIGNIN_COOLDOWN_RESTORE_GRACE_SECONDS
        or deadline > now + _SIGNIN_COOLDOWN_SECONDS + 1
    ):
        return
    st.session_state["_auth_signin_redirecting"] = True
    if deadline > now:
        st.session_state["_auth_signin_cooldown_until"] = deadline


def _signin_cooldown_active() -> bool:
    """Return whether the sign-in button should stay disabled."""
    try:
        until = float(st.session_state.get("_auth_signin_cooldown_until") or 0.0)
    except (TypeError, ValueError):
        st.session_state.pop("_auth_signin_cooldown_until", None)
        return False
    return time.time() < until


def _render_signin_button(*, disabled: bool) -> bool:
    """Render the original sign-in button and return whether it was clicked."""
    with st.container(key="auth-sign-in"):
        return bool(
            st.button(
                "Sign in or create an account",
                type="primary",
                use_container_width=True,
                key="auth-sign-in-button",
                disabled=disabled,
            )
        )


def _start_guest_in_browser() -> None:
    """Issue the browser's guest cookie without showing an interim entry page."""
    st.html(
        """
<script>
(() => {
  if (window.__coDesignGuestStartPending) return;
  window.__coDesignGuestStartPending = true;
  fetch('/api/v1/auth/guest/start', {
    method: 'POST',
    credentials: 'same-origin'
  }).then((response) => {
    if (response.ok) window.location.replace('/');
    else if (response.status === 429) {
      const seconds = Number(response.headers.get('Retry-After'));
      const wait = Number.isFinite(seconds) ? Math.min(3600, Math.max(1, Math.ceil(seconds))) : 60;
      window.location.replace('/?guest_start_error=busy&guest_retry_after=' + wait);
    }
    else window.location.replace('/?guest_start_error=1');
  }).catch(() => window.location.replace('/?guest_start_error=1'));
})();
</script>
""",
        unsafe_allow_javascript=True,
    )


def render_guest_entry() -> None:
    """Open a new guest workspace automatically without replacing an old cookie.

    A failed probe for an existing guest may be temporary, so creating a new
    credential requires an explicit choice in that recovery state.
    """
    try:
        busy = st.query_params.get("guest_start_error") == "busy"
        retry_after = min(3600, max(1, int(st.query_params.get("guest_retry_after", "60"))))
    except (TypeError, ValueError):
        busy, retry_after = True, 60
    if busy:
        st.warning(
            f"New guest workspaces are temporarily busy. Wait {retry_after} seconds, "
            "then try again. If you still can't enter, ask your lecturer for help."
        )
        if st.button("Try again", key="guest-entry-retry"):
            _start_guest_in_browser()
        return

    if _guest_cookie_present():
        st.error(
            "We couldn't reopen this browser's guest workspace. Try again before "
            "starting a new one so your earlier chats stay available."
        )
        if st.button("Retry opening guest workspace", key="guest-entry-retry"):
            rerun_app()
        if st.button("Start a new guest workspace", key="guest-entry-new"):
            _start_guest_in_browser()
        return

    try:
        start_failed = st.query_params.get("guest_start_error") == "1"
    except Exception:
        start_failed = False
    if start_failed:
        st.error("A guest workspace could not be started. Please try again.")
        if st.button("Try again", key="guest-entry-retry"):
            try:
                del st.query_params["guest_start_error"]
            except Exception:
                pass
            _start_guest_in_browser()
        return

    _start_guest_in_browser()


@st.fragment(run_every=0.5)
def _render_signin_cooldown_fragment() -> None:
    """Rerender only the disabled sign-in button until its server deadline.

    The fragment exists only while a cooldown is active.  On expiry it requests
    one app-scoped rerun, which replaces this fragment with the normal enabled
    button. The absolute deadline in session state makes remounts and
    intervening reruns unable to extend the five-second window.
    """
    if _signin_cooldown_active():
        _render_signin_button(disabled=True)
        return
    st.session_state.pop("_auth_signin_cooldown_until", None)
    rerun_app()


def _render_redirecting_status() -> None:
    """Render the stable redirect status directly above the original button."""
    with st.container(key="auth-redirecting"):
        st.markdown(
            '<div class="cd-auth-gap-after-course-notice">'
            '<div class="cd-auth-redirecting" role="status" aria-live="polite">'
            '<span class="cd-auth-spinner" aria-hidden="true"></span>'
            '<span class="cd-auth-redirecting-copy">'
            "<strong>Redirecting...</strong>"
            '<span class="cd-auth-redirecting-hint">'
            "(If Cognito does not open, this button will be available again in 5 seconds)"
            "</span>"
            "</span>"
            "</div>"
            "</div>",
            unsafe_allow_html=True,
        )


def _launch_cognito_redirect(login_url: str) -> None:
    """Launch the hidden same-document Cognito redirect link exactly once."""
    # Keep this fallback link out of the visual UI while preserving a reliable
    # same-tab navigation target for the trusted delayed script.
    st.markdown(
        f'<a data-cd-auth-redirect="1" href="{_escape_attr(login_url)}" '
        'target="_self" rel="noopener" aria-hidden="true" tabindex="-1" '
        'style="display:none !important">Sign in</a>',
        unsafe_allow_html=True,
    )
    _click_login_link(login_url)


def _click_login_link(login_url: str) -> None:
    """Navigate this tab to Cognito after a short paint delay.

    Prefer clicking the hidden same-document ``<a>``. Fall back to
    ``location.replace`` when the link is no longer available.
    """
    safe_url = json.dumps(login_url)
    st.html(
        f"""
<script>
(() => {{
  const url = {safe_url};
  const go = () => {{
    try {{
      const link = document.querySelector(
        'a[data-cd-auth-redirect="1"]'
      );
      if (link) {{
        link.click();
        return;
      }}
    }} catch (error) {{
    }}
    if (!url) {{
      return;
    }}
    try {{
      window.location.replace(url);
    }} catch (error) {{
    }}
  }};
  setTimeout(go, 280);
}})();
</script>
""",
        unsafe_allow_javascript=True,
    )


@st.dialog(
    "Welcome to your critical-thinking coach",
    width="small",
    dismissible=False,
)
def render_login_gate() -> None:
    """Non-dismissible Cognito sign-in dialog over the signed-out shell."""
    # Consume the launch flag once. Leaving it set would auto-redirect again
    # on every later rerun (including browser Back from Cognito).
    launch_cognito = bool(st.session_state.pop("_auth_launch_cognito", False))
    just_signed_out = False
    try:
        if st.query_params.get("signed_out") == "1":
            just_signed_out = True
            del st.query_params["signed_out"]
            _clear_signin_pending_state()
    except Exception:
        just_signed_out = bool(st.session_state.pop("_just_signed_out", None))
        if just_signed_out:
            _clear_signin_pending_state()
    try:
        if st.query_params.get("auth_required") == "1":
            st.session_state["_auth_refresh_attempted"] = True
            del st.query_params["auth_required"]
    except Exception:
        pass
    consume_auth_refresh_marker()
    try:
        if st.query_params.get("auth_error") == "1":
            st.session_state["_auth_config_error"] = (
                "Sign-in did not complete. Try again. If it keeps failing, ask "
                "the course team to check the authentication configuration."
            )
            _clear_signin_pending_state()
            del st.query_params["auth_error"]
    except Exception:
        pass
    if not just_signed_out and not st.session_state.get("_auth_config_error"):
        _restore_signin_pending_state_from_query_marker()
    with st.container(key="auth_login_card"):
        st.markdown(
            '<div class="cd-auth-card">'
            '<div class="cd-auth-brand">'
            '<span class="cd-auth-brand-mark" aria-hidden="true">C</span>'
            '<span class="cd-auth-brand-name">'
            f"{escape(product_title())}</span>"
            "</div>"
            '<p class="cd-auth-body">Sign in to save your notebooks, conversations, '
            "journey progress, sources, reviews, and personalised feedback.</p>"
            '<div class="cd-auth-course-notice">'
            '<p><strong>Never graded.</strong> Work in this chatbot has no association '
            "with your course grades.</p>"
            "<p>This companion is used for the course. We would like to understand "
            "how students use it and whether it benefits their learning.</p>"
            "</div>"
            "</div>",
            unsafe_allow_html=True,
        )
        config_error = st.session_state.get("_auth_config_error")
        login_url = auth_login_url()
        if config_error or not login_url:
            _clear_signin_pending_state()
            with st.container(key="auth-config-error"):
                st.markdown(
                    '<div class="cd-auth-gap-after-course-notice--spacer" '
                    'aria-hidden="true"></div>',
                    unsafe_allow_html=True,
                )
                st.error(
                    "Sign-in is temporarily unavailable. Check your network, then try "
                    "again. If it keeps failing, ask the course team to check the "
                    "authentication configuration."
                )
        else:
            if just_signed_out and not launch_cognito:
                with st.container(key="auth-signed-out-notice"):
                    st.markdown(
                        '<div class="cd-auth-gap-after-course-notice '
                        'cd-auth-gap-after-course-notice--spacer" '
                        'aria-hidden="true"></div>',
                        unsafe_allow_html=True,
                    )
                    st.success(
                        "You are signed out. Sign in again when you are ready."
                    )
            if launch_cognito or st.session_state.get("_auth_signin_redirecting"):
                _render_redirecting_status()
            if launch_cognito:
                _launch_cognito_redirect(login_url)
            if _signin_cooldown_active():
                _render_signin_cooldown_fragment()
            elif _render_signin_button(disabled=False):
                # A fragment-local button interaction otherwise reruns only the
                # fragment.  Always request one app rerun so the launch flag is
                # consumed by this gate and the redirect starts once.
                start_login()
                rerun_app()
        st.caption(
            "Account creation, confirmation, and passwords are handled securely "
            "by Amazon Cognito Managed Login."
        )


def render_signed_out_shell() -> None:
    """Render a static, dimmed layout preview with no protected student data."""
    with st.container(key="auth_shell"):
        st.markdown(
            f"""
<!-- Signed-out decorative shell (behind the login dialog) -->
<div class="cd-auth-shell" aria-hidden="true">
  <div class="cd-auth-shell-topbar">
    <div class="cd-auth-shell-brand"><span class="cd-auth-shell-mark">C</span>
      {escape(product_title())}</div>
    <div class="cd-auth-shell-title">Untitled notebook</div>
    <div class="cd-auth-shell-actions">
      <span class="cd-auth-shell-chip">Notebooks</span>
      <span class="cd-auth-shell-avatar">S</span>
    </div>
  </div>
  <div class="cd-auth-shell-workspace">
    <aside class="cd-auth-shell-panel cd-auth-shell-studio">
      <div class="cd-auth-shell-pane-title">Thinking Path</div>
      <div class="cd-auth-shell-tabs"><span class="is-active">Progression</span><span>Review</span></div>
      <div class="cd-auth-shell-muted">Your critical-thinking journey</div>
      <div class="cd-auth-shell-stage is-active">Problem identification</div>
      <div class="cd-auth-shell-stage">Concept generation</div>
      <div class="cd-auth-shell-stage">Design specification</div>
      <div class="cd-auth-shell-stage">Ethics &amp; Critical Thinking</div>
      <div class="cd-auth-shell-stage">Reflection</div>
    </aside>
    <section class="cd-auth-shell-panel cd-auth-shell-coach">
      <div class="cd-auth-shell-pane-title">Coach</div>
      <div class="cd-auth-shell-coach-copy">
        <h2>Welcome to your critical-thinking coach</h2>
        <p>Sign in to continue your notebooks and coaching conversations.</p>
      </div>
    </section>
    <aside class="cd-auth-shell-panel cd-auth-shell-sources">
      <div class="cd-auth-shell-pane-title">Sources</div>
      <div class="cd-auth-shell-muted">No sources until you sign in</div>
      <div class="cd-auth-shell-source-row">Lecture notes</div>
      <div class="cd-auth-shell-source-row">Readings</div>
    </aside>
  </div>
</div>
            """,
            unsafe_allow_html=True,
        )


def app_logout_url() -> str | None:
    """Return the FastAPI application-session logout URL used by profile Logout."""
    base = str(
        getattr(settings, "public_api_base_url", "")
        or getattr(settings, "api_base_url", "")
        or ""
    ).rstrip("/")
    parsed = urlparse(base)
    if (
        not _is_allowed_http_origin(parsed)
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
    ):
        return None
    return f"{base}/api/v1/auth/logout"


def logout_user() -> None:
    """Send the browser to FastAPI logout; never use Streamlit native logout."""
    _clear_signin_pending_state()
    guest_is_active = st.session_state.get("_auth_bound_kind") == "guest"
    guest_cookie_present = bool(
        _cookie_value(
            str(getattr(settings, "guest_session_cookie_name", "co_design_guest"))
        )
    )
    cognito_cookie_present = bool(
        _cookie_value(
            str(getattr(settings, "cognito_id_token_cookie_name", "co_design_id"))
        )
        or _cookie_value(
            str(
                getattr(
                    settings,
                    "cognito_refresh_cookie_name",
                    "co_design_refresh",
                )
            )
        )
    )
    if guest_is_active and guest_cookie_present and not cognito_cookie_present:
        st.html(
            """
<script>
fetch('/api/v1/auth/logout', {
  method: 'POST',
  credentials: 'same-origin'
}).finally(() => window.location.replace('/?signed_out=1'));
</script>
""",
            unsafe_allow_javascript=True,
        )
        st.stop()
        return
    url = app_logout_url()
    if not url:
        st.session_state["_auth_config_error"] = (
            "Sign-out requires the application API "
            "(CO_DESIGN_PUBLIC_API_URL or CO_DESIGN_API_URL). "
            "Start the app with scripts/start.sh."
        )
        return
    safe_url = json.dumps(url)
    st.html(
        f"""
<script>
(() => {{
  const url = {safe_url};
  try {{
    window.location.replace(url);
  }} catch (error) {{
  }}
}})();
</script>
""",
        unsafe_allow_javascript=True,
    )
    st.stop()
