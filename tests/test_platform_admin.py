"""Exercise the platform console over HTTP with isolated databases and backup storage."""
import csv
import hashlib
import io
import json
import os
import sqlite3
import tarfile
import unittest
import zipfile
from contextlib import closing
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import test_backend_security as support

server = support.server


class PlatformAdminTests(support.DatabaseCase):
    def setUp(self):
        super().setUp()
        self.backup_dir = self.path.parent / "snapshots"
        self.enterContext(patch.multiple(
            server, BACKUP_DIR=self.backup_dir, COOKIE_SECURE=False, TRUST_PROXY=False,
            LOGIN_ATTEMPTS={}, PASSWORD_ITERATIONS=10_000,
        ))
        self.enterContext(patch.object(server.platform_admin, "STEPUP_ATTEMPTS", {}))
        server.init_db()
        with server.db() as conn:
            conn.execute("UPDATE users SET force_password=0")
            self.admin_id, self.home_id = conn.execute(
                "SELECT id,group_id FROM users WHERE username='teacher'",
            ).fetchone()
            self.secondary_id = self.add_workspace(conn, "本科生空间", self.admin_id)
            self.other_id = self.add_workspace(conn, "其他课题组")
            self.other_teacher_id = self.add_user(conn, "other.teacher", self.other_id, role="teacher")
            conn.execute("UPDATE research_groups SET owner_user_id=? WHERE id=?",
                         (self.other_teacher_id, self.other_id))
            self.other_student_id = self.add_user(conn, "other.student", self.other_id)
        self.port = support.start_server(self).server_port

    def add_workspace(self, conn, name, owner_id=None):
        return conn.execute(
            "INSERT INTO research_groups(name,owner_user_id,join_code,created_at) VALUES(?,?,?,?)",
            (name, owner_id, server.new_group_code(conn), server.now_iso()),
        ).lastrowid

    def add_user(self, conn, username, group_id, *, role="student", active=True):
        password_hash = conn.execute("SELECT password_hash FROM users WHERE id=?", (self.admin_id,)).fetchone()[0]
        return conn.execute(
            "INSERT INTO users(username,name,role,password_hash,group_id,created_at,force_password,active) "
            "VALUES(?,?,?,?,?,?,0,?)",
            (username, username, role, password_hash, group_id, server.now_iso(), int(active)),
        ).lastrowid

    def login(self, username="teacher", password=support.TEACHER_PASSWORD):
        client = support.Client(self.port)
        client.login(username, password)
        return client

    def test_every_platform_route_rejects_non_admins_and_temporary_passwords(self):
        routes = [
            ("GET", "/overview"), ("GET", "/sessions"), ("GET", "/audit-logs"),
            ("GET", "/audit-logs/export"), ("GET", "/pending-outputs"), ("GET", "/backups"),
            ("POST", "/sessions/revoke"), ("POST", "/pending-outputs/example/bind"),
            ("DELETE", "/pending-outputs/example"), ("POST", "/backups/create"), ("POST", "/backups/download"),
            ("PUT", f"/teachers/{self.other_teacher_id}"),
        ]
        student = self.login("other.student")
        teacher = self.login("other.teacher")
        admin = self.login()
        with server.db() as conn:
            conn.execute("UPDATE users SET force_password=1 WHERE id=?", (self.admin_id,))
        for method, route in routes:
            path = f"/api/platform{route}"
            body = "{}" if method in {"POST", "PUT"} else None
            with self.subTest(method=method, route=route):
                expected = (403, {"error": "仅平台管理员可访问该功能"})
                self.assertEqual(teacher.request(path, method, body), expected)
                self.assertEqual(student.request(path, method, body), expected)
                status, error = admin.request(path, method, body)
                self.assertEqual((status, error["code"]), (403, "force_password_required"))

        with server.db() as conn:
            conn.execute("UPDATE users SET force_password=0 WHERE id=?", (self.admin_id,))
            conn.execute("UPDATE users SET is_platform_admin=1 WHERE id=?", (self.other_student_id,))
        expected = (403, {"error": "仅平台管理员可访问该功能"})
        self.assertEqual(student.request("/api/platform/overview"), expected)
        status, error = admin.post("/api/platform/backups/download", {}, headers={"X-CSRF-Token": ""})
        self.assertEqual((status, error["code"]), (403, "csrf_invalid"))
        revoked = admin.ok("/api/platform/sessions/revoke", {"mode": "user", "user_id": self.admin_id},
                           headers={"X-Workspace-ID": "missing-workspace"})
        self.assertEqual(revoked, {"ok": True, "revoked": 0})
        with server.db() as conn:
            conn.execute("UPDATE users SET active=0 WHERE id=?", (self.admin_id,))
        self.assertEqual(admin.request("/api/platform/overview"), expected)
        self.assertEqual(support.Client(self.port).request("/api/platform/overview")[0], 401)

    def test_overview_counts_workspace_owners_and_masks_configuration(self):
        admin = self.login()
        with patch.multiple(server, SMTP_HOST="smtp.example.test", SMTP_USERNAME="private-mailer",
                            SMTP_PASSWORD="private-smtp-password", SMTP_FROM="sender@example.test"):
            overview = admin.ok("/api/platform/overview", headers={"X-Workspace-ID": "missing-workspace"})
        self.assertEqual(set(overview), {"service", "storage", "metrics", "workspaces", "config", "can_manage_teachers"})
        self.assertIs(overview["can_manage_teachers"], True)
        self.assertEqual(overview["storage"]["integrity"], "ok")
        self.assertEqual(overview["config"]["backup_dir"], str(self.backup_dir))
        self.assertTrue(overview["config"]["smtp_configured"])
        self.assertEqual(overview["config"]["smtp_host"], "***.example.test")
        for secret in ("private-mailer", "private-smtp-password", "sender@example.test", "smtp.example.test"):
            self.assertNotIn(secret, json.dumps(overview))
        workspaces = {row["id"]: row for row in overview["workspaces"]}
        for row in workspaces.values():
            self.assertNotIn("join_code", row)
        self.assertEqual(workspaces[self.home_id]["teacher_count"], 1)
        secondary = workspaces[self.secondary_id]
        self.assertEqual((secondary["active_users"], secondary["teacher_count"], secondary["student_count"]), (1, 1, 0))

    def test_audits_filter_by_beijing_date_and_workspace_in_each_format(self):
        admin = self.login()
        before = "2026-03-09T15:59:59+00:00"
        start = "2026-03-09T16:00:00+00:00"
        end = "2026-03-10T15:59:59+00:00"
        after = "2026-03-10T16:00:00+00:00"
        rows = [
            (self.admin_id, self.secondary_id, "post", "=CMD()", start),
            (self.admin_id, self.secondary_id, "put", "own-secondary-put", start),
            (self.admin_id, self.home_id, "delete", "own-home-delete", end),
            (self.admin_id, None, "platform_create_backup", "backup-global", end),
            (self.other_teacher_id, self.other_id, "login", "other-login", end),
            (self.other_teacher_id, self.other_id, "create_account", "other-account", end),
            (self.other_teacher_id, self.other_id, "approve_student_registration", "other-approval", end),
            (self.other_teacher_id, self.other_id, "post", "other-post", start),
            (self.other_teacher_id, self.other_id, "put", "other-put", start),
            (self.other_teacher_id, self.other_id, "delete", "other-delete", start),
            (self.other_teacher_id, self.other_id, "platform_bind_pending_output", "other-bind", start),
            (self.other_teacher_id, self.other_id, "platform_dismiss_pending_output", "other-dismiss", start),
            (None, None, "delete", "unscoped-delete", start),
            (None, None, "output_owner_reassignment", "unscoped-output", start),
            (self.admin_id, self.secondary_id, "post", "too-early", before),
            (self.admin_id, self.secondary_id, "post", "too-late", after),
        ]
        with server.db() as conn:
            conn.executemany("INSERT INTO audit_log(user_id,group_id,action,target,created_at) VALUES(?,?,?,?,?)", rows)

        url = "/api/platform/audit-logs"
        query = "from=2026-03-10&to=2026-03-10"
        result = admin.ok(f"{url}?{query}")
        targets = {row[3] for row in rows[:7]}
        self.assertEqual(result["total"], len(targets))
        self.assertEqual({row["target"] for row in result["items"]}, targets)
        self.assertNotIn("platform_bind_pending_output", result["actions"])
        self.assertNotIn("output_owner_reassignment", result["actions"])
        self.assertEqual(admin.ok(f"{url}?{query}&category=records")["total"], 3)
        self.assertEqual(admin.ok(f"{url}?{query}&action=delete&q=own-home")["total"], 1)
        self.assertEqual(admin.ok(f"{url}?{query}&page=2&page_size=3")["items"], result["items"][3:6])
        self.assertEqual(admin.ok(f"{url}?{query}&page=0&page_size=200")["page_size"], 100)
        self.assertEqual(admin.ok(f"{url}?{query}&page_size=-1")["page_size"], 1)
        self.assertEqual(admin.ok(f"{url}?{query}&page=999999999999999999999")["items"], [])
        self.assertEqual(admin.request(f"{url}?from=2026-02-30")[0], 400)

        for format_, mime in (("json", "application/json"), ("csv", "text/csv; charset=utf-8")):
            export = f"{url}/export?{query}&page=2&page_size=1&format={format_}"
            status, data, headers = admin.request(export, raw=True)
            self.assertEqual(status, 200)
            self.assertEqual(headers["Content-Type"], mime)
            self.assertEqual(headers["Cache-Control"], "private, no-store")
            self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
            self.assertIn(f"filename*=UTF-8''zhixing-audit-logs.{format_}", headers["Content-Disposition"])
            if format_ == "json":
                body = json.loads(data)
                self.assertEqual(set(body), {"items", "total", "truncated"})
                self.assertEqual(body["total"], len(targets))
                self.assertFalse(body["truncated"])
                self.assertEqual({row["target"] for row in body["items"]}, targets)
            else:
                self.assertTrue(data.startswith(b"\xef\xbb\xbf"))
                reader = csv.DictReader(io.StringIO(data.decode("utf-8-sig")))
                self.assertEqual({row["目标"] for row in reader}, targets - {"=CMD()"} | {"'=CMD()"})
        self.assertEqual(admin.request(f"{url}/export?format=xml")[0], 400)
        exported = admin.ok(f"{url}?action=platform_export_audit_logs")["items"]
        self.assertEqual(len(exported), 2)
        self.assertTrue(all(row["group_id"] is None and row["client_ip"] == "127.0.0.1" for row in exported))

    def test_audit_export_caps_rows_and_retains_filtered_total(self):
        admin = self.login()
        now = server.now_iso()
        with server.db() as conn:
            conn.executemany("INSERT INTO audit_log(user_id,group_id,action,target,created_at) VALUES(?,?,'post',?,?)",
                             ((self.admin_id, self.home_id, f"capped-{index}", now) for index in range(10_003)))
        url = "/api/platform/audit-logs/export?action=post&q=capped-"
        exported = admin.ok(f"{url}&format=json")
        self.assertEqual(exported["total"], 10_003)
        self.assertTrue(exported["truncated"])
        self.assertEqual(len(exported["items"]), 10_000)
        self.assertEqual(exported["items"][0]["target"], "capped-10002")
        self.assertEqual(exported["items"][-1]["target"], "capped-3")
        status, data, _ = admin.request(f"{url}&format=csv", raw=True)
        self.assertEqual(status, 200)
        self.assertEqual(sum(1 for _ in csv.DictReader(io.StringIO(data.decode("utf-8-sig")))), 10_000)

    def test_audits_capture_workspace_and_actor_at_time_of_request(self):
        admin = self.login()
        other = self.login("other.teacher")
        workspace = {"X-Workspace-ID": str(self.secondary_id)}
        updated = admin.ok("/api/profile", {"name": "改名后老师"}, "PUT", headers=workspace)
        self.assertEqual(updated["user"]["name"], "改名后老师")
        own = admin.ok("/api/records/projects", {"name": "次级空间项目"}, headers=workspace)["id"]
        private = other.ok("/api/records/projects", {"name": "其他空间项目"})["id"]
        other.ok(f"/api/records/projects/{private}", {"name": "改名后项目"}, "PUT")
        other.ok(f"/api/records/projects/{private}", method="DELETE")
        query = "/api/platform/audit-logs"
        login, = (row for row in admin.ok(f"{query}?action=login")["items"] if row["user_id"] == self.admin_id)
        profile, = admin.ok(f"{query}?action=update_profile")["items"]
        project, = admin.ok(f"{query}?q={own}")["items"]
        self.assertEqual((login["group_id"], profile["group_id"], project["group_id"]),
                         (self.home_id, self.home_id, self.secondary_id))
        self.assertNotEqual(login["actor_name"], profile["actor_name"])
        self.assertEqual(profile["actor_name"], "改名后老师")
        self.assertEqual(project["client_ip"], "127.0.0.1")
        self.assertEqual(admin.ok(f"{query}?q={private}")["total"], 0)

    def test_existing_teacher_governance_endpoints_log_platform_events(self):
        admin = self.login()
        normal_teacher = self.login("other.teacher")
        with server.db() as conn:
            ids = []
            for username in ("approve.teacher", "reject.teacher"):
                ids.append(conn.execute(
                    "INSERT INTO teacher_registrations(username,name,password_hash,created_at) VALUES(?,?,?,?)",
                    (username, username, "unused", server.now_iso()),
                ).lastrowid)
        for registration_id, action in zip(ids, ("approve", "reject")):
            url = f"/api/teacher-registrations/{registration_id}/{action}"
            self.assertEqual(normal_teacher.post(url, {})[0], 403)
            self.assertEqual(admin.ok(url, {}), {"ok": True})
        self.assertEqual(admin.ok(f"/api/platform/teachers/{self.other_teacher_id}", {"active": False}, "PUT",
                                  headers={"X-Workspace-ID": "unknown"}), {"ok": True})
        self.assertIsNone(normal_teacher.ok("/api/me")["user"])
        for action in ("approve_teacher_registration", "reject_teacher_registration", "platform_update_teacher"):
            audit, = admin.ok(f"/api/platform/audit-logs?action={action}")["items"]
            self.assertIsNone(audit["group_id"])

    def test_session_summary_and_five_minute_activity_threshold(self):
        admin = support.Client(self.port)
        other = self.login("other.student")
        user_agent = "Mozilla (Windows) Chrome/130.0\x01 " + "x" * 280
        status, login = admin.post("/api/login", {"username": "teacher", "password": support.TEACHER_PASSWORD},
                                   headers={"User-Agent": user_agent})
        self.assertEqual(status, 200)
        admin.csrf = login["csrf"]
        url = "/api/platform/sessions"
        sessions = admin.ok(url)
        self.assertEqual(set(sessions), {"current_session_id", "items"})
        self.assertEqual(len(sessions["items"]), 2)
        current_id = sessions["current_session_id"]
        self.assertRegex(current_id, r"^[0-9a-f]{16}$")
        current, = (row for row in sessions["items"] if row["is_current"])
        self.assertEqual(current["session_id"], current_id)
        self.assertEqual(current["device_summary"], "Chrome · Windows")
        self.assertEqual(current["client_ip"], "127.0.0.1")
        self.assertEqual(len(current["user_agent"]), 160)
        self.assertNotIn("\x01", current["user_agent"])
        self.assertNotIn("token_hash", json.dumps(sessions))
        self.assertNotIn("csrf_token", json.dumps(sessions))
        self.assertNotIn(admin.csrf, json.dumps(sessions))
        with server.db() as conn:
            stored_user_agent = conn.execute("SELECT user_agent FROM sessions WHERE session_id=?", (current_id,)).fetchone()[0]
        self.assertEqual(len(stored_user_agent), 256)
        self.assertEqual(admin.ok(f"{url}?user_id={self.other_student_id}")["items"][0]["user_id"], self.other_student_id)
        self.assertEqual(admin.request(f"{url}?user_id=invalid")[0], 400)

        created = datetime.fromisoformat(current["created_at"])
        self.assertEqual(current["last_seen_at"], created.isoformat())
        with server.db() as writer:
            writer.execute("BEGIN IMMEDIATE")
            with patch.object(server, "now_iso", return_value=(created + timedelta(seconds=300)).isoformat()):
                row, = admin.ok(f"{url}?user_id={self.admin_id}")["items"]
                self.assertEqual(row["last_seen_at"], created.isoformat())
        for elapsed, expected in ((299, 0), (300, 300), (301, 300)):
            with patch.object(server, "now_iso", return_value=(created + timedelta(seconds=elapsed)).isoformat()):
                row, = admin.ok(f"{url}?user_id={self.admin_id}")["items"]
            self.assertEqual(row["last_seen_at"], (created + timedelta(seconds=expected)).isoformat())
        other.ok("/api/logout", {})
        self.assertEqual(len(admin.ok(url)["items"]), 1)

    def test_revoke_sessions_protects_current_and_retires_requested_sessions(self):
        admin = self.login()
        other_admin = self.login()
        other_student = self.login("other.student")
        other_teacher = self.login("other.teacher")
        sessions_url = "/api/platform/sessions"
        revoke_url = f"{sessions_url}/revoke"
        initial = admin.ok(sessions_url)
        current_id = initial["current_session_id"]
        student_session, = (row["session_id"] for row in initial["items"] if row["user_id"] == self.other_student_id)
        self.assertEqual(admin.post(revoke_url, {"mode": "single", "session_id": current_id}),
                         (400, {"error": "不能下线当前正在使用的会话"}))
        self.assertEqual(admin.ok(revoke_url, {"mode": "single", "session_id": student_session}),
                         {"ok": True, "revoked": 1})
        self.assertIsNone(other_student.ok("/api/me")["user"])
        self.assertEqual(admin.post(revoke_url, {"mode": "single", "session_id": student_session})[0], 404)

        self.assertEqual(admin.ok(revoke_url, {"mode": "user", "user_id": self.admin_id})["revoked"], 1)
        self.assertIsNone(other_admin.ok("/api/me")["user"])
        self.assertEqual(admin.ok(revoke_url, {"mode": "user", "user_id": self.admin_id})["revoked"], 0)
        self.assertEqual(admin.ok(revoke_url, {"mode": "user", "user_id": self.other_teacher_id})["revoked"], 1)
        self.assertIsNone(other_teacher.ok("/api/me")["user"])
        self.assertEqual(admin.post(revoke_url, {"mode": "user", "user_id": 10**30})[0], 400)

        other_student = self.login("other.student")
        other_admin = self.login()
        self.assertEqual(admin.ok(revoke_url, {"mode": "others"})["revoked"], 2)
        self.assertIsNone(other_student.ok("/api/me")["user"])
        self.assertIsNone(other_admin.ok("/api/me")["user"])
        current, = admin.ok(sessions_url)["items"]
        self.assertEqual(current["session_id"], current_id)
        audits = admin.ok("/api/platform/audit-logs?action=platform_revoke_session")["items"]
        self.assertEqual(len(audits), 5)
        self.assertTrue(all(row["group_id"] is None for row in audits))

    def test_pending_outputs_only_bind_and_dismiss_in_owned_workspaces(self):
        admin = self.login()
        with server.db() as conn:
            student_id = self.add_user(conn, "secondary.student", self.secondary_id)
            inactive_id = self.add_user(conn, "secondary.inactive", self.secondary_id, active=False)
            now = server.now_iso()
            for output_id, group_id, owner_id in (
                ("claim-bind", self.secondary_id, self.admin_id),
                ("claim-dismiss", self.home_id, self.admin_id),
                ("claim-other", self.other_id, self.other_teacher_id),
            ):
                output = {"title": output_id, "type": "论文", "year": 2025, "responsible": "修订前姓名"}
                conn.execute("INSERT INTO records(id,collection,owner_id,data_json,created_at,updated_at,group_id) "
                             "VALUES(?,'outputs',?,?,?,?,?)", (output_id, owner_id, json.dumps(output), now, now, group_id))
                conn.execute("INSERT INTO pending_output_owners VALUES(?,?,?,?)", (output_id, group_id, "旧姓名", owner_id))

        url = "/api/platform/pending-outputs"
        result = admin.ok(url, headers={"X-Workspace-ID": str(self.other_id)})
        self.assertEqual({row["output_id"] for row in result["items"]}, {"claim-bind", "claim-dismiss"})
        candidates = result["candidates_by_group"]
        self.assertEqual(set(candidates), {str(self.home_id), str(self.secondary_id)})
        self.assertEqual(candidates[str(self.secondary_id)],
                         [{"id": student_id, "username": "secondary.student", "name": "secondary.student"}])
        for rejected in (self.other_student_id, inactive_id, self.admin_id, -1, True):
            with self.subTest(rejected=rejected):
                self.assertEqual(admin.post(f"{url}/claim-bind/bind", {"student_id": rejected})[0], 400)
        self.assertIn(admin.post(f"{url}/claim-other/bind", {"student_id": self.other_student_id})[0], (403, 404))
        self.assertIn(admin.request(f"{url}/claim-other", "DELETE")[0], (403, 404))
        self.assertEqual(admin.ok(f"{url}/claim-bind/bind", {"student_id": student_id}),
                         {"ok": True, "output_id": "claim-bind", "student_id": student_id})
        self.assertEqual(admin.ok(f"{url}/claim-dismiss", method="DELETE"), {"ok": True})
        self.assertEqual(admin.ok(url)["items"], [])
        self.assertEqual(admin.request(f"{url}/claim-dismiss", "DELETE")[0], 404)

        secondary = admin.ok("/api/state", headers={"X-Workspace-ID": str(self.secondary_id)})
        bound, = (row for row in secondary["outputs"] if row["id"] == "claim-bind")
        self.assertEqual((bound["owner_id"], bound["responsible"]), (student_id, "secondary.student"))
        home = admin.ok("/api/state")
        dismissed, = (row for row in home["outputs"] if row["id"] == "claim-dismiss")
        self.assertEqual((dismissed["owner_id"], dismissed["responsible"]), (self.admin_id, "修订前姓名"))
        with server.db() as conn:
            remaining = [row[0] for row in conn.execute("SELECT output_id FROM pending_output_owners")]
        self.assertEqual(remaining, ["claim-other"])
        for action, group_id in (("bind", self.secondary_id), ("dismiss", self.home_id)):
            logged, = admin.ok(f"/api/platform/audit-logs?action=platform_{action}_pending_output")["items"]
            self.assertEqual(logged["group_id"], group_id)

    def snapshot(self, relative_path):
        directory = self.backup_dir / relative_path
        directory.mkdir(parents=True)
        with server.db() as source, closing(sqlite3.connect(directory / "zhixing.db")) as dest:
            source.backup(dest)
        return directory

    def test_manual_backup_archives_attachments_and_prunes_only_older_manual_copies(self):
        admin = self.login()
        self.snapshot("daily/20260310")
        self.snapshot("pre-upgrade")
        for index in range(14):
            directory = self.snapshot(f"manual/old-{index:02}")
            old = 1_700_000_000 + index
            os.utime(directory / "zhixing.db", (old, old))
            os.utime(directory, (old, old))
        (server.ATTACHMENTS_DIR / "sample.txt").write_text("sample attachment", encoding="utf-8")

        url = "/api/platform/backups"
        with server.platform_admin.BACKUP_LOCK:
            self.assertEqual(admin.post(f"{url}/create", {})[0], 409)
        created = admin.ok(f"{url}/create", {})
        self.assertEqual(set(created), {"ok", "backup"})
        self.assertTrue(created["ok"])
        item = created["backup"]
        self.assertEqual(item["kind"], "manual")
        self.assertTrue(item["has_attachments"])
        self.assertGreater(item["attachments_size"], 0)
        directory = self.backup_dir / item["id"]
        with closing(sqlite3.connect(directory / "zhixing.db")) as conn:
            self.assertEqual(conn.execute("PRAGMA integrity_check").fetchall(), [("ok",)])
            self.assertGreater(conn.execute("SELECT COUNT(*) FROM sessions").fetchone()[0], 0)
        with tarfile.open(directory / "attachments.tar.gz") as archive:
            self.assertTrue(archive.getmember("attachments").isdir())
            with archive.extractfile("attachments/sample.txt") as member:
                self.assertEqual(member.read(), b"sample attachment")

        listing = admin.ok(url)
        self.assertEqual(listing["backup_dir"], str(self.backup_dir))
        self.assertEqual({row["kind"] for row in listing["items"]}, {"daily", "manual", "legacy"})
        manual = [row["id"] for row in listing["items"] if row["kind"] == "manual"]
        self.assertEqual(len(manual), 14)
        self.assertEqual(manual[0], item["id"])
        self.assertFalse((self.backup_dir / "manual/old-00").exists())
        self.assertFalse(list((self.backup_dir / "manual").glob(".tmp-*")))
        self.assertEqual(admin.ok(f"{url}/create", {})["backup"]["integrity"], "ok")
        audit = admin.ok("/api/platform/audit-logs?action=platform_create_backup")["items"]
        self.assertEqual(len(audit), 2)
        self.assertTrue(all(row["group_id"] is None for row in audit))

    def test_backup_download_rejects_invalid_backup_paths_and_directory_links(self):
        admin = self.login()
        existing = self.snapshot("manual/valid")
        outside = self.snapshot("../outside")
        inside_link = existing.parent / "inside-link"
        outside_link = self.backup_dir / "outside-link"
        daily_link = self.backup_dir / "daily"
        for link, target in ((inside_link, existing), (outside_link, outside), (daily_link, existing.parent)):
            try:
                link.symlink_to(target, target_is_directory=True)
            except OSError as exc:
                if os.name != "nt" or exc.winerror != 1314:
                    raise
                import _winapi
                _winapi.CreateJunction(str(target.resolve()), str(link))

        url = "/api/platform/backups"
        listed = {row["id"] for row in admin.ok(url)["items"]}
        self.assertEqual(listed, {"manual/valid"})
        for backup_id in ("../outside", "manual/../outside", "manual/..", "manual/valid ", "legacy/daily", "manual/valid\n"):
            with self.subTest(backup_id=backup_id):
                self.assertEqual(admin.post(f"{url}/download", {"id": backup_id, "password": support.TEACHER_PASSWORD})[0], 400)
        for backup_id in ("legacy/outside-link", "manual/inside-link", "daily/valid"):
            with self.subTest(backup_id=backup_id):
                self.assertEqual(admin.post(f"{url}/download", {"id": backup_id, "password": support.TEACHER_PASSWORD})[0], 403)
        self.assertEqual(admin.post(f"{url}/download", {"id": "daily/missing", "password": ""})[0], 400)

    def test_download_sanitizes_snapshot_and_validates_stepup_password(self):
        admin = self.login()
        self.login("other.student")
        url = "/api/platform/backups"
        created = admin.ok(f"{url}/create", {})["backup"]
        download_url = f"{url}/download"
        body = {"id": created["id"], "password": support.TEACHER_PASSWORD}
        self.assertEqual(admin.post(download_url, {**body, "password": "incorrect"})[0], 403)
        status, data, headers = admin.request(download_url, "POST", json.dumps(body), raw=True)
        self.assertEqual(status, 200)
        self.assertEqual(headers["Content-Type"], "application/zip")
        self.assertEqual(int(headers["Content-Length"]), len(data))
        self.assertIn("filename*=UTF-8''zhixing-backup-manual-", headers["Content-Disposition"])
        self.assertEqual(headers["Cache-Control"], "private, no-store")
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            self.assertEqual(set(archive.namelist()), {"zhixing.db", "attachments.tar.gz", "manifest.json"})
            exported = self.path.parent / "downloaded.db"
            exported.write_bytes(archive.read("zhixing.db"))
            self.assertEqual(json.loads(archive.read("manifest.json"))["backup_id"], created["id"])
        with closing(sqlite3.connect(exported)) as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM sessions").fetchone()[0], 0)
            self.assertEqual(conn.execute("PRAGMA integrity_check").fetchall(), [("ok",)])
        with closing(sqlite3.connect(self.backup_dir / created["id"] / "zhixing.db")) as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM sessions").fetchone()[0], 2)
        self.assertEqual(len(admin.ok("/api/platform/sessions")["items"]), 2)
        for _ in range(5):
            self.assertEqual(admin.post(download_url, {**body, "password": "incorrect"})[0], 403)
        self.assertEqual(admin.post(download_url, {**body, "password": "incorrect"})[0], 429)
        self.assertEqual(admin.post(download_url, body)[0], 429)
        audit, = admin.ok("/api/platform/audit-logs?action=platform_download_backup")["items"]
        self.assertIsNone(audit["group_id"])
        self.assertEqual(audit["target"], created["id"])

    def test_download_legacy_snapshot_without_sessions_preserves_committed_wal_data(self):
        admin = self.login()
        legacy = self.backup_dir / "pre-sessions"
        legacy.mkdir(parents=True)
        backup = {"id": "legacy/pre-sessions", "password": support.TEACHER_PASSWORD}
        with closing(sqlite3.connect(legacy / "zhixing.db")) as database:
            database.execute("PRAGMA journal_mode=WAL")
            database.execute("CREATE TABLE records(title TEXT)")
            database.execute("INSERT INTO records VALUES('a historical record')")
            database.commit()
            status, data, _ = admin.request("/api/platform/backups/download", "POST", json.dumps(backup), raw=True)
            self.assertEqual(status, 200, data)
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            exported = self.path.parent / "legacy-download.db"
            exported.write_bytes(archive.read("zhixing.db"))
        with closing(sqlite3.connect(exported)) as conn:
            self.assertEqual(conn.execute("SELECT title FROM records").fetchall(), [("a historical record",)])
            self.assertEqual(conn.execute("PRAGMA integrity_check").fetchall(), [("ok",)])

    def test_backup_download_clears_legacy_sessions_sequence(self):
        admin = self.login()
        legacy = self.backup_dir / "autoincrement-sessions"
        legacy.mkdir(parents=True)
        with closing(sqlite3.connect(legacy / "zhixing.db")) as database, database:
            database.executescript("""
                CREATE TABLE sessions(id INTEGER PRIMARY KEY AUTOINCREMENT);
                CREATE TABLE retained(id INTEGER PRIMARY KEY AUTOINCREMENT);
                INSERT INTO sessions DEFAULT VALUES;
                INSERT INTO retained DEFAULT VALUES;
            """)
        body = {"id": "legacy/autoincrement-sessions", "password": support.TEACHER_PASSWORD}
        status, data, _ = admin.request("/api/platform/backups/download", "POST", json.dumps(body), raw=True)
        self.assertEqual(status, 200)
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            exported = self.path.parent / "sequence-download.db"
            exported.write_bytes(archive.read("zhixing.db"))
        with closing(sqlite3.connect(exported)) as database:
            self.assertEqual(database.execute("SELECT name,seq FROM sqlite_sequence").fetchall(), [("retained", 1)])


