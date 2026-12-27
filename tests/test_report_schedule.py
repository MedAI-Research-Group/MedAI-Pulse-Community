"""Submission boundaries, fixed periods, annual resets and real HTTP permissions."""
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler
import unittest
from unittest.mock import patch

import test_backend_security as support

server = support.server
schedule = server.report_schedule


def at(value):
    return datetime.fromisoformat(value).replace(tzinfo=schedule.BEIJING)


class ScheduleRules(unittest.TestCase):
    def test_review_deadline_follows_the_next_week_across_years_and_ignores_this_weeks_extension(self):
        config = schedule.normalize_config(dict(close_day=8, close_time="12:45",
            override=dict(week_start="2026-12-28", opens_at="2027-01-03T10:00:00+08:00",
                          closes_at="2027-01-05T17:23:00+08:00")))
        self.assertEqual(schedule.review_deadline("2026-12-21", config), "2027-01-05T17:23:00+08:00")
        self.assertEqual(schedule.review_deadline("2026-12-28", config), "2027-01-12T12:45:00+08:00")
        for invalid in (None, "", "not-a-date", "2026-12-29"):
            self.assertEqual(schedule.review_deadline(invalid, config), "")

    def test_first_window_and_exact_boundaries(self):
        for value, opened in [("2026-11-08T09:59:59.999999", False),
                              ("2026-11-08T10:00:00", True),
                              ("2026-11-09T00:00:00", True),
                              ("2026-11-09T15:00:00", True),
                              ("2026-11-09T15:00:00.000001", False)]:
            with self.subTest(value=value):
                result = schedule.window(at(value))
                self.assertEqual(result["is_open"], opened)
        first = schedule.window(at("2026-11-04T12:00:00"))
        self.assertEqual((first["report_year"], first["week"], first["week_start"]), (2026, 1, "2026-11-02"))
        self.assertEqual(first["rule_label"], "每周日 10:00 至周一 15:00")
        self.assertFalse(first["is_custom"])
        self.assertEqual(first["opens_at"], "2026-11-08T10:00:00+08:00")
        self.assertEqual(first["closes_at"], "2026-11-09T15:00:00+08:00")
        self.assertEqual([target["week_start"] for target in first["override_targets"]],
                         ["2026-11-02", "2026-11-09"])
        second = schedule.window(at("2026-11-09T15:00:00.000001"))
        self.assertEqual(second["week"], 2)
        self.assertEqual(second["opens_at"], "2026-11-15T10:00:00+08:00")
        self.assertTrue(schedule.window(datetime(2026, 11, 8, 2, tzinfo=timezone.utc))["is_open"])

    def test_december_6_submission_window_restarts_at_week_one(self):
        previous = schedule.window(at("2026-11-30T15:00:00"))
        self.assertEqual((previous["week_start"], previous["week"]), ("2026-11-23", 4))
        first = schedule.window(at("2026-12-05T13:30:00"))
        self.assertEqual((first["week_start"], first["week_end"], first["week"]), ("2026-11-30", "2026-12-06", 1))
        self.assertEqual(first["opens_at"], "2026-12-06T10:00:00+08:00")
        self.assertEqual(first["closes_at"], "2026-12-07T15:00:00+08:00")
        self.assertFalse(first["is_open"])
        self.assertTrue(schedule.window(at("2026-12-06T10:00:00"))["is_open"])
        deadline = schedule.window(at("2026-12-07T15:00:00"))
        self.assertEqual((deadline["week"], deadline["is_open"]), (1, True))
        second = schedule.window(at("2026-12-07T15:00:00.000001"))
        self.assertEqual((second["week_start"], second["week"]), ("2026-12-07", 2))
        self.assertEqual(schedule.number("2026-12-14"), (2026, 3))

    def test_override_targets_recommend_the_nearest_window_after_cutoff(self):
        previous = {
            "week_start": "2026-11-30", "week_end": "2026-12-06", "report_year": 2026, "week": 1,
            "opens_at": "2026-12-06T10:00:00+08:00", "closes_at": "2026-12-07T15:00:00+08:00",
            "default_opens_at": "2026-12-06T10:00:00+08:00", "default_closes_at": "2026-12-07T15:00:00+08:00",
            "max_closes_at": "2026-12-13T09:59:00+08:00", "status": "closed",
            "override_active": False, "recommended": True,
        }
        upcoming = {
            "week_start": "2026-12-07", "week_end": "2026-12-13", "report_year": 2026, "week": 2,
            "opens_at": "2026-12-13T10:00:00+08:00", "closes_at": "2026-12-14T15:00:00+08:00",
            "default_opens_at": "2026-12-13T10:00:00+08:00", "default_closes_at": "2026-12-14T15:00:00+08:00",
            "max_closes_at": "2026-12-20T09:59:00+08:00", "status": "upcoming",
            "override_active": False, "recommended": False,
        }
        monday = schedule.window(at("2026-12-07T16:32"))
        self.assertEqual((monday["week_start"], monday["is_open"]), ("2026-12-07", False))
        self.assertEqual(monday["override_targets"], [previous, upcoming])
        saturday = schedule.window(at("2026-12-12T20:00"))
        self.assertEqual(saturday["override_targets"],
                         [dict(upcoming, recommended=True), dict(previous, recommended=False)])
        before_cutoff = schedule.window(at("2026-12-07T12:00"))
        self.assertEqual(before_cutoff["override_targets"], [dict(previous, status="open"), upcoming])
        limit = datetime.fromisoformat(previous["max_closes_at"])
        self.assertEqual(schedule.window(limit)["override_targets"], saturday["override_targets"])
        after_limit = schedule.window(limit + timedelta(microseconds=1))["override_targets"]
        self.assertEqual([target["week_start"] for target in after_limit], ["2026-12-07", "2026-12-14"])

    def test_override_targets_use_effective_opening_and_floor_the_limit_to_a_minute(self):
        override = {
            "week_start": "2026-12-07",
            "opens_at": "2026-12-07T08:00:45Z",
            "closes_at": "2026-12-14T14:00:00+08:00",
        }
        current = schedule.window(at("2026-12-07T16:32"), {"override": override, "paused": True})
        target, following = current["override_targets"]
        self.assertFalse(current["is_open"])
        self.assertEqual((target["week_start"], target["status"], target["recommended"]), ("2026-12-07", "open", True))
        self.assertEqual((following["week_start"], following["status"], following["recommended"]),
                         ("2026-12-14", "upcoming", False))
        self.assertTrue(target["override_active"])
        self.assertEqual(target["opens_at"], "2026-12-07T16:00:45+08:00")
        self.assertEqual(target["default_opens_at"], "2026-12-13T10:00:00+08:00")
        self.assertEqual(target["max_closes_at"], "2026-12-14T15:59:00+08:00")
        saved = schedule.normalize_config({"override": dict(override, closes_at=target["max_closes_at"])})
        self.assertEqual(saved["override"]["closes_at"], target["max_closes_at"])

    def test_annual_reset_preserves_the_cross_year_reporting_week(self):
        last = schedule.window(at("2027-01-03T10:00:00"))
        self.assertEqual((last["report_year"], last["week"], last["week_start"]), (2026, 5, "2026-12-28"))
        monday = schedule.window(at("2027-01-04T14:00:00"))
        self.assertEqual(monday["week_start"], last["week_start"])
        first = schedule.window(at("2027-01-04T15:00:01"))
        self.assertEqual((first["report_year"], first["week"], first["week_start"]), (2027, 1, "2027-01-04"))
        self.assertEqual(schedule.number("2029-01-01"), (2029, 1))
        # The schedule does not renumber pre-existing ISO history.
        self.assertEqual(schedule.number("2026-10-26"), (2026, 44))

    def test_same_week_and_cross_week_recurring_windows(self):
        weekend = dict(open_day=5, open_time="09:00", close_day=6, close_time="22:00")
        before = schedule.window(at("2026-12-05T08:59:59"), weekend)
        self.assertFalse(before["is_open"])
        self.assertTrue(before["is_custom"])
        self.assertEqual(before["rule_label"], "每周六 09:00 至周日 22:00")
        self.assertTrue(schedule.window(at("2026-12-05T09:00:00"), weekend)["is_open"])
        after = schedule.window(at("2026-12-07T00:00:00"), weekend)
        self.assertEqual((after["week_start"], after["is_open"]), ("2026-12-07", False))

        tuesday = dict(close_day=8, close_time="18:00")
        deadline = at("2026-12-08T18:00:00")
        current = schedule.window(deadline, tuesday)
        self.assertEqual((current["week_start"], current["is_open"]), ("2026-11-30", True))
        self.assertEqual(current["rule_label"], "每周日 10:00 至下周二 18:00")
        after = schedule.window(deadline + timedelta(microseconds=1), tuesday)
        self.assertEqual((after["week_start"], after["is_open"]), ("2026-12-07", False))
        next_monday = schedule.window(at("2026-12-07T09:00:00"), {"open_day": 7, "open_time": "09:00"})
        self.assertEqual((next_monday["week_start"], next_monday["is_open"]), ("2026-11-30", True))


