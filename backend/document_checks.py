"""Document checks: facts about a team's submitted document, for the instructor.

These sit beside the prompting score, never inside it. The team's AI score is a
measure of prompting (PEI); nothing here changes it. What this adds is what the
instructor needs to read the document in that light:

- Is every section there, and roughly the length the brief asked for?
- Who wrote what share of the document, and who wrote nothing?
- How much of each section is the coach's reply word for word, and was coach
  text reworked after it went in, or left as pasted?
- Did most of the writing happen in the last minutes before the hand-in?

Everything is computed from what the app already records (the revision history,
the coach replies, the instructor's section targets). No model is called, so the
checks are free, instant and give the same answer every time.

Coach-match is a verbatim measure: a word counts as matched when it sits inside
a run of SHINGLE_WORDS consecutive words that also appears in a team member's
coach reply. Paraphrased coach text is not caught, so a low figure means "not
pasted as is", not "the student's own idea".
"""

from __future__ import annotations

import re
from datetime import datetime, timedelta

from sqlalchemy import select

from artifacts import COACH_ORIGINS
from database import Artifact, ArtifactRevision, Challenge, Conversation, Message

# A run this long matching a coach reply is very unlikely by chance.
SHINGLE_WORDS = 8
# Length against the instructor's target: under half is short, over double long.
SHORT_RATIO = 0.5
LONG_RATIO = 2.0
# Flag a section when at least this share of it is coach text word for word.
HEAVY_COACH_SHARE = 0.5
# "Last-minute" window before the hand-in, and when a late share is worth a flag.
FINAL_MINUTES = 5
LATE_SHARE_FLAG = 0.5
LATE_MIN_CHANGED = 200  # characters; below this the document is too small to judge

_WORD = re.compile(r"[a-z0-9']+")


def _words(text: str) -> list[str]:
    return _WORD.findall((text or "").lower())


def _shingles(words: list[str]) -> set[tuple[str, ...]]:
    n = SHINGLE_WORDS
    return {tuple(words[i:i + n]) for i in range(len(words) - n + 1)}


def coach_match(section_text: str, coach_shingles: set) -> float | None:
    """Share of the section's words covered by a run of SHINGLE_WORDS words that
    also appears in a coach reply. None when the section is too short to tell."""
    words = _words(section_text)
    n = SHINGLE_WORDS
    if len(words) < n:
        return None
    covered = [False] * len(words)
    for i in range(len(words) - n + 1):
        if tuple(words[i:i + n]) in coach_shingles:
            for j in range(i, i + n):
                covered[j] = True
    return sum(covered) / len(words)


def _targets(ch: Challenge | None, session_number: int) -> dict[str, int]:
    try:
        defs = (ch.sessions_data or [])[session_number - 1].get("artifact_sections") or []
    except (IndexError, AttributeError, TypeError):
        return {}
    out = {}
    for d in defs:
        if isinstance(d, dict) and d.get("key") and isinstance(d.get("target_words"), int):
            out[d["key"]] = d["target_words"]
    return out


def _length_status(words: int, target: int | None) -> str:
    if words == 0:
        return "empty"
    if not target:
        return "no_target"
    if words < target * SHORT_RATIO:
        return "short"
    if words > target * LONG_RATIO:
        return "long"
    return "ok"


def _pct(x: float) -> str:
    return f"{round(x * 100)}%"


