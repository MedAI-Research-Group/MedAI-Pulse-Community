"""Platform feedback is private to its author and current platform admins."""
import base64
import io
import unittest
import zipfile
from unittest.mock import patch

import test_backend_security as support

server = support.server
API = "/api/feedback"
ADMIN = "/api/platform/feedback"
PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
SUBMISSION = {"kind": "Bug 反馈", "content": "  test-feedback-private  ",
              "modules": ["周报", "科研成果", "周报"], "images": [PNG]}


class FeedbackHTTP(support.DatabaseCase):
    def setUp(self):
        super().setUp()
        self.enterContext(patch.multiple(server, LOGIN_ATTEMPTS={}, PASSWORD_ITERATIONS=1000))
        server.init_db()
        with server.db() as conn:
            conn.execute("UPDATE users SET force_password=0")
        port = support.start_server(self).server_port
        self.author, self.admin, self.other = (support.Client(port) for _ in range(3))
        self.author.login("student", support.STUDENT_PASSWORD)
        self.admin.login("teacher", support.TEACHER_PASSWORD)
        self.other.login("zhou", support.STUDENT_PASSWORD)

    def test_private_images_and_admin_reply(self):
        item_id = self.author.ok(API, SUBMISSION)["id"]
        path = f"/{item_id}"
        image = path + "/images/0"
        self.assertEqual(self.other.ok(API)["items"], [])
        self.assertEqual(self.other.request(API + image)[0], 404)
        self.assertEqual(self.other.post(API + path + "/read", {"version": 0})[0], 404)
        self.assertEqual(self.other.request(ADMIN)[0], 403)
        self.assertEqual(self.other.request(ADMIN + image)[0], 403)
        self.assertEqual(self.author.post(ADMIN + path, {"version": 0, "status": "已解决"})[0], 403)
        for client, route in ((self.admin, ADMIN), (self.author, API)):
            code, data, headers = client.request(route + image, raw=True)
            self.assertEqual((code, data), (200, base64.b64decode(PNG)))
            self.assertEqual(headers["Content-Type"], "image/png")
            self.assertIn("no-store", headers["Cache-Control"])
        self.assertEqual(self.admin.ok(API)["items"], [])
        item, = self.admin.ok(ADMIN + "?q=student")["items"]
        self.assertEqual(item["modules"], ["周报", "科研成果"])
        self.assertEqual(item["images"], 1)
        self.assertNotIn(PNG, str(item))
        update = {"version": 0, "status": "处理中", "reply": "private-admin-reply"}
        self.admin.ok(ADMIN + path, update)
        self.assertEqual(self.author.ok("/api/workbench")["feedback_unread"], 1)
        self.assertEqual(self.other.ok(API + "/unread")["unread"], 0)
        self.assertEqual(self.admin.post(ADMIN + path, update)[0], 409)
        self.admin.ok(ADMIN + path, {"version": 1, "status": "已解决"})
        self.assertEqual(self.author.post(API + path + "/read", {"version": 1})[0], 409)
        mine, = self.author.ok(API)["items"]
        self.assertEqual((mine["unread"], mine["status"]), (1, "已解决"))
        self.assertEqual(mine["updates"][1]["reply"], update["reply"])
        self.author.ok(API + path + "/read", {"version": 2})
        self.assertEqual(self.author.ok(API + "/unread")["unread"], 0)
        self.assertNotIn(item["content"], str(self.author.ok("/api/state")))
        root = self.path.parent / "backups"
        backup = server.platform_admin.create_manual_backup(self.path, server.ATTACHMENTS_DIR, root)
        archive, _ = server.platform_admin.build_sanitized_backup_zip(root, backup["id"])
        with zipfile.ZipFile(io.BytesIO(archive)) as zf:
            clean = zf.read("zhixing.db")
            for value in (item["content"].encode(), update["reply"].encode(), base64.b64decode(PNG)):
                self.assertNotIn(value, clean)

    def test_validation_and_csrf(self):
        for fields in ({"content": " "}, {"content": "x"*1001}, {"modules": ["未知"]},
                       {"modules": {}}, {"kind": "未知"}, {"images": [PNG]*4}, {"images": ["%"]},
                       {"images": ["PHN2Zy8+"]}, {"images": [None]}):
            self.assertEqual(self.author.post(API, {**SUBMISSION, **fields})[0], 400)
        self.assertEqual(self.author.post(API, SUBMISSION, headers={"X-CSRF-Token": "wrong"})[0], 403)
        self.assertEqual(self.admin.ok(ADMIN)["total"], 0)
        item = self.author.ok(API, {"content": "希望支持搜索", "kind": "功能建议"})
        for fields in ({"status": "无效"}, {"status": "待处理"}, {"status": "处理中", "reply": "x"*1001}):
            self.assertEqual(self.admin.post(ADMIN + "/" + str(item["id"]), {**fields, "version": 0})[0], 400)
        self.assertEqual(self.admin.ok(ADMIN + "?module=%E6%95%B4%E4%B8%AA%E5%B9%B3%E5%8F%B0")["total"], 1)

    def test_account_wide_history_and_admin_filters(self):
        from urllib.parse import urlencode
        space = self.admin.ok("/api/workspaces", {"label": "新空间", "current_label": "主空间"})
        headers = {"X-Workspace-ID": str(space["id"])}
        self.admin.ok(API, SUBMISSION, headers=headers)
        self.assertEqual(self.admin.ok(API)["total"], 1)
        self.assertEqual(self.author.ok(API)["total"], 0)
        self.author.ok(API, {"kind": "功能建议", "content": "另一个建议"})
        for args, count in (({"kind": "功能建议"}, 1), ({"module": "周报", "status": "待处理"}, 1),
                            ({"status": "处理中"}, 0), ({"q": "建议"}, 1), ({"page": 2}, 0)):
            self.assertEqual(len(self.admin.ok(ADMIN + "?" + urlencode(args))["items"]), count)
        with server.db() as conn:
            conn.execute("UPDATE users SET is_platform_admin=0 WHERE username='teacher'")
        self.assertEqual(self.admin.request(ADMIN)[0], 403)
        self.assertEqual(self.admin.ok(API)["total"], 1)


if __name__ == "__main__":
    unittest.main()
