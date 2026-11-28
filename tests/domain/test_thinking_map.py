"""Read-only Thinking map composition: lanes, bounds and shared stages."""

from types import SimpleNamespace

from backend.canvas_assist import MAX_MAP_CARDS_PER_STAGE, thinking_map


def _project(stages: dict[str, list[str]]):
    """A stand-in for the reader project view with per-stage saved work."""
    return SimpleNamespace(stages=[
        SimpleNamespace(id=stage_id, completed=False,
                        student_work=[SimpleNamespace(text=text) for text in texts])
        for stage_id, texts in stages.items()
    ])


def _chat(chat_id: str, title: str, project) -> dict:
    return {'id': chat_id, 'title': title, 'project': project}


def test_lanes_hold_saved_work_by_stage_and_skip_empty_chats():
    result = thinking_map([
        _chat('c1', 'Entrance safety', _project({
            'problem_identification': ['Unsafe crossing.', 'Older residents divert.', 'Third note.'],
            'concept_generation': ['Refuge island.'],
        })),
        _chat('c2', 'Service access', _project({'problem_identification': ['Queue blocks the door.']})),
        _chat('c3', 'Empty chat', _project({})),
    ])
    assert [lane['chat_title'] for lane in result['lanes']] == ['Entrance safety', 'Service access']
    assert result['lanes'][0]['reaches'] == 'concept_generation'
    assert len(result['lanes'][0]['columns'][0]['cards']) == MAX_MAP_CARDS_PER_STAGE
    assert result['node_count'] == 5


def test_shared_stage_is_the_only_cross_lane_link():
    result = thinking_map([
        _chat('c1', 'Entrance safety', _project({'problem_identification': ['Unsafe crossing.']})),
        _chat('c2', 'Service access', _project({'problem_identification': ['Queue blocks.']})),
        _chat('c3', 'Driver behaviour', _project({'reflection': ['I assumed drivers would yield.']})),
    ])
    assert result['links'] == [{'from_chat': 'c1', 'to_chat': 'c2',
                                'stage': 'problem_identification'}]
    assert [lane['chat_title'] for lane in result['lanes']] == [
        'Driver behaviour', 'Entrance safety', 'Service access']
