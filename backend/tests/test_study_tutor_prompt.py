"""Which prompt each condition of Lucy's design gets, and the rules the HuskyAI
tutor prompt must keep: it always adds something, it does not name a line
before the participant has tried, and it does the arithmetic they set up."""

from types import SimpleNamespace

import pytest

import study_mode
from study_challenges import LUCY_TASKS


def _participant(condition, training=(), posttest=()):
    return SimpleNamespace(id="p0000000", condition=condition, task_order={
        "design": study_mode.LUCY_DESIGN, "pretest": [], "training": list(training),
        "posttest": list(posttest), "errors": {}, "set_order": 1, "error_order": 1,
        "cell": 0, "enroll_seq": 0, "sets": ["A"]})


@pytest.fixture
def task():
    t = LUCY_TASKS[0]
    return t["id"], t["sessions_data"][0]


def test_huskyai_training_gets_the_tutor_and_standard_gets_the_plain_prompt(task):
    cid, sd = task
    tutor = study_mode.study_system_prompt(_participant("feedback", training=[cid]), cid, sd)
    plain = study_mode.study_system_prompt(_participant("no_feedback", training=[cid]), cid, sd)
    assert tutor.startswith("You are an AI tutor")
    assert plain.startswith("You are an AI assistant") and "HOW TO TUTOR" not in plain
    for prompt in (tutor, plain):
        assert sd["brief"] in prompt


def test_the_tutor_prompt_keeps_its_rules(task):
    cid, sd = task
    tutor = study_mode.study_system_prompt(_participant("feedback", training=[cid]), cid, sd)
    # A stuck participant gets something to work with, not a question back.
    assert "Never reply with only a question" in tutor
    # Asking again is not trying, and does not unlock a line.
    assert "is not trying, however many times they say it" in tutor
    assert "Help does not grow because they ask again" in tutor
    assert "After they have tried and are stuck: you may name one line" in tutor
    # Arithmetic they set up is always done for them, but never set up for them.
    assert "always work out the numbers" in tutor and "Never set up a calculation for them" in tutor
    assert "Never state a corrected amount" in tutor
