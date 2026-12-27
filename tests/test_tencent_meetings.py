"""Tencent Meeting integration tests with isolated SQLite, HTTP and a fake provider."""
import io
import json
import subprocess
import threading
import unittest
import zipfile
from unittest.mock import Mock, patch

import test_backend_security as support
from tmeet_client import LoginExpired, MeetingError, MeetingOffline, TMeet, authorization_url, local_time
import tencent_meetings as tm

server = support.server
API = "/api/tencent-meetings"
LINK = "https://meeting.tencent.com/marketplace/tencentmeeting-cli-auth.html?code=sample-private-code"
PRIVATE = {"mode": "keyword", "pattern": "组会", "visibility": "private"}
SUBGROUP = {**PRIVATE, "visibility": "subgroup", "shared_group": "视觉小组"}


def record(file_id="file1", permission="can_view", state="转码完成，可根据录制文件权限进行下一步"):
    return {"state": state, "permission_status": permission, "record_file_id": file_id,
            "url": "https://meeting.tencent.com/recording/sensitive", "duration": "30:00"}


def meeting(sub="first", day=10, records=None, title="视觉组会"):
    return {"subject": title, "meeting_code": "123456789", "meeting_id": "series",
            "sub_meeting_id": sub, "start_time": f"2026-12-{day:02d}T12:00:00Z",
            "end_time": f"2026-12-{day:02d}T20:45:00+08:00",
            "records": [record()] if records is None else records}


class Provider:
    available = True

    def __init__(self):
        self.pages = {"": ([meeting()], "")}
        self.upcoming = Mock(return_value=([], ""))
        self.details = Mock(return_value={})
        self.history = Mock(side_effect=lambda profile, start, end, token: self.pages[token])
        self.minutes = Mock(side_effect=lambda profile, file_id: "纪要正文 " + file_id)
        self.yuanbao_minutes = Mock(side_effect=lambda profile, minute_id: "笔记 " + minute_id)
        self.forget = Mock()
        self.ready = threading.Event()
        self.finish = threading.Event()

    def authorize(self, profile, on_link, on_process):
        on_link(LINK)
        self.ready.set()
        self.finish.wait(3)
        return "account-private-id", "教师的腾讯账号"


class MeetingFixture(support.DatabaseCase):
    def setUp(self):
        super().setUp()
        self.provider = Provider()
        self.service = tm.MeetingService(server.db, self.provider)
        self.enterContext(patch.multiple(server, MEETINGS=self.service, LOGIN_ATTEMPTS={}, PASSWORD_ITERATIONS=1000))
        server.init_db()
        with server.db() as conn:
            conn.execute("UPDATE users SET force_password=0")
            conn.execute("UPDATE users SET extra_roles='[\"admin\"]' WHERE username='zhou'")
            for member, group in (("m1", "视觉小组"), ("m2", "语言小组")):
                conn.execute("UPDATE records SET data_json=json_set(data_json,'$.group',?) WHERE id=?", (group, member))
        self.port = support.start_server(self).server_port
        self.teacher = self.login("teacher")
        self.student = self.login("student")
        self.outside = self.login("zhou")
        self.profile = "1" * 32
        self.done = threading.Event()
        login = self.service._login

        def track_login(*args):
            try:
                login(*args)
            finally:
                self.done.set()

        self.service._login = track_login

    def login(self, username):
        client = support.Client(self.port)
        client.login(username, support.TEACHER_PASSWORD if username == "teacher" else support.STUDENT_PASSWORD)
        return client

    def connect(self, settings=PRIVATE):
        with server.db() as conn:
            conn.execute("INSERT INTO tencent_connections (group_id,teacher_id,profile,account,nickname) "
                         "SELECT group_id,id,?,'account-private-id','教师的腾讯账号' FROM users WHERE username='teacher'",
                         (self.profile,))
        self.teacher.ok(API + "/configure", settings)

    def run_again(self):
        with server.db() as conn:
            conn.execute("UPDATE tencent_connections SET next_run=1")
        self.assertTrue(self.service.run_due())


