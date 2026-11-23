"""Instructors read students' private coach chats only on an assignment that
said so before anyone started: the students see that their coach is visible,
every read is logged, and the chats stay read-only."""

import asyncio
import json

import pytest
from fastapi.testclient import TestClient

from test_collab_visibility import (  # noqa: F401
    _coach_turn, _h, _section_with_team, _token, _until, app_ready, stub_model,
)


async def _cc_id(room):
    from database import AsyncSessionLocal, ClassroomChallenge
    from sqlalchemy import select
    async with AsyncSessionLocal() as db:
        return (await db.execute(select(ClassroomChallenge.id).where(
            ClassroomChallenge.classroom_id == room))).scalar_one()


async def _events(team_id, action):
    from database import AsyncSessionLocal, GroupSession, StudyEvent
    from sqlalchemy import select
    async with AsyncSessionLocal() as db:
        gs = (await db.execute(select(GroupSession).where(GroupSession.group_id == team_id))).scalar_one()
        return (await db.execute(select(StudyEvent).where(
            StudyEvent.group_session_id == gs.id, StudyEvent.action == action))).scalars().all()


@pytest.fixture
def section(app_ready, stub_model):
    room, ch, team, inst, students = asyncio.run(_section_with_team(3))
    client = TestClient(app_ready)
    settings = f"/classrooms/assignments/{asyncio.run(_cc_id(room))}/study"
    coach = f"/classrooms/{room}/challenges/{ch}/teams/{team}/sessions/1/coach"
    return client, team, inst, students, settings, coach


def _visible_flag(client, team, uid):
    with client.websocket_connect(f"/ws/coach?token={_token(uid)}&group_id={team}&session_num=1") as ws:
        init = _until(ws, {"session_init"})
        return init["coach_visible_to_instructor"]


def test_coach_chats_are_private_by_default(section):
    client, team, inst, students, settings, coach = section
    _coach_turn(client, team, students[0])
    assert _visible_flag(client, team, students[0]) is False
    r = client.get(coach, headers=_h(inst))
    assert r.status_code == 403 and "private" in r.json()["detail"]
    # Once a team has started, reading cannot be turned on.
    r = client.patch(settings, json={"instructor_reads_coach": True}, headers=_h(inst))
    assert r.status_code == 409


def test_the_instructor_reads_each_members_chat_when_it_was_announced(section):
    client, team, inst, students, settings, coach = section
    r = client.patch(settings, json={"instructor_reads_coach": True}, headers=_h(inst))
    assert r.status_code == 200 and r.json()["instructor_reads_coach"] is True
    assert _visible_flag(client, team, students[0]) is True
    _coach_turn(client, team, students[0])
    _coach_turn(client, team, students[1])

    assert client.get(coach, headers=_h(students[0])).status_code == 403
    r = client.get(coach, headers=_h(inst))
    assert r.status_code == 200, r.text
    by_name = {s["name"]: s for s in r.json()["students"]}
    assert set(by_name) == {"Stu0", "Stu1"}  # Stu2 never opened the session
    msgs = by_name["Stu0"]["messages"]
    assert [m["role"] for m in msgs] == ["student", "coach"]
    assert msgs[0]["content"] == "help me" and msgs[0]["turn"] == 1 and msgs[0]["pei"] == 60.0
    assert msgs[1]["content"] == "coached."
    assert by_name["Stu0"]["avg_pei"] == 60.0

    # Logged, without naming a student or carrying chat text.
    (ev,) = asyncio.run(_events(team, "transcripts_viewed_by_instructor"))
    assert ev.target == "coach" and ev.payload == {"students": 2} and ev.consent_research is True

    # Turning it off is always allowed, and closes the chats again.
    assert client.patch(settings, json={"instructor_reads_coach": False}, headers=_h(inst)).status_code == 200
    assert client.get(coach, headers=_h(inst)).status_code == 403


def test_the_submissions_list_says_whether_chats_can_be_read(section):
    client, team, inst, students, settings, coach = section
    room, ch = coach.split("/")[2], coach.split("/")[4]
    url = f"/classrooms/{room}/challenges/{ch}/submissions"
    assert client.get(url, headers=_h(inst)).json()["coach_transcripts_enabled"] is False
    client.patch(settings, json={"instructor_reads_coach": True}, headers=_h(inst))
    assert client.get(url, headers=_h(inst)).json()["coach_transcripts_enabled"] is True
