"""The read-only Thinking map: what each chat saved, stage by stage.

Chats are lanes and Thinking Path stages are columns, so one glance answers
"what did I explore, and where do my chats meet?". Every card mirrors work the
student already saved; nothing here writes, interprets or advances a stage, and
no model is called, so the map stays available offline and explainable.
"""

from __future__ import annotations

import re
from typing import Any, Iterable

#: One headline per card, short enough to read in a narrow stage column.
MAX_TITLE = 60

#: Cards per stage; more than three stops reading as a summary.
MAX_MAP_CARDS_PER_STAGE = 3

#: Which canvas node kind best represents saved work from each journey stage.
STAGE_POINTER_KIND: dict[str, str] = {
    "problem_identification": "problem",
    "concept_generation": "concept",
    "design_specification": "specification",
    "deep_analysis": "ethics",
    "reflection": "reflection",
}

#: Journey stage ids in the order the Thinking Path walks them.
STAGE_ORDER = ("problem_identification", "concept_generation",
               "design_specification", "deep_analysis", "reflection")

_SENTENCE_END = re.compile(r"(?<=[.!?])\s+")


def _headline(text: str) -> str:
    """First sentence of saved work, whitespace-collapsed and bounded."""
    collapsed = re.sub(r"\s+", " ", text or "").strip()
    if not collapsed:
        return ""
    first = _SENTENCE_END.split(collapsed, maxsplit=1)[0]
    if len(first) > MAX_TITLE:
        first = first[:MAX_TITLE - 1].rstrip() + "…"
    return first


def _stage_rank(stage_id: str) -> int:
    """Sort key placing stages in Thinking Path order; unknown stages last."""
    try:
        return STAGE_ORDER.index(stage_id)
    except ValueError:
        return len(STAGE_ORDER)


def _stage_work(project: Any, limit: int = 2) -> list[tuple[str, str]]:
    """The latest stages that hold student work, one headline sentence each.

    Stage order (not timestamps) decides "latest": the Thinking Path is linear,
    so a later stage is always the more developed thinking. Two stages is enough
    to show movement without turning one chat into a paragraph of cards.
    """
    found: dict[str, str] = {}
    for stage in getattr(project, "stages", None) or []:
        stage_id = str(getattr(stage, "id", "") or "")
        if stage_id in found:
            continue
        for item in getattr(stage, "student_work", None) or []:
            headline = _headline(str(getattr(item, "text", "") or ""))
            if headline:
                found[stage_id] = headline
                break
    ordered = sorted(found.items(), key=lambda entry: _stage_rank(entry[0]), reverse=True)
    return ordered[:limit]


def thinking_map(chats: list[dict[str, Any]]) -> dict[str, Any]:
    """A read-only lane × stage summary of what each chat has saved.

    Lanes are chats, columns are the five Thinking Path stages, cards are the
    student's own saved contributions (bounded per stage). Two chats that hold
    work in the same stage are reported as sharing it — the honest link the
    stored data supports without inventing provenance.
    """
    lanes: list[dict[str, Any]] = []
    for chat in chats:
        project = chat.get("project")
        if project is None:
            continue
        columns: list[dict[str, Any]] = []
        for stage in getattr(project, "stages", None) or []:
            stage_id = str(getattr(stage, "id", "") or "")
            cards = []
            for item in getattr(stage, "student_work", None) or []:
                headline = _headline(str(getattr(item, "text", "") or ""))
                if headline:
                    cards.append({"kind": STAGE_POINTER_KIND.get(stage_id, "note"),
                                  "title": headline,
                                  "message_id": getattr(item, "message_id", None) or None})
                if len(cards) >= MAX_MAP_CARDS_PER_STAGE:
                    break
            if cards:
                columns.append({"stage": stage_id, "cards": cards})
        if not columns:
            continue
        lanes.append({
            "chat_id": str(chat.get("id")),
            "chat_title": str(chat.get("title") or "Chat"),
            "reaches": columns[-1]["stage"],
            "columns": columns,
            "node_count": sum(len(column["cards"]) for column in columns),
        })

    # Furthest-developed chat first: the eye should land on the most complete lane.
    lanes.sort(key=lambda lane: (-_stage_rank(lane["reaches"]), lane["chat_title"].casefold()))

    links: list[dict[str, Any]] = []
    for index, lane in enumerate(lanes):
        stages = {column["stage"] for column in lane["columns"]}
        for other in lanes[index + 1:]:
            shared = stages & {column["stage"] for column in other["columns"]}
            for stage_id in sorted(shared, key=_stage_rank):
                links.append({"from_chat": lane["chat_id"], "to_chat": other["chat_id"],
                              "stage": stage_id})
    return {"lanes": lanes, "links": links,
            "node_count": sum(lane["node_count"] for lane in lanes)}