async def document_checks(db, sub, *, members: list[dict], per_student: dict,
                          names: dict[str, str]) -> dict:
    """The checks for one TeamSubmission. `members` is the team roster
    ({user_id, name}), `per_student` the submission's scored-turn split, and
    `names` a user_id -> name map covering anyone who wrote."""
    ch = await db.get(Challenge, sub.challenge_id)
    targets = _targets(ch, sub.session_number)

    # Revision history, up to the hand-in.
    artifact_id = (await db.execute(
        select(Artifact.id).where(Artifact.group_session_id == sub.group_session_id)
    )).scalar_one_or_none()
    revisions = []
    if artifact_id is not None:
        revisions = (await db.execute(
            select(ArtifactRevision).where(ArtifactRevision.artifact_id == artifact_id)
            .order_by(ArtifactRevision.created_at, ArtifactRevision.version)
        )).scalars().all()
    if sub.submitted_at:
        revisions = [r for r in revisions if r.created_at is None or r.created_at <= sub.submitted_at]

    # Each member's coach replies, as word runs.
    convs = (await db.execute(
        select(Conversation).where(
            Conversation.group_session_id == sub.group_session_id,
            Conversation.kind == "coach_private",
        )
    )).scalars().all()
    coach_by_user: dict[str, set] = {}
    for conv in convs:
        replies = (await db.execute(
            select(Message.content).where(
                Message.conversation_id == conv.id, Message.role == "assistant")
        )).scalars().all()
        runs = set()
        for text in replies:
            runs |= _shingles(_words(text))
        if runs:
            coach_by_user.setdefault(conv.user_id, set()).update(runs)
    all_coach = set().union(*coach_by_user.values()) if coach_by_user else set()

    def name(uid):
        return names.get(uid) or "Former member"

    # ── Per section ──────────────────────────────────────────────────────────
    sections = []
    for s in sub.sections or []:
        key, text = s.get("key"), s.get("content") or ""
        words = len(_words(text))
        target = targets.get(key)
        revs = [r for r in revisions if r.section_key == key]

        chars_by_author: dict[str, int] = {}
        for r in revs:
            chars_by_author[r.author_user_id] = chars_by_author.get(r.author_user_id, 0) + (r.bytes_added or 0)

        coach_idx = [i for i, r in enumerate(revs) if r.origin in COACH_ORIGINS]
        edited_after = (any(r.origin not in COACH_ORIGINS for r in revs[coach_idx[-1] + 1:])
                        if coach_idx else None)

        match = coach_match(text, all_coach) if all_coach else (None if words < SHINGLE_WORDS else 0.0)
        sources = sorted(
            name(uid) for uid, runs in coach_by_user.items()
            if match and (coach_match(text, runs) or 0) > 0
        )
        sections.append({
            "key": key,
            "title": s.get("title"),
            "words": words,
            "target_words": target,
            "length_status": _length_status(words, target),
            "coach_match": round(match, 3) if match is not None else None,
            "coach_match_sources": sources,
            "coach_writes": len(coach_idx),
            "edited_after_coach": edited_after,
            "writers": [{"name": name(uid), "chars_added": n}
                        for uid, n in sorted(chars_by_author.items(), key=lambda kv: -kv[1])],
        })

    # ── Per student ─────────────────────────────────────────────────────────
    roster = {m["user_id"]: m["name"] for m in members}
    everyone = list(roster) + [r.author_user_id for r in revisions if r.author_user_id not in roster]
    team_chars = sum(r.bytes_added or 0 for r in revisions)
    students, seen = [], set()
    for uid in everyone:
        if uid in seen:
            continue
        seen.add(uid)
        mine = [r for r in revisions if r.author_user_id == uid]
        chars = sum(r.bytes_added or 0 for r in mine)
        students.append({
            "user_id": uid,
            "name": roster.get(uid) or name(uid),
            "on_team": uid in roster,
            "writes": len(mine),
            "chars_added": chars,
            "share": round(chars / team_chars, 3) if team_chars else None,
            "coach_writes": sum(1 for r in mine if r.origin in COACH_ORIGINS),
            "scored_turns": (per_student.get(uid) or {}).get("turns", 0),
        })

    # ── Timing ──────────────────────────────────────────────────────────────
    total_changed = sum((r.bytes_added or 0) + (r.bytes_removed or 0) for r in revisions)
    late_share = None
    if sub.submitted_at and total_changed:
        cutoff = sub.submitted_at - timedelta(minutes=FINAL_MINUTES)
        late = sum((r.bytes_added or 0) + (r.bytes_removed or 0)
                   for r in revisions if r.created_at and r.created_at >= cutoff)
        late_share = round(late / total_changed, 3)

    # ── Flags, in reading order ──────────────────────────────────────────────
    flags = []
    for s in sections:
        label = s["title"] or "The document"
        if s["length_status"] == "empty":
            flags.append({"level": "warn", "text": f"{label} is empty."})
        elif s["length_status"] == "short":
            flags.append({"level": "warn",
                          "text": f"{label} is {s['words']} words against a target of {s['target_words']}."})
        elif s["length_status"] == "long":
            flags.append({"level": "info",
                          "text": f"{label} is {s['words']} words, over double the target of {s['target_words']}."})
        if s["coach_match"] is not None and s["coach_match"] >= HEAVY_COACH_SHARE:
            kept = " and was not edited after it went in" if s["edited_after_coach"] is False else ""
            flags.append({"level": "warn",
                          "text": f"{_pct(s['coach_match'])} of {label} is coach text word for word{kept}."})
    for st in students:
        if st["on_team"] and st["writes"] == 0:
            flags.append({"level": "warn", "text": f"{st['name']} wrote nothing in the document."})
        if st["on_team"] and st["scored_turns"] == 0:
            flags.append({"level": "info",
                          "text": f"{st['name']} has no scored coach turns, so is not in the prompting score."})
    if late_share is not None and late_share >= LATE_SHARE_FLAG and total_changed >= LATE_MIN_CHANGED:
        flags.append({"level": "info",
                      "text": f"{_pct(late_share)} of all edits came in the last {FINAL_MINUTES} minutes."})

    return {
        "sections": sections,
        "students": students,
        "words": sum(s["words"] for s in sections),
        "target_words": sum(s["target_words"] or 0 for s in sections) or None,
        "late_change_share": late_share,
        "final_minutes": FINAL_MINUTES,
        "shingle_words": SHINGLE_WORDS,
        "flags": flags,
    }