class MeetingHTTP(MeetingFixture):
    def test_outage_retains_login_and_retries_without_waiting_a_full_interval(self):
        self.connect()
        self.provider.upcoming.side_effect = MeetingOffline()
        self.assertTrue(self.service.run_due())
        state = self.teacher.ok(API)["connection"]
        self.assertEqual(state["status"], "active")
        self.assertIn("平台服务器", state["error"])
        self.assertLessEqual(state["next_run"], tm.time.time() + 300)
        self.provider.history.assert_not_called()
        self.provider.forget.assert_not_called()
        self.provider.upcoming.side_effect = None
        self.run_again()
        self.assertEqual(self.teacher.ok(API)["connection"]["error"], "")

    def test_grouping_is_independent_of_sharing_and_survives_sync(self):
        self.connect({**PRIVATE, "mode": "all"})
        self.provider.pages[""] = ([meeting(title="医学 视觉组第七次例会")], "")
        self.assertTrue(self.service.run_due())
        item, = self.teacher.ok(API)["events"]
        self.assertEqual(item["meeting_group"], "sub:医学视觉组")
        self.assertEqual(self.teacher.ok(API + "/browse", {})["items"][0]["meeting_group"], item["meeting_group"])
        url = API + "/classify"
        body = dict(id=item["id"], version=item["_version"], group_override="all")
        self.assertEqual(self.student.post(url, body)[0], 403)
        self.assertEqual(self.teacher.post(url, dict(body, group_override="sub:其他空间组"))[0], 400)
        self.teacher.ok(url, body)
        self.assertEqual(self.teacher.post(url, body)[0], 409)
        self.run_again()
        updated, = self.teacher.ok(API)["events"]
        self.assertEqual((updated["meeting_group"], updated["audience"]), ("all", "仅自己"))
        self.assertEqual(self.student.ok(API)["events"], [])
        self.teacher.ok(url, dict(body, version=updated["_version"], group_override=""))
        self.assertEqual(self.teacher.ok(API)["events"][0]["meeting_group"], "sub:医学视觉组")
        names = {"医学视觉组", "医学语言组", "自定义组"}
        for title, expected in [("全体组会", "all"), ("组会", "unknown"), ("自定义组周会", "sub:自定义组"),
                                ("语言组例会", "sub:医学语言组"), ("医学视觉组和医学语言组", "unknown"),
                                ("医学视觉组与语言组", "unknown")]:
            self.assertEqual(tm.meeting_group(title, names), expected)

    def test_picker_expiry_and_renewal_keep_settings_and_shared_minutes(self):
        self.connect({**SUBGROUP, "interval_minutes": 30})
        self.assertTrue(self.service.run_due())
        original = self.student.ok(API)["events"]
        self.assertEqual(len(original), 1)
        self.provider.upcoming.side_effect = LoginExpired()
        status, data = self.teacher.post(API + "/browse", {})
        self.assertEqual((status, data["code"]), (409, "tencent_login_required"))
        self.assertEqual(self.teacher.ok(API)["connection"]["status"], "expired")
        self.assertFalse(self.service.run_due())
        self.assertEqual(self.student.post(API + "/renew", {})[0], 403)
        self.teacher.ok(API + "/renew", {})
        self.assertTrue(self.provider.ready.wait(2))
        other = self.login("teacher")
        self.assertNotIn("auth_url", other.ok(API)["connection"])
        self.assertEqual(other.post(API + "/cancel", {})[0], 403)
        self.assertEqual(other.post(API + "/disconnect", {})[0], 409)
        self.assertEqual(self.teacher.ok(API)["connection"]["auth_url"], LINK)
        self.provider.finish.set()
        self.assertTrue(self.done.wait(2))
        state = self.teacher.ok(API)["connection"]
        self.assertEqual((state["status"], state["interval_minutes"], state["shared_group"]),
                         ("active", 30, SUBGROUP["shared_group"]))
        self.assertEqual(self.student.ok(API)["events"], original)
        self.provider.forget.assert_called_once_with(self.profile)
        self.provider.upcoming.side_effect = None
        self.assertTrue(self.service.run_due())
        self.assertTrue(self.teacher.ok(API + "/browse", {})["items"])

    def test_startup_and_cancel_keep_original_binding(self):
        self.connect()
        self.provider.needs_login = Mock(return_value=True)
        self.service._check_logins()
        self.assertEqual(self.teacher.ok(API)["connection"]["status"], "expired")
        self.teacher.ok(API + "/renew", {})
        self.assertTrue(self.provider.ready.wait(2))
        self.teacher.ok(API + "/cancel", {})
        self.provider.finish.set()
        self.assertTrue(self.done.wait(2))
        self.assertEqual(self.teacher.ok(API)["connection"]["status"], "expired")
        self.assertEqual(self.teacher.post(API + "/cancel", {})[0], 409)
        self.provider.authorize = Mock(return_value=("different", "其他账号"))
        self.done.clear()
        self.teacher.ok(API + "/renew", {})
        self.assertTrue(self.done.wait(2))
        self.assertIn("原腾讯会议账号", self.teacher.ok(API)["connection"]["error"])
        with server.db() as conn:
            row = conn.execute("SELECT profile, expired, mode FROM tencent_connections").fetchone()
            self.assertEqual(tuple(row), (self.profile, 1, PRIVATE["mode"]))

    def test_oauth_link_bound_to_one_session_needs_scope_before_sync(self):
        other_session = self.login("teacher")
        self.teacher.ok(API + "/connect", {})
        self.assertTrue(self.provider.ready.wait(2))
        self.assertEqual(self.teacher.ok(API)["connection"]["auth_url"], LINK)
        self.assertNotIn("auth_url", other_session.ok(API)["connection"])
        self.assertNotIn("connection", self.student.ok(API))
        self.assertEqual(self.teacher.post(API + "/connect", {})[0], 400)
        self.provider.finish.set()
        self.assertTrue(self.done.wait(2))
        view = self.teacher.ok(API)
        self.assertEqual(view["connection"]["status"], "connected")
        self.assertNotIn("account-private-id", str(view))
        self.assertNotIn("auth_url", str(view))
        self.assertFalse(self.service.run_due())
        self.provider.history.assert_not_called()
        self.teacher.ok(API + "/configure", PRIVATE)
        self.assertTrue(self.service.run_due())
        self.assertFalse(self.service.run_due())
        self.assertEqual(len(self.teacher.ok(API)["events"]), 1)
        self.assertEqual(self.teacher.post(API + "/sync", {})[0], 400)
        self.assertEqual(self.student.ok(API)["events"], [])

    def test_cancel_or_logout_during_authorization_cannot_bind(self):
        self.teacher.ok(API + "/connect", {})
        self.assertTrue(self.provider.ready.wait(2))
        self.teacher.ok("/api/logout", {})
        self.provider.finish.set()
        self.assertTrue(self.done.wait(2))
        self.provider.forget.assert_called_once()
        self.assertEqual(self.login("teacher").ok(API)["connection"]["status"], "disconnected")
        self.assertFalse(self.service.run_due())

    def test_member_access_is_checked_again_for_detail_and_export(self):
        self.connect(SUBGROUP)
        self.assertTrue(self.service.run_due())
        data = self.student.ok(API)
        item, = data["events"]
        self.assertFalse(item["mine"])
        self.assertEqual((item["date"], item["time"], item["duration"]), ("2026-12-10", "20:00", 45))
        detail = API + "/" + item["id"]
        self.assertEqual(self.student.ok(detail)["minutes"], ["纪要正文 file1"])
        for secret in ("file1", "纪要正文", "account-private-id", "123456789", "sensitive", "教师的腾讯账号"):
            self.assertNotIn(secret, str(data))
        self.assertEqual(self.outside.ok(API), {"events": []})
        self.assertEqual(self.outside.request(detail)[0], 404)
        for path in ("/api/state", "/api/workbench"):
            self.assertNotIn("视觉组会", str(self.teacher.ok(path)))
        self.assertEqual(self.teacher.post("/api/records/events/" + item["id"], {"title": "越权修改"}, "PUT")[0], 404)
        second = self.teacher.ok("/api/workspaces", {"label": "独立空间", "current_label": "原始空间"})
        headers = {"X-Workspace-ID": str(second["id"])}
        self.assertEqual(self.teacher.ok(API, headers=headers)["events"], [])
        self.assertEqual(self.teacher.request(detail, headers=headers)[0], 404)
        with server.db() as conn:
            conn.execute("UPDATE records SET data_json=json_set(data_json,'$.group','语言小组') WHERE id='m1'")
        self.assertEqual(self.student.request(detail)[0], 404)
        root = self.path.parent / "backups"
        backup = server.platform_admin.create_manual_backup(self.path, server.ATTACHMENTS_DIR, root)
        archive, _ = server.platform_admin.build_sanitized_backup_zip(root, backup["id"])
        with zipfile.ZipFile(io.BytesIO(archive)) as zf:
            self.assertNotIn(b"account-private-id", zf.read("zhixing.db"))
            self.assertNotIn("纪要正文".encode(), zf.read("zhixing.db"))
        self.assertEqual(self.teacher.ok(detail)["minutes"], ["纪要正文 file1"])

    def test_only_teachers_can_select_valid_scopes(self):
        for actor in (self.student, self.outside):
            for action in ("connect", "configure", "disconnect", "sync", "remove"):
                self.assertEqual(actor.post(API + "/" + action, SUBGROUP)[0], 403)
        self.assertEqual(self.teacher.post(API + "/connect", {}, headers={"X-CSRF-Token": "bad"})[0], 403)
        self.connect()
        for invalid in ({"mode": "all"}, {**SUBGROUP, "shared_group": "不存在"},
                        {**PRIVATE, "mode": "code", "pattern": "abc"}, {**PRIVATE, "pattern": " "},
                        {**PRIVATE, "mode": ["keyword"]}):
            self.assertEqual(self.teacher.post(API + "/configure", invalid)[0], 400)
        self.teacher.ok(API + "/configure", {**PRIVATE, "mode": "code", "pattern": "123-456-789"})
        self.assertTrue(self.service.run_due())
        self.assertEqual(len(self.teacher.ok(API)["events"]), 1)
        self.teacher.ok(API + "/configure", {**PRIVATE, "mode": "code", "pattern": "999 999 999"})
        self.assertTrue(self.service.run_due())
        self.provider.minutes.assert_called_once()

    def test_recurring_pagination_filtering_and_late_minutes_are_idempotent(self):
        self.provider.pages = {
            "": ([meeting(records=[record(state="转码中，不可查看或申请")]),
                  meeting("unrelated", 8, title="其他活动")], "page-two"),
            "page-two": ([meeting("next", 15, [record("part1"), record("part2")])], "")}
        self.connect(SUBGROUP)
        self.assertTrue(self.service.run_due())
        first = self.teacher.ok(API)["events"]
        self.assertEqual([r["minute_status"] for r in first], ["ready", "pending"])
        self.assertEqual(self.teacher.ok(API + "/" + first[0]["id"])["minutes"], ["纪要正文 part1", "纪要正文 part2"])
        self.provider.pages[""][0][0] = meeting()
        self.run_again()
        self.run_again()
        latest = self.teacher.ok(API)["events"]
        self.assertEqual([row["id"] for row in first], [row["id"] for row in latest])
        self.assertEqual([row["minute_status"] for row in latest], ["ready", "ready"])
        self.assertEqual(self.provider.minutes.call_count, 3)
        self.teacher.ok(API + "/remove", {"id": latest[0]["id"]})
        self.run_again()
        self.assertEqual(self.teacher.ok(API)["events"], latest[1:])
        self.assertEqual(self.student.request(API + "/" + latest[0]["id"])[0], 404)

    def test_restrictions_backoff_disconnect_and_change_audience(self):
        self.provider.pages[""] = ([meeting(records=[record(permission="can_apply")]),
                                   meeting("empty", 11, []), meeting("other", 12, title="其他会议")], "")
        self.provider.minutes.side_effect = MeetingError("稍后重试")
        self.connect({**SUBGROUP, "mode": "all", "pattern": ""})
        self.assertTrue(self.service.run_due())
        self.assertEqual([r["minute_status"] for r in self.student.ok(API)["events"]],
                         ["unavailable", "missing", "restricted"])
        self.run_again()
        self.provider.minutes.assert_called_once()
        self.teacher.ok(API + "/configure", PRIVATE)
        self.assertEqual(self.student.ok(API)["events"], [])
        self.assertTrue(self.service.run_due())
        self.teacher.ok(API + "/disconnect", {})
        self.provider.forget.assert_called_once_with(self.profile)
        self.assertEqual(len(self.teacher.ok(API)["events"]), 3)
        self.assertFalse(self.service.run_due())

    def test_restricted_recording_uses_same_occurrence_note_without_duplicates(self):
        raw = meeting(records=[record(permission="can_apply")])
        raw["minutes"] = [{"minute_id": "other", "sub_meeting_id": "next"},
                          {"minute_id": "different", "meeting_id": "other"},
                          {"minute_id": "../invalid"}, {"minute_id": "note"}, {"minute_id": "note"}]
        self.provider.pages[""] = ([raw], "")
        self.connect()
        self.run_again()
        self.run_again()
        self.provider.minutes.assert_not_called()
        self.provider.yuanbao_minutes.assert_called_once_with(self.profile, "note")
        item, = self.teacher.ok(API)["events"]
        self.assertEqual(item["minute_status"], "ready")
        self.assertNotIn("minutes", item)
        detail = API + "/" + item["id"]
        self.assertEqual(self.student.request(detail)[0], 404)
        self.assertEqual(self.teacher.ok(detail)["minute_source"], "yuanbao")
        raw.update(records=[], minutes=[])
        self.run_again()
        self.assertEqual(self.teacher.ok(detail)["minutes"], ["笔记 note"])
        raw.update(records=[record()], minutes=[{"minute_id": "note"}])
        self.run_again()
        updated = self.teacher.ok(detail)
        self.assertEqual((updated["minute_source"], updated["minutes"]), ("record", ["纪要正文 file1"]))
        self.assertEqual(self.teacher.ok(API)["connection"]["with_minutes"], 1)

    def test_cloud_priority_and_quota_skip_unneeded_notes(self):
        first = {**meeting(), "minutes": [{"minute_id": "unused"}]}
        other = {**meeting("next", 9, []), "minutes": [
            {"minute_id": "a", "minute_start_time": "2026-12-09 20:10"},
            {"minute_id": "b", "minute_start_time": "2026-12-09 20:01"}]}
        self.provider.pages[""] = ([first, other], "")
        self.connect()
        self.run_again()
        self.provider.yuanbao_minutes.assert_called_once_with(self.profile, "b")
        cloud, notes = self.teacher.ok(API)["events"]
        self.assertEqual((cloud["minute_status"], notes["minute_status"]), ("ready", "partial"))
        self.run_again()
        detail = self.teacher.ok(API + "/" + notes["id"])
        self.assertEqual(detail["minutes"], ["笔记 b", "笔记 a"])
        self.assertEqual(detail["minute_status"], "ready")
        self.provider.minutes.assert_called_once()
        self.assertEqual(self.provider.yuanbao_minutes.call_count, 2)

    def test_missing_record_text_falls_back_without_connection_error(self):
        raw = {**meeting(), "minutes": [{"minute_id": "note"}]}
        self.provider.pages[""] = ([raw], "")
        self.provider.minutes.side_effect = [MeetingError("稍后重试"), ""]
        self.connect()
        self.run_again()
        first = self.teacher.ok(API)
        self.assertEqual(first["connection"]["error"], "")
        self.assertEqual(first["events"][0]["minute_status"], "ready")
        raw["sub_meeting_id"] = "second"
        raw["minutes"] = [{"minute_id": "second-note"}]
        self.run_again()
        self.assertEqual(self.teacher.ok(API)["connection"]["with_minutes"], 2)
        self.assertEqual(self.provider.yuanbao_minutes.call_count, 2)

    def test_empty_note_backoff_and_removal_during_fetch(self):
        self.provider.pages[""] = ([{**meeting(records=[]), "minutes": [{"minute_id": "empty"}]}], "")
        self.provider.yuanbao_minutes.side_effect = lambda *_: ""
        self.connect()
        self.run_again()
        self.run_again()
        self.provider.yuanbao_minutes.assert_called_once()
        item, = self.teacher.ok(API)["events"]
        self.assertEqual(item["minute_status"], "unavailable")

        def remove(*args):
            self.teacher.ok(API + "/remove", {"id": item["id"]})
            return "不能写回"

        self.provider.yuanbao_minutes.side_effect = remove
        self.provider.pages[""][0][0]["minutes"] = [{"minute_id": "new"}]
        self.run_again()
        self.assertEqual(self.teacher.ok(API)["events"], [])
        with server.db() as conn:
            self.assertEqual(conn.execute("SELECT files_json FROM tencent_events").fetchone()[0], "{}")

    def test_partial_minutes_are_ordered_by_recording_time(self):
        last = {**record("late"), "media_start_time": "2026-12-10T20:25:00+08:00"}
        early = {**record("early", state="转码中"), "media_start_time": "2026-12-10T20:01:00+08:00"}
        self.provider.pages[""] = ([meeting(records=[last, early])], "")
        self.connect()
        self.assertTrue(self.service.run_due())
        event, = self.teacher.ok(API)["events"]
        self.assertEqual(event["minute_status"], "partial")
        early["state"] = "转码完成"
        self.run_again()
        detail = self.teacher.ok(API + "/" + event["id"])
        self.assertEqual(detail["minute_status"], "ready")
        self.assertEqual(detail["minutes"], ["纪要正文 early", "纪要正文 late"])
        self.assertEqual(self.provider.minutes.call_count, 2)
        self.assertEqual(self.teacher.ok(API)["connection"]["with_minutes"], 1)

    def test_import_continues_after_page_cap_and_suppresses_removed_occurrences(self):
        self.provider.pages = {
            "": ([meeting("", 9)], "2"),
            "2": ([meeting("", 10)], "3"),
            "3": ([meeting("", 11)], ""),
        }
        self.connect()
        self.assertTrue(self.service.run_due())
        data = self.teacher.ok(API)
        self.assertTrue(data["connection"]["more"])
        self.assertEqual(len(data["events"]), 2)
        self.run_again()
        self.assertEqual(self.provider.history.call_args.args[-1], "3")
        self.assertEqual(len(self.teacher.ok(API)["events"]), 3)
        self.assertFalse(self.teacher.ok(API)["connection"]["more"])
        self.run_again()
        self.assertEqual(len(self.teacher.ok(API)["events"]), 3)
        self.assertEqual(self.provider.minutes.call_count, 3)

    def test_cleanup_only_for_abandoned_profiles(self):
        self.connect()
        self.provider.profiles = Mock(return_value=[self.profile, "2"*32, "3"*32, "4"*32])
        self.service.running = "2"*32
        self.service.pending[(1, 9)] = {"profile": "3"*32}
        self.service._clear_inactive_profiles()
        self.provider.forget.assert_called_once_with("4"*32)

    def test_inflight_disconnect_discards_minutes_and_stops_new_requests(self):
        def disconnect(*args):
            self.teacher.ok(API + "/disconnect", {})
            return "不应导入"

        self.provider.minutes.side_effect = disconnect
        self.connect(SUBGROUP)
        self.assertTrue(self.service.run_due())
        self.assertEqual(self.student.ok(API)["events"], [])
        item, = self.teacher.ok(API)["events"]
        self.assertEqual(self.teacher.ok(API + "/" + item["id"])["minutes"], [])
        self.provider.forget.assert_called_once_with(self.profile)
        self.assertFalse(self.service.run_due())

    def test_expired_or_disabled_teacher_stops_sync(self):
        self.connect()
        self.provider.history.side_effect = LoginExpired()
        self.assertTrue(self.service.run_due())
        self.assertEqual(self.teacher.ok(API)["connection"]["status"], "expired")
        self.assertFalse(self.service.run_due())
        self.teacher.ok(API + "/disconnect", {})
        self.connect()
        with server.db() as conn:
            conn.execute("UPDATE users SET active=0 WHERE username='teacher'")
        self.assertTrue(self.service.run_due())
        self.provider.history.assert_called_once()
        self.assertFalse(self.service.run_due())


