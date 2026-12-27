"""Regression tests for workspace restores, attachment retention and transactional writes."""
import base64
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timedelta
import json
import sqlite3
import threading
import unittest
from unittest.mock import patch

import test_backend_security as support

server = support.server


class IntegrityTests(support.DatabaseCase):
    def setUp(self):
        super().setUp()
        self.enterContext(patch.multiple(server, LOGIN_ATTEMPTS={}, REGISTRATION_ATTEMPTS={}))
        server.init_db()
        with server.db() as conn:
            conn.execute("UPDATE users SET force_password=0")
        self.port = support.start_server(self).server_port
        self.teacher = support.Client(self.port)
        self.student = support.Client(self.port)
        self.teacher_id = self.teacher.login("teacher", support.TEACHER_PASSWORD)["id"]
        student = self.student.login("student", support.STUDENT_PASSWORD)
        self.student_id, self.group_id = student["id"], student["group_id"]

    def record(self, collection, rid, owner_id, **item):
        timestamp = server.now_iso()
        with server.db() as conn:
            conn.execute("INSERT INTO records(id,collection,owner_id,data_json,created_at,updated_at,group_id) VALUES(?,?,?,?,?,?,?)",
                         (rid, collection, owner_id, json.dumps({"id": rid, **item}), timestamp, timestamp, self.group_id))

    def upload(self, name="experiment.txt"):
        return self.student.ok("/api/attachments", {"filename": name, "data": base64.b64encode(b"experiment notes").decode()})["attachment"]

    def queue_output(self, rid, name):
        self.record("outputs", rid, self.teacher_id, title="Unclaimed outcome", responsible=name,
                    import_source={"filename": "legacy.xlsx"})
        with server.db() as conn:
            conn.execute("INSERT INTO pending_output_owners VALUES(?,?,?,?)", (rid, self.group_id, name, self.teacher_id))

    def state(self, client, collection, rid):
        return next(item for item in client.ok("/api/state")[collection] if item["id"] == rid)

    def resource_with_history(self):
        file = self.upload()
        project = self.teacher.ok("/api/records/resource_projects", {"name": "Original project"})["id"]
        resource = self.student.ok("/api/records/literature", {"title": "Original resource", "resource_project_id": project,
                                                              "attachments": [file]})["id"]
        self.teacher.ok(f"/api/literature/{resource}/comment", {"content": "Historical comment"})
        for action in ("read", "favorite"):
            self.teacher.ok(f"/api/literature/{resource}/{action}", {})
        self.assertEqual(self.teacher.request(file["url"], raw=True)[0], 200)
        return file, project, resource

    def assert_resource_history(self, rid):
        item = self.state(self.teacher, "literature", rid)
        self.assertEqual((item["favorite_count"], item["download_count"], len(item["readers"])), (1, 1, 1))
        self.assertEqual([comment["content"] for comment in item["comments"]], ["Historical comment"])

    def test_append_remaps_project_and_preserves_existing_records_and_links(self):
        _, project, literature = self.resource_with_history()
        restricted = self.upload("scope.txt")
        self.queue_output("pending-output", "Future student")
        self.record("outputs", "old-student-output", self.student_id, title="Legacy student outcome")
        self.teacher.ok("/api/records/members/m1", {"group": "Resource subgroup"}, "PUT")
        outsider = support.Client(self.port)
        outsider.login("zhou", support.STUDENT_PASSWORD)
        self.assertEqual(outsider.request(restricted["url"], raw=True)[0], 200)
        self.teacher.ok("/api/import", {"data": {
            "literature": [{"id": literature, "title": "Appended resource", "project_id": project,
                            "owner_id": self.student_id, "attachments": [restricted],
                            "visibility": "subgroup", "shared_group": "Resource subgroup"}],
            "resource_projects": [{"id": project, "name": "Appended project"}],
            "outputs": [{"id": "pending-output", "title": "Appended outcome", "owner_id": self.student_id},
                        {"id": "old-student-output", "title": "Legacy student copy"}],
            "reports": [{"id": "../invalid", "member": "Historical name", "week": 8, "_member_user_id": str(self.student_id)}],
        }, "replace": False})
        state = self.teacher.ok("/api/state")
        added_project = next(item for item in state["resource_projects"] if item["name"] == "Appended project")
        added_resource = next(item for item in state["literature"] if item["title"] == "Appended resource")
        self.assertNotEqual(added_project["id"], project)
        self.assertNotEqual(added_resource["id"], literature)
        self.assertEqual(added_resource["project_id"], added_project["id"])
        self.assertEqual(added_resource["resource_project_id"], added_project["id"])
        self.assertEqual(added_resource["owner_id"], self.student_id)
        self.assertEqual(self.state(self.teacher, "literature", literature)["title"], "Original resource")
        self.assert_resource_history(literature)
        self.assertEqual(outsider.request(restricted["url"], raw=True)[0], 404)
        self.assertEqual(self.student.request(restricted["url"], raw=True)[0], 200)
        appended = next(item for item in state["outputs"] if item["title"] == "Appended outcome")
        self.assertNotEqual(appended["id"], "pending-output")
        self.assertEqual(appended["owner_id"], self.student_id)
        legacy = next(item for item in state["outputs"] if item["title"] == "Legacy student copy")
        self.assertEqual(legacy["owner_id"], self.student_id)
        report = next(item for item in state["reports"] if item["member"] == "Historical name")
        self.assertRegex(report["id"], r"^[A-Za-z][A-Za-z0-9_-]+$")
        self.assertEqual((report["owner_id"], report["_member_user_id"]), (self.student_id, self.student_id))
        with server.db() as conn:
            row = conn.execute("SELECT expected_owner_id FROM pending_output_owners WHERE output_id='pending-output'").fetchone()
            self.assertEqual(row["expected_owner_id"], self.teacher_id)

    def test_replace_keeps_private_todos_assigners_and_foreign_key_history(self):
        file, project, literature = self.resource_with_history()
        self.queue_output("replace-pending", "Future student")
        private = self.student.ok("/api/records/todos", {"title": "Private to-do"})["id"]
        omitted = self.student.ok("/api/records/todos", {"title": "Omitted private to-do"})["id"]
        assigned = self.teacher.ok("/api/records/todos", {"title": "Assigned to-do", "assignee_id": self.student_id})["id"]
        removable = self.teacher.ok("/api/records/todos", {"title": "Removable to-do"})["id"]
        self.teacher.ok("/api/import", {"data": {
            "todos": [{"id": private, "title": "Forbidden override"},
                      {"id": assigned, "title": "Restored assignment", "owner_id": self.student_id, "assigned_by_id": self.teacher_id}],
            "literature": [{"id": literature, "title": "Restored resource", "resource_project_id": project, "attachments": [file]}],
            "resource_projects": [],
            "outputs": [{"id": "replace-pending", "title": "Restored pending outcome", "responsible": "Future student"}],
        }, "replace": True})
        student_state = self.student.ok("/api/state")
        todos = {item["id"]: item for item in student_state["todos"]}
        self.assertEqual(todos[private]["title"], "Private to-do")
        self.assertEqual(todos[omitted]["title"], "Omitted private to-do")
        self.assertEqual((todos[assigned]["title"], todos[assigned]["owner_id"], todos[assigned]["assigned_by_id"]),
                         ("Restored assignment", self.student_id, self.teacher_id))
        self.assertFalse(todos[assigned]["_can_edit"])
        self.assertNotIn(removable, {item["id"] for item in self.teacher.ok("/api/state")["todos"]})
        self.assert_resource_history(literature)
        self.assertEqual(self.state(self.teacher, "literature", literature)["owner_id"], self.student_id)
        self.assertEqual(self.state(self.teacher, "resource_projects", project)["name"], "Original project")
        with server.db() as conn:
            self.assertTrue(conn.execute("SELECT 1 FROM pending_output_owners WHERE output_id='replace-pending'").fetchone())

    def test_invalid_backup_links_cause_full_rollback_and_foreign_owners_are_ignored(self):
        with server.db() as conn:
            other_group = conn.execute("INSERT INTO research_groups(name,created_at) VALUES('Other group',?)", (server.now_iso(),)).lastrowid
            outside = conn.execute("INSERT INTO users(username,name,role,password_hash,created_at,group_id) "
                                   "VALUES('other_owner','Other owner','student','test',?,?)", (server.now_iso(), other_group)).lastrowid
            conn.execute("INSERT INTO records(id,collection,owner_id,data_json,created_at,updated_at,group_id) "
                         "VALUES('foreign-id','resource_projects',?,'{}',?,?,?)", (outside, server.now_iso(), server.now_iso(), other_group))
        path = "/api/import"
        for link in ("javascript:alert(1)", "//external.example", "/%2fexternal.example", "/\\external.example", "http://", 5):
            updates = {"replace": True, "data": {"outputs": [{"id": "o1", "title": "Must roll back"},
                       {"title": "Invalid link", "history": [{"changes": {"url": {"after": link}}}]}]}}
            with self.subTest(link=link):
                self.assertEqual(self.teacher.post(path, updates)[0], 400)
                self.assertNotEqual(self.state(self.teacher, "outputs", "o1")["title"], "Must roll back")
                self.assertTrue(self.state(self.teacher, "outputs", "o2"))
        self.teacher.ok(path, {"data": {"outputs": [{"id": "outside-owner", "title": "Valid link", "owner_id": outside,
                         "url": "/ui/index.html", "history": [{"changes": {"url": {"before": "http://example.org",
                         "after": "https://example.org"}}}]}],
                         "resource_projects": [{"id": "foreign-id", "name": "Local project"}],
                         "literature": [{"id": "new-resource", "project_id": "foreign-id", "title": "Local resource"}]}})
        self.assertEqual(self.state(self.teacher, "outputs", "outside-owner")["owner_id"], self.teacher_id)
        self.teacher.ok("/api/records/outputs/outside-owner", {"url": "/ui/index.html", "title": "Updated local link"}, "PUT")
        local = self.state(self.teacher, "literature", "new-resource")
        self.assertNotEqual(local["project_id"], "foreign-id")
        self.assertEqual(self.state(self.teacher, "resource_projects", local["project_id"])["name"], "Local project")

    def test_migration_preserves_attachment_and_download_index_and_user_deletion_keeps_files(self):
        file, _, resource = self.resource_with_history()
        identifier = file["id"]
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute("PRAGMA foreign_keys=OFF")
            legacy_ddl = server.ATTACHMENTS_TABLE.format(name="legacy_attachments").replace(
                "uploader_id INTEGER REFERENCES users(id) ON DELETE SET NULL", "uploader_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE")
            conn.executescript(legacy_ddl + """;
                INSERT INTO legacy_attachments SELECT * FROM attachments;
                DROP TABLE attachments;
                ALTER TABLE legacy_attachments RENAME TO attachments;
                CREATE INDEX custom_attachment_index ON attachments(group_id,filename);
            """)
        server.init_db()
        server.init_db()
        with server.db() as conn:
            self.assertIn("custom_attachment_index", {row["name"] for row in conn.execute("PRAGMA index_list(attachments)")})
            self.assertIn("SET NULL", {row["on_delete"] for row in conn.execute("PRAGMA foreign_key_list(attachments)")})
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM literature_downloads").fetchone()[0], 1)
            self.assertEqual(conn.execute("PRAGMA foreign_key_check").fetchall(), [])
            storage = conn.execute("SELECT storage_name FROM attachments WHERE id=?", (identifier,)).fetchone()[0]
        self.teacher.ok(f"/api/accounts/{self.student_id}", method="DELETE")
        self.assertEqual(self.teacher.request(file["url"], raw=True)[0], 200)
        self.assertIsNone(self.state(self.teacher, "literature", resource)["owner_id"])
        with server.db() as conn:
            self.assertIsNone(conn.execute("SELECT uploader_id FROM attachments WHERE id=?", (identifier,)).fetchone()[0])
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM literature_downloads").fetchone()[0], 2)
        self.teacher.ok(f"/api/records/literature/{resource}", method="DELETE")
        self.assertFalse((server.ATTACHMENTS_DIR / storage).exists())
        with server.db() as conn:
            self.assertIsNone(conn.execute("SELECT 1 FROM attachments WHERE id=?", (identifier,)).fetchone())

    def test_attachment_gc_counts_nested_and_shared_references_and_retries_unlinks(self):
        file = self.upload()
        event = self.student.ok("/api/records/events", {"title": "Attached booking", "attachments": [file]})["id"]
        self.record("reports", "nested-file-report", self.student_id, week=1, task_progress=[{"images": [file]}])
        with server.db() as conn:
            storage = conn.execute("SELECT storage_name FROM attachments WHERE id=?", (file["id"],)).fetchone()[0]
        self.teacher.ok(f"/api/records/events/{event}", method="DELETE")
        self.assertEqual(self.teacher.request(file["url"], raw=True)[0], 200)
        target = server.ATTACHMENTS_DIR / storage
        with patch.object(type(target), "unlink", side_effect=PermissionError("temporarily locked")):
            self.teacher.ok("/api/records/reports/nested-file-report", method="DELETE")
        self.assertTrue(target.exists())
        self.assertEqual(self.teacher.request(file["url"])[0], 404)
        server.init_db()
        self.assertFalse(target.exists())
        with server.db() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM attachment_file_deletions").fetchone()[0], 0)

    def test_member_pointer_and_legacy_owner_survive_rename_and_account_deletion(self):
        self.teacher.ok("/api/records/members/m1", {"group": "Stable subgroup"}, "PUT")
        old_name = self.student.ok("/api/me")["user"]["name"]
        self.record("outputs", "rename-outcome", self.student_id, title="Student-owned outcome", responsible=old_name)
        with server.db() as conn:
            self.assertEqual(conn.execute("SELECT member_record_id FROM users WHERE id=?", (self.student_id,)).fetchone()[0], "m1")
            member = conn.execute("SELECT owner_id,data_json FROM records WHERE id='m1'").fetchone()
            self.assertEqual(member["owner_id"], self.teacher_id)
            self.assertNotIn("user_id", json.loads(member["data_json"]))
            peer = conn.execute("SELECT id FROM users WHERE username='zhou'").fetchone()[0]
            conn.execute("UPDATE users SET member_record_id='' WHERE id=?", (peer,))
            conn.execute("UPDATE records SET owner_id=? WHERE id='m2'", (peer,))
        self.student.ok("/api/profile", {"name": "Renamed student", "email": "renamed@example.org"}, "PUT")
        state = self.teacher.ok("/api/state")
        self.assertEqual(state["output_member_groups"]["rename-outcome"], "Stable subgroup")
        member = next(item for item in state["members"] if item["id"] == "m1")
        self.assertEqual((member["name"], member["user_id"], member["email"]), ("Renamed student", self.student_id, "renamed@example.org"))
        for user_id, member_id in ((self.student_id, "m1"), (peer, "m2")):
            self.teacher.ok(f"/api/accounts/{user_id}", method="DELETE")
            self.assertEqual(self.state(self.teacher, "members", member_id)["status"], "离组")

    def test_feedback_only_edit_preserves_carried_snapshots_and_revision_deadline(self):
        carried = [{"id": "old-task", "title": "Carried task", "progress": 20, "note": "Stored as submitted"}]
        plan = [{"id": "old-plan", "title": "Existing plan"}]
        self.record("reports", "source-report", self.student_id, week=1, week_start="2026-11-30", member="Student",
                    week_numbering=server.report_schedule.NUMBERING, summary="First snapshot", task_progress=carried, next_tasks=plan)
        self.record("reports", "following-report", self.student_id, week=2, week_start="2026-12-07", member="Student",
                    source_report_id="source-report")
        date = datetime.fromisoformat("2026-12-16T12:00:13+08:00")
        path = "/api/records/reports/source-report"
        resubmit = "/api/reports/source-report/resubmit"
        with patch.object(server.report_schedule, "now", return_value=date) as clock:
            self.assertFalse(self.student.ok("/api/state")["report_schedule"]["is_open"])
            self.assertEqual(self.student.post(path, {"summary": "Too late"}, "PUT")[0], 403)
            self.teacher.ok(path, {"comment": "Revise", "revision_required": True, "revision_due_at": date.isoformat()}, "PUT")
            self.teacher.ok(path, {"comment": "Review with unchanged snapshots", "task_progress": carried, "next_tasks": plan}, "PUT")
            self.student.ok(path, {"summary": "Revised", "revision_due_at": "2050-01-01", "revision_required": False}, "PUT")
            entry = self.state(self.student, "reports", "source-report")
            self.assertEqual((entry["task_progress"], entry["next_tasks"]), (carried, plan))
            self.assertTrue(entry["revision_requested"] and entry["revision_required"] and entry["_can_edit"])
            self.assertEqual((entry["feedback_status"], entry["revision_due_at"]), ("needs_revision", date.isoformat()))
            clock.return_value += timedelta(seconds=1)
            self.assertFalse(self.state(self.student, "reports", "source-report")["_can_edit"])
            self.assertEqual(self.student.post(path, {"summary": "Past due"}, "PUT")[0], 403)
            self.assertEqual(self.student.post(resubmit, {})[0], 403)
            self.teacher.ok(path, {"revision_due_at": ""}, "PUT")
            self.student.ok(resubmit, {})
            entry = self.state(self.student, "reports", "source-report")
            self.assertEqual((entry["summary"], entry["status"], entry["feedback_status"], entry["revision_due_at"]),
                             ("Revised", "待批阅", "pending", ""))
            self.assertFalse(entry["revision_requested"] or entry["revision_required"] or entry["_can_edit"])
            self.assertEqual(entry["feedback_history"][-1]["action"], "resubmitted")
            self.assertEqual(entry["task_progress"], carried)

    def test_registration_reviews_cannot_commit_two_decisions(self):
        with server.db() as conn:
            teacher_application = conn.execute("INSERT INTO teacher_registrations(username,name,password_hash,created_at) "
                                               "VALUES('teacher_pending','Teacher pending','test',?)", (server.now_iso(),)).lastrowid
            student_application = conn.execute("INSERT INTO student_registrations(username,name,password_hash,group_id,created_at) "
                                               "VALUES('student_pending','Student pending','test',?,?)", (self.group_id, server.now_iso())).lastrowid
        for kind, identifier in (("teacher", teacher_application), ("student", student_application)):
            barrier = threading.Barrier(2, timeout=5)

            def review(action):
                barrier.wait()
                return self.teacher.post(f"/api/{kind}-registrations/{identifier}/{action}", {})[0]

            with ThreadPoolExecutor(max_workers=2) as pool:
                self.assertEqual(sorted(pool.map(review, ("approve", "reject"))), [200, 404])
            with server.db() as conn:
                status = conn.execute(f"SELECT status FROM {kind}_registrations WHERE id=?", (identifier,)).fetchone()[0]
                user = conn.execute("SELECT 1 FROM users WHERE username=?", (f"{kind}_pending",)).fetchone()
                self.assertEqual(bool(user), status == "approved")

    def test_concurrent_feedback_actions_both_persist(self):
        barrier = threading.Barrier(2, timeout=5)

        def update(entry):
            action, data = entry
            barrier.wait()
            return self.student.post(f"/api/reports/r1/{action}", data)[0]

        self.teacher.ok("/api/records/reports/r1", {"comment": "Feedback"}, "PUT")
        with ThreadPoolExecutor(max_workers=2) as pool:
            requests = [("reply", {"reply": "Acknowledged"}), ("feedback-read", {})]
            self.assertEqual(list(pool.map(update, requests)), [200, 200])
        report = self.state(self.student, "reports", "r1")
        self.assertTrue(report["feedback_seen_at"])
        self.assertEqual(report["student_reply"], "Acknowledged")
        self.assertFalse(report["teacher_seen_reply"])

    def test_rejecting_conflicting_application_retries_output_claim(self):
        self.queue_output("duplicate-claim", "Pending claim name")
        applications = []
        with server.db() as conn:
            for username in ("valid_claim", "duplicate_claim"):
                applications.append(conn.execute("INSERT INTO student_registrations(username,name,password_hash,group_id,created_at) "
                                    "VALUES(?, 'Pending claim name','test',?,?)", (username, self.group_id, server.now_iso())).lastrowid)
        first, duplicate = applications
        self.teacher.ok(f"/api/student-registrations/{first}/approve", {})
        self.assertEqual(self.state(self.teacher, "outputs", "duplicate-claim")["owner_id"], self.teacher_id)
        self.teacher.ok(f"/api/student-registrations/{duplicate}/reject", {})
        with server.db() as conn:
            uid = conn.execute("SELECT id FROM users WHERE username='valid_claim'").fetchone()[0]
            self.assertIsNone(conn.execute("SELECT 1 FROM pending_output_owners WHERE output_id='duplicate-claim'").fetchone())
        self.assertEqual(self.state(self.teacher, "outputs", "duplicate-claim")["owner_id"], uid)


if __name__ == "__main__":
    unittest.main()
