"""HTTP security and startup regressions against disposable SQLite databases."""
import base64
from concurrent.futures import ThreadPoolExecutor
import http.client
from contextlib import closing
from email.message import Message
import ipaddress
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app"))
import server

TEACHER_PASSWORD = "BackendTestTeacher@123"
STUDENT_PASSWORD = "BackendTestStudent@123"


class QuietHandler(server.Handler):
    def log_message(self, *args):
        pass


class Client:
    def __init__(self, port):
        self.port = port
        self.cookie = ""
        self.csrf = ""

    def request(self, path, method="GET", body=None, headers=None, *, raw=False):
        headers = {"Cookie": self.cookie, "X-CSRF-Token": self.csrf, **(headers or {})}
        with self.connection() as conn:
            conn.request(method, path, body=body, headers=headers)
            response = conn.getresponse()
            cookie = response.getheader("Set-Cookie")
            if cookie:
                self.cookie = cookie.split(";", 1)[0]
            data = response.read()
            if raw:
                return response.status, data, response.headers
            return response.status, json.loads(data)

    def connection(self):
        return closing(http.client.HTTPConnection("127.0.0.1", self.port, timeout=10))

    def post(self, path, data, method="POST", headers=None):
        return self.request(path, method, json.dumps(data), headers)

    def ok(self, path, data=None, method=None, headers=None):
        status, body = self.request(path, method or ("GET" if data is None else "POST"),
                                    None if data is None else json.dumps(data), headers)
        if status not in (200, 201):
            raise AssertionError((path, status, body))
        return body

    def login(self, username, password):
        status, body = self.post("/api/login", {"username": username, "password": password})
        if status != 200:
            raise AssertionError((status, body))
        self.csrf = body["csrf"]
        return body["user"]


class DatabaseCase(unittest.TestCase):
    def setUp(self):
        self.path = Path(self.enterContext(tempfile.TemporaryDirectory())) / "private" / "test.db"
        self.enterContext(patch.multiple(server, DB_PATH=self.path, ATTACHMENTS_DIR=self.path.parent / "files",
                                         TEACHER_PASSWORD=TEACHER_PASSWORD, STUDENT_PASSWORD=STUDENT_PASSWORD))


class DatabaseTests(DatabaseCase):
    def test_existing_empty_file_still_requires_real_bootstrap_passwords(self):
        self.path.parent.mkdir()
        self.path.touch()
        for password in ("", " " * 20, "ReplaceWithStudentPassword123!"):
            with self.subTest(password=password), patch.object(server, "STUDENT_PASSWORD", password):
                with self.assertRaisesRegex(RuntimeError, "ZHIXING_STUDENT_PASSWORD"):
                    server.init_db()
        server.init_db()
        with patch.multiple(server, TEACHER_PASSWORD="", STUDENT_PASSWORD=""):
            server.init_db()

    def test_proxy_headers_are_used_only_for_trusted_peers(self):
        headers = Message()
        headers["X-Forwarded-For"] = "192.0.2.1, 198.51.100.2, 10.0.0.9"
        with patch.multiple(server, TRUST_PROXY=True, TRUSTED_PROXIES=(ipaddress.ip_network("10.0.0.0/24"),)):
            self.assertEqual(server.client_ip("203.0.113.1", headers), "203.0.113.1")
            self.assertEqual(server.client_ip("10.0.0.20", headers), "198.51.100.2")
            self.assertEqual(server.client_ip("::ffff:127.0.0.1", headers), "198.51.100.2")
            headers["X-Real-IP"] = "2001:db8::7"
            self.assertEqual(server.client_ip("127.0.0.1", headers), "2001:db8::7")
            headers.replace_header("X-Real-IP", "invalid")
            headers.replace_header("X-Forwarded-For", "192.0.2.1, invalid")
            self.assertEqual(server.client_ip("127.0.0.1", headers), "127.0.0.1")


def start_server(test, handler=QuietHandler, **options):
    http = server.ThreadingHTTPServer(("127.0.0.1", 0), handler, **options)
    thread = threading.Thread(target=http.serve_forever, kwargs={"poll_interval": 0.05})
    thread.start()

    def stop():
        http.shutdown()
        thread.join()
        http.server_close()

    test.addCleanup(stop)
    return http