class CliTests(unittest.TestCase):
    def setUp(self):
        self.network = self.enterContext(patch("tmeet_client.http.client.HTTPSConnection"))

    def test_unreachable_auth_host_skips_login_and_refresh(self):
        self.network.return_value.connect.side_effect = TimeoutError()
        client = TMeet("/bin/tmeet", "/unused")
        with patch("subprocess.Popen") as process:
            with self.assertRaisesRegex(MeetingOffline, "平台服务器"):
                client.authorize("1"*32, Mock(), Mock())
            with self.assertRaises(MeetingOffline):
                client.upcoming("1"*32, "")
            process.assert_not_called()
        self.network.return_value.connect.assert_called_once()

    def test_yuanbao_reads_only_requested_summary_fields(self):
        client = TMeet(None, ".")
        note = {"minute_id": "n", "overview": " ", "summary_points": " 要点 ", "todos": ["隐私"]}
        data = {"minutes": [{"minute_id": "wrong", "overview": "其他场次"}, note]}
        with patch.object(client, "_read", return_value=data) as read:
            self.assertEqual(client.yuanbao_minutes("p", "n"), "要点")
            read.assert_called_once_with("p", "minutes", "get", "--minute-id=n", "--overview=true",
                                         "--summary-points=true", "--todos=false")
            note["overview"] = "要点"
            self.assertEqual(client.yuanbao_minutes("p", "n"), "要点")
            note["overview"] = "摘要"
            self.assertEqual(client.yuanbao_minutes("p", "n"), "## 概览\n摘要\n\n## 总结要点\n要点")
            self.assertEqual(client.yuanbao_minutes("p", "missing"), "")
            data["minute_id"] = "wrong"
            self.assertEqual(client.yuanbao_minutes("p", "n"), "")

    def test_cli_confirms_login_status_before_treating_a_hint_as_expiry(self):
        client = TMeet("/bin/tmeet", "/unused")
        with patch.object(client, "_options", return_value={}), patch("subprocess.run") as run:
            hint = subprocess.CompletedProcess([], 1, "", "quota exceeded; try tmeet auth login")
            run.side_effect = [
                hint, subprocess.CompletedProcess([], 0, "Logged in\nAccessToken: expired", ""),
                hint, subprocess.CompletedProcess([], 0, "Not logged in. Please use 'tmeet auth login'", ""),
            ]
            with self.assertRaisesRegex(MeetingError, "额度"):
                client.upcoming("p", "")
            with self.assertRaises(LoginExpired):
                client.upcoming("p", "")

    def test_only_official_links_and_read_commands(self):
        self.assertEqual(authorization_url(LINK), LINK)
        for bad in (LINK.replace("https:", "http:"), LINK.replace(".com", ".com.example"),
                    LINK.replace(".com", ".com@localhost"), LINK + "&redirect=bad", "javascript:alert(1)"):
            self.assertFalse(authorization_url(bad))
        client = TMeet("/bin/tmeet", "/unused")
        with patch.object(client, "_options", return_value={}), patch("subprocess.run") as run:
            def response(data):
                return subprocess.CompletedProcess([], 0, json.dumps({"data": data, "_notice": {}}), "")
            run.side_effect = [
                response({"meeting_info_list": [meeting()], "next_page_token": "p2"}),
                response({"meeting_minute": {"minute": " # 会议内容 "}}),
                subprocess.CompletedProcess([], 1, "", "Error: user config is empty, please use 'tmeet auth login'"),
                subprocess.CompletedProcess([], 1, "", "secret string"),
                subprocess.CompletedProcess([], 0, "Logged in", ""),
            ]
            self.assertEqual(client.history("p", local_time(1796000000), local_time(1796500000000), ""),
                             ([meeting()], "p2"))
            self.assertEqual(client.minutes("p", "f"), "# 会议内容")
            with self.assertRaises(LoginExpired):
                client.minutes("p", "f")
            with self.assertRaises(MeetingError) as error:
                client.minutes("p", "f")
            self.assertNotIn("secret", str(error.exception))
            self.assertEqual(run.call_args_list[0].args[0][1:3], ["meeting", "list-ended"])
            self.assertEqual(run.call_args_list[1].args[0][1:6],
                             ["record", "content", "--action", "minutes", "--record-file-id=f"])


if __name__ == "__main__":
    unittest.main()
