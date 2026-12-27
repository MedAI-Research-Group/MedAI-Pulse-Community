"""Exercise compute SSO over HTTP with isolated accounts."""
import base64
import hashlib
import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import test_backend_security as support

server = support.server
PUBLIC_URL = "https://compute.example.test/dashboard"
TEST_SECRET = "compute-test-secret-for-disposable-accounts"
LAUNCH = "/api/compute-platform/launch"
VERIFY = "/api/internal/compute-sso/verify"
STATUS = "/api/internal/compute-sso/status"


class ComputeSSOTests(support.DatabaseCase):
    def setUp(self):
        super().setUp()
        self.enterContext(patch.multiple(
            server, COOKIE_SECURE=False, LOGIN_ATTEMPTS={}, TRUST_PROXY=False,
            PASSWORD_ITERATIONS=10_000,
        ))
        server.init_db()
        with server.db() as conn:
            conn.execute("UPDATE users SET force_password=0")
            conn.execute("UPDATE users SET extra_roles='[\"admin\"]' WHERE username='zhou'")
            conn.execute(
                "INSERT INTO users(username,name,role,password_hash,group_id,created_at,force_password) "
                "SELECT 'other.teacher','普通教师','teacher',password_hash,group_id,created_at,0 "
                "FROM users WHERE username='teacher'"
            )
        self.port = support.start_server(self).server_port

    def configure(self, url=PUBLIC_URL, secret=TEST_SECRET, internal_url=""):
        return patch.multiple(
            server, COMPUTE_URL=url, COMPUTE_SSO_SECRET=secret,
            COMPUTE_INTERNAL_URL=internal_url,
        )

    def login(self, username="student"):
        client = support.Client(self.port)
        password = support.TEACHER_PASSWORD if "teacher" in username else support.STUDENT_PASSWORD
        return client, client.login(username, password)

    def test_compute_password_returns_only_one_time_code_and_preserves_binding(self):
        origin = "https://compute.example.test"
        headers = {"Origin": origin, "Content-Type": "application/json"}
        client = support.Client(self.port)
        path = "/api/compute-platform/login"
        with self.configure():
            status, _, cors = client.request(path, "OPTIONS", headers={
                "Origin": origin, "Access-Control-Request-Method": "POST",
            }, raw=True)
            self.assertEqual(status, 204)
            self.assertEqual(cors["Access-Control-Allow-Origin"], origin)
            self.assertNotIn("Access-Control-Allow-Credentials", cors)
            student, _ = self.login()
            _, existing = self.verify(self.issue(student))
            self.assertEqual(existing["workspace_id"], student.ok("/api/me")["user"]["group_id"])
            data = {"username": "student", "password": support.STUDENT_PASSWORD}
            status, raw, result = client.request(path, "POST", json.dumps(data), headers, raw=True)
            self.assertEqual(status, 200)
            self.assertEqual(result["Access-Control-Allow-Origin"], origin)
            self.assertEqual(result["Cache-Control"], "no-store")
            self.assertNotIn("Set-Cookie", result)
            self.assertEqual(set(json.loads(raw)), {"code"})
            code = json.loads(raw)["code"]
            self.assertEqual(self.verify(code), (200, existing))
            self.assertEqual(self.verify(code)[0], 401)
            with server.db() as conn:
                self.assertEqual(conn.execute("SELECT count(*) FROM sessions").fetchone()[0], 1)
            admin = {"username": "teacher", "password": support.TEACHER_PASSWORD}
            _, grant = self.verify(client.ok(path, admin, headers=headers)["code"])
            self.assertEqual(grant["compute_role"], "admin")

    def test_compute_login_checks_origin_account_and_shared_attempt_budget(self):
        path = "/api/compute-platform/login"
        headers = {"Origin": "https://compute.example.test", "Content-Type": "application/json"}
        data = {"username": "student", "password": support.STUDENT_PASSWORD}
        client = support.Client(self.port)
        with self.configure(url=""):
            self.assertEqual(client.post(path, data, headers=headers)[0], 403)
        with self.configure():
            for origin in ("null", "", "https://compute.example.test.invalid"):
                status, _, result = client.request(path, "POST", json.dumps(data),
                                                   {**headers, "Origin": origin}, raw=True)
                self.assertEqual(status, 403)
                self.assertNotIn("Access-Control-Allow-Origin", result)
            self.assertEqual(client.post(path, data, headers={"Origin": headers["Origin"]})[0], 415)
            with server.db() as conn:
                conn.execute("UPDATE users SET force_password=1 WHERE username='student'")
            self.assertEqual(client.post(path, data, headers=headers)[1]["code"], "force_password_required")
            with server.db() as conn:
                conn.execute("UPDATE users SET force_password=0,active=0 WHERE username='student'")
            self.assertEqual(client.post(path, data, headers=headers)[0], 401)
            with server.db() as conn:
                conn.execute("UPDATE users SET active=1 WHERE username='student'")
            with patch.object(server, "LOGIN_ATTEMPT_LIMIT", 3):
                self.assertEqual(client.post(path, {**data, "password": "wrong"}, headers=headers)[0], 401)
                self.assertEqual(client.post("/api/login", data)[0], 429)
                self.assertEqual(client.post(path, data, headers=headers)[0], 429)
            with server.db() as conn:
                self.assertEqual(conn.execute("SELECT count(*) FROM compute_sso_codes").fetchone()[0], 0)

    def test_state_reports_configuration_and_access_for_all_member_roles(self):
        for username, level in (("teacher", "admin"), ("zhou", "admin"),
                                ("other.teacher", "member"), ("student", "member")):
            with self.subTest(username=username):
                client, _ = self.login(username)
                for url, secret, enabled in ((PUBLIC_URL, TEST_SECRET, True),
                                             ("", TEST_SECRET, False),
                                             ("ftp://compute.example.test", TEST_SECRET, False),
                                             ("http://", TEST_SECRET, False),
                                             (PUBLIC_URL, "too-short", False)):
                    with self.configure(url, secret):
                        self.assertEqual(
                            client.ok("/api/state")["compute_platform"],
                            {"enabled": enabled, "access_level": level, "label": "算力平台"},
                        )

    def test_launch_requires_an_eligible_session_and_audits_fragment_launch(self):
        student, identity = self.login()
        self.assertEqual(support.Client(self.port).post(LAUNCH, {})[0], 401)
        with self.configure(url=""):
            self.assertEqual(student.post(LAUNCH, {})[0], 503)
        with self.configure():
            self.assertEqual(student.post(LAUNCH, {}, headers={"X-CSRF-Token": ""})[0], 403)
            launch = student.ok(LAUNCH, {})
            url = urlsplit(launch["launch_url"])
            self.assertEqual(url._replace(fragment="").geturl(), PUBLIC_URL)
            self.assertEqual(launch["access_level"], "member")
            route, query = url.fragment.split("?")
            self.assertEqual(route, "/sso")
            code, = parse_qs(query)["code"]
            self.assertRegex(code, r"^[A-Za-z0-9_-]{43}$")
            self.assertEqual(len(base64.urlsafe_b64decode(code + "=")), 32)
            admin, _ = self.login("teacher")
            audit, = admin.ok("/api/platform/audit-logs?category=auth&action=compute_platform_launch")["items"]
            self.assertEqual(audit["user_id"], identity["id"])
            self.assertNotIn(code, audit["target"])

            with server.db() as conn:
                conn.execute("UPDATE users SET force_password=1 WHERE id=?", (identity["id"],))
            status, error = student.post(LAUNCH, {})
            self.assertEqual((status, error["code"]), (403, "force_password_required"))
            with server.db() as conn:
                conn.execute("UPDATE users SET active=0,force_password=0 WHERE id=?", (identity["id"],))
            self.assertEqual(student.post(LAUNCH, {})[0], 403)

    def issue(self, client):
        fragment = urlsplit(client.ok(LAUNCH, {})["launch_url"]).fragment
        return parse_qs(fragment.split("?")[1])["code"][0]

    def verify(self, code, secret=TEST_SECRET):
        return support.Client(self.port).post(VERIFY, {"code": code}, headers={"X-MedAI-SSO-Secret": secret})

    def test_usage_launch_binds_teacher_workspace_and_denies_students(self):
        path = "/api/compute-platform/usage"
        with self.configure():
            student, _ = self.login()
            teacher, viewer = self.login("other.teacher")
            self.assertEqual(student.post(path, {})[0], 403)
            self.assertEqual(teacher.post(path, {}, headers={"X-Workspace-ID": "987654"})[0], 403)
            fragment = urlsplit(teacher.ok(path, {})["launch_url"]).fragment
            query = parse_qs(fragment.split("?")[1])
            self.assertEqual(query["usageWorkspace"], [str(viewer["group_id"])])
            self.assertEqual(self.verify(query["code"][0])[1]["sub"], f"medai-pulse:user:{viewer['id']}")
            admin, _ = self.login("teacher")
            self.assertIn("&usageWorkspace=0", admin.ok(path, {})["launch_url"])

    def test_research_snapshot_tracks_current_workspace_and_primary_direction(self):
        client, owner = self.login()
        headers = {"X-MedAI-SSO-Secret": TEST_SECRET}
        body = {"sub": f"medai-pulse:user:{owner['id']}", "research": True, "workspace_id": 99}
        with self.configure():
            self.assertEqual(client.post(STATUS, body)[0], 403)
            with server.db() as conn:
                conn.execute("UPDATE users SET name='同名' WHERE role='student'")
                server.ensure_member_record(conn, owner["id"], owner["group_id"], "同名")
                server.update_linked_member(conn, owner["id"], owner["group_id"], area=" 影像 、 文本 ")
            first = client.ok(STATUS, body, headers=headers)
            self.assertEqual(first["workspace_id"], owner["group_id"])
            self.assertEqual(first["direction"], "影像")
            self.assertEqual(first["compute_role"], "member")
            self.assertNotIn("direction", client.ok(STATUS, {"sub": body["sub"]}, headers=headers))
            with server.db() as conn:
                server.update_linked_member(conn, owner["id"], owner["group_id"], area="文本")
            second = client.ok(STATUS, body, headers=headers)
            self.assertNotEqual(first["direction_id"], second["direction_id"])
            with server.db() as conn:
                group = conn.execute(
                    "INSERT INTO research_groups(name,created_at) VALUES('新空间',?)", (server.now_iso(),)
                ).lastrowid
                conn.execute("UPDATE users SET group_id=?, research_area='旧方向' WHERE id=?", (group, owner["id"]))
            moved = client.ok(STATUS, body, headers=headers)
            self.assertEqual(moved["workspace_id"], group)
            self.assertNotIn("direction", moved)
            self.assertNotIn("direction_id", moved)
            with server.db() as conn:
                conn.execute("UPDATE users SET active=0 WHERE id=?", (owner["id"],))
            self.assertEqual(client.post(STATUS, body, headers=headers)[0], 401)

    def test_report_scope_checks_service_teacher_and_workspace_by_subject(self):
        path = "/api/internal/compute-sso/report-scope"
        headers = {"X-MedAI-SSO-Secret": TEST_SECRET}
        student, owner = self.login()
        teacher, viewer = self.login("other.teacher")
        body = {"sub": f"medai-pulse:user:{viewer['id']}", "workspace_id": 0}
        with self.configure():
            self.assertEqual(teacher.post(path, body)[0], 403)
            scope = teacher.ok(path, body, headers=headers)
            self.assertEqual(scope["sub"], body["sub"])
            self.assertEqual(scope["workspace_id"], viewer["group_id"])
            self.assertIn(f"medai-pulse:user:{owner['id']}", scope["subjects"])
            self.assertNotIn(body["sub"], scope["subjects"])
            self.assertEqual(teacher.post(path, {**body, "workspace_id": 987654}, headers=headers)[0], 403)
            body["sub"] = f"medai-pulse:user:{owner['id']}"
            self.assertEqual(student.post(path, body, headers=headers)[0], 403)

    def test_old_codes_cannot_grant_membership_and_restoration_changes_session_version(self):
        student, identity = self.login()
        with self.configure():
            old = self.issue(student)
            with server.db() as conn:
                conn.execute("UPDATE compute_sso_codes SET compute_role='readonly'")
            self.assertEqual(self.verify(old)[0], 401)
            _, grant = self.verify(self.issue(student))
            self.assertEqual(grant["compute_role"], "member")
            admin, _ = self.login("teacher")
            for active in (False, True):
                admin.ok(f"/api/accounts/{identity['id']}", {"active": active}, "PUT")
            _, status = admin.post(STATUS, {"sub": grant["sub"]}, headers={"X-MedAI-SSO-Secret": TEST_SECRET})
            self.assertGreater(status["session_version"], grant["session_version"])

    def test_verification_requires_shared_secret_and_uses_current_role_exactly_once(self):
        student, identity = self.login()
        with self.configure():
            code = self.issue(student)
            self.assertEqual(self.verify(code, "")[0], 403)
            self.assertEqual(self.verify(code, "wrong")[0], 403)
            with self.configure(url=""):
                self.assertEqual(self.verify(code)[0], 403)
            with server.db() as conn:
                conn.execute("UPDATE users SET name='新名字',extra_roles='[\"admin\"]' WHERE id=?", (identity["id"],))
            with ThreadPoolExecutor(max_workers=4) as pool:
                responses = list(pool.map(self.verify, [code] * 4))
            self.assertEqual(sorted(status for status, _ in responses), [200, 401, 401, 401])
            result, = (data for status, data in responses if status == 200)
            self.assertEqual(result, {
                "sub": f"medai-pulse:user:{identity['id']}", "user_id": identity["id"], "username": "student",
                "name": "新名字", "compute_role": "admin", "active": True, "session_version": 1,
            })
            self.assertEqual(self.verify("A" * 43)[0], 401)
            self.assertEqual(self.verify(None)[0], 401)

    def test_tokens_are_hashed_expire_after_a_minute_and_require_active_password_ready_user(self):
        student, identity = self.login()
        with self.configure():
            expired, disabled, temporary = (self.issue(student) for _ in range(3))
            with server.db() as conn:
                stored = list(conn.execute("SELECT code_hash,created_at,expires_at FROM compute_sso_codes"))
                self.assertEqual({row["code_hash"] for row in stored}, {
                    hashlib.sha256(code.encode()).hexdigest() for code in (expired, disabled, temporary)
                })
                for row in stored:
                    self.assertEqual(
                        datetime.fromisoformat(row["expires_at"]) - datetime.fromisoformat(row["created_at"]),
                        timedelta(seconds=60),
                    )
                conn.execute("UPDATE compute_sso_codes SET expires_at=? WHERE code_hash=?",
                             ((datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat(),
                              hashlib.sha256(expired.encode()).hexdigest()))
            self.assertEqual(self.verify(expired)[0], 401)
            with server.db() as conn:
                conn.execute("UPDATE users SET active=0 WHERE id=?", (identity["id"],))
            self.assertEqual(self.verify(disabled)[0], 401)
            with server.db() as conn:
                conn.execute("UPDATE users SET active=1,force_password=1 WHERE id=?", (identity["id"],))
            self.assertEqual(self.verify(temporary)[0], 401)
            with server.db() as conn:
                conn.execute("UPDATE users SET force_password=0 WHERE id=?", (identity["id"],))
            self.assertEqual(self.verify(disabled)[0], 401)
            self.assertEqual(self.verify(temporary)[0], 401)
            self.issue(student)
            with server.db() as conn:
                self.assertIsNone(conn.execute("SELECT 1 FROM compute_sso_codes WHERE code_hash=?",
                                               (hashlib.sha256(expired.encode()).hexdigest(),)).fetchone())

    def test_account_demotion_deactivation_and_deletion_revoke_pending_codes_and_push_identity(self):
        received = []

        class SyncHandler(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                received.append((self.path, self.headers.get("X-MedAI-SSO-Secret"), body))
                self.send_response(503 if len(received) == 4 else 200)
                self.end_headers()

            def log_message(self, *_):
                pass

        sync = support.start_server(self, handler=SyncHandler)
        admin, _ = self.login("teacher")
        with self.configure(internal_url=f"http://127.0.0.1:{sync.server_port}"):
            teacher, teacher_info = self.login("other.teacher")
            teacher_route = f"/api/platform/teachers/{teacher_info['id']}"
            admin.ok(teacher_route, {"is_platform_admin": True}, "PUT")
            for name, method, data, expected_active in (
                ("zhou", "PUT", {"extra_roles": []}, True),
                ("student", "PUT", {"active": False}, False),
                ("other.teacher", "PUT", {"is_platform_admin": False}, True),
                ("chen", "DELETE", None, False),
            ):
                with self.subTest(name=name):
                    user, info = self.login(name)
                    code = self.issue(user)
                    path = teacher_route if name == "other.teacher" else f"/api/accounts/{info['id']}"
                    self.assertEqual(admin.ok(path, data, method), {"ok": True})
                    self.assertEqual(self.verify(code)[0], 401)
                    self.assertEqual(received[-1], ("/base/sso/sync-user", TEST_SECRET, {
                        "sub": f"medai-pulse:user:{info['id']}", "active": expected_active, "compute_role": "member",
                        "session_version": 2,
                    }))
                    subject = {"sub": f"medai-pulse:user:{info['id']}"}
                    status, identity = admin.post(STATUS, subject, headers={"X-MedAI-SSO-Secret": TEST_SECRET})
                    self.assertEqual(status, 200 if expected_active else 401)
                    if expected_active:
                        self.assertEqual(identity, {**subject, "compute_role": "member", "session_version": 2})
            self.assertEqual(admin.post(STATUS, {"sub": "medai-pulse:user:1"})[0], 403)
            self.assertEqual(len(received), 4)


if __name__ == "__main__":
    unittest.main()
