"""Monthly confirmation through authenticated HTTP, with an isolated Beijing clock."""
import secrets
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from unittest.mock import patch

import test_backend_security as support

server = support.server
API = "/api/monthly-outputs"


class MonthlyHTTP(support.DatabaseCase):
    def setUp(self):
        super().setUp()
        self.enterContext(patch.multiple(server, SESSION_SECONDS=10**9, PASSWORD_ITERATIONS=10000, LOGIN_ATTEMPTS={}))
        self.clock = self.enterContext(patch("report_schedule.now"))
        self.enterContext(patch("monthly_outputs.now", self.clock))
        self.at("2026-12-24T23:59:59")
        self.enterContext(patch.object(server, "now_iso", lambda: self.clock.return_value.astimezone(timezone.utc).isoformat()))
        server.init_db()
        with server.db() as conn:
            conn.execute("UPDATE users SET force_password=0")
        port = support.start_server(self).server_port
        self.teacher = support.Client(port)
        self.student = support.Client(port)
        self.teacher.login("teacher", support.TEACHER_PASSWORD)
        self.uid = self.student.login("student", support.STUDENT_PASSWORD)["id"]

    def at(self, value):
        self.clock.return_value = datetime.fromisoformat(value + "+08:00")

    def test_empty_checklist_still_requires_explicit_confirmation(self):
        self.assertFalse(self.student.ok(API)["open"])
        submit = dict(action="submit", month="2026-12", answer="no")
        self.assertEqual(self.student.post(API, submit)[0], 403)
        self.at("2026-12-25T00:00:00")
        roster = self.teacher.ok(API)["rows"]
        self.assertEqual(len(roster), 5)
        self.assertIn((self.uid, "未确认"), [(p["id"], p["status"]) for p in roster])
        self.assertEqual(self.teacher.post(API, submit)[0], 403)
        self.assertEqual(self.student.post(API, {**submit, "answer": ""})[0], 400)
        self.student.ok(API, submit)
        row = next(p for p in self.teacher.ok(API)["rows"] if p["id"] == self.uid)
        self.assertEqual((row["status"], row["streak"]), ("已确认无新增", 1))
        self.assertFalse(row["late"])

    def test_saved_additions_are_deduplicated_and_become_real_outputs(self):
        self.student.ok("/api/records/outputs", dict(title="已有新档", type="论文", stage="发表"))
        self.at("2026-12-31T23:59:59")
        draft = dict(month="2026-12", action="save", answer="yes", drafts=[
            dict(title="论文暂定名", type="论文", stage="选题", info="初步调研"),
            dict(title="影像工具", type="软著", stage="开发中", info="开发界面")])
        self.student.ok(API, draft)
        saved = self.student.ok(API)["rows"][0]
        self.assertEqual((saved["status"], len(saved["added"]), len(saved["drafts"])), ("部分更新", 1, 2))
        self.assertEqual(self.student.post(API, dict(draft, action="submit", drafts=[]))[0], 400)
        submit = dict(draft, action="submit")
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: self.student.ok(API, submit), range(2)))
        for result in results:
            row = result["rows"][0]
            self.assertEqual((row["status"], len(row["added"]), row["works"]), ("已确认", 3, []))
        own = [o for o in self.student.ok("/api/state")["outputs"] if o["owner_id"] == self.uid]
        self.assertCountEqual([o["title"] for o in own], ["已有新档", "论文暂定名", "影像工具"])
        self.at("2027-01-25T00:00:00")
        january = self.student.ok(API)["rows"][0]
        self.assertEqual((len(january["works"]), january["added"]), (2, []))
        self.assertEqual(self.student.post(API, dict(action="submit", month="2027-01", answer="no"))[0], 400)

    def test_progress_reuse_pause_and_timeline(self):
        ids = [self.student.ok("/api/records/outputs", dict(title=title, stage="撰写"))["id"]
               for title in ("已有进展", "停一停", "审稿中", "写作")]
        self.at("2027-01-03T00:00:00")
        self.student.ok("/api/outputs/" + ids[0] + "/activity", dict(kind="note", content="完成初稿"))
        self.student.ok("/api/records/outputs/" + ids[1], dict(title="只改了题目"), "PUT")
        self.at("2027-01-25T00:00:00")
        data = self.student.ok(API)["rows"][0]
        self.assertEqual([w["info"] for w in data["works"] if w["info"]], ["完成初稿"])
        progress = dict(month="2027-01", action="progress", id=ids[1], mode="暂停推进", info="等待数据")
        self.assertEqual(self.student.post(API, progress)[0], 400)
        self.assertEqual(self.student.post(API, dict(progress, id="o1", resume="2027-02-01"))[0], 403)
        for _ in range(2):
            self.student.ok(API, dict(progress, resume="2027-02-01"))
        self.student.ok(API, dict(progress, id=ids[2], mode="暂无变化"))
        self.student.ok(API, dict(progress, id=ids[3], mode="有新进展", stage="导师审阅", next_action="跟进意见"))
        receipt = self.student.ok(API, dict(action="submit", month="2027-01", answer="no"))["rows"][0]
        self.assertEqual(receipt["status"], "已确认")
        self.assertNotIn("level", receipt)
        self.assertEqual(self.teacher_row()["streak"], 0)
        self.assertIn("2027-02-01", str(receipt["works"]))
        output = next(o for o in self.student.ok("/api/state")["outputs"] if o["id"] == ids[1])
        self.assertEqual(sum("等待数据" in h["content"] for h in output["history"]), 1)
        self.assertEqual(output["stage"], "撰写")
        self.student.ok("/api/records/outputs/" + ids[1], dict(title="确认后又改名"), "PUT")
        self.assertEqual(receipt, self.student.ok(API)["rows"][0])

    def teacher_row(self, month=""):
        result = self.teacher.ok(API + ("?month=" + month if month else ""))
        return next(p for p in result["rows"] if p["id"] == self.uid)

    def test_consecutive_months_break_and_recompute_on_late_submission(self):
        def confirm(month):
            self.student.ok(API, dict(month=month, action="submit", answer="no"))
            return self.teacher_row(month)

        for month, count, level in [("2026-12", 1, ""), ("2027-01", 2, ""), ("2027-02", 3, "yellow"),
                                    ("2027-03", 4, "yellow"), ("2027-04", 5, "red"), ("2027-05", 6, "red")]:
            self.at(month + "-25T00:00:00")
            row = confirm(month)
            self.assertEqual((row["streak"], row["level"], row["since"]), (count, level, "2026-12"))
        self.at("2027-07-25T00:00:00")
        self.assertEqual(confirm("2027-07")["streak"], 1)
        self.assertTrue(confirm("2027-06")["late"])
        july = self.teacher_row()
        self.assertEqual((july["level"], july["streak"]), ("red", 8))
        self.assertEqual([h["month"] for h in july["history"]], ["2027-07", "2027-06", "2027-05"])
        self.at("2027-08-25T00:00:00")
        self.student.ok("/api/records/outputs", dict(title="本月已完成", type="论文", stage="发表"))
        self.assertEqual(confirm("2027-08")["streak"], 0)
        self.at("2028-02-29T23:59:59")
        self.assertEqual(self.student.ok(API)["deadline"], "2028-02-29")
        self.assertFalse(confirm("2028-02")["late"])

    def test_reminders_recheck_recipients_and_close_on_submission(self):
        self.at("2026-12-25T00:00:00")
        def pending():
            with patch("server.datetime", wraps=datetime) as clock:
                clock.now.return_value = self.clock.return_value.astimezone(timezone.utc)
                return [i for i in self.student.ok("/api/workbench")["items"] if i.get("monthly")]
        self.assertEqual(len(pending()), 1)
        before = pending()[0]
        self.assertEqual(before["deadline"], "2026-12-31")
        reminder = dict(month="2026-12", action="remind", ids=[self.uid, self.uid, 99999])
        self.assertEqual(self.student.post(API, reminder)[0], 403)
        self.assertEqual(self.teacher.ok(API, reminder)["sent"], 1)
        after = pending()[0]
        self.assertNotEqual(before["notice"]["id"], after["notice"]["id"])
        self.assertIn("催办", after["title"])
        self.assertEqual(self.teacher.ok(API, reminder)["sent"], 0)
        self.student.ok(API, dict(action="submit", month="2026-12", answer="no"))
        self.assertEqual(pending(), [])
        self.at("2027-01-25T00:00:00")
        self.student.ok(API, dict(action="submit", month="2027-01", answer="no"))
        self.assertEqual(self.teacher.ok(API, dict(reminder, month="2027-01"))["sent"], 0)
        self.assertEqual(self.teacher.post(API, reminder)[0], 403)

    def test_overdue_does_not_block_draft_but_guards_formal_submission(self):
        self.at("2026-12-27T12:00:00")
        self.assertEqual(self.student.ok("/api/reports/draft")["monthly_due"], [])
        self.at("2027-01-03T12:00:00")
        draft = self.student.ok("/api/reports/draft")
        self.assertEqual(draft["monthly_due"], ["2026-12"])
        payload = dict(week_start=draft["week_start"], source_version=draft["source_version"],
                       summary="实验", task_progress=[dict(id=t["id"], progress=0, note="继续")
                                                    for t in draft["task_progress"]], next_tasks=[])
        code, error = self.student.post("/api/records/reports", payload)
        self.assertEqual(code, 403)
        self.assertIn("2026-12", error["error"])
        self.student.ok(API, dict(action="submit", month="2026-12", answer="no"))
        self.assertEqual(self.student.ok("/api/reports/draft")["monthly_due"], [])
        self.student.ok("/api/records/reports", payload)

    def test_rollover_preserves_unsubmitted_checklist_before_new_month_changes(self):
        out = self.student.ok("/api/records/outputs", dict(title="旧标题", stage="撰写"))["id"]
        self.at("2027-01-26T12:00:00")
        self.student.ok(API)
        self.at("2027-02-01T01:00:00")
        self.student.ok("/api/records/outputs/" + out, dict(title="二月标题", stage="发表"), "PUT")
        january = self.student.ok(API + "?month=2027-01")["rows"][0]
        self.assertEqual([w["title"] for w in january["works"]], ["旧标题"])
        self.student.ok(API, dict(action="progress", month="2027-01", id=out, mode="有新进展",
                                  stage="撰写", info="写作中", next_action="投稿"))
        self.student.ok(API, dict(action="submit", month="2027-01", answer="no"))
        entry = next(o for o in self.student.ok("/api/state")["outputs"] if o["id"] == out)
        self.assertEqual((entry["title"], entry["stage"]), ("二月标题", "发表"))

    def test_drafts_private_and_reminders_scoped_to_workspace(self):
        self.at("2026-12-26T10:00:00")
        other = self.teacher.ok("/api/workspaces", {"label": "第二空间"})["id"]
        headers = {"X-Workspace-ID": str(other)}
        draft = dict(title="尚未提交", type="专利", stage="构思", info="整理")
        self.student.ok(API, dict(action="save", month="2026-12", answer="yes", drafts=[draft]))
        self.assertEqual(self.student.request(API, headers=headers)[0], 403)
        self.assertEqual(self.teacher.ok(API, headers=headers)["rows"], [])
        reminder = dict(action="remind", month="2026-12", ids=[self.uid])
        self.assertEqual(self.teacher.ok(API, reminder, headers=headers)["sent"], 0)
        row = next(p for p in self.teacher.ok(API)["rows"] if p["id"] == self.uid)
        self.assertFalse(row["reminded"])
        self.assertFalse(row.get("drafts"))
        self.assertEqual(row["status"], "部分更新")

    def test_open_month_uses_active_roster_and_actual_group_until_confirmed(self):
        self.at("2026-12-26T10:00:00")
        self.student.ok("/api/workbench")
        first = self.teacher.ok(API)["rows"]
        self.teacher.ok("/api/records/members/m1", {"group": "医学视觉组"}, "PUT")
        self.teacher.ok("/api/accounts", dict(username="newstudent", name="新成员", password=secrets.token_urlsafe(18)))
        self.assertEqual(len(self.teacher.ok(API)["rows"]), len(first)+1)
        self.assertEqual(self.student.ok(API)["rows"][0]["group"], "医学视觉组")
        self.student.ok(API, dict(month="2026-12", action="submit", answer="yes", drafts=[
            dict(type="专利", title="影像专利", stage="构思", info="调研")]))
        self.teacher.ok("/api/records/members/m1", {"group": "医学语言组"}, "PUT")
        self.assertEqual(self.student.ok(API)["rows"][0]["group"], "医学视觉组")
        own = next(o for o in self.student.ok("/api/state")["outputs"] if o["title"] == "影像专利")
        self.assertEqual(own["group"], "医学视觉组")
        self.at("2027-01-25T10:00:00")
        self.assertEqual(self.student.ok(API)["rows"][0]["group"], "医学语言组")

    def test_unchanged_stage_with_no_description_cannot_replace_progress(self):
        uid = self.student.ok("/api/records/outputs", dict(title="论文", stage="撰写"))["id"]
        self.at("2027-01-25T12:00:00")
        self.student.ok("/api/outputs/" + uid + "/activity", dict(kind="progress", stage="撰写", content=""))
        self.assertEqual(self.student.ok(API)["rows"][0]["status"], "未确认")
        self.assertEqual(self.student.post(API, dict(action="submit", month="2027-01", answer="no"))[0], 400)

    def test_inactive_accounts_are_not_pending_but_history_remains(self):
        self.at("2026-12-26T12:00:00")
        self.student.ok(API, dict(month="2026-12", action="submit", answer="no"))
        self.at("2027-01-26T12:00:00")
        self.teacher.ok(API)
        self.teacher.ok("/api/accounts/" + str(self.uid), dict(active=False), "PUT")
        self.assertNotIn(self.uid, [p["id"] for p in self.teacher.ok(API)["rows"]])
        december = self.teacher.ok(API + "?month=2026-12")["rows"]
        self.assertIn(self.uid, [p["id"] for p in december])

    def test_completed_old_outputs_have_same_streak_regardless_of_entry_point(self):
        uid = self.student.ok("/api/records/outputs", dict(title="论文", stage="撰写"))["id"]
        self.at("2027-01-25T12:00:00")
        self.student.ok(API, dict(action="progress", month="2027-01", id=uid, mode="有新进展",
                                  stage="发表", info="发表完成", next_action="归档"))
        self.student.ok(API, dict(month="2027-01", action="submit", answer="no"))
        teacher = next(p for p in self.teacher.ok(API)["rows"] if p["id"] == self.uid)
        self.assertEqual(teacher["streak"], 1)


if __name__ == "__main__":
    unittest.main()
