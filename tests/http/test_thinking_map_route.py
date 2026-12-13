"""Thinking map routes: owner-scoped reads and the development-only demo seed."""

from pathlib import Path

from fastapi.testclient import TestClient
from pytest import MonkeyPatch

from backend.api import create_app
from backend.settings import settings
from backend.student_store import StudentStore
from test_professor_analytics import FakeOIDC, _seed_user

ORIGIN = {'Origin': 'https://testserver'}


def _setup(tmp_path: Path, monkeypatch: MonkeyPatch) -> tuple[TestClient, str]:
    monkeypatch.setattr(settings, 'public_api_base_url', 'https://testserver')
    root = StudentStore(tmp_path / 'thinking-map.sqlite3')
    _seed_user(root, 'student', 'student')
    oidc = FakeOIDC(root)
    client = TestClient(create_app(root, oidc_client=oidc), base_url='https://testserver')
    client.cookies.set(settings.cognito_id_token_cookie_name, oidc.add('student'))
    notebook = client.post('/api/v1/reader/threads', json={'name': 'Crossing project'},
                           headers=ORIGIN).json()['notebook']['id']
    return client, notebook


def test_map_is_empty_until_chats_hold_work(tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    client, notebook = _setup(tmp_path, monkeypatch)
    body = client.get(f'/api/v1/reader/threads/{notebook}/thinking-map', headers=ORIGIN).json()
    assert body['lanes'] == [] and body['node_count'] == 0


def test_example_chats_fill_the_map_and_refuse_production(tmp_path: Path,
                                                          monkeypatch: MonkeyPatch) -> None:
    client, notebook = _setup(tmp_path, monkeypatch)
    seeded = client.post(f'/api/v1/reader/threads/{notebook}/example-chats', headers=ORIGIN)
    assert seeded.status_code == 201, seeded.text
    assert len(seeded.json()['created']) == 3

    body = client.get(f'/api/v1/reader/threads/{notebook}/thinking-map', headers=ORIGIN).json()
    assert len(body['lanes']) == 3
    assert body['node_count'] >= 6
    assert body['links']
    lane = body['lanes'][0]
    card = lane['columns'][0]['cards'][0]
    assert card['message_id']
    context = client.get(f"/api/v1/reader/threads/{lane['chat_id']}/messages/{card['message_id']}/context")
    assert context.status_code == 200
    assert any(message['id'] == card['message_id'] for message in context.json()['messages'])

    monkeypatch.setattr(settings, 'app_env', 'production')
    refused = client.post(f'/api/v1/reader/threads/{notebook}/example-chats', headers=ORIGIN)
    assert refused.status_code == 403


def test_foreign_notebook_is_not_readable(tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    client, _notebook = _setup(tmp_path, monkeypatch)
    other = StudentStore(Path(tmp_path / 'thinking-map.sqlite3'), identifier='cognito:other')
    foreign = other.create_thread(name='Other project', model_id='mock',
                                  support_mode='critical-thinking', reader_notebook=True)
    assert client.get(f'/api/v1/reader/threads/{foreign}/thinking-map',
                      headers=ORIGIN).status_code == 404


def test_open_old_message_context_is_bounded_and_owner_scoped(tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    """A single request reaches an old active message without exposing other history."""
    client, thread = _setup(tmp_path, monkeypatch)
    owner = StudentStore(tmp_path / 'thinking-map.sqlite3', identifier='cognito:student')
    ids = [owner.add_message(thread, 'user', f'Example {index}') for index in range(50)]
    target = ids[9]
    path = f'/api/v1/reader/threads/{thread}/messages'
    assert target not in {message['id'] for message in client.get(f'{path}/page').json()['messages']}
    result = client.get(f'{path}/{target}/context')
    assert result.status_code == 200
    assert [message['id'] for message in result.json()['messages']] == ids[3:16]
    assert client.get(f'{path}/missing/context').status_code == 404

    with owner._connect() as connection:
        connection.execute("UPDATE notebooks SET conversation_revision=1 WHERE id=?", (thread,))
        connection.execute("UPDATE messages SET superseded_at_revision=1 WHERE id=?", (target,))
    assert client.get(f'{path}/{target}/context').status_code == 404

    other = StudentStore(tmp_path / 'thinking-map.sqlite3', identifier='cognito:other')
    foreign = other.create_thread(name='Private chat', model_id='mock', support_mode='critical-thinking')
    message = other.add_message(foreign, 'user', 'Private text')
    assert client.get(f'/api/v1/reader/threads/{foreign}/messages/{message}/context').status_code == 404
    assert client.get(f'{path}/{message}/context').status_code == 404