class ScheduleHTTP(support.DatabaseCase):
    def setUp(self):
        super().setUp()
        self.enterContext(patch.multiple(server, PASSWORD_ITERATIONS=10_000, LOGIN_ATTEMPTS={},
                                        REGISTRATION_ATTEMPTS={}, COOKIE_SECURE=False))
        server.init_db()
        with server.db() as conn:
            conn.execute("UPDATE users SET force_password=0")
        self.port = support.start_server(self).server_port
        self.teacher = support.Client(self.port)
        self.student = support.Client(self.port)
        self.teacher_user = self.teacher.login("teacher", support.TEACHER_PASSWORD)
        self.student.login("student", support.STUDENT_PASSWORD)

    def test_server_enforces_window_and_numbering_on_every_write_path(self):
        teacher, student = self.teacher, self.student
        with patch("report_schedule.now", return_value=at("2026-11-08T09:59:59")) as clock:
            draft = student.ok("/api/reports/draft")
            self.assertEqual((draft["week"], draft["week_start"]), (1, "2026-11-02"))
            self.assertFalse(draft["submission_window"]["is_open"])
            self.assertEqual(student.request("/api/reports/draft?week_start=2026-11-09")[0], 403)
            payload = dict(week_start=draft["week_start"], source_version=draft["source_version"],
                           summary="本周实验", task_progress=[dict(id=t["id"], progress=0, note="继续推进") for t in draft["task_progress"]],
                           next_tasks=[dict(title="下周补实验")], week=999, report_year=1999, week_numbering="forged")
            self.assertEqual(student.post("/api/records/reports", payload)[0], 403)
            self.assertEqual(teacher.post("/api/records/reports", dict(week_start=draft["week_start"], summary="too early"))[0], 403)
            clock.return_value = at("2026-11-08T10:00:00")
            self.assertEqual(student.post("/api/records/reports", dict(summary="绕过固定周次", week=999))[0], 400)
            rid = student.ok("/api/records/reports", payload)["id"]
            path = "/api/records/reports/" + rid
            def item():
                return next(r for r in student.ok("/api/state")["reports"] if r["id"] == rid)
            uid = student.ok("/api/me")["user"]["id"]
            self.assertEqual(teacher.post("/api/records/reports", dict(member_user_id=uid, summary="代学生提交"))[0], 403)
            own = teacher.ok("/api/reports/draft")
            own_id = teacher.ok("/api/records/reports", dict(week_start=own["week_start"], source_version=own["source_version"],
                                                        member="伪造的学生姓名", summary="老师本人周报", task_progress=[], next_tasks=[]))["id"]
            teacher_state = teacher.ok("/api/state")
            own_report = next(r for r in teacher_state["reports"] if r["id"] == own_id)
            self.assertEqual(own_report["_member_user_id"], teacher_state["user"]["id"])
            self.assertEqual(own_report["member"], teacher_state["user"]["name"])
            saved = item()
            self.assertEqual((saved["report_year"], saved["week"], saved["week_numbering"]), (2026, 1, schedule.NUMBERING))
            self.assertTrue(saved["_can_edit"])
            self.assertEqual(student.post("/api/records/reports", payload)[0], 409)
            student.ok(path, dict(week=222, report_year=1900, week_numbering="forged", summary="修改进展"), "PUT")
            self.assertEqual((item()["report_year"], item()["week"]), (2026, 1))
            self.assertEqual(student.post(path, dict(week_start="2026-11-09"), "PUT")[0], 403)
            teacher.ok(path, dict(comment="补充实验", revision_requested=True), "PUT")
            clock.return_value = at("2026-11-09T15:00:00")
            self.assertEqual(student.ok("/api/reports/draft")["existing_id"], rid)
            student.ok(path, dict(summary="截止前修改"), "PUT")
            student.ok("/api/reports/" + rid + "/resubmit", {})
            clock.return_value += timedelta(microseconds=1)
            self.assertFalse(item()["_can_edit"])
            self.assertEqual(student.post(path, dict(summary="超时修改"), "PUT")[0], 403)
            self.assertEqual(student.request(path, "DELETE")[0], 403)
            self.assertEqual(student.post("/api/records/reports", payload)[0], 403)
            teacher.ok(path, dict(comment="老师随时批阅", revision_requested=True, deadline="2026-11-08"), "PUT")
            self.assertEqual(student.post("/api/reports/" + rid + "/resubmit", {})[0], 403)
            before = item()
            clock.return_value = at("2026-11-15T10:00:00")
            self.assertEqual(student.post(path, dict(summary="篡改历史"), "PUT")[0], 403)
            second = student.ok("/api/reports/draft")
            self.assertEqual(second["week"], 2)
            self.assertEqual([t["title"] for t in second["task_progress"]][-1], "下周补实验")
            self.assertEqual(item()["comment"], before["comment"])
            clock.return_value = at("2026-12-05T13:30:00")
            banner = teacher.ok("/api/state")["report_schedule"]
            self.assertEqual((banner["week_start"], banner["week"]), ("2026-11-30", 1))
            clock.return_value = at("2026-12-06T10:00:00")
            restarted = student.ok("/api/reports/draft")
            self.assertEqual((restarted["week_start"], restarted["week"]), ("2026-11-30", 1))
            restarted_id = student.ok("/api/records/reports", {
                "week_start": restarted["week_start"],
                "source_version": restarted["source_version"],
                "summary": "新一轮第 1 周的进展",
                "task_progress": [
                    {"id": task["id"], "progress": 0, "note": "继续推进"}
                    for task in restarted["task_progress"]
                ],
                "next_tasks": [],
            })["id"]
            saved = {r["id"]: r for r in student.ok("/api/state")["reports"]}
            self.assertEqual((saved[restarted_id]["week_start"], saved[restarted_id]["week"]), ("2026-11-30", 1))
            self.assertEqual((saved[rid]["week_start"], saved[rid]["week"]), ("2026-11-02", 1))

    def test_rejects_invalid_settings_and_adjacent_window_overlap(self):
        override = {
            "week_start": "2026-11-30",
            "opens_at": "2026-12-06T10:00",
            "closes_at": "2026-12-08T18:00",
        }
        invalid = [
            ({"paused": 1}, "布尔值"),
            ({"pause_note": "长" * 201}, "200"),
            ({"open_day": False}, "整数"),
            ({"open_day": 8}, "整数"),
            ({"close_day": 14}, "整数"),
            ({"close_time": "24:00"}, "HH:MM"),
            ({"open_time": "9:00"}, "HH:MM"),
            ({"close_day": 6, "close_time": "10:00"}, "晚于开放"),
            ({"open_day": 0, "close_time": "10:00"}, "短于 7 天"),
            ({"reset": 1}, "恢复默认"),
        ]
        for changes, error in [
            ({"week_start": "2026-12-01"}, "周一日期"),
            ({"week_start": "2026-10-26"}, "周一日期"),
            ({"opens_at": "2026-12-06"}, "ISO"),
            ({"opens_at": "2026-11-30T00:00Z", "closes_at": "2026-12-06T10:00"}, "上一期"),
            ({"opens_at": "2026-11-29T23:59"}, "不能早于"),
            ({"closes_at": "2026-12-06T10:00"}, "晚于临时开放"),
            ({"closes_at": "2026-12-13T10:00"}, "短于 7 天"),
            ({"opens_at": "2026-12-07T10:00", "closes_at": "2026-12-13T10:00"}, "下一期"),
        ]:
            invalid.append(({"override": {**override, **changes}}, error))
        for payload, error in invalid:
            with self.subTest(payload=payload):
                status, body = self.teacher.post("/api/report-schedule", payload, "PUT")
                self.assertEqual(status, 400, body)
                self.assertIn(error, body["error"])
        self.assertEqual(self.teacher.ok("/api/state")["report_schedule"]["config"], schedule.DEFAULT_CONFIG)
        with server.db() as conn:
            self.assertIsNone(conn.execute("SELECT 1 FROM audit_log WHERE action='update_report_schedule'").fetchone())

    def test_override_expires_at_the_inclusive_close_and_reset_clears_settings(self):
        with patch.object(schedule, "now", return_value=at("2026-12-06T08:00")) as clock:
            saved = self.teacher.ok("/api/report-schedule", {
                "override": {
                    "week_start": "2026-11-30",
                    "opens_at": "2026-12-06T00:00:00Z",
                    "closes_at": "2026-12-08T18:00",
                },
            }, "PUT")["report_schedule"]
            self.assertTrue(saved["override_active"])
            self.assertTrue(saved["is_open"])
            self.assertEqual(saved["opens_at"], "2026-12-06T08:00:00+08:00")
            self.assertEqual(saved["closes_at"], "2026-12-08T18:00:00+08:00")
            clock.return_value = at("2026-12-08T18:00")
            closing = self.student.ok("/api/reports/draft")["submission_window"]
            self.assertEqual((closing["week_start"], closing["override_active"], closing["is_open"]),
                             ("2026-11-30", True, True))
            clock.return_value += timedelta(microseconds=1)
            following = self.student.ok("/api/reports/draft")["submission_window"]
            self.assertEqual((following["week_start"], following["override_active"], following["is_custom"]),
                             ("2026-12-07", False, False))
            self.assertEqual(following["opens_at"], "2026-12-13T10:00:00+08:00")
            self.teacher.ok("/api/report-schedule", {"paused": True, "pause_note": "维护"}, "PUT")
            reset = self.teacher.ok("/api/report-schedule", {"reset": True}, "PUT")["report_schedule"]
            self.assertEqual(reset["config"], schedule.DEFAULT_CONFIG)
            self.assertEqual(reset["rule_label"], "每周日 10:00 至周一 15:00")
            self.assertEqual(self.student.ok("/api/state")["report_schedule"], reset)

    def test_managers_reopen_a_just_closed_week_for_late_submissions(self):
        teacher, reviewed_student = self.teacher, self.student
        late_student = support.Client(self.port)
        late_account = late_student.login("zhou", support.STUDENT_PASSWORD)
        admin = support.Client(self.port)
        admin_account = admin.login("chen", support.STUDENT_PASSWORD)
        teacher.ok(f"/api/accounts/{admin_account['id']}", {"extra_roles": ["admin"]}, "PUT")
        week = "2026-11-30"
        schedule_path = "/api/report-schedule"
        draft_path = f"/api/reports/draft?week_start={week}"
        override = {
            "week_start": week,
            "opens_at": "2026-12-06T09:30:00+08:00",
            "closes_at": "2026-12-07T22:00:00+08:00",
        }

        def submission(client, summary):
            draft = client.ok(draft_path)
            self.assertEqual((draft["week_start"], draft["week"]), (week, 1))
            self.assertTrue(draft["submission_window"]["is_open"])
            return {"week_start": week, "source_version": draft["source_version"], "summary": summary,
                    "task_progress": [dict(task, progress=task["previous_progress"]) for task in draft["task_progress"]]}

        with patch.object(schedule, "now", return_value=at("2026-12-06T12:00")) as clock:
            recurring = teacher.ok(schedule_path, {"open_time": "09:30", "pause_note": "假期安排"},
                                   "PUT")["report_schedule"]["config"]
            reviewed_id = reviewed_student.ok("/api/records/reports", submission(reviewed_student, "按时提交"))["id"]
            reviewed_path = f"/api/records/reports/{reviewed_id}"
            teacher.ok(reviewed_path, {"comment": "已完成批阅"}, "PUT")

            clock.return_value = at("2026-12-07T16:32")
            before_extension = late_student.ok("/api/reports/draft")["submission_window"]
            self.assertEqual((before_extension["week_start"], before_extension["is_open"]), ("2026-12-07", False))
            self.assertEqual(late_student.request(draft_path)[0], 403)
            self.assertEqual(late_student.post(schedule_path, {"override": override}, "PUT")[0], 403)
            overlapping = dict(override, opens_at="2026-12-06T10:00+08:00", closes_at="2026-12-13T09:30+08:00")
            status, body = teacher.post(schedule_path, {"override": overlapping}, "PUT")
            self.assertEqual(status, 400, body)
            self.assertIn("下一期", body["error"])

            extended = admin.ok(schedule_path, {"override": override}, "PUT")["report_schedule"]
            self.assertEqual((extended["week_start"], extended["is_open"], extended["override_active"]), (week, True, True))
            self.assertEqual(extended["closes_at"], override["closes_at"])
            self.assertEqual(extended["config"], dict(recurring, override=override))
            preview = "/api/reports/compute-weekly?week_start=" + week
            calls = []

            class Unavailable(BaseHTTPRequestHandler):
                def do_POST(self):
                    self.rfile.read(int(self.headers["Content-Length"]))
                    calls.append(self.path)
                    self.send_error(503)

                def log_message(self, *args):
                    pass

            url = f"http://127.0.0.1:{support.start_server(self, handler=Unavailable).server_port}"
            with patch.multiple(server, COMPUTE_URL=url, COMPUTE_INTERNAL_URL=url, COMPUTE_SSO_SECRET="x"*32):
                self.assertEqual(late_student.request(preview)[0], 503)
                status, body = late_student.post("/api/records/reports", submission(late_student, "补交第一周周报"))
                self.assertEqual(calls, ["/base/sso/weekly-summary"])
            self.assertEqual(status, 200, body)
            late_id = body["id"]
            late_report = next(report for report in late_student.ok("/api/state")["reports"] if report["id"] == late_id)
            self.assertEqual((late_report["week_start"], late_report["week"], late_report["_can_edit"]), (week, 1, True))
            self.assertEqual(late_report["summary"], "补交第一周周报")
            reviewed_report = next(report for report in reviewed_student.ok("/api/state")["reports"]
                                   if report["id"] == reviewed_id)
            self.assertEqual((reviewed_report["comment"], reviewed_report["_can_edit"]), ("已完成批阅", False))
            self.assertEqual(reviewed_student.post(reviewed_path, {"summary": "修改已批阅周报"}, "PUT")[0], 403)
            for path in ("/api/state", "/api/export"):
                report_ids = {report["id"] for report in admin.ok(path)["reports"]}
                self.assertTrue({reviewed_id, late_id}.isdisjoint(report_ids))
            self.assertEqual(admin.request(f"{draft_path}&member_id={late_account['id']}")[0], 403)

            cancelled = admin.ok(schedule_path, {"override": None}, "PUT")["report_schedule"]
            self.assertEqual((cancelled["week_start"], cancelled["is_open"], cancelled["override_active"]),
                             ("2026-12-07", False, False))
            self.assertEqual(cancelled["config"], recurring)
            self.assertEqual(late_student.request(draft_path)[0], 403)

            teacher.ok(schedule_path, {"override": override}, "PUT")
            clock.return_value = at("2026-12-07T22:00")
            self.assertEqual(late_student.ok(draft_path)["submission_window"],
                             dict(extended, server_now=clock.return_value.isoformat()))
            clock.return_value += timedelta(microseconds=1)
            following = late_student.ok("/api/reports/draft")["submission_window"]
            self.assertEqual((following["week_start"], following["week"], following["override_active"], following["is_open"]),
                             ("2026-12-07", 2, False, False))

    def test_state_export_draft_and_write_guards_use_the_selected_workspace(self):
        with patch.object(schedule, "now", return_value=at("2026-12-05T09:00")) as clock:
            other_id = self.teacher.ok("/api/workspaces", {"label": "第二工作空间"})["id"]
            other = {"X-Workspace-ID": str(other_id)}
            custom = self.teacher.ok("/api/report-schedule", {
                "open_day": 5, "open_time": "09:00", "close_day": 6, "close_time": "22:00",
            }, "PUT", other)["report_schedule"]
            self.assertTrue(custom["is_open"])
            self.assertEqual(custom["rule_label"], "每周六 09:00 至周日 22:00")
            for path in ("/api/state", "/api/export"):
                self.assertEqual(self.teacher.ok(path, headers=other)["report_schedule"], custom)
                self.assertEqual(self.student.ok(path)["report_schedule"]["config"], schedule.DEFAULT_CONFIG)
            draft = self.teacher.ok("/api/reports/draft", headers=other)
            self.assertEqual(draft["submission_window"], custom)
            self.teacher.ok("/api/records/reports", {
                "week_start": draft["week_start"], "source_version": draft["source_version"], "summary": "自定义开放时间",
            }, headers=other)
            self.assertEqual(self.teacher.post("/api/records/reports", {"week_start": draft["week_start"]})[0], 403)
            self.assertEqual(self.student.post("/api/report-schedule", {"paused": True}, "PUT", other)[0], 403)
            clock.return_value -= timedelta(seconds=1)
            self.assertEqual(self.teacher.post("/api/records/reports", {"week_start": draft["week_start"]},
                                               headers=other),
                             (403, {"error": "当前不在周报提交时间内：每周六 09:00 至周日 22:00（北京时间）"}))
            with server.db() as conn:
                audit = conn.execute("SELECT group_id, user_id, actor_username FROM audit_log "
                                     "WHERE action='update_report_schedule'").fetchone()
            self.assertEqual(tuple(audit), (other_id, self.teacher_user["id"], "teacher"))

    def test_pause_blocks_regular_writes_but_honors_revision_deadline(self):
        teacher, student = self.teacher, self.student
        with patch.object(schedule, "now", return_value=at("2026-12-06T12:00")) as clock:
            draft = student.ok("/api/reports/draft")
            report = {
                "week_start": draft["week_start"], "source_version": draft["source_version"],
                "task_progress": [dict(task, progress=0) for task in draft["task_progress"]],
                "summary": "本周进展",
            }
            rid = student.ok("/api/records/reports", report)["id"]
            path = f"/api/records/reports/{rid}"
            resubmit = f"/api/reports/{rid}/resubmit"
            paused = teacher.ok("/api/report-schedule", {"paused": True, "pause_note": "  假期暂停  "},
                                "PUT")["report_schedule"]
            self.assertEqual((paused["paused"], paused["pause_note"], paused["is_open"]), (True, "假期暂停", False))
            self.assertEqual(student.ok("/api/reports/draft")["submission_window"], paused)
            self.assertFalse(next(r for r in student.ok("/api/state")["reports"] if r["id"] == rid)["_can_edit"])
            for status, response in (
                student.post("/api/records/reports", report),
                teacher.post("/api/records/reports", {"week_start": "2026-12-07"}),
                student.post(path, {"summary": "尝试普通编辑"}, "PUT"),
                student.request(path, "DELETE"),
            ):
                self.assertEqual((status, response["error"]), (403, "当前周报提交已暂停：假期暂停"))
            due = "2026-12-06T14:00:00+08:00"
            teacher.ok(path, {"comment": "补充实验细节", "revision_requested": True, "revision_due_at": due}, "PUT")
            clock.return_value = at("2026-12-06T14:00")
            student.ok(path, {"summary": "修改后的本周进展"}, "PUT")
            self.assertEqual(student.request(path, "DELETE")[0], 403)
            student.ok(resubmit, {})
            teacher.ok(path, {"comment": "再补充实验数据", "revision_requested": True, "revision_due_at": due}, "PUT")
            clock.return_value += timedelta(microseconds=1)
            self.assertEqual(student.post(path, {"summary": "逾期修改"}, "PUT"),
                             (403, {"error": "已超过修改截止时间，请联系导师"}))
            self.assertEqual(student.post(resubmit, {})[0], 403)
            resumed = teacher.ok("/api/report-schedule", {"paused": False}, "PUT")["report_schedule"]
            self.assertTrue(resumed["is_open"])
            self.assertEqual(resumed["pause_note"], "假期暂停")

    def test_expired_override_does_not_block_later_recurring_updates(self):
        with patch.object(schedule, "now", return_value=at("2026-12-06T12:00")) as clock:
            self.teacher.ok("/api/report-schedule", {
                "override": {
                    "week_start": "2026-11-30",
                    "opens_at": "2026-12-06T10:00",
                    "closes_at": "2026-12-08T18:00",
                },
            }, "PUT")
            clock.return_value = at("2026-12-08T18:00:01")
            updated = self.teacher.ok("/api/report-schedule", {
                "open_day": 0,
                "open_time": "08:00",
                "close_day": 6,
                "close_time": "20:00",
            }, "PUT")["report_schedule"]
            self.assertIsNone(updated["config"]["override"])
            self.assertFalse(updated["override_active"])
            self.assertEqual(updated["rule_label"], "每周一 08:00 至周日 20:00")


if __name__ == "__main__":
    unittest.main()
