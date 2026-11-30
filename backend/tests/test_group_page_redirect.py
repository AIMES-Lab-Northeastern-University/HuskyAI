"""A team on the private-coach + document arm cannot run the old shared-coach
chat: /ws/group closes with 4006 so the page sends it to the team workspace."""

import asyncio

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from test_collab_visibility import _section_with_team, _token, app_ready  # noqa: F401


def test_a_collab_team_is_sent_to_the_team_workspace(app_ready):
    room, ch, team, inst, students = asyncio.run(_section_with_team(2))
    client = TestClient(app_ready)
    with pytest.raises(WebSocketDisconnect) as e:
        with client.websocket_connect(f"/ws/group?token={_token(students[0])}&group_id={team}&session_num=1") as ws:
            ws.receive_text()
    assert e.value.code == 4006
