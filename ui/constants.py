"""Shared Streamlit UI constants.

These values are presentation-facing only. Stage review copy is derived in
``backend.student_journey.learning_review`` from coach assessments and the
latest Deep Review snapshot when available.
"""

from backend.settings import settings


def product_course_label() -> str:
    """Return the course label for Streamlit branding.

    The label comes from the server-controlled module settings
    (``CO_DESIGN_MODULE_TITLE`` / ``CO_DESIGN_MODULE_KEY``) and defaults to
    ``CDE2300`` so legacy wording is unchanged. Callers that interpolate it
    into HTML must escape it.
    """
    return settings.course_label


def product_title() -> str:
    """Return the authored product title for the active course module."""
    return f"{product_course_label()} Design Thinking Companion"


def product_subtitle() -> str:
    """Return the legacy CDE2300 course subtitle, or empty for another module.

    ``Product Design and Innovation`` names the CDE2300 course, so another
    module must not inherit it.
    """
    return "Product Design and Innovation" if product_course_label() == "CDE2300" else ""


# Import-time values for compatibility with modules that read the constants.
PRODUCT_TITLE = product_title()
PRODUCT_SUBTITLE = product_subtitle()

# Languages accepted in persisted notebook metadata. The profile menu no
# longer exposes a language picker.
RESPONSE_LANGUAGES = ("English", "中文", "Bahasa Melayu", "தமிழ்")

# Appearance modes for theme CSS; ``System`` follows the device preference.
APPEARANCE_MODES = ("System", "Light", "Dark")
DEFAULT_APPEARANCE = "System"
