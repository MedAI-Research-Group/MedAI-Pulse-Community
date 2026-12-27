"""Scheme B role checks and HTTP regressions against disposable databases."""
import base64
from contextlib import closing
import csv
from datetime import datetime
import io
import json
import sqlite3
import tarfile
import unittest
from unittest.mock import patch
import zipfile

import test_backend_security as support

server = support.server
PASSWORD = support.STUDENT_PASSWORD


class RoleFieldTests(unittest.TestCase):
    def test_account_predicates_accept_rows_and_mappings_with_optional_fields(self):
        with closing(sqlite3.connect(":memory:")) as conn:
            conn.row_factory = sqlite3.Row
            for row, expected in (
                (conn.execute("SELECT 'student' AS role").fetchone(), (False, False, False, False, False)),
                (conn.execute("SELECT 'student' AS role, ? AS extra_roles", ('["admin"]',)).fetchone(),
                 (True, False, True, True, True)),
                (conn.execute("SELECT 'teacher' AS role, 1 AS is_platform_admin").fetchone(),
                 (False, True, True, True, True)),
                (conn.execute("SELECT 'student' AS role, 1 AS is_platform_admin, 'invalid' AS extra_roles").fetchone(),
                 (False, False, False, False, True)),
                (conn.execute("SELECT 'student' AS role, 1 AS owns_workspace").fetchone(),
                 (False, False, False, False, True)),
            ):
                for user in (row, dict(row)):
                    with self.subTest(user=dict(row), representation=type(user)):
                        roles = server.finance
                        self.assertEqual((
                            roles.is_student_admin(user), roles.is_teacher_platform_admin(user),
                            roles.is_platform_admin(user), roles.can_manage_group(user),
                            roles.is_protected_account(user),
                        ), expected)
                        self.assertIs(roles.has_admin_role(user), expected[0])
                        self.assertFalse(roles.can_access(user))