class PlatformAdminMigrationTests(support.DatabaseCase):
    def test_legacy_schema_backfills_audit_and_sessions_idempotently(self):
        self.path.parent.mkdir()
        now = datetime.now(timezone.utc).replace(microsecond=0)
        created = now.isoformat()
        expires = (now + timedelta(hours=1)).isoformat()
        tokens = ("legacy-cookie-1", "legacy-cookie-2")
        token_hashes = [hashlib.sha256(token.encode()).hexdigest() for token in tokens]
        with server.db() as conn:
            conn.executescript("""
                CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL, name TEXT NOT NULL,
                    role TEXT NOT NULL, password_hash TEXT NOT NULL, force_password INTEGER NOT NULL,
                    active INTEGER NOT NULL, created_at TEXT NOT NULL);
                CREATE TABLE audit_log (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                    action TEXT NOT NULL, target TEXT NOT NULL, created_at TEXT NOT NULL);
                CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
                    csrf_token TEXT NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL);
            """)
            conn.execute("INSERT INTO users VALUES(7,'teacher','历史老师','teacher','unused',0,1,?)", (created,))
            conn.execute("INSERT INTO audit_log VALUES(12,7,'post','legacy-record',?)", (created,))
            conn.executemany("INSERT INTO sessions VALUES(?,7,?,?,?)",
                             [(token_hash, f"legacy-csrf-{index}", expires, created) for index, token_hash in enumerate(token_hashes)])

        server.init_db()
        with server.db() as conn:
            home = conn.execute("SELECT group_id FROM users WHERE id=7").fetchone()[0]
            actor = conn.execute("SELECT actor_username,actor_name,group_id,target FROM audit_log WHERE id=12").fetchone()
            self.assertEqual(tuple(actor), ("teacher", "历史老师", home, "legacy-record"))
            snapshots = [tuple(row) for row in conn.execute(
                "SELECT token_hash,session_id,csrf_token,created_at,last_seen_at,expires_at FROM sessions ORDER BY token_hash",
            )]
            self.assertEqual(len(snapshots), 2)
            self.assertEqual({row[0] for row in snapshots}, set(token_hashes))
            self.assertEqual(len({row[1] for row in snapshots}), 2)
            for _, session_id, csrf, created_at, last_seen_at, expires_at in snapshots:
                self.assertRegex(session_id, r"^[0-9a-f]{16}$")
                self.assertIn(csrf, {"legacy-csrf-0", "legacy-csrf-1"})
                self.assertEqual((created_at, last_seen_at, expires_at), (created, created, expires))
            with self.assertRaises(sqlite3.IntegrityError):
                conn.execute("UPDATE sessions SET session_id='0000000000000000'")
            conn.execute("UPDATE users SET name='改名后老师' WHERE id=7")

        server.init_db()
        with server.db() as conn:
            repeated = [tuple(row) for row in conn.execute(
                "SELECT token_hash,session_id,csrf_token,created_at,last_seen_at,expires_at FROM sessions ORDER BY token_hash",
            )]
            self.assertEqual(repeated, snapshots)
            self.assertEqual(conn.execute("SELECT actor_name FROM audit_log WHERE id=12").fetchone()[0], "历史老师")
        client = support.Client(support.start_server(self).server_port)
        client.cookie = f"zhixing_session={tokens[0]}"
        client.csrf = "legacy-csrf-0"
        sessions = client.ok("/api/platform/sessions")
        self.assertEqual(sessions["current_session_id"], next(row[1] for row in snapshots if row[0] == token_hashes[0]))


if __name__ == "__main__":
    unittest.main()
