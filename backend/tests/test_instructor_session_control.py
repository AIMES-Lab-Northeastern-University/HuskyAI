"""Instructor control of a running team session: read the document live, end a
session nobody is finishing, reopen one handed in by mistake, and require every
teammate's ready mark before the team can submit."""

import asyncio
from datetime import datetime, timedelta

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


async def _events(team_id, action):
    from database import AsyncSessionLocal, GroupSession, StudyEvent
    from sqlalchemy import select
    async with AsyncSessionLocal() as db:
        gs = (await db.execute(select(GroupSession).where(GroupSession.group_id == team_id))).scalar_one()
        return (await db.execute(select(StudyEvent).where(
            StudyEvent.group_session_id == gs.id, StudyEvent.action == action))).scalars().all()


def test_the_instructor_reads_the_document_while_the_session_runs(running):
    client, room, ch, team, inst, students, base = running
    r = client.get(f"{base}/document", headers=_h(inst))
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["status"] != "completed"
    assert d["sections"][0]["content"] == "Our draft answer, still being written."
    assert d["sections"][0]["writers"] == ["Stu0"]
    assert d["document_checks"]["flags"]  # Stu1 and Stu2 have written nothing yet
    # Only the section's instructor.
    assert client.get(f"{base}/document", headers=_h(students[0])).status_code == 403


def test_the_instructor_ends_a_stuck_session_and_it_is_submitted(running):
    client, room, ch, team, inst, students, base = running
    assert _cell(client, room, ch, inst)["status"] == "in_progress"
    assert client.post(f"{base}/end", headers=_h(students[0])).status_code == 403

    r = client.post(f"{base}/end", headers=_h(inst))
    assert r.status_code == 200, r.text
    assert r.json()["end_reason"] == "instructor"
    cell = _cell(client, room, ch, inst)
    assert cell["status"] == "submitted" and cell["submission"]["final_score"] is None
    assert len(asyncio.run(_events(team, "session_ended_by_instructor"))) == 1
    # Ending twice is refused, not repeated.
    assert client.post(f"{base}/end", headers=_h(inst)).status_code == 409


def test_reopening_withdraws_the_submission_and_the_team_can_write_again(running):
    client, room, ch, team, inst, students, base = running
    assert client.post(f"{base}/reopen", json={}, headers=_h(inst)).status_code == 409  # still running
    client.post(f"/groups/{team}/sessions/1/end", headers=_h(students[0]))
    assert _cell(client, room, ch, inst)["status"] == "submitted"

    r = client.post(f"{base}/reopen", json={}, headers=_h(inst))
    assert r.status_code == 200, r.text
    assert _cell(client, room, ch, inst)["status"] == "in_progress"
    asyncio.run(_write(team, students[1], "A better answer after reopening."))
    client.post(f"/groups/{team}/sessions/1/end", headers=_h(students[1]))
    cell = _cell(client, room, ch, inst)
    assert cell["status"] == "submitted"
    d = client.get(f"/classrooms/{room}/challenges/{ch}/submissions/{cell['submission']['id']}",
                   headers=_h(inst)).json()
    assert d["sections"][0]["content"] == "A better answer after reopening."
    (ev,) = asyncio.run(_events(team, "session_reopened"))
    assert ev.payload["end_reason"] == "manual" and ev.payload["had_submission"] is True


def test_a_graded_submission_is_reopened_only_when_the_grade_may_be_discarded(running):
    client, room, ch, team, inst, students, base = running
    client.post(f"/groups/{team}/sessions/1/end", headers=_h(students[0]))
    sid = _cell(client, room, ch, inst)["submission"]["id"]
    client.put(f"/classrooms/{room}/challenges/{ch}/submissions/{sid}/grade",
               json={"score": 70, "feedback": "ok"}, headers=_h(inst))

    assert client.post(f"{base}/reopen", json={}, headers=_h(inst)).status_code == 409
    r = client.post(f"{base}/reopen", json={"discard_grade": True}, headers=_h(inst))
    assert r.status_code == 200 and r.json()["discarded_grade"] is True

    # Nothing is lost: the event keeps the grade, and regrading shows it.
    (ev,) = asyncio.run(_events(team, "session_reopened"))
    assert ev.payload["discarded_score"] == 70.0 and ev.payload["discarded_feedback"] == "ok"
    client.post(f"/groups/{team}/sessions/1/end", headers=_h(students[0]))
    sid = _cell(client, room, ch, inst)["submission"]["id"]
    d = client.get(f"/classrooms/{room}/challenges/{ch}/submissions/{sid}", headers=_h(inst)).json()
    (prev,) = d["previous_grades"]
    assert prev["score"] == 70.0 and prev["feedback"] == "ok"
    assert d["instructor_score"] is None  # the new submission starts ungraded
    # Students never see it.
    mine = client.get(f"/groups/{team}/sessions/1/submission", headers=_h(students[0])).json()
    assert "previous_grades" not in mine

    # The consented research export shows the intervention, but no grade.
    r = client.get(f"/research/sessions/{ev.group_session_id}/export", headers=_h(inst))
    assert r.status_code == 200, r.text
    (exported,) = [e for e in r.json()["events"] if e["action"] == "session_reopened"]
    assert exported["payload"]["discarded_grade"] is True
    assert not {"discarded_score", "discarded_feedback", "discarded_graded_at"} & set(exported["payload"])


def test_a_timed_session_past_its_deadline_needs_extra_minutes_to_reopen(running):
    client, room, ch, team, inst, students, base = running
    from database import AsyncSessionLocal, GroupSession
    from sqlalchemy import select

    async def make_expired():
        async with AsyncSessionLocal() as db:
            gs = (await db.execute(select(GroupSession).where(GroupSession.group_id == team))).scalar_one()
            gs.started_at = datetime.utcnow() - timedelta(minutes=40)
            gs.time_limit_minutes = 30
            await db.commit()
    asyncio.run(make_expired())
    client.post(f"/groups/{team}/sessions/1/end", headers=_h(students[0]))

    assert client.post(f"{base}/reopen", json={}, headers=_h(inst)).status_code == 422
    r = client.post(f"{base}/reopen", json={"extra_minutes": 10}, headers=_h(inst))
    assert r.status_code == 200, r.text
    deadline = datetime.fromisoformat(r.json()["deadline"].rstrip("Z"))
    assert timedelta(minutes=9) < deadline - datetime.utcnow() <= timedelta(minutes=11)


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
