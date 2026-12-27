"""Exercise release note publication and read receipts over HTTP."""
import json
import unittest
from unittest.mock import patch

import test_backend_security as support

server = support.server
NOTES = "/api/platform/release-notes"
READ = "/api/release-notes/read"


class ReleaseNotesTests(support.DatabaseCase):
    def setUp(self):
        super().setUp()
        self.enterContext(patch.multiple(server, COOKIE_SECURE=False, LOGIN_ATTEMPTS={}, PASSWORD_ITERATIONS=10_000))
        server.init_db()
        with server.db() as conn:
            conn.execute("UPDATE users SET force_password=0")
            conn.execute("UPDATE users SET extra_roles=? WHERE username='zhou'", (json.dumps(["admin"]),))
            conn.execute("UPDATE users SET role='teacher' WHERE username='chen'")
        self.port = support.start_server(self).server_port

    def login(self, username="teacher"):
        client = support.Client(self.port)
        client.login(username, support.TEACHER_PASSWORD if username == "teacher" else support.STUDENT_PASSWORD)
        return client

    def create(self, admin, audience="all", status="published"):
        return admin.ok(NOTES, {"title": f"{audience} {status}", "content": "- 更新内容", "version": "7",
                                "audience": audience, "status": status})["item"]

    def test_state_and_mark_read_enforce_audience_and_publication(self):
        admin = self.login()
        notes = {audience: self.create(admin, audience)["id"] for audience in ("admin", "student", "all")}
        draft = self.create(admin, status="draft")["id"]
        for username, audiences in {"teacher": ("admin", "all"), "chen": ("admin", "all"),
                                    "zhou": ("student", "admin", "all"), "student": ("student", "all")}.items():
            with self.subTest(username=username):
                client = self.login(username)
                expected = sorted((notes[a] for a in audiences), reverse=True)
                state = client.ok("/api/state")
                for key in ("release_notes", "unread_release_notes"):
                    self.assertEqual([n["id"] for n in state[key] if n["id"] in notes.values()], expected)
                    self.assertNotIn(draft, [n["id"] for n in state[key]])
                for note_id in {draft, *set(notes.values()).difference(expected)}:
                    self.assertEqual(client.post(READ, {"ids": [notes["all"], note_id]})[0], 400)
                self.assertEqual(client.post(READ, {}, headers={"X-CSRF-Token": ""})[0], 403)
                self.assertTrue(set(expected).issubset(client.ok(READ, {})["read_ids"]))
                self.assertEqual(self.login(username).ok("/api/state")["unread_release_notes"], [])

    def test_builtin_sync_preserves_edits_and_reads(self):
        admin = self.login()
        builtin = [n for n in admin.ok(NOTES)["items"] if n["source"] == "builtin"]
        self.assertEqual({n["audience"] for n in builtin}, {"admin", "student"})
        note = next(n for n in builtin if n["audience"] == "admin")
        admin.ok(READ, {"ids": [note["id"]]})
        admin.ok(f"{NOTES}/{note['id']}", {"title": "管理员编辑"}, method="PUT")
        server.init_db()
        self.assertEqual(len(admin.ok(NOTES)["items"]), len(builtin))
        self.assertEqual(next(n["title"] for n in admin.ok("/api/state")["release_notes"] if n["id"] == note["id"]), "管理员编辑")
        self.assertNotIn(note["id"], [n["id"] for n in admin.ok("/api/state")["unread_release_notes"]])
        admin.ok(f"{NOTES}/{note['id']}", method="DELETE")
        server.init_db()
        self.assertEqual(len(admin.ok(NOTES)["items"]), len(builtin) - 1)

    def test_compute_operations_announcement_is_unread_for_admins_only(self):
        admin = self.login()
        title = "算力平台文件管理、系统运维与仪表盘详情"
        unread = admin.ok("/api/state")["unread_release_notes"]
        note = next((note for note in unread if note["title"] == title), None)
        self.assertIsNotNone(note)
        self.assertEqual(note["audience"], "admin")
        for feature in ("在线文件", "系统运维", "仪表盘"):
            self.assertIn(feature, note["content"])
        student = self.login("student").ok("/api/state")
        for key in ("release_notes", "unread_release_notes"):
            self.assertNotIn(title, [note["title"] for note in student[key]])
        admin.ok(READ, {"ids": [note["id"]]})
        self.assertNotIn(note["id"], [note["id"] for note in admin.ok("/api/state")["unread_release_notes"]])

    def test_dataset_and_custom_spec_announcement_is_admin_only(self):
        admin = self.login()
        title = "算力平台共享数据集与自定义容器规格"
        notes = admin.ok("/api/state")["unread_release_notes"]
        note = next((item for item in notes if item["title"] == title), None)
        self.assertIsNotNone(note)
        self.assertEqual(note["audience"], "admin")
        for feature in ("/datasets", "只读", "自定义规格"):
            self.assertIn(feature, note["content"])
        student = self.login("student").ok("/api/state")
        for key in ("release_notes", "unread_release_notes"):
            self.assertNotIn(title, [item["title"] for item in student[key]])
        admin.ok(READ, {"ids": [note["id"]]})
        self.assertNotIn(note["id"], [item["id"] for item in admin.ok("/api/state")["unread_release_notes"]])

    def test_admin_crud_counts_reset_and_audit(self):
        admin = self.login("zhou")
        note = self.create(admin, "all", "draft")
        self.assertIsNone(note["published_at"])
        url = f"{NOTES}/{note['id']}"
        for username in ("student", "chen"):
            client = self.login(username)
            for method, path in (("GET", NOTES), ("POST", NOTES), ("PUT", url), ("DELETE", url)):
                self.assertEqual(client.request(path, method, "{}")[0], 403)
        for method, path in (("POST", NOTES), ("PUT", url), ("DELETE", url)):
            self.assertEqual(admin.request(path, method, "{}", {"X-CSRF-Token": ""})[0], 403)
        self.assertEqual(admin.post(NOTES, {"title": "x" * 121, "content": "x", "audience": "all"})[0], 400)
        published = admin.ok(url, {"status": "published"}, method="PUT")["item"]
        self.assertTrue(published["published_at"])
        student = self.login("student")
        student.ok(READ, {"ids": [note["id"]]})
        counts = next(n for n in admin.ok(NOTES)["items"] if n["id"] == note["id"])
        self.assertEqual((counts["read_count"], counts["target_count"]), (1, 6))
        admin.ok(url, {"status": "draft"}, method="PUT")
        admin.ok(url, {"status": "published", "reset_reads": True}, method="PUT")
        self.assertIn(note["id"], [n["id"] for n in student.ok("/api/state")["unread_release_notes"]])
        admin.ok(url, method="DELETE")
        self.assertNotIn(note["id"], [n["id"] for n in student.ok("/api/state")["release_notes"]])
        audit = self.login().ok("/api/platform/audit-logs?q=release_note")["items"]
        self.assertTrue({f"platform_{action}_release_note" for action in ("create", "update", "delete")}
                        .issubset(entry["action"] for entry in audit))


if __name__ == "__main__":
    unittest.main()
