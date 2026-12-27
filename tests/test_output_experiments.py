"""Pulse HTTP and a disposable Compute summary endpoint."""
import base64
from datetime import datetime
import hashlib
import json
import shutil
import tarfile
import unittest
from http.server import BaseHTTPRequestHandler
from unittest.mock import patch
from uuid import UUID

import test_backend_security as support

server = support.server
RUN = "ddaaa5cf-536f-40c0-ad11-60cdb8992ebe"
SECOND = "ddaaa5cf-536f-40c0-ad11-60cdb8992ebf"


class OutputExperiments(support.DatabaseCase):
    def setUp(self):
        super().setUp()
        self.rows = [dict(run=run, experimentId="a"*64, finishedAt="2026-01-01T01:02:03Z",
                          status="success", cursor=i, logs="private") for i, run in enumerate([RUN, SECOND], 1)]
        self.requests = []
        self.revoked = False
        self.unavailable = None
        case = self

        class Compute(BaseHTTPRequestHandler):
            def do_POST(self):
                weekly = self.path == "/api/base/sso/weekly-summary"
                if (not weekly and self.path != "/api/base/sso/output-experiments") or self.headers.get("X-MedAI-SSO-Secret") != "x"*32:
                    self.send_error(403)
                    return
                case.requests.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
                if case.unavailable in case.requests[-1].get("runs", []):
                    self.send_error(503)
                    return
                if case.revoked:
                    self.send_error(403)
                    return
                self.send_response(200)
                self.end_headers()
                data = {"card_hours": 1, "runs": [{"id": "21", "status": "成功"}]} if weekly else case.rows
                if not weekly and "runs" in case.requests[-1]:
                    data = [row for row in data if row["run"] in case.requests[-1]["runs"]]
                self.wfile.write(json.dumps({"code": 0, "data": data}).encode())

            def log_message(self, *args):
                pass

        port = support.start_server(self, handler=Compute).server_port
        self.enterContext(patch.multiple(server, COMPUTE_URL="https://compute.example.test",
            COMPUTE_INTERNAL_URL=f"http://127.0.0.1:{port}/api", COMPUTE_SSO_SECRET="x"*32,
            COOKIE_SECURE=False, LOGIN_ATTEMPTS={}, PASSWORD_ITERATIONS=10000))
        server.init_db()
        with server.db() as conn:
            conn.execute("UPDATE users SET force_password=0")
        self.http = support.start_server(self)
        self.port = self.http.server_port
        self.student = support.Client(self.port)
        self.owner = self.student.login("student", support.STUDENT_PASSWORD)
        self.paper = self.student.ok("/api/records/outputs", {"title":"实验验证", "type":"论文",
            "responsible":"林知夏", "group":"医学影像组", "year":2026, "stage":"撰写"})["id"]
        self.path = f"/api/outputs/{self.paper}/experiments"

    def test_batched_selection(self):
        runs = [str(UUID(int=i)) for i in range(1, 202)]
        self.rows = [dict(self.rows[0], run=run, cursor=i) for i, run in enumerate(runs, 1)]
        self.student.ok(self.path, {"action": "link", "runs": runs[:1]})
        self.unavailable = runs[51]
        self.assertEqual(self.student.post(self.path, {"action": "link", "runs": runs[:200]})[0], 503)
        self.assertEqual(len(self.student.ok(self.path, {"action": "list"})["items"]), 1)
        self.unavailable = None
        self.student.ok(self.path, {"action": "link", "runs": runs[:200]})
        self.assertEqual(self.student.post(self.path, {"action": "link", "runs": runs[200:]})[0], 400)
        items = self.student.ok(self.path, {"action": "list"})["items"]
        self.assertEqual({item["run"] for item in items}, set(runs[:200]))
        self.assertTrue(all(len(q["runs"]) <= 50 for q in self.requests))
        self.unavailable = runs[51]
        offline = self.student.ok(self.path, {"action": "list"})
        self.assertTrue(offline["unavailable"])
        self.assertEqual(len(offline["items"]), 200)
        self.assertFalse(any("run" in item for item in offline["items"]))

    def test_confirm_and_deduplicate(self):
        page = self.student.ok(self.path, {"action":"choices"})
        self.assertEqual(len(page["items"]), 2)
        self.assertNotIn("private", str(page))
        self.assertEqual(self.requests[-1]["owner"], f"medai-pulse:user:{self.owner['id']}")
        for _ in range(2):
            self.student.ok(self.path, {"action":"link", "runs":[RUN, SECOND, RUN]})
        links = self.student.ok(self.path, {"action":"list"})["items"]
        self.assertEqual(len(links), 2)
        self.assertNotIn(RUN, str(self.student.ok("/api/state")))

    def test_independent_recovery(self):
        self.enterContext(patch.object(server.report_schedule, "now", return_value=datetime(
            2026, 12, 27, 12, tzinfo=server.report_schedule.BEIJING)))
        uid, group = self.owner["id"], self.owner["group_id"]
        with server.db() as conn:
            server.ensure_member_record(conn, uid, group, self.owner["name"])
            server.update_linked_member(conn, uid, group, area="影像")
            conn.execute("DELETE FROM records WHERE collection='reports' AND owner_id=?", (uid,))
        draft = self.student.ok("/api/reports/draft")
        weekly = "/api/reports/compute-weekly?week_start=" + draft["week_start"]
        summary = self.student.ok(weekly)
        self.assertEqual(summary["card_hours"], 1)
        report = self.student.ok("/api/records/reports", {
            "week_start": draft["week_start"], "source_version": draft["source_version"],
            "summary": "合成实验 1 卡时", "task_progress": [], "next_tasks": [{"title": "复核"}]})["id"]
        self.student.ok(self.path, {"action": "link", "runs": [RUN]})
        link = self.student.ok(self.path, {"action": "list"})["items"][0]["id"]
        payload = b"synthetic training evidence\n"
        attachment = self.student.ok("/api/attachments", {
            "filename": "result.txt", "data": base64.b64encode(payload).decode()})["attachment"]
        self.student.ok("/api/records/events", {"title": "C5", "attachments": [attachment]})
        self.http.shutdown()
        self.http.server_close()
        # Simulate a pre-index database so upgrade and rollback are distinguishable.
        with server.db() as conn:
            conn.execute("DROP INDEX idx_records_collection_owner")
        self.rehearse_restore(uid, group, weekly, summary, report, link, attachment, payload)

    def rehearse_restore(self, uid, group, weekly, summary, report, link, attachment, payload):
        live = server.DB_PATH.parent
        vault = live.parent / "vault"
        entry = server.platform_admin.create_manual_backup(server.DB_PATH, server.ATTACHMENTS_DIR, vault)
        snapshot = vault / entry["id"]
        database, files = snapshot / "zhixing.db", snapshot / "attachments.tar.gz"

        def checksums():
            return {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in (database, files)}

        sums = checksums()
        print("Pulse C5 v1", sums, "attachment", hashlib.sha256(payload).hexdigest())
        for phase in ("upgrade", "rollback"):
            with self.subTest(phase=phase):
                self.assertEqual(checksums(), sums)
                shutil.rmtree(live)
                live.mkdir()
                shutil.copyfile(database, server.DB_PATH)
                with tarfile.open(files) as archive:
                    archive.extractall(live, filter="data")
                (live / "attachments").rename(server.ATTACHMENTS_DIR)
                if phase == "upgrade":
                    server.init_db()
                    server.init_db()
                with server.db() as conn:
                    self.assertEqual(conn.execute("PRAGMA integrity_check").fetchone()[0], "ok")
                    self.assertFalse(conn.execute("PRAGMA foreign_key_check").fetchall())
                    indexes = {row["name"] for row in conn.execute("PRAGMA index_list(records)")}
                    self.assertEqual("idx_records_collection_owner" in indexes, phase == "upgrade")
                    self.assertEqual(conn.execute(
                        "SELECT COUNT(*) FROM audit_log WHERE user_id=? AND group_id=? AND action='upload_attachment' AND target=?",
                        (uid, group, attachment["id"])).fetchone()[0], 1)
                http = support.start_server(self)
                try:
                    owner, peer = support.Client(http.server_port), support.Client(http.server_port)
                    self.assertEqual(owner.login("student", support.STUDENT_PASSWORD)["id"], uid)
                    peer.login("zhou", support.STUDENT_PASSWORD)
                    identity = owner.ok("/api/internal/compute-sso/status",
                        {"sub": f"medai-pulse:user:{uid}", "research": True},
                        headers={"X-MedAI-SSO-Secret": "x"*32})
                    self.assertEqual((identity["workspace_id"], identity["direction"]), (group, "影像"))
                    saved = next(item for item in owner.ok("/api/state")["reports"] if item["id"] == report)
                    self.assertEqual((saved["owner_id"], saved["summary"]), (uid, "合成实验 1 卡时"))
                    self.assertEqual(owner.request(attachment["url"], raw=True)[:2], (200, payload))
                    self.assertEqual(support.Client(http.server_port).request(attachment["url"], raw=True)[0], 401)
                    self.assertEqual(peer.post(self.path, {"action": "unlink", "id": link})[0], 403)
                    action = {"action": "open", "id": link}
                    self.revoked = True
                    self.assertEqual(owner.post(self.path, action)[0], 403)
                    self.assertEqual(owner.request(weekly)[0], 503)
                    self.revoked = False
                    self.assertEqual(owner.ok(self.path, action)["run"], RUN)
                    self.assertEqual(owner.ok(weekly), summary)
                    self.assertEqual(self.requests[-1]["workspace_id"], group)
                    self.assertEqual(self.requests[-1]["sub"], f"medai-pulse:user:{uid}")
                    if phase == "upgrade":
                        owner.ok(self.path, {"action": "unlink", "id": link})
                        self.assertEqual(owner.ok(self.path, {"action": "list"})["items"], [])
                        shutil.rmtree(server.ATTACHMENTS_DIR)
                        self.assertEqual(owner.request(attachment["url"], raw=True)[0], 404)
                    print("Pulse C5", phase, "verified")
                finally:
                    self.revoked = False
                    http.shutdown()
                    http.server_close()

    def test_live_access_and_offline_unlink(self):
        self.student.ok(self.path, {"action":"link", "runs":[RUN]})
        link = self.student.ok(self.path, {"action":"list"})["items"][0]["id"]
        teacher = support.Client(self.port)
        viewer = teacher.login("teacher", support.TEACHER_PASSWORD)
        for action in ("open", "download"):
            item = teacher.ok(self.path, {"action":action, "id":link})
            self.assertEqual(item["run"], RUN)
            self.assertEqual(self.requests[-1]["viewer"], f"medai-pulse:user:{viewer['id']}")
            self.assertNotIn("private", str(item))
        self.revoked = True
        for action in ("open", "download"):
            self.assertEqual(teacher.post(self.path, {"action":action, "id":link})[0], 403)
        self.assertNotIn(RUN, str(teacher.ok(self.path, {"action":"list"})))
        self.revoked = False
        self.rows.clear()
        for action in ("open", "download"):
            status, result = teacher.post(self.path, {"action":action, "id":link})
            self.assertEqual(status, 403)
            self.assertNotIn(RUN, str(result))
        self.assertEqual(self.student.ok(self.path, {"action":"list"})["items"], [{"id":link}])
        self.assertEqual(self.student.post(self.path, {"action":"link", "runs":[SECOND]})[0], 403)
        with patch.object(server, "COMPUTE_INTERNAL_URL", ""):
            self.assertEqual(self.student.ok(self.path, {"action":"list"})["items"], [{"id":link}])
            self.assertEqual(self.student.post(self.path, {"action":"download", "id":link})[0], 503)
            self.student.ok(self.path, {"action":"unlink", "id":link})
            self.assertEqual(self.student.ok(self.path, {"action":"list"})["items"], [])
            self.student.ok(f"/api/outputs/{self.paper}/activity", {"kind":"progress", "content":"手工更新"})

    def test_reject_cross_account_and_workspace_before_compute(self):
        peer = support.Client(self.port)
        peer.login("zhou", support.STUDENT_PASSWORD)
        for action in ("choices", "link", "unlink"):
            self.assertEqual(peer.post(self.path, {"action":action, "runs":[RUN]})[0], 403)
        self.assertEqual(self.student.post(self.path, {"action":"choices"},
                         headers={"X-Workspace-ID":"99999"})[0], 403)
        self.assertEqual(self.requests, [])
        self.student.ok(self.path, {"action":"link", "runs":[RUN]})
        link = self.student.ok(self.path, {"action":"list"})["items"][0]["id"]
        self.student.ok(self.path, {"action":"unlink", "id":link})
        self.assertEqual(self.student.post(self.path, {"action":"open", "id":link})[0], 403)


if __name__ == "__main__":
    unittest.main()
