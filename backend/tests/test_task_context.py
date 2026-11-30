"""A team works from the instructor's problem statement: the coach is told it,
and the workspace's Task shows it instead of the generic session text every
instructor-made challenge starts with."""

import asyncio

from challenges import _default_sessions_data, session_guidance
from test_collab_visibility import app_ready  # noqa: F401


def test_the_generic_session_text_is_hidden():
    for sd in _default_sessions_data(3):
        assert session_guidance(sd) == {"goal": None, "brief": None, "seed_question": None}
    real = {"goal": "Find the bug", "brief": "Read the log first.", "seed_question": "Where?"}
    assert session_guidance(real) == real


def test_the_coach_and_the_task_carry_the_description(app_ready):
    from database import AsyncSessionLocal, Challenge
    from main import _build_system_prompt, _team_challenge_context

    async def make():
        async with AsyncSessionLocal() as db:
            ch = Challenge(title="Policy Brief", description="Write a brief on campus AI use.",
                           category="c", difficulty="Beginner", total_sessions=1,
                           sessions_data=_default_sessions_data(1))
            db.add(ch)
            await db.commit()
            return ch.id
    cid = asyncio.run(make())

    prompt, sd = asyncio.run(_build_system_prompt(cid, 1))
    assert "PROBLEM STATEMENT:\nWrite a brief on campus AI use." in prompt
    assert "SESSION 1: Session 1" in prompt
    ctx = _team_challenge_context(sd)
    assert ctx["description"] == "Write a brief on campus AI use."
    assert ctx["goal"] is None and ctx["brief"] is None and ctx["seed_question"] is None