class SecurityHTTPTests(DatabaseCase):
    def setUp(self):
        super().setUp()
        self.enterContext(patch.multiple(server, LOGIN_ATTEMPTS={}, REGISTRATION_ATTEMPTS={}, TRUST_PROXY=False))
        server.init_db()
        self.port = start_server(self).server_port
        self.client = Client(self.port)

    def ready_accounts(self):
        with server.db() as conn:
            conn.execute("UPDATE users SET force_password=0")

    def account(self, username, *, role="student", admin=False, owner=False):
        with server.db() as conn:
            base = conn.execute("SELECT group_id,password_hash FROM users WHERE username=?",
                                ("teacher" if role == "teacher" else "student",)).fetchone()
            uid = conn.execute("INSERT INTO users(username,name,role,password_hash,force_password,created_at,group_id,is_platform_admin) "
                               "VALUES(?,?,?,?,0,?,?,?)", (username, username, role, base["password_hash"], server.now_iso(),
                               base["group_id"], int(admin))).lastrowid
            if owner:
                conn.execute("INSERT INTO research_groups(name,owner_user_id,created_at) VALUES(?,?,?)",
                             (username, uid, server.now_iso()))
        return uid

    def test_static_routes_and_readiness(self):
        for path in ("/", "/local-preview", "/local-preview/", "/ui/index.html", "/assets/medai-logo.png"):
            with self.subTest(path=path):
                self.assertEqual(self.client.request(path, raw=True)[0], 200)
        for path in ("/server.py", "/legacy.html", "/app.js", "/style.css", "/attachments/test.txt",
                     "/local-preview/server.py", "/ui/../server.py", "/assets/%2E%2E/server.py"):
            with self.subTest(path=path):
                self.assertIn(self.client.request(path, raw=True)[0], (403, 404))
        self.assertEqual(self.client.request("/api/health"), (200, {"ok": True, "service": "zhixing"}))
        with patch.object(server, "DB_PATH", self.path.parent / "missing.db"):
            self.assertEqual(self.client.request("/api/health")[0], 503)
            self.assertFalse(server.DB_PATH.exists())
        corrupt = self.path.parent / "corrupt.db"
        corrupt.write_bytes(b"not a SQLite database")
        with patch.object(server, "DB_PATH", corrupt):
            self.assertEqual(self.client.request("/api/health")[0], 503)
        with patch.object(server, "ROOT", self.path.parent):
            self.assertEqual(self.client.request("/api/health")[0], 503)

    def test_static_allowlisted_directories_exclude_private_paths(self):
        public_root = self.path.parent / "public"
        ui = public_root / "ui"
        ui.mkdir(parents=True)
        for name in ("public.js", ".settings", "source.py", "backup.db", "backup.db-wal", "legacy.html"):
            (ui / name).write_text("fixture", encoding="utf-8")
        outside = self.path.parent / "private.js"
        outside.write_text("private", encoding="utf-8")
        link = ui / "outside.js"
        original_resolve = Path.resolve
        try:
            link.symlink_to(outside)
        except OSError:
            # Windows can deny symlink creation without Developer Mode.
            self.enterContext(patch.object(Path, "resolve", lambda path, *args, **kwargs:
                              outside if path == link else original_resolve(path, *args, **kwargs)))
        with patch.object(server, "ROOT", public_root):
            self.assertEqual(self.client.request("/ui/public.js", raw=True)[:2], (200, b"fixture"))
            for name in ("%2esettings", "source.py", "backup.db", "backup.db-wal", "legacy.html", "outside.js", "..%5cprivate.js"):
                with self.subTest(name=name):
                    self.assertIn(self.client.request("/ui/" + name, raw=True)[0], (403, 404))

    def test_forced_password_and_csrf_contracts(self):
        before = self.client.login("student", STUDENT_PASSWORD)
        older_session = Client(self.port)
        older_session.login("student", STUDENT_PASSWORD)
        self.assertTrue(before["force_password"])
        for path in ("/api/state", "/api/reports/draft", "/api/username-available?username=example"):
            self.assertEqual(self.client.request(path), (403, {"error": "当前账号需先修改临时密码",
                "code": "force_password_required", "force_password": True}))
        self.assertEqual(self.client.post("/api/records/todos", {"title": "blocked"})[1]["code"], "force_password_required")
        for path in ("/api/health", "/api/public-config", "/api/me"):
            self.assertEqual(self.client.request(path)[0], 200)
        body = {"current_password": STUDENT_PASSWORD, "new_password": "ChangedStudent@123"}
        status, error = self.client.post("/api/change-password", body, headers={"X-CSRF-Token": "bad"})
        self.assertEqual((status, error["code"]), (403, "csrf_invalid"))
        self.assertEqual(self.client.post("/api/change-password", body)[0], 200)
        self.assertFalse(self.client.request("/api/me")[1]["user"]["force_password"])
        self.assertEqual(self.client.request("/api/state")[0], 200)
        self.assertEqual(older_session.request("/api/state")[0], 401)
        self.assertEqual(self.client.post("/api/logout", {})[0], 200)

    def test_account_access_is_scoped_and_sessions_are_revoked(self):
        self.ready_accounts()
        school_teacher = self.account("school_teacher", role="teacher")
        another_teacher = self.account("another_teacher", role="teacher")
        workspace_owner = self.account("workspace_owner", owner=True)
        flagged_student = self.account("flagged_student", admin=True)
        self.client.login("school_teacher", TEACHER_PASSWORD)
        admin = Client(self.port)
        admin_user = admin.login("teacher", TEACHER_PASSWORD)
        student = Client(self.port)
        student_id = student.login("student", STUDENT_PASSWORD)["id"]
        for target in (admin_user["id"], another_teacher, workspace_owner, flagged_student):
            path = f"/api/accounts/{target}"
            for action in ({"password": "ForbiddenReset@123"}, {"active": False}, {"extra_roles": ["finance"]}):
                self.assertEqual(self.client.post(path, action, "PUT")[0], 403)
            self.assertEqual(self.client.request(path, "DELETE")[0], 403)
        self.client.ok(f"/api/accounts/{school_teacher}", {"extra_roles": ["finance"]}, "PUT")
        self.client.ok(f"/api/accounts/{student_id}", {"extra_roles": ["finance"]}, "PUT")
        self.assertEqual(student.request("/api/state")[0], 200)
        self.client.ok(f"/api/accounts/{student_id}", {"password": "TemporaryReset@123"}, "PUT")
        self.assertEqual(student.request("/api/state")[0], 401)
        self.assertTrue(student.login("student", "TemporaryReset@123")["force_password"])
        self.client.ok(f"/api/accounts/{student_id}", {"active": False}, "PUT")
        self.client.ok(f"/api/accounts/{student_id}", {"active": True}, "PUT")
        self.assertEqual(student.request("/api/state")[0], 401)
        student.login("student", "TemporaryReset@123")
        self.client.ok(f"/api/accounts/{student_id}", method="DELETE")
        self.assertIsNone(student.ok("/api/me")["user"])

        # Validate the complete request before a password write or session revocation.
        path = f"/api/platform/teachers/{admin_user['id']}"
        original_session = admin.cookie
        for invalid in ({"active": False}, {"active": "false"}, {"role": "student"}):
            self.assertEqual(admin.post(path, {"password": "InvalidatedChange@123", **invalid}, "PUT")[0], 400)
        self.assertEqual(admin.cookie, original_session)
        self.assertEqual(admin.ok("/api/me")["user"]["id"], admin_user["id"])
        Client(self.port).login("teacher", TEACHER_PASSWORD)
        other = Client(self.port)
        other.login("another_teacher", TEACHER_PASSWORD)
        admin.ok(f"/api/platform/teachers/{another_teacher}", {"password": "AdminResetTeacher@123"}, "PUT")
        self.assertEqual(other.request("/api/state")[0], 401)
        self.assertTrue(other.login("another_teacher", "AdminResetTeacher@123")["force_password"])
        admin.ok(f"/api/accounts/{another_teacher}", method="DELETE")
        self.assertIsNone(other.ok("/api/me")["user"])

    def test_login_rate_limit_reserves_slots_before_request_body(self):
        with patch.multiple(server, LOGIN_ATTEMPT_LIMIT=2, TRUST_PROXY=True):
            ip = {"X-Forwarded-For": "192.0.2.4, 198.51.100.11, 127.0.0.2"}
            with ThreadPoolExecutor(max_workers=5) as pool:
                statuses = list(pool.map(lambda _: Client(self.port).post("/api/login", [], headers=ip)[0], range(5)))
            self.assertEqual(sorted(statuses), [400, 400, 429, 429, 429])
            self.assertEqual(self.client.request("/api/login", "POST", headers={**ip, "Content-Length": "200"})[0], 429)
            self.assertEqual(self.client.post("/api/login", {}, headers={"X-Real-IP": "198.51.100.12"})[0], 401)

    def test_registration_limits_use_proxy_extracted_ip(self):
        with patch.multiple(server, TRUST_PROXY=True, REGISTRATION_ATTEMPT_LIMIT=1):
            for kind in ("teacher", "student"):
                path = f"/api/register/{kind}"
                body = dict(username=f"{kind}_pending", name="Registration applicant", password="Registration@123",
                            email="applicant@example.com", institution="Test university", group_name="Test group",
                            join_code="WONTMATCH")
                self.assertIn(self.client.post(path, body, headers={"X-Real-IP": "198.51.100.11"})[0], (201, 404))
                self.assertEqual(self.client.post(path, body, headers={"X-Real-IP": "198.51.100.11"})[0], 429)
                self.assertIn(self.client.post(path, body, headers={"X-Real-IP": "198.51.100.12"})[0], (409, 404))

    def test_json_framing_and_nonobject_requests(self):
        self.enterContext(patch.object(server, "LOGIN_ATTEMPT_LIMIT", 25))
        login = "/api/login"
        for length, status in (("NaN", 400), ("-1", 400), (str(server.MAX_JSON_BYTES+1), 413)):
            self.assertEqual(self.client.request(login, "POST", headers={"Content-Length": length})[0], status)
        for lengths, extra in (((), {}), (("2", "2"), {}), (("2",), {"Transfer-Encoding": "chunked"})):
            with self.client.connection() as conn:
                conn.putrequest("POST", login)
                for length in lengths:
                    conn.putheader("Content-Length", length)
                for key, value in extra.items():
                    conn.putheader(key, value)
                conn.endheaders()
                response = conn.getresponse()
                self.assertEqual(response.status, 400)
                self.assertIn("error", json.loads(response.read()))
        for value in (None, [], "text", 1, True):
            self.assertEqual(self.client.post(login, value)[0], 400)
        self.ready_accounts()
        self.client.login("teacher", TEACHER_PASSWORD)
        for path, method in (("/api/records/projects", "POST"), ("/api/accounts/2", "PUT"), ("/api/import", "POST")):
            for value in (None, [], "text", 1, True):
                self.assertEqual(self.client.post(path, value, method)[0], 400)

    def test_worker_cap_and_socket_timeout(self):
        entered, release = threading.Event(), threading.Event()
        timeouts = []

        class BlockingHandler(QuietHandler):
            def do_GET(self):
                timeouts.append(self.connection.gettimeout())
                entered.set()
                release.wait(5)
                return super().do_GET()

        httpd = start_server(self, BlockingHandler, max_workers=1)
        client = Client(httpd.server_port)
        with ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(client.request, "/api/health")
            try:
                self.assertTrue(entered.wait(3))
                # The worker limit is checked before the server reads a request.
                with client.connection() as rejected:
                    rejected.connect()
                    with closing(http.client.HTTPResponse(rejected.sock)) as response:
                        response.begin()
                        self.assertEqual(response.status, 503)
            finally:
                release.set()
            self.assertEqual(pending.result()[0], 200)
        self.assertEqual(timeouts, [30])
        self.assertTrue(httpd.worker_slots.acquire(timeout=3))
        httpd.worker_slots.release()
        self.assertEqual(client.request("/api/health")[0], 200)

    def test_event_title_and_student_write_allowlist(self):
        self.ready_accounts()
        student = self.client.login("student", STUDENT_PASSWORD)
        peer = Client(self.port)
        peer.login("zhou", STUDENT_PASSWORD)
        path = "/api/records/events"
        for title in (None, [], 7, "  "):
            self.assertEqual(self.client.post(path, {"title": title})[0], 400)
        request = dict(title="  Office hours  ", type="组会", participants="全课题组", status="已确认", unexpected=True)
        record_id = self.client.ok(path, request)["id"]
        detail = path + "/" + record_id
        self.assertEqual(self.client.post(detail, request)[0], 405)
        self.assertEqual(self.client.post(path, request, "PUT")[0], 405)
        self.assertEqual(self.client.request(path, "DELETE")[0], 405)
        self.assertEqual(self.client.post(detail, {"title": None}, "PUT")[0], 400)
        self.client.ok(detail, {**request, "title": "Updated office hours", "type": "学术报告"}, "PUT")
        item = next(event for event in self.client.ok("/api/state")["events"] if event["id"] == record_id)
        self.assertEqual((item["title"], item["type"], item["participants"], item["status"]),
                         ("Updated office hours", "appointment", student["name"], "待确认"))
        self.assertNotIn("unexpected", item)
        self.assertNotIn(record_id, {event["id"] for event in peer.ok("/api/state")["events"]})
        self.assertNotIn(record_id, {entry["record_id"] for entry in peer.ok("/api/workbench")["items"]})

    def test_upload_rejects_controls_and_legacy_download_headers_are_safe(self):
        self.ready_accounts()
        self.client.login("student", STUDENT_PASSWORD)
        data = base64.b64encode(b"attachment content").decode()
        for char in ("\r", "\n", "\t", "\x00", "\x1f", "\x7f"):
            self.assertEqual(self.client.post("/api/attachments", {"filename": f"bad{char}.txt", "data": data})[0], 400)
        self.assertEqual(list(server.ATTACHMENTS_DIR.iterdir()), [])
        file = self.client.ok("/api/attachments", {"filename": "试验.txt", "data": data})["attachment"]
        with server.db() as conn:
            conn.execute("UPDATE attachments SET filename=? WHERE id=?", ('试验\r\n\x7f".txt', file["id"]))
        status, content, headers = self.client.request(file["url"], raw=True)
        self.assertEqual((status, content), (200, b"attachment content"))
        self.assertEqual(headers["Content-Disposition"], 'attachment; filename="attachment.txt"; filename*=UTF-8\'\'%E8%AF%95%E9%AA%8C.txt')

    def test_raster_attachments_keep_download_security_headers(self):
        self.ready_accounts()
        self.client.login("student", STUDENT_PASSWORD)
        png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j/aUAAAAASUVORK5CYII="
        file = self.client.ok("/api/attachments", {"filename": "result.png", "data": png})["attachment"]
        status, content, headers = self.client.request(file["url"], raw=True)
        self.assertEqual((status, content), (200, base64.b64decode(png)))
        self.assertEqual(headers["Content-Type"], "image/png")
        self.assertEqual(headers["Content-Disposition"], 'attachment; filename="result.png"; filename*=UTF-8\'\'result.png')
        self.assertEqual(headers["X-Content-Type-Options"], "nosniff")

    def test_report_schedule_write_requires_authentication_and_csrf(self):
        path = "/api/report-schedule"
        self.assertEqual(self.client.post(path, {"paused": True}, "PUT")[0], 401)
        self.ready_accounts()
        self.client.login("teacher", TEACHER_PASSWORD)
        status, body = self.client.post(path, {"paused": True}, "PUT", {"X-CSRF-Token": ""})
        self.assertEqual((status, body["code"]), (403, "csrf_invalid"))
        self.assertFalse(self.client.ok("/api/state")["report_schedule"]["paused"])


if __name__ == "__main__":
    unittest.main()
