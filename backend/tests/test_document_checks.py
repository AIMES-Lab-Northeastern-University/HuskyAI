"""Document checks on a team submission: section length against the target,
who wrote what, how much is coach text word for word, and last-minute edits.
Instructor-only, and never part of the prompting score."""

import asyncio

import pytest
from fastapi.testclient import TestClient

from document_checks import SHINGLE_WORDS, _length_status, _shingles, _words, coach_match
from test_collab_visibility import _coach_turn, _h, _section_with_team, app_ready, stub_model  # noqa: F401

COACH_REPLY = ("A strong thesis names the claim, the evidence that supports it, and the "
               "reason a reader should care about the outcome of the argument.")


def test_coach_match_counts_only_long_verbatim_runs():
    runs = _shingles(_words(COACH_REPLY))
    assert coach_match(COACH_REPLY, runs) == 1.0
    # Mostly pasted, the rest the student's own words.
    own = "we think our school should start later because students are tired every single morning"
    assert 0.55 < coach_match(f"{COACH_REPLY} {own}", runs) < 0.7
    # A shared short phrase is not a match.
    assert coach_match("the evidence that supports it is in our survey of forty students today", runs) == 0.0
    # Too short to judge.
    assert coach_match("too short", runs) is None
    assert SHINGLE_WORDS == 8


def test_length_status_against_the_target():
    assert _length_status(0, 100) == "empty"
    assert _length_status(40, 100) == "short"
    assert _length_status(100, 100) == "ok"
    assert _length_status(250, 100) == "long"
    assert _length_status(30, None) == "no_target"


async def _setup_sections_and_write(team_id, ch_id, students):
    """Two sections with targets; student 0 types, student 1 pastes a coach
    reply; student 2 writes nothing."""
    import artifacts
    from database import AsyncSessionLocal, Challenge, Conversation, GroupSession, Message
    from sqlalchemy import select

    async with AsyncSessionLocal() as db:
        gs = (await db.execute(select(GroupSession).where(
            GroupSession.group_id == team_id, GroupSession.session_number == 1))).scalar_one()
        conv = (await db.execute(select(Conversation).where(
            Conversation.group_session_id == gs.id, Conversation.user_id == students[1],
            Conversation.kind == "coach_private"))).scalar_one()
        db.add(Message(conversation_id=conv.id, role="assistant", content=COACH_REPLY))
        await db.commit()

    snap = await artifacts.snapshot(gs.id)
    keys = [s["key"] for s in snap["sections"]]
    assert keys == ["thesis", "evidence"], keys
    r = await artifacts.write_section(group_session_id=gs.id, section_key="evidence",
                                      content="Our survey of forty students found that most of them are tired every morning.",
                                      author_user_id=students[0], expected_version=0)
    assert r["ok"], r
    r = await artifacts.write_section(group_session_id=gs.id, section_key="thesis",
                                      content=COACH_REPLY, author_user_id=students[1],
                                      expected_version=0, origin="coach_copied")
    assert r["ok"], r


@pytest.fixture
def checked(app_ready, stub_model):
    from database import AsyncSessionLocal, Challenge

    room, ch, team, inst, students = asyncio.run(_section_with_team(3))

    async def add_sections():
        async with AsyncSessionLocal() as db:
            c = await db.get(Challenge, ch)
            sd = [dict(c.sessions_data[0])]
            sd[0]["artifact_sections"] = [
                {"key": "thesis", "title": "Thesis", "target_words": 20},
                {"key": "evidence", "title": "Evidence", "target_words": 100},
            ]
            c.sessions_data = sd
            await db.commit()
    asyncio.run(add_sections())

    client = TestClient(app_ready)
    _coach_turn(client, team, students[0])
    _coach_turn(client, team, students[1])
    asyncio.run(_setup_sections_and_write(team, ch, students))
    r = client.post(f"/groups/{team}/sessions/1/end", headers=_h(students[0]))
    assert r.status_code == 200, r.text

    subs = client.get(f"/classrooms/{room}/challenges/{ch}/submissions", headers=_h(inst)).json()
    sub_id = subs["teams"][0]["sessions"][0]["submission"]["id"]
    r = client.get(f"/classrooms/{room}/challenges/{ch}/submissions/{sub_id}", headers=_h(inst))
    assert r.status_code == 200, r.text
    return client, team, students, r.json()


def test_the_instructor_sees_section_length_and_coach_match(checked):
    _, _, _, d = checked
    dc = d["document_checks"]
    thesis, evidence = dc["sections"]
    assert thesis["key"] == "thesis" and thesis["length_status"] == "ok"
    assert thesis["coach_match"] == 1.0
    assert thesis["coach_match_sources"] == ["Stu1"]
    assert thesis["coach_writes"] == 1 and thesis["edited_after_coach"] is False
    assert evidence["length_status"] == "short" and evidence["coach_match"] == 0.0
    assert evidence["coach_writes"] == 0 and evidence["edited_after_coach"] is None
    texts = [f["text"] for f in dc["flags"]]
    assert "Evidence is 14 words against a target of 100." in texts
    assert "100% of Thesis is coach text word for word and was not edited after it went in." in texts


def test_a_member_who_wrote_nothing_is_flagged(checked):
    _, _, students, d = checked
    dc = d["document_checks"]
    by_id = {s["user_id"]: s for s in dc["students"]}
    assert by_id[students[2]]["writes"] == 0 and by_id[students[2]]["share"] == 0
    assert by_id[students[1]]["coach_writes"] == 1
    assert by_id[students[0]]["scored_turns"] == 1
    assert abs(sum(s["share"] for s in dc["students"]) - 1) < 0.01
    texts = [f["text"] for f in dc["flags"]]
    assert "Stu2 wrote nothing in the document." in texts
    assert "Stu2 has no scored coach turns, so is not in the prompting score." in texts
    # Everything was written moments before the end.
    assert dc["late_change_share"] == 1.0


def test_the_checks_leave_the_prompting_score_alone(checked):
    _, _, _, d = checked
    assert d["ai_score"] == 60.0 and d["final_score"] is None
    # Two of the three members took a scored coach turn.
    assert d["ai_score_covers"] == {"scored": 2, "members": 3}


def test_students_do_not_get_the_document_checks(checked):
    client, team, students, _ = checked
    r = client.get(f"/groups/{team}/sessions/1/submission", headers=_h(students[0]))
    assert r.status_code == 200, r.text
    assert "document_checks" not in r.json()
