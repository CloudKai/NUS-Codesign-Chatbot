"""Per-request course scope for shared AgentCore runtime invocations.

One runtime can serve several course modules. Student-visible scope wording and
prompt text name the course, so the label must come from the request rather
than from the runtime's own process environment: the runtime environment
belongs to whichever stack created it.

Resolution order, safest last:

1. the invoke payload's ``course_label`` (server-controlled module scope),
2. the invoke payload's ``module_title`` / ``module_key``,
3. the runtime's ``CO_DESIGN_MODULE_TITLE`` / ``CO_DESIGN_MODULE_KEY``,
4. the CDE2300 default, so older callers keep their exact wording.
"""

from __future__ import annotations

import os
from collections.abc import Mapping
from typing import Any

#: Legacy default course label; keeps pre-module callers byte-identical.
DEFAULT_COURSE_LABEL = "CDE2300"

#: Course code token used inside canonical prompts and JSON contracts.
COURSE_TOKEN = "CDE2300"

#: Environment keys delivered by Terraform/Compose for one module.
MODULE_TITLE_ENV = "CO_DESIGN_MODULE_TITLE"
MODULE_KEY_ENV = "CO_DESIGN_MODULE_KEY"


def _clean(value: Any) -> str:
    """Return a single-line trimmed string, empty for non-strings."""
    if not isinstance(value, str):
        return ""
    return " ".join(value.split())


def label_from_parts(module_key: Any = "", module_title: Any = "") -> str:
    """Return the course label for one module pair, defaulting to CDE2300.

    Args:
        module_key: Short module identifier, for example ``cde5311``.
        module_title: Human-facing course label, for example ``CDE5311``.

    Returns:
        The title when supplied, otherwise the upper-cased key, otherwise
        :data:`DEFAULT_COURSE_LABEL`.
    """
    title = _clean(module_title)
    if title:
        return title
    key = _clean(module_key)
    return key.upper() if key else DEFAULT_COURSE_LABEL


def course_label_from_payload(
    payload: Mapping[str, Any] | None = None,
    environ: Mapping[str, str] | None = None,
) -> str:
    """Resolve the course label for one runtime invoke.

    Args:
        payload: Companion invoke JSON, possibly carrying ``course_label`` or
            the ``module_key`` / ``module_title`` pair.
        environ: Environment mapping; defaults to ``os.environ``.

    Returns:
        A non-empty course label; ``CDE2300`` when nothing is configured.
    """
    source = payload if isinstance(payload, Mapping) else {}
    explicit = _clean(source.get("course_label"))
    if explicit:
        return explicit
    module_key = _clean(source.get("module_key"))
    module_title = _clean(source.get("module_title"))
    if module_key or module_title:
        return label_from_parts(module_key, module_title)
    env = os.environ if environ is None else environ
    return label_from_parts(env.get(MODULE_KEY_ENV), env.get(MODULE_TITLE_ENV))


def localise_course_text(text: str, course_label: str) -> str:
    """Replace the canonical course token with the resolved label.

    Args:
        text: Prompt or contract text that may contain ``CDE2300``.
        course_label: Resolved label for this request.

    Returns:
        ``text`` unchanged when the label is the default, otherwise every
        canonical token replaced by ``course_label``.
    """
    label = _clean(course_label) or DEFAULT_COURSE_LABEL
    if label == COURSE_TOKEN or not text:
        return text
    return text.replace(COURSE_TOKEN, label)


__all__ = (
    "COURSE_TOKEN",
    "DEFAULT_COURSE_LABEL",
    "MODULE_KEY_ENV",
    "MODULE_TITLE_ENV",
    "course_label_from_payload",
    "label_from_parts",
    "localise_course_text",
)
