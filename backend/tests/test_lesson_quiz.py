"""Вопросы в уроках: попытки, проверка на сервере, баллы курса пропорционально верным."""
from types import SimpleNamespace as NS

import pytest
from fastapi import HTTPException

from app.api import lms_courses as lc

BLOCKS = [
    {"id": "t1", "type": "text", "text": "Материал"},
    {"id": "q1", "type": "quiz", "question": "Батарея?", "options": [{"id": "a", "text": "5000"}, {"id": "b", "text": "3000"}],
     "correct": ["a"], "explain": "5000 мА·ч"},
    {"id": "q2", "type": "quiz", "question": "Защита?", "multi": True,
     "options": [{"id": "x", "text": "IP68"}, {"id": "y", "text": "Падения"}, {"id": "z", "text": "Нет"}],
     "correct": ["x", "y"]},
]


class FakeDB:
    def __init__(self):
        self.added, self.commits = [], 0

    def add(self, o):
        self.added.append(o)

    def commit(self):
        self.commits += 1


def lesson():
    return NS(id=7, blocks=BLOCKS, i18n=None)


def course(attempts=1, points=30):
    return NS(id=3, quiz_attempts=attempts, points=points, lessons=[lesson()])


def progress(state=None, status="started"):
    return NS(quiz_state=state, status=status, quiz_right=None, quiz_total=None)


@pytest.fixture
def env(monkeypatch):
    """Подменяет доступ к уроку и прогресс — без базы."""
    st = {"c": course(), "lp": progress()}
    monkeypatch.setattr(lc, "_open_lesson", lambda db, lid, u: (lesson(), st["c"]))
    monkeypatch.setattr(lc, "_lesson_progress", lambda db, l, uid: st["lp"])
    return st


def answer(block, sel, preview=False, role="promoter"):
    return lc.answer_quiz(7, block, lc.QuizAnswerIn(answer=sel), preview=preview,
                          user=NS(id=1, role=role), db=FakeDB())


# ── состояние вопроса ────────────────────────────────────────────────────

def test_quiz_out_hides_correct_until_done():
    q = lc._quiz_out({"tries": 1, "right": False}, BLOCKS[1], 3)
    assert q == {"tries": 1, "right": False, "done": False, "attempts_left": 2}
    q = lc._quiz_out({"tries": 3, "right": False}, BLOCKS[1], 3)
    assert q["done"] and q["correct"] == ["a"] and q["attempts_left"] == 0


def test_quiz_out_unlimited():
    q = lc._quiz_out({"tries": 50, "right": False}, BLOCKS[1], 0)
    assert not q["done"] and q["attempts_left"] is None


def test_public_blocks_strip_answers():
    out = lc._public_blocks(None, course(), lesson(), BLOCKS, 1, preview=True)
    quiz = [b for b in out if b["type"] == "quiz"]
    assert len(quiz) == 2
    for b in quiz:
        assert "correct" not in b and "explain" not in b
        assert b["state"]["done"] is False
    assert out[0] == BLOCKS[0]
    assert BLOCKS[1]["correct"] == ["a"]  # исходный урок не испорчен


def test_public_blocks_old_completed_lesson_is_closed(monkeypatch):
    monkeypatch.setattr(lc, "_lesson_progress", lambda db, l, uid: progress(status="completed"))
    out = lc._public_blocks(None, course(), lesson(), BLOCKS, 1, preview=False)
    assert all(b["state"]["done"] for b in out if b["type"] == "quiz")


# ── ответы ───────────────────────────────────────────────────────────────

def test_one_attempt_wrong_closes_question(env):
    r = answer("q1", ["b"])
    assert r["done"] and not r["right"] and r["correct"] == ["a"] and r["explain"] == "5000 мА·ч"
    with pytest.raises(HTTPException) as e:
        answer("q1", ["a"])
    assert e.value.status_code == 409


def test_three_attempts(env):
    env["c"] = course(attempts=3)
    r = answer("q1", ["b"])
    assert not r["done"] and r["attempts_left"] == 2 and "correct" not in r
    r = answer("q1", ["a"])
    assert r["done"] and r["right"] and r["tries"] == 2
    assert env["lp"].quiz_state["q1"] == {"tries": 2, "right": True}


def test_multi_needs_exact_set(env):
    env["c"] = course(attempts=0)
    assert not answer("q2", ["x"])["right"]
    assert not answer("q2", ["x", "y", "z"])["right"]
    assert answer("q2", ["y", "x"])["right"]


def test_unknown_block_404(env):
    with pytest.raises(HTTPException) as e:
        answer("t1", ["a"])
    assert e.value.status_code == 404


def test_completed_lesson_rejects(env):
    env["lp"] = progress(status="completed")
    with pytest.raises(HTTPException) as e:
        answer("q1", ["a"])
    assert e.value.status_code == 409


def test_staff_preview_not_saved(env):
    r = answer("q1", ["b"], preview=True, role="manager")
    assert r["done"] and r["correct"] == ["a"]
    assert env["lp"].quiz_state is None


def test_promoter_preview_flag_ignored(env):
    answer("q1", ["b"], preview=True, role="promoter")
    assert env["lp"].quiz_state == {"q1": {"tries": 1, "right": False}}


# ── итог урока и баллы ───────────────────────────────────────────────────

@pytest.mark.parametrize("state,expected", [
    (None, (0, 2)),                                                    # не отвечал — неверно
    ({"q1": {"tries": 1, "right": True}}, (1, 2)),
    ({"q1": {"tries": 2, "right": True}, "q2": {"tries": 1, "right": True}}, (2, 2)),
    ({"q1": {"tries": 1, "right": False}, "q2": {"tries": 3, "right": False}}, (0, 2)),
])
def test_grade_quizzes(state, expected):
    assert lc._grade_quizzes(lesson(), progress(state)) == expected


def test_grade_no_quizzes():
    assert lc._grade_quizzes(NS(blocks=[BLOCKS[0]]), progress()) is None


class SumDB:
    def __init__(self, right, total):
        self.r = (right, total)

    def execute(self, *_):
        return NS(one=lambda: self.r)


@pytest.mark.parametrize("right,total,points,expected", [
    (0, 0, 25, 25),    # вопросов нет — полные баллы
    (0, 10, 25, 0),    # всё неверно
    (6, 10, 25, 15),
    (10, 10, 25, 25),
    (1, 3, 10, 3),
])
def test_course_points(right, total, points, expected):
    assert lc._course_points(SumDB(right, total), course(points=points), 1) == expected


# ── выданные попытки («Дать попытку» в отчёте) ───────────────────────────

def test_extra_quiz_attempt_reopens_question(env):
    answer("q1", ["b"])  # одна попытка — вопрос закрыт
    st = env["lp"].quiz_state
    st["q1"] = {**st["q1"], "extra": 1}
    r = answer("q1", ["a"])
    assert r["done"] and r["right"] and env["lp"].quiz_state["q1"]["extra"] == 1


def test_max_attempts_with_extra():
    form = NS(settings={"max_attempts": 1})
    assert lc._max_attempts(form, None) == 1
    assert lc._max_attempts(form, progress({"extra_attempts": 2})) == 3
    assert lc._max_attempts(NS(settings={}), progress({"extra_attempts": 2})) == 0  # без лимита
