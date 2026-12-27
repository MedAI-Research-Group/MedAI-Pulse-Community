"""Real HTTP coverage for a teacher's spaces, separate tabs and student isolation."""
import base64
import gc
import http.client
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest

ROOT = Path(__file__).resolve().parents[1]
TEMP = tempfile.TemporaryDirectory(prefix="medai-workspaces-")
os.environ.update(ZHIXING_DB_PATH=str(Path(TEMP.name) / "test.db"), ZHIXING_ATTACHMENTS_PATH=str(Path(TEMP.name) / "attachments"), ZHIXING_TEACHER_PASSWORD="WorkspaceTeacher@123", ZHIXING_STUDENT_PASSWORD="WorkspaceStudent@123")
sys.path.insert(0, str(ROOT / "app"))
import server


class Client:
    def __init__(self, port):
        self.port, self.cookie, self.csrf, self.workspace = port, "", "", None

    def call(self, path, body=None, method=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        headers = {"Cookie": self.cookie, "Content-Type": "application/json", "X-CSRF-Token": self.csrf}
        if self.workspace is not None:
            headers["X-Workspace-ID"] = str(self.workspace)
        conn.request(method or ("POST" if body is not None else "GET"), "/api" + path, json.dumps(body) if body is not None else None, headers)
        response = conn.getresponse()
        if response.getheader("Set-Cookie"):
            self.cookie = response.getheader("Set-Cookie").split(";", 1)[0]
        data = response.read()
        status = response.status
        conn.close()
        try:
            data = json.loads(data)
        except (ValueError, UnicodeDecodeError):
            pass
        return status, data

    def ok(self, path, body=None, method=None):
        status, data = self.call(path, body, method)
        assert status in (200, 201), (path, status, data)
        return data

    def login(self, name, password):
        self.csrf = self.ok("/login", {"username": name, "password": password})["csrf"]


class WorkspaceHTTP(unittest.TestCase):
    def test_independent_spaces_and_authorization(self):
        server.init_db()
        with server.db() as conn:
            conn.execute("UPDATE users SET force_password=0")
        httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        worker = threading.Thread(target=httpd.serve_forever, daemon=True)
        worker.start()
        try:
            teacher = Client(httpd.server_port)
            teacher.login("teacher", "WorkspaceTeacher@123")
            original = teacher.ok("/state")
            home = original["research_group"]["id"]
            self.assertEqual(len(original["workspaces"]), 1)
            created = teacher.ok("/workspaces", {"label": "本科生", "current_label": "研究生"})
            second = created["id"]
            self.assertNotEqual(home, second)
            self.assertEqual(teacher.ok("/state")["research_group"]["workspace_label"], "研究生")
            # Original records are not copied or moved.
            self.assertEqual(teacher.ok("/state")["outputs"], original["outputs"])
            teacher.workspace = second
            empty = teacher.ok("/state")
            self.assertTrue(all(not empty[key] for key in server.COLLECTIONS))
            self.assertEqual(empty["research_group"]["workspace_label"], "本科生")
            self.assertNotEqual(empty["research_group"]["join_code"], original["research_group"]["join_code"])
            self.assertEqual({space["id"] for space in empty["workspaces"]}, {home, second})
            self.assertEqual(len(empty["accounts"]), 1)  # Same managing teacher, no copied students.
            self.assertEqual(teacher.ok("/reports/draft")["member_user_id"], original["user"]["id"])
            self.assertEqual(teacher.call("/workspaces", {"label": "研究生"})[0], 400)
            self.assertEqual(teacher.call("/workspaces", {"label": []})[0], 400)

            teacher.ok("/accounts", {"username": "undergrad", "name": "本科学生", "password": "Undergrad@123", "role": "student"})
            student = Client(httpd.server_port)
            student.login("undergrad", "Undergrad@123")
            student.ok("/change-password", {"current_password": "Undergrad@123", "new_password": "Undergrad@123!"})
            self.assertEqual(student.ok("/state")["research_group"]["id"], second)
            self.assertEqual(len(student.ok("/state")["workspaces"]), 1)
            student.workspace = home
            self.assertEqual(student.call("/state")[0], 403)
            self.assertEqual(student.call("/records/projects", {"name": "越权项目"})[0], 403)
            student.workspace = second
            self.assertEqual(student.call("/workspaces", {"label": "越权空间"})[0], 403)

            # Two tabs share the same cookie but explicitly pin their requests.
            tab_a = Client(httpd.server_port)
            tab_a.cookie, tab_a.csrf, tab_a.workspace = teacher.cookie, teacher.csrf, home
            teacher.ok("/records/projects", {"id": "", "name": "本科生项目", "owner": "王老师", "milestone": "本科里程碑", "status": "进行中"})
            tab_a.ok("/records/projects", {"name": "研究生项目", "owner": "王老师"})
            a, b = tab_a.ok("/state"), teacher.ok("/state")
            self.assertIn("研究生项目", {p["name"] for p in a["projects"]})
            self.assertNotIn("本科生项目", {p["name"] for p in a["projects"]})
            self.assertEqual([p["name"] for p in b["projects"]], ["本科生项目"])
            project_id = b["projects"][0]["id"]
            self.assertEqual(tab_a.call("/records/projects/" + project_id, {"name": "跨空间覆盖"}, "PUT")[0], 404)

            png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6f8AAAAASUVORK5CYII=")
            attachment = teacher.ok("/attachments", {"filename": "proof.png", "mime_type": "image/png", "data": base64.b64encode(png).decode()})["attachment"]
            aid = attachment["id"]
            self.assertEqual(tab_a.call("/attachments/" + aid)[0], 404)
            # Explicit scoped URLs keep downloads correct even in another tab.
            self.assertEqual(tab_a.call(f"/attachments/{aid}?workspace_id={second}")[0], 200)
            wrong_student = Client(httpd.server_port)
            wrong_student.login("student", "WorkspaceStudent@123")
            self.assertEqual(wrong_student.call(f"/attachments/{aid}?workspace_id={second}")[0], 403)
            teacher.ok("/records/literature", {"title": "本科资料", "visibility": "group", "attachments": [attachment]})
            teacher.ok("/records/announcements", {"title": "本科公告", "content": "仅本科空间可见", "level": "普通"})
            self.assertFalse(tab_a.ok("/state")["announcements"])
            self.assertEqual([r["title"] for r in student.ok("/state")["literature"]], ["本科资料"])

            with server.db() as conn:
                conn.execute("UPDATE users SET extra_roles=? WHERE username='teacher'", (json.dumps(["finance"]),))
                stranger = conn.execute("INSERT INTO research_groups(name,created_at) VALUES(?,?)", ("其他教师", server.now_iso())).lastrowid
            teacher.workspace = stranger
            self.assertEqual(teacher.call("/state")[0], 403)  # Platform admin is not an access grant.
            teacher.workspace = "9" * 100
            self.assertEqual(teacher.call("/state")[0], 403)
            teacher.workspace = second
            finance = teacher.ok("/finance", {"title": "本科报销", "handler": "王老师", "initiated_at": "2026-11-04", "status": "材料准备"})
            self.assertEqual(len(teacher.ok("/finance")["items"]), 1)
            self.assertFalse(tab_a.ok("/finance")["items"])
            teacher.ok("/finance/" + finance["id"], {"title": "本科报销更新", "handler": "王老师", "initiated_at": "2026-11-04", "status": "材料准备", "version": 1}, "PUT")
            work = teacher.ok("/workbench")
            self.assertIn("本科里程碑", {item["title"] for item in work["items"]})
            teacher.ok("/records/todos", {"title": "本科待办", "date": "2026-11-08", "completed": False})
            task = next(item for item in teacher.ok("/workbench")["items"] if item["source"] == "todos")
            teacher.ok("/workbench/action", {"key": task["key"], "action": "complete"})
            self.assertTrue(teacher.ok("/state")["todos"][0]["completed"])
            self.assertFalse(tab_a.ok("/state")["todos"])

            # Re-running the schema migration retains both spaces and contents.
            server.init_db()
            self.assertEqual(teacher.ok("/state")["research_group"]["id"], second)
        finally:
            httpd.shutdown()
            httpd.server_close()
            worker.join()


if __name__ == "__main__":
    try:
        unittest.main()
    finally:
        gc.collect()
        TEMP.cleanup()
