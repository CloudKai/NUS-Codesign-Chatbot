"""Typed persistent design canvas routes over the existing owner-scoped notebook anchor."""

from collections.abc import Callable
from typing import Any

from urllib.parse import quote

from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from backend.canvas_assist import thinking_map
from backend.http.reader_workspace import ReaderError
from backend.owner_context import OwnerServices
from backend.settings import settings
from backend.persistence.store.operations.references import ReferenceError, notebook_family_ids


class ReaderThinkingCard(BaseModel):
    """One saved contribution shown in the read-only Thinking map."""

    kind: str
    title: str


class ReaderThinkingColumn(BaseModel):
    """One Thinking Path stage inside a chat lane."""

    stage: str
    cards: list[ReaderThinkingCard]


class ReaderThinkingLane(BaseModel):
    """One chat lane: what it holds, stage by stage."""

    chat_id: str
    chat_title: str
    reaches: str
    columns: list[ReaderThinkingColumn]
    node_count: int


class ReaderThinkingLink(BaseModel):
    """A stage two chat lanes both hold work in."""

    from_chat: str
    to_chat: str
    stage: str


class ReaderExampleChats(BaseModel):
    """Chats seeded for a demo; ids only, so the client can refresh and read them."""

    owner_id: str
    thread_id: str
    created: list[str]


#: Demo conversations for a notebook with no chat history yet. Kept small and
#: clearly labelled in the UI; the student can delete the chats afterwards.
_EXAMPLE_CHATS: tuple[tuple[str, dict[str, tuple[str, ...]]], ...] = (
    ("Entrance safety", {
        "problem_identification": (
            "Unsafe crossing at peak hour, two near-misses in the week-3 survey.",
            "Older residents walk to the far signal instead of crossing here."),
        "concept_generation": (
            "Refuge island in the middle of the entrance.",
            "Signal timing change to give pedestrians longer."),
    }),
    ("Service access", {
        "problem_identification": ("Queue blocks the service entrance every morning.",),
        "concept_generation": ("Staggered release instead of one green wave.",),
        "design_specification": (
            "No new signal hardware before 2027, so reuse the existing poles.",),
    }),
    ("Driver behaviour", {
        "problem_identification": ("Drivers will yield to anyone waiting at the kerb.",),
        "reflection": ("I assumed drivers would yield, but the survey shows most do not.",),
    }),
)


class ReaderThinkingMap(BaseModel):
    """Read-only lane × stage summary for one notebook's chats."""

    owner_id: str
    thread_id: str
    lanes: list[ReaderThinkingLane]
    links: list[ReaderThinkingLink]
    node_count: int


def register_reader_canvases(
    app: FastAPI, reader_owner: Callable[[Request], OwnerServices],
    project_view: Callable[[str, OwnerServices], Any],
) -> None:
    """Expose persistent canvas CRUD through the reader's credential and origin guard."""

    def _fail(error: Exception) -> HTTPException:
        if isinstance(error, CanvasConflictError):
            return HTTPException(status_code=409, detail='Canvas changed. Reopen it before saving.')
        if isinstance(error, (CanvasValidationError, ReferenceError)):
            return HTTPException(status_code=422, detail=str(error))
        if isinstance(error, LookupError):
            return HTTPException(status_code=404, detail='Canvas not found')
        raise error

    @app.get('/api/v1/reader/threads/{thread_id}/thinking-map',
             response_model=ReaderThinkingMap, operation_id="readerThinkingMap",
             responses={401: {"model": ReaderError}, 403: {"model": ReaderError}, 404: {"model": ReaderError}})
    def thinking(thread_id: str, owner: OwnerServices = Depends(reader_owner)) -> ReaderThinkingMap:
        """Summarize what every chat in this notebook has saved, stage by stage.

        Read-only and ungated: it describes work the student already wrote, so it
        is safe to show before any stage is complete.
        """
        if owner.workspace.get_thread(thread_id) is None:
            raise HTTPException(status_code=404, detail='Notebook not found')
        with owner.store._connect() as connection:
            family = notebook_family_ids(connection, thread_id, owner.user_id)
        chats: list[dict[str, Any]] = []
        for chat_id in family:
            thread = owner.workspace.get_thread(chat_id)
            if thread is None:
                continue
            chats.append({
                'id': chat_id,
                'title': str(thread.get('name') or thread.get('title') or ''),
                'project': project_view(chat_id, owner),
            })
        payload = thinking_map(chats)
        return ReaderThinkingMap(owner_id=owner.user_id, thread_id=thread_id, **payload)

    @app.post('/api/v1/reader/threads/{thread_id}/example-chats',
              response_model=ReaderExampleChats, status_code=201, operation_id="readerExampleChats",
              responses={401: {"model": ReaderError}, 403: {"model": ReaderError}, 404: {"model": ReaderError}})
    def example_chats(thread_id: str, owner: OwnerServices = Depends(reader_owner)) -> ReaderExampleChats:
        """Seed three clearly-labelled demo chats so an empty notebook can show its map.

        Development only: a production deployment refuses, because seeding saved
        work is a demo affordance, never a product behaviour.
        """
        thread = owner.workspace.get_thread(thread_id)
        if thread is None:
            raise HTTPException(status_code=404, detail='Notebook not found')
        if settings.app_env == 'production':
            raise HTTPException(status_code=403, detail='Example chats are a local demo affordance')
        created: list[str] = []
        for name, stages in _EXAMPLE_CHATS:
            chat = owner.workspace.create_thread(
                name=name, model_id=str(thread.get('model_id') or 'mock'),
                support_mode=str(thread.get('support_mode') or 'critical-thinking'),
                quick_chat=True, parent_notebook_id=thread_id,
                metadata={'learning_journey': {'current_stage': 'reflection'}
                          if 'reflection' in stages else {}},
            )
            chat_id = str(chat['id'])
            for stage_id, messages in stages.items():
                for text in messages:
                    owner.store.add_message(chat_id, 'user', text,
                                            metadata={'thinking_stage': stage_id})
            created.append(chat_id)
        return ReaderExampleChats(owner_id=owner.user_id, thread_id=thread_id, created=created)