class StudentAdminTests(support.DatabaseCase):
    def setUp(self):
        super().setUp()
        self.enterContext(patch.multiple(
            server, BACKUP_DIR=self.path.parent / "backups", COOKIE_SECURE=False,
            TRUST_PROXY=False, SMTP_HOST="", LOGIN_ATTEMPTS={}, REGISTRATION_ATTEMPTS={},
            PASSWORD_ITERATIONS=10_000,
        ))
        self.enterContext(patch.object(server.platform_admin, "STEPUP_ATTEMPTS", {}))
        server.init_db()
        with server.db() as conn:
            conn.execute("UPDATE users SET force_password=0")
            self.teacher_id, self.group_id = conn.execute(
                "SELECT id,group_id FROM users WHERE username='teacher'",
            ).fetchone()
            self.student_id = conn.execute("SELECT id FROM users WHERE username='student'").fetchone()[0]
            self.peer_id = conn.execute("SELECT id FROM users WHERE username='zhou'").fetchone()[0]
            self.other_admin_id = conn.execute("SELECT id FROM users WHERE username='chen'").fetchone()[0]
            self.group_code = conn.execute("SELECT join_code FROM research_groups WHERE id=?", (self.group_id,)).fetchone()[0]
            self.other_code = server.new_group_code(conn)
            self.other_group_id = conn.execute(
                "INSERT INTO research_groups(name,owner_user_id,join_code,created_at) VALUES(?,?,?,?)",
                ("第二空间", self.teacher_id, self.other_code, server.now_iso()),
            ).lastrowid
            self.teacher_peer_id = self.add_user(conn, "teacher.peer", self.group_id, role="teacher")
            self.outside_id = self.add_user(conn, "student.outside", self.other_group_id)
        self.port = support.start_server(self).server_port
        self.teacher = self.login("teacher", support.TEACHER_PASSWORD)

    def add_user(self, conn, username, group_id, *, role="student", platform_flag=0):
        password_hash = conn.execute("SELECT password_hash FROM users WHERE id=?", (self.student_id,)).fetchone()[0]
        return conn.execute(
            "INSERT INTO users(username,name,role,password_hash,group_id,created_at,force_password,is_platform_admin) "
            "VALUES(?,?,?,?,?,?,0,?)",
            (username, username, role, password_hash, group_id, server.now_iso(), platform_flag),
        ).lastrowid

    def login(self, username="student", password=PASSWORD):
        client = support.Client(self.port)
        client.login(username, password)
        return client

    def grant_admin(self, user_id):
        self.teacher.ok(f"/api/accounts/{user_id}", {"extra_roles": ["admin"]}, "PUT")

    def student_admin(self):
        self.grant_admin(self.student_id)
        return self.login()

    def assert_status(self, client, expected, path, method="GET", body=None, *, error=None):
        status, response = client.request(path, method, None if body is None else json.dumps(body))
        self.assertEqual(status, expected, (method, path, response))
        if error is not None:
            self.assertEqual(response["error"], error)
        return response

    def record(self, client, collection, record_id):
        return next(item for item in client.ok("/api/state")[collection] if item["id"] == record_id)

    def protected_users(self):
        self.grant_admin(self.other_admin_id)
        with server.db() as conn:
            owner_id = self.add_user(conn, "student.owner", self.group_id)
            conn.execute(
                "INSERT INTO research_groups(name,owner_user_id,created_at) VALUES(?,?,?)",
                ("历史空间负责人", owner_id, server.now_iso()),
            )
            flagged_id = self.add_user(conn, "student.flagged", self.group_id, platform_flag=1)
        return {
            "teacher.peer": self.teacher_peer_id,
            "student.owner": owner_id,
            "student.flagged": flagged_id,
            "chen": self.other_admin_id,
        }

    def register_teacher(self, username):
        self.assert_status(support.Client(self.port), 201, "/api/register/teacher", "POST", {
            "username": username, "name": "申请教师", "institution": "测试单位",
            "group_name": "申请课题组", "email": f"{username}@example.test", "password": PASSWORD,
        })
        return next(item["id"] for item in self.teacher.ok("/api/accounts")["teacher_registrations"]
                    if item["username"] == username)

    def seed_record(self, conn, record_id, collection, owner_id, group_id, **item):
        now = server.now_iso()
        conn.execute(
            "INSERT INTO records(id,collection,owner_id,data_json,created_at,updated_at,group_id) VALUES(?,?,?,?,?,?,?)",
            (record_id, collection, owner_id, json.dumps({"id": record_id, **item}), now, now, group_id),
        )

    def test_teacher_authority_and_immediate_admin_session_revocation(self):
        ordinary_teacher = self.login("teacher.peer")
        student_path = f"/api/accounts/{self.student_id}"
        student = self.login()
        self.assert_status(student, 403, "/api/platform/overview")
        self.assert_status(ordinary_teacher, 403, student_path, "PUT", {"extra_roles": ["admin"]})
        self.assert_status(self.teacher, 400, f"/api/accounts/{self.teacher_peer_id}", "PUT", {"extra_roles": ["admin"]})
        self.assert_status(self.teacher, 400, "/api/accounts", "POST", {
            "username": "new.teacher", "name": "新教师", "role": "teacher", "password": PASSWORD,
            "extra_roles": ["admin"],
        })

        self.grant_admin(self.student_id)
        self.assertEqual(student.ok("/api/me")["user"]["roles"], ["student", "admin"])
        self.assertIs(student.ok("/api/workbench")["can_team"], True)
        student.ok("/api/platform/overview")
        self.assert_status(ordinary_teacher, 403, student_path, "PUT", {"extra_roles": []})
        # A teacher can update finance when the admin identity stays intact.
        self.assert_status(ordinary_teacher, 403, student_path, "PUT",
                           {"extra_roles": ["admin", "finance"], "password": "BlockedReset@123"})
        ordinary_teacher.ok(student_path, {"extra_roles": ["admin", "finance"]}, "PUT")
        self.assertEqual(student.ok("/api/me")["user"]["roles"], ["student", "admin", "finance"])
        student.ok("/api/finance")
        ordinary_teacher.ok(student_path, {"extra_roles": ["admin"]}, "PUT")
        self.assertEqual(student.ok("/api/me")["user"]["roles"], ["student", "admin"])
        self.assert_status(student, 403, "/api/finance")
        second_session = self.login()
        self.teacher.ok(student_path, {"extra_roles": []}, "PUT")
        self.assert_status(student, 401, "/api/state")
        self.assert_status(second_session, 401, "/api/platform/overview")

        ordinary_student = self.login()
        self.assertEqual(ordinary_student.ok("/api/me")["user"]["roles"], ["student"])
        self.assertFalse(ordinary_student.ok("/api/workbench")["can_team"])
        for path, method, body in (
            ("/api/platform/overview", "GET", None), ("/api/accounts", "GET", None),
            ("/api/records/announcements", "POST", {"title": "公告"}),
            ("/api/import", "POST", {"data": {"projects": []}}),
        ):
            self.assert_status(ordinary_student, 403, path, method, body)

    def test_student_admin_report_rights_and_replace_import(self):
        admin = self.student_admin()
        peer = self.login("zhou")
        with patch.object(server.report_schedule, "now", return_value=datetime(
            2026, 12, 6, 12, tzinfo=server.report_schedule.BEIJING,
        )):
            def submit(client, summary):
                draft = client.ok("/api/reports/draft")
                return client.ok("/api/records/reports", {
                    "week_start": draft["week_start"], "source_version": draft["source_version"],
                    "task_progress": [dict(task, progress=task["previous_progress"]) for task in draft["task_progress"]],
                    "summary": summary,
                })["id"]

            mine = submit(admin, "管理员的周报")
            theirs = submit(peer, "同组学生的周报")
            self.assert_status(peer, 403, "/api/report-schedule", "PUT", {"paused": True})
            updated = self.assert_status(admin, 200, "/api/report-schedule", "PUT", {"close_time": "18:00"})
            self.assertEqual(updated["report_schedule"]["closes_at"], "2026-12-07T18:00:00+08:00")
            self.assertEqual(self.teacher.ok("/api/state")["report_schedule"], updated["report_schedule"])
            with server.db() as conn:
                audit = conn.execute("SELECT group_id, user_id, actor_username FROM audit_log "
                                     "WHERE action='update_report_schedule'").fetchone()
            self.assertEqual(tuple(audit), (self.group_id, self.student_id, "student"))

            admin.ok(f"/api/records/reports/{mine}", {"summary": "更新自己的进展", "comment": "教师专属评语"}, "PUT")
            report = self.record(admin, "reports", mine)
            self.assertEqual((report["summary"], report["owner_id"], report["comment"]),
                             ("更新自己的进展", self.student_id, ""))

            for path in ("/api/state", "/api/export"):
                state = admin.ok(path)
                self.assertEqual(state["user"]["role"], "student")
                self.assertIn(mine, {item["id"] for item in state["reports"]})
                self.assertTrue(all(item["owner_id"] == self.student_id for item in state["reports"]))
            team = admin.ok("/api/workbench")
            self.assertIs(team["can_team"], True)
            self.assertNotIn(theirs, {item["record_id"] for item in team["items"]})
            self.assertIn(theirs, {item["record_id"] for item in self.teacher.ok("/api/workbench")["items"]})
            self.assert_status(admin, 403, f"/api/reports/draft?member_id={self.peer_id}")
            self.assert_status(admin, 403, "/api/records/reports", "POST", {"member_user_id": self.peer_id})
            path = f"/api/records/reports/{theirs}"
            self.assert_status(admin, 403, path, "PUT", {"summary": "更改同学的周报", "comment": "越权批阅"})
            self.assert_status(admin, 403, path, "DELETE")
            self.assert_status(admin, 403, f"/api/reports/{theirs}/reply-read", "POST", {})
            self.assert_status(admin, 404, "/api/workbench/action", "POST",
                               {"key": f"report_review:{theirs}", "action": "complete"})

            before = self.teacher.ok("/api/state")["reports"]
            old_project = self.teacher.ok("/api/records/projects", {"name": "旧项目"})["id"]
            admin.ok("/api/import", {"replace": True, "data": {
                "reports": [{"id": theirs, "summary": "尝试覆盖他人的周报"}],
                "projects": [{"id": "scheme-b-project", "name": "导入的项目"}],
            }})
            self.assertCountEqual(self.teacher.ok("/api/state")["reports"], before)
            projects = {item["id"] for item in admin.ok("/api/state")["projects"]}
            self.assertEqual(projects, {"scheme-b-project"})
            self.assertNotIn(old_project, projects)

    def test_approves_and_rejects_only_in_group_student_applications(self):
        admin = self.student_admin()
        applicant = support.Client(self.port)
        for username, code in (("approve.student", self.group_code), ("reject.student", self.group_code),
                               ("outside.applicant", self.other_code)):
            self.assert_status(applicant, 201, "/api/register/student", "POST", {
                "username": username, "name": username, "password": PASSWORD, "join_code": code,
            })
        with server.db() as conn:
            outsider = conn.execute("SELECT id FROM student_registrations WHERE username='outside.applicant'").fetchone()[0]
        self.assert_status(admin, 404, f"/api/student-registrations/{outsider}/approve", "POST", {})
        students = {item["username"]: item["id"] for item in admin.ok("/api/state")["student_registrations"]}
        self.assertEqual(set(students), {"approve.student", "reject.student"})
        admin.ok(f"/api/student-registrations/{students['approve.student']}/approve", {"group": "医学视觉组"})
        admin.ok(f"/api/student-registrations/{students['reject.student']}/reject", {})
        statuses = {item["username"]: item["status"] for item in admin.ok("/api/state")["student_registrations"]}
        self.assertEqual(statuses, {"approve.student": "approved", "reject.student": "rejected"})
        approved = self.login("approve.student")
        self.assertEqual(approved.ok("/api/state")["current_member_group"], "医学视觉组")
        self.assert_status(applicant, 403, "/api/login", "POST", {"username": "reject.student", "password": PASSWORD})

    def test_manages_group_records_and_updates_another_members_output_activity(self):
        admin = self.student_admin()
        for collection, label, fields in (
            ("announcements", "title", {"content": "协管公告"}),
            ("members", "name", {"group": "医学语言组"}),
            ("projects", "name", {"status": "进行中"}),
            ("outputs", "title", {"type": "论文", "stage": "撰写"}),
            ("events", "title", {"type": "组会", "date": "2030-04-10", "status": "已确认"}),
            ("literature", "title", {"summary": "协管资源"}),
            ("resource_projects", "name", {"description": "协管资源项目"}),
        ):
            with self.subTest(collection=collection):
                base = f"/api/records/{collection}"
                created = admin.ok(base, {label: "协管新建", **fields})["id"]
                self.assertEqual(self.record(self.teacher, collection, created)[label], "协管新建")
                existing = self.teacher.ok(base, {label: "教师创建", **fields})["id"]
                self.assertTrue(self.record(admin, collection, existing)["_can_edit"])
                admin.ok(f"{base}/{existing}", {label: "协管更新"}, "PUT")
                self.assertEqual(self.record(self.teacher, collection, existing)[label], "协管更新")
                if collection == "outputs":
                    admin.ok(f"/api/outputs/{existing}/activity", {"kind": "note", "content": "协管更新成果过程"})
                    history = self.record(self.teacher, collection, existing)["history"]
                    self.assertEqual(history[-1]["content"], "协管更新成果过程")
                for record_id in (created, existing):
                    admin.ok(f"{base}/{record_id}", method="DELETE")
                remaining = {item["id"] for item in self.teacher.ok("/api/state")[collection]}
                self.assertTrue({created, existing}.isdisjoint(remaining))

    def test_todos_preserve_private_items_and_the_other_assigners_authority(self):
        admin = self.student_admin()
        peer = self.login("zhou")
        base = "/api/records/todos"
        mine = admin.ok(base, {"title": "自己的待办"})["id"]
        private = peer.ok(base, {"title": "同学的个人待办"})["id"]
        teacher_assigned = self.teacher.ok(base, {"title": "教师给同学的待办", "assignee_id": self.peer_id})["id"]
        teacher_assigned_to_me = self.teacher.ok(base, {"title": "教师给我的待办", "assignee_id": self.student_id})["id"]
        assigned = admin.ok(base, {"title": "学生管理员给同学的待办", "assignee_id": self.peer_id})["id"]

        for endpoint, key in (("/api/state", "id"), ("/api/export", "id"), ("/api/workbench", "record_id")):
            payload = admin.ok(endpoint)
            items = payload["items"] if endpoint == "/api/workbench" else payload["todos"]
            ids = {item[key] for item in items}
            self.assertTrue({mine, assigned, teacher_assigned_to_me}.issubset(ids))
            self.assertTrue({private, teacher_assigned}.isdisjoint(ids))
        self.assertTrue(self.record(admin, "todos", assigned)["_can_edit"])
        self.assertFalse(self.record(admin, "todos", teacher_assigned_to_me)["_can_edit"])
        admin.ok(f"{base}/{mine}", {"title": "更新自己的待办"}, "PUT")
        admin.ok(f"{base}/{assigned}", {"title": "更新自己指派的待办"}, "PUT")
        self.assertEqual(self.record(peer, "todos", assigned)["assigned_by_id"], self.student_id)
        for record_id in (private, teacher_assigned, teacher_assigned_to_me):
            self.assert_status(admin, 403, f"{base}/{record_id}", "PUT", {"title": "越权修改"})
            self.assert_status(admin, 403, f"{base}/{record_id}", "DELETE")
        self.assert_status(admin, 404, "/api/workbench/action", "POST",
                           {"key": f"todos:{teacher_assigned}", "action": "postpone", "deadline": "2030-01-01"})
        self.assert_status(admin, 403, "/api/workbench/action", "POST",
                           {"key": f"todos:{teacher_assigned_to_me}", "action": "postpone", "deadline": "2030-01-01"})

        admin.ok(f"{base}/{assigned}", method="DELETE")
        self.assertNotIn(assigned, {item["id"] for item in peer.ok("/api/state")["todos"]})
        admin.ok("/api/import", {"replace": True, "data": {"todos": [
            {"id": private, "title": "尝试替换私人待办"},
            {"id": teacher_assigned, "title": "尝试替换教师指派"},
            {"id": "untrusted-assignment", "title": "导入待办", "owner_id": self.peer_id,
             "assigned_by_id": self.teacher_id},
        ]}})
        self.assertEqual(self.record(peer, "todos", private)["title"], "同学的个人待办")
        self.assertEqual(self.record(peer, "todos", teacher_assigned)["title"], "教师给同学的待办")
        self.assertEqual(self.record(admin, "todos", teacher_assigned_to_me)["title"], "教师给我的待办")
        imported = self.record(admin, "todos", "untrusted-assignment")
        self.assertEqual((imported["owner_id"], imported["assigned_by_id"]), (self.student_id, None))

    def test_group_conference_watches_preserve_other_members_private_watches(self):
        admin = self.student_admin()
        peer = self.login("zhou")
        base = "/api/records/conference_watches"
        manual = {"mode": "manual", "year": 2030, "original_time": "2030-04-12 18:00", "timezone": "UTC+8"}
        private_body = {**manual, "title": "同学的个人关注", "visibility": "personal"}
        private = peer.ok(base, private_body)["id"]
        shared = self.teacher.ok(base, {**manual, "title": "教师组内关注", "visibility": "group"})["id"]
        personal_to_admin = self.teacher.ok(base, {
            **manual, "title": "仅面向管理员的关注", "visibility": "personal", "recipient_user_id": self.student_id,
        })["id"]
        created = admin.ok(base, {**manual, "title": "学生管理员关注"})["id"]
        self.assertEqual(self.record(peer, "conference_watches", created)["visibility"], "group")
        admin.ok(f"{base}/{shared}", {**manual, "title": "管理员更新组内关注"}, "PUT")
        self.assertEqual(self.record(peer, "conference_watches", shared)["snapshot"]["title"], "管理员更新组内关注")
        for endpoint in ("/api/state", "/api/export"):
            ids = {item["id"] for item in admin.ok(endpoint)["conference_watches"]}
            self.assertTrue({shared, created, personal_to_admin}.issubset(ids))
            self.assertNotIn(private, ids)
        self.assertFalse(any(item["source"] == "conference_watches" for item in admin.ok("/api/workbench")["items"]))
        self.assertFalse(self.record(admin, "conference_watches", personal_to_admin)["_can_edit"])
        for method, body in (("PUT", private_body), ("DELETE", None)):
            self.assert_status(admin, 404, f"{base}/{private}", method, body)
            self.assert_status(admin, 403, f"{base}/{personal_to_admin}", method, body)
        admin.ok(f"{base}/{shared}", method="DELETE")
        admin.ok("/api/import", {"replace": True, "data": {"conference_watches": []}})
        self.assertEqual({item["id"] for item in peer.ok("/api/state")["conference_watches"]}, {private})
        self.assertEqual({item["id"] for item in admin.ok("/api/state")["conference_watches"]}, {personal_to_admin})

    def test_ordinary_student_account_lifecycle_accepts_existing_client_payloads(self):
        admin = self.student_admin()
        username = "created.student"
        temporary = "TempStudent@123"
        admin.ok("/api/accounts", {
            "username": username, "name": "新成员", "role": "student", "password": temporary, "extra_roles": [],
        })
        accounts = {item["username"]: item for item in admin.ok("/api/accounts")["accounts"]}
        account = accounts[username]
        self.assertEqual((account["roles"], account["group_id"]), (["student"], self.group_id))
        path = f"/api/accounts/{account['id']}"
        created = self.login(username, temporary)
        self.assertEqual(self.assert_status(created, 403, "/api/state")["code"], "force_password_required")
        created.ok("/api/change-password", {"current_password": temporary, "new_password": PASSWORD})
        created.ok("/api/state")
        new_password = "ResetStudent@123"
        admin.ok(path, {"password": new_password}, "PUT")
        self.assert_status(created, 401, "/api/state")
        self.assert_status(created, 401, "/api/login", "POST", {"username": username, "password": PASSWORD})
        created = self.login(username, new_password)
        self.assertTrue(created.ok("/api/me")["user"]["force_password"])

        admin.ok(path, {"active": False}, "PUT")
        self.assertIsNone(created.ok("/api/me")["user"])
        self.assert_status(created, 401, "/api/login", "POST", {"username": username, "password": new_password})
        admin.ok(path, {"active": True}, "PUT")
        created = self.login(username, new_password)
        admin.ok(path, method="DELETE")
        self.assertIsNone(created.ok("/api/me")["user"])
        self.assertNotIn(username, {item["username"] for item in admin.ok("/api/accounts")["accounts"]})

    def test_accounts_teacher_governance_finance_and_workspace_boundaries(self):
        admin = self.student_admin()
        registration = self.register_teacher("review.teacher")
        self.assertEqual(admin.ok("/api/accounts")["teacher_registrations"], [])
        state = admin.ok("/api/state")
        self.assertEqual((state["teacher_registrations"], state["platform_teachers"]), ([], []))
        for action in ("approve", "reject"):
            self.assert_status(admin, 403, f"/api/teacher-registrations/{registration}/{action}", "POST", {},
                               error="仅教师平台管理员可审批教师注册申请")
        self.assert_status(admin, 403, f"/api/platform/teachers/{self.teacher_peer_id}", "PUT", {"active": False})
        self.assertEqual(self.teacher.ok("/api/accounts")["teacher_registrations"][0]["status"], "pending")

        create = {"username": "blocked.account", "name": "越权账号", "role": "student", "password": PASSWORD}
        self.assert_status(admin, 403, "/api/accounts", "POST", {**create, "role": "teacher"})
        for roles in (["admin"], ["finance"], ["admin", "finance"], None, "finance", {}):
            with self.subTest(roles=roles):
                self.assert_status(admin, 403, "/api/accounts", "POST", {**create, "extra_roles": roles},
                                   error="仅教师可以配置附加身份")
        peer_path = f"/api/accounts/{self.peer_id}"
        for roles in (["admin"], ["finance"], ["admin", "finance"]):
            self.assert_status(admin, 403, peer_path, "PUT", {"extra_roles": roles}, error="仅教师可以配置附加身份")
        self.teacher.ok(peer_path, {"extra_roles": ["finance"]}, "PUT")
        self.assert_status(admin, 403, peer_path, "PUT", {"extra_roles": []}, error="仅教师可以配置附加身份")
        peer = self.login("zhou")
        ledger = peer.ok("/api/finance", {
            "title": "财务私有记录", "handler": "同组财务成员", "initiated_at": "2026-12-01",
        })["id"]
        for path, method, body in (
            ("/api/finance", "GET", None), ("/api/finance", "POST", {"title": "越权台账"}),
            (f"/api/finance/{ledger}", "PUT", {"title": "越权更新"}), (f"/api/finance/{ledger}", "DELETE", None),
            ("/api/workspaces", "POST", {"label": "越权创建空间"}),
            ("/api/research-group", "PUT", {"name": "越权更新课题组"}),
        ):
            self.assert_status(admin, 403, path, method, body)
        self.assertNotIn(ledger, {item["record_id"] for item in admin.ok("/api/workbench")["items"]})

        protected = {**self.protected_users(), "teacher": self.teacher_id, "student": self.student_id}
        for username, user_id in protected.items():
            path = f"/api/accounts/{user_id}"
            with self.subTest(username=username):
                self.assert_status(admin, 403, path, "PUT", {"password": "BlockedReset@123"})
                self.assert_status(admin, 403, path, "PUT", {"active": False})
                self.assert_status(admin, 403, path, "PUT", {"extra_roles": []})
                self.assert_status(admin, 403, path, "DELETE")
        self.assertEqual(admin.ok("/api/me")["user"]["roles"], ["student", "admin"])
        accounts = {item["username"]: item for item in admin.ok("/api/accounts")["accounts"]}
        self.assertTrue(all(accounts[username]["active"] for username in protected))
        self.assertNotIn("blocked.account", accounts)

    def test_teacher_governance_rechecks_actor_after_the_initial_authorization(self):
        registration = self.register_teacher("fresh.teacher")
        original_fresh_user = server.workspaces.fresh_user

        def demote(conn, user):
            self.assertTrue(conn.in_transaction)
            conn.execute("UPDATE users SET role='student', extra_roles=? WHERE id=?", ('["admin"]', user["id"]))
            return original_fresh_user(conn, user)

        for path, method, body, error in (
            (f"/api/teacher-registrations/{registration}/approve", "POST", {}, "仅教师平台管理员可审批教师注册申请"),
            (f"/api/platform/teachers/{self.teacher_peer_id}", "PUT", {"active": False}, "仅教师平台管理员可以管理教师账号"),
        ):
            with self.subTest(path=path):
                with patch.object(server.workspaces, "fresh_user", side_effect=demote):
                    self.assert_status(self.teacher, 403, path, method, body, error=error)
                with server.db() as conn:
                    conn.execute("UPDATE users SET role='teacher', extra_roles='[]' WHERE id=?", (self.teacher_id,))
        self.assertEqual(self.teacher.ok("/api/accounts")["teacher_registrations"][0]["status"], "pending")
        self.assertEqual(self.teacher_peer_id, self.login("teacher.peer").ok("/api/me")["user"]["id"])

    def test_overview_and_pending_outputs_follow_the_students_home_group(self):
        admin = self.student_admin()
        self.register_teacher("pending.teacher")
        with server.db() as conn:
            for output_id, group_id in (
                ("claim-bind", self.group_id), ("claim-dismiss", self.group_id), ("claim-outside", self.other_group_id),
            ):
                self.seed_record(conn, output_id, "outputs", self.teacher_id, group_id, title=output_id, responsible="旧成员")
                conn.execute("INSERT INTO pending_output_owners VALUES(?,?,?,?)",
                             (output_id, group_id, "旧成员", self.teacher_id))

        overview = admin.ok("/api/platform/overview")
        self.assertIs(overview["can_manage_teachers"], False)
        self.assertEqual(overview["metrics"]["pending_teacher_registrations"], 0)
        self.assertEqual(overview["metrics"]["pending_output_claims"], 2)
        teacher_overview = self.teacher.ok("/api/platform/overview")
        self.assertIs(teacher_overview["can_manage_teachers"], True)
        self.assertEqual(teacher_overview["metrics"]["pending_teacher_registrations"], 1)
        self.assertEqual(teacher_overview["metrics"]["pending_output_claims"], 3)

        base = "/api/platform/pending-outputs"
        pending = admin.ok(base, headers={"X-Workspace-ID": str(self.other_group_id)})
        self.assertEqual({item["output_id"] for item in pending["items"]}, {"claim-bind", "claim-dismiss"})
        candidates = pending["candidates_by_group"]
        self.assertEqual(set(candidates), {str(self.group_id)})
        self.assertIn(self.peer_id, {row["id"] for row in candidates[str(self.group_id)]})
        self.assert_status(admin, 404, f"{base}/claim-outside/bind", "POST", {"student_id": self.outside_id})
        self.assert_status(admin, 404, f"{base}/claim-outside", "DELETE")
        self.assert_status(admin, 400, f"{base}/claim-bind/bind", "POST", {"student_id": self.outside_id})
        self.assertEqual(admin.ok(f"{base}/claim-bind/bind", {"student_id": self.peer_id})["student_id"], self.peer_id)
        admin.ok(f"{base}/claim-dismiss", method="DELETE")
        self.assertEqual(admin.ok(base)["items"], [])
        self.assertEqual(admin.ok("/api/platform/overview")["metrics"]["pending_output_claims"], 0)
        self.assertEqual(self.record(admin, "outputs", "claim-bind")["owner_id"], self.peer_id)
        self.assertEqual(self.record(admin, "outputs", "claim-dismiss")["owner_id"], self.teacher_id)
        self.assertEqual([item["output_id"] for item in self.teacher.ok(base)["items"]], ["claim-outside"])

    def test_platform_sessions_protect_accounts_in_every_revoke_mode(self):
        admin = self.student_admin()
        protected = self.protected_users()
        protected_clients = {name: self.login(name) for name in protected}
        peer = self.login("zhou")
        outside = self.login("student.outside")
        second_admin_session = self.login()
        base = "/api/platform/sessions"
        revoke = f"{base}/revoke"
        sessions = admin.ok(base)
        current = sessions["current_session_id"]
        details = {item["username"]: item for item in sessions["items"]}
        self.assertIs(details["teacher"]["is_platform_admin"], True)
        self.assertIs(details["student.flagged"]["is_platform_admin"], True)
        self.assertIs(details["chen"]["is_platform_admin"], False)
        self.assertIs(details["chen"]["is_admin_role"], True)
        self.assertIs(details["student"]["is_admin_role"], True)
        self.assertIs(details["student.owner"]["is_admin_role"], False)
        self.assertIs(details["zhou"]["protected"], False)
        self.assertIs(details["zhou"]["is_admin_role"], False)
        self.assert_status(admin, 400, revoke, "POST", {"mode": "single", "session_id": current})
        for name, user_id in {**protected, "teacher": self.teacher_id}.items():
            with self.subTest(name=name):
                self.assertIs(details[name]["protected"], True)
                for body in ({"mode": "single", "session_id": details[name]["session_id"]},
                             {"mode": "user", "user_id": user_id}):
                    self.assert_status(admin, 403, revoke, "POST", body,
                                       error="仅教师平台管理员可强制下线教师或管理员会话")
        self.assertEqual(admin.ok(revoke, {"mode": "single", "session_id": details["zhou"]["session_id"]})["revoked"], 1)
        self.assertEqual(admin.ok(revoke, {"mode": "user", "user_id": self.outside_id})["revoked"], 1)
        self.assert_status(peer, 401, "/api/state")
        self.assert_status(outside, 401, "/api/state")
        self.assertEqual(admin.ok(revoke, {"mode": "user", "user_id": self.student_id})["revoked"], 1)
        self.assert_status(second_admin_session, 401, "/api/state")

        peer = self.login("zhou")
        outside = self.login("student.outside")
        second_admin_session = self.login()
        self.assertEqual(admin.ok(revoke, {"mode": "others"})["revoked"], 3)
        for client in (peer, outside, second_admin_session):
            self.assert_status(client, 401, "/api/state")
        for client in (self.teacher, *protected_clients.values()):
            client.ok("/api/state")
        self.assertEqual(admin.ok(base)["current_session_id"], current)
        self.assertEqual({item["username"] for item in admin.ok(base)["items"]}, {"teacher", "student", *protected})

    def test_audit_list_and_both_exports_use_identical_scope(self):
        admin = self.student_admin()
        with server.db() as conn:
            conn.executemany(
                "INSERT INTO audit_log(user_id,action,target,group_id,created_at) VALUES(?,?,?,?,?)",
                ((self.teacher_id, action, f"scheme-b-audit-{label}", group_id, server.now_iso())
                 for action, label, group_id in (
                     ("put", "own-business", self.group_id),
                     ("output_activity", "other-business", self.other_group_id),
                     ("delete", "unscoped-business", None),
                     ("login", "other-safe", self.other_group_id),
                     ("approve_teacher_registration", "unscoped-safe", None),
                 )),
            )
        query = "q=scheme-b-audit"
        base = "/api/platform/audit-logs"
        expected = {"scheme-b-audit-own-business", "scheme-b-audit-other-safe", "scheme-b-audit-unscoped-safe"}
        result = admin.ok(f"{base}?{query}", headers={"X-Workspace-ID": str(self.other_group_id)})
        self.assertEqual(result["total"], 3)
        self.assertEqual({item["target"] for item in result["items"]}, expected)
        self.assertTrue({"put", "login", "approve_teacher_registration"}.issubset(result["actions"]))
        self.assertTrue({"output_activity", "delete"}.isdisjoint(result["actions"]))
        as_json = admin.ok(f"{base}/export?format=json&{query}")
        self.assertEqual(as_json["total"], 3)
        self.assertEqual({item["target"] for item in as_json["items"]}, expected)
        status, data, headers = admin.request(f"{base}/export?format=csv&{query}", raw=True)
        self.assertEqual((status, headers["Content-Type"]), (200, "text/csv; charset=utf-8"))
        self.assertEqual({row["目标"] for row in csv.DictReader(io.StringIO(data.decode("utf-8-sig")))}, expected)

    def test_backup_download_requires_current_password_and_contains_the_platform_snapshot(self):
        admin = self.student_admin()
        peer = self.login("zhou")
        payload = b"attachment included in the platform snapshot"
        peer.ok("/api/attachments", {"filename": "snapshot.txt", "data": base64.b64encode(payload).decode()})
        self.teacher.ok(f"/api/accounts/{self.peer_id}", {"extra_roles": ["finance"]}, "PUT")
        ledger = peer.ok("/api/finance", {
            "title": "平台备份内的报销台账", "handler": "财务成员", "initiated_at": "2026-12-01",
        })["id"]
        with server.db() as conn:
            self.seed_record(conn, "snapshot-report", "reports", self.peer_id, self.group_id, summary="同组成员周报")
            self.seed_record(conn, "snapshot-outside", "projects", self.outside_id, self.other_group_id, name="他组项目")

        base = "/api/platform/backups"
        self.assertEqual(admin.ok(base)["items"], [])
        backup = admin.ok(f"{base}/create", {})["backup"]
        self.assertEqual(backup["integrity"], "ok")
        self.assertEqual([item["id"] for item in admin.ok(base)["items"]], [backup["id"]])
        data = {"id": backup["id"], "password": PASSWORD}
        self.assert_status(admin, 403, f"{base}/download", "POST", {**data, "password": "incorrect"})
        status, content, headers = admin.request(f"{base}/download", "POST", json.dumps(data), raw=True)
        self.assertEqual((status, headers["Content-Type"]), (200, "application/zip"))
        db_copy = self.path.parent / "downloaded.db"
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            db_copy.write_bytes(archive.read("zhixing.db"))
            self.assertEqual(json.loads(archive.read("manifest.json"))["backup_id"], backup["id"])
            with tarfile.open(fileobj=io.BytesIO(archive.read("attachments.tar.gz")), mode="r:gz") as files:
                attachment, = [member for member in files.getmembers() if member.isfile()]
                with files.extractfile(attachment) as saved:
                    self.assertEqual(saved.read(), payload)
        with closing(sqlite3.connect(db_copy)) as conn:
            self.assertEqual(conn.execute("PRAGMA integrity_check").fetchone()[0], "ok")
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM sessions").fetchone()[0], 0)
            self.assertEqual(
                {row[0] for row in conn.execute("SELECT id FROM records WHERE id LIKE 'snapshot-%'")},
                {"snapshot-report", "snapshot-outside"},
            )
            self.assertIsNotNone(conn.execute("SELECT 1 FROM finance_records WHERE id=?", (ledger,)).fetchone())
        admin.ok("/api/platform/overview")


if __name__ == "__main__":
    unittest.main()
