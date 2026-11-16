"""The Handing in setting: require every teammate's ready mark before a team
session can be submitted."""

import asyncio
import pytest
from fastapi.testclient import TestClient

from test_collab_visibility import _coach_turn, _h, _section_with_team, app_ready, stub_model  # noqa: F401
from test_submissions import _write


@pytest.fixture
def running(app_ready, stub_model):
    """Two students have opened the session and one wrote; nobody has ended it."""
    room, ch, team, inst, students = asyncio.run(_section_with_team(3))
    client = TestClient(app_ready)
    _coach_turn(client, team, students[0])
    _coach_turn(client, team, students[1])
    asyncio.run(_write(team, students[0], "Our draft answer, still being written."))
    base = f"/classrooms/{room}/challenges/{ch}/teams/{team}/sessions/1"
    return client, room, ch, team, inst, students, base


def _cell(client, room, ch, inst):
    data = client.get(f"/classrooms/{room}/challenges/{ch}/submissions", headers=_h(inst)).json()
    return data["teams"][0]["sessions"][0]


def test_requiring_every_ready_mark_refuses_submit_without_waiting(running):
    client, room, ch, team, inst, students, base = running
    from database import AsyncSessionLocal, ClassroomChallenge
    from sqlalchemy import select

    async def cc_id():
        async with AsyncSessionLocal() as db:
            return (await db.execute(select(ClassroomChallenge.id).where(
                ClassroomChallenge.classroom_id == room))).scalar_one()
    r = client.patch(f"/classrooms/assignments/{asyncio.run(cc_id())}/study",
                     json={"require_all_ready": True}, headers=_h(inst))
    assert r.status_code == 200 and r.json()["require_all_ready"] is True

    review = client.post(f"/groups/{team}/sessions/1/review", headers=_h(students[0])).json()
    assert review["submit_without_waiting"] is False
    r = client.post(f"/groups/{team}/sessions/1/end", headers=_h(students[0]))
    assert r.status_code == 409 and "every teammate" in r.json()["detail"]

    # Everyone who took part marks ready: that still ends it.
    client.post(f"/groups/{team}/sessions/1/ready", json={"ready": True}, headers=_h(students[0]))
    r = client.post(f"/groups/{team}/sessions/1/ready", json={"ready": True}, headers=_h(students[1]))
    assert r.json().get("ended") is True
    assert _cell(client, room, ch, inst)["status"] == "submitted"


def test_without_the_setting_any_member_can_still_submit(running):
    client, room, ch, team, inst, students, base = running
    review = client.post(f"/groups/{team}/sessions/1/review", headers=_h(students[0])).json()
    assert review["submit_without_waiting"] is True
    assert client.post(f"/groups/{team}/sessions/1/end", headers=_h(students[0])).status_code == 200
