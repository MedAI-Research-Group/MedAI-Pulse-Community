"""Drive the Go router and the Pulse HTTP issuer with disposable databases."""
import os
import unittest
from datetime import datetime
from unittest.mock import patch

from test_compute_sso import ComputeSSOTests, server, support


class ComputeBridge(ComputeSSOTests):
    def check_service_scope(self, owner):
        # Read the synthetic account version for the internal request only.
        with server.db() as db:
            version, = db.execute("SELECT compute_session_version FROM users WHERE id=?", (owner["id"],)).fetchone()
        base, secret = server.COMPUTE_INTERNAL_URL, server.COMPUTE_SSO_SECRET
        subject = f"medai-pulse:user:{owner['id']}"
        account = dict(owner, compute_session_version=version)
        for changed in (dict(group_id=999999), dict(compute_session_version=version + 1)):
            self.assertIsNone(server.compute_weekly.fetch(base, secret, dict(account, **changed), "2026-11-02"))
        query = dict(workspace=str(owner["group_id"]), owner=subject, viewer=subject,
                     ownerVersion=version, viewerVersion=version)
        self.assertEqual(server.compute_outputs.fetch(base, secret, query), {})
        with self.assertRaises(PermissionError):
            server.compute_outputs.fetch(base, secret, dict(query, viewerVersion=version + 1))
        with self.assertRaises(PermissionError):
            server.compute_outputs.fetch(base, "invalid", query)

    def check_reviewed_report(self, student, teacher, draft, preview, data):
        # Pulse stores the editor's confirmed text, including edits to selected runs.
        run, = data["runs"]
        summary = (f"已核对对照组结果。\n\n本周用量 · {data['card_hours']:.2f} 卡时\n"
                   f"训练 #{run['id']} · {run['status']}（已复核）")
        report_id = student.ok("/api/records/reports", {
            "week_start": draft["week_start"], "source_version": draft["source_version"],
            "summary": summary,
            "task_progress": [dict(task, progress=task["previous_progress"]) for task in draft["task_progress"]],
        })["id"]
        path = f"/api/records/reports/{report_id}"

        def saved(client):
            return next(row for row in client.ok("/api/state")["reports"] if row["id"] == report_id)

        self.assertEqual(saved(teacher)["summary"], summary)
        comment = "对照结果已批阅"
        teacher.ok(path, {"comment": comment}, "PUT")
        reviewed = saved(student)
        self.assertEqual((reviewed["summary"], reviewed["comment"], reviewed["_can_edit"]), (summary, comment, False))

        fresh = student.ok(preview)
        self.assertEqual(fresh, data)
        replacement = f"训练 #{fresh['runs'][0]['id']} · {fresh['runs'][0]['status']}"
        self.assertEqual(student.post(path, {"summary": replacement}, "PUT")[0], 403)
        self.assertEqual(saved(student), reviewed)

    def check_history(self, clients):
        (_, _, admin, _), (owner, student, _, owner_id), (_, teacher, mentor, viewer_id) = clients
        self.check_service_scope(owner)
        workspace = owner["group_id"]
        preview = "/api/reports/compute-weekly?week_start=2026-11-02"
        clock = datetime(2026, 11, 8, 12, tzinfo=server.report_schedule.BEIJING)
        with patch.object(server.report_schedule, "now", return_value=clock):
            draft = student.ok("/api/reports/draft")
            self.assertTrue(draft["compute_weekly"])
            self.assertEqual(student.ok(preview), {"card_hours": 0, "runs": []})
            # Only the private pipe can seed the disposable Go database.
            print("history", owner_id, flush=True)
            run_id = input()
            self.assertTrue(run_id.isdecimal())
            data = student.ok(preview)
            self.assertEqual(data, {"card_hours": 1, "runs": [{"id": run_id, "status": "成功"}]})
            self.assertEqual(student.ok(preview), data)
            self.assertEqual(student.request(preview, headers={"X-Workspace-ID": "999999"})[0], 403)
            self.check_reviewed_report(student, teacher, draft, preview, data)

        endpoint = "/instance/gpuUsage"
        report = (f"{endpoint}?workspaceId={workspace}&mentor=true&ownerId={owner_id}"
                  "&period=custom&from=2026-11-02&to=2026-11-02")

        def grant(scope, enabled):
            action = dict(viewerId=viewer_id, ownerId=owner_id, scope=scope, grant=enabled)
            self.assertEqual(admin.ok(endpoint, action)["code"], 0)

        def denied():
            for suffix in ("", "&export=true"):
                self.assertNotEqual(mentor.ok(report + suffix)["code"], 0)

        denied()
        grant("report", True)
        usage = mentor.ok(report)["data"]
        self.assertFalse(any(row["device"].startswith("GPU-hidden-") for row in usage["rows"]))
        self.assertEqual(usage["cardHours"], 1)
        self.assertIsNone(usage["utilization"])
        self.assertNotEqual(mentor.ok(endpoint + "?workspaceId=999999&mentor=true")["code"], 0)
        status, csv, headers = mentor.request(report + "&export=true", raw=True)
        self.assertEqual(status, 200)
        self.assertIn("text/csv", headers["Content-Type"])
        for device in (b"GPU-fixture-A", b"GPU-fixture-B"):
            self.assertIn(device, csv)
        self.assertNotIn(b"GPU-hidden-", csv)
        self.assertNotIn(b"private-fixture", csv)

        output = student.ok("/api/records/outputs", {
            "title": "实验验证", "type": "论文", "responsible": "林知夏",
            "group": "医学影像组", "year": 2026, "stage": "撰写",
        })["id"]
        path = f"/api/outputs/{output}/experiments"
        run = "ddaaa5cf-536f-40c0-ad11-60cdb8992eb0"
        choices = student.ok(path, {"action": "choices"})["items"]
        self.assertEqual([row["run"] for row in choices], [run])
        self.assertNotIn("private-fixture", str(choices))
        for suffix in ("1", "2"):  # Foreign and pre-workspace snapshots.
            self.assertEqual(student.post(path, {"action": "link", "runs": [run[:-1] + suffix]})[0], 403)
        student.ok(path, {"action": "link", "runs": [run, run]})
        link, = student.ok(path, {"action": "list"})["items"]
        actions = [{"action": action, "id": link["id"]} for action in ("open", "download")]
        for action in actions:
            self.assertEqual(teacher.post(path, action)[0], 403)
        grant("experiment", True)
        grant("report", False)
        denied()
        for action in actions:
            self.assertEqual(teacher.ok(path, action)["run"], run)
        grant("experiment", False)
        for action in actions:
            self.assertEqual(teacher.post(path, action)[0], 403)
        self.assertNotIn(run, str(teacher.ok(path, {"action": "list"})))
        student.ok(path, {"action": "unlink", "id": link["id"]})
        self.assertEqual(student.post(path, actions[0])[0], 403)

    def test_both_services(self):
        print(self.port, flush=True)
        host, port = input().split(":")
        self.assertEqual(host, "127.0.0.1")
        clients = []
        with self.configure(secret=os.environ["MEDAI_PULSE_SSO_SECRET"], internal_url=f"http://{host}:{port}"):
            for name, role in (("teacher", 888), ("student", 9002), ("other.teacher", 9002)):
                pulse, user = self.login(name)
                compute = support.Client(int(port))
                code = {"code": self.issue(pulse)}
                status, grant = compute.post("/base/sso/exchange", code)
                self.assertEqual(status, 200)
                self.assertEqual(grant["code"], 0)
                self.assertEqual(grant["data"]["user"]["authorityId"], role)
                self.assertTrue(compute.cookie)
                # Use a different client so a rejected replay cannot alter the valid session.
                replay = support.Client(int(port))
                self.assertEqual(replay.post("/base/sso/exchange", code)[0], 401)
                self.assertEqual(compute.ok("/instance/getInstanceList")["code"], 0)
                self.assertEqual(compute.ok("/hostSystem/audit")["code"] == 0, role == 888)
                # Direct Pulse password sign-in must reuse the same compute owner.
                password = support.TEACHER_PASSWORD if "teacher" in name else support.STUDENT_PASSWORD
                issued = support.Client(self.port).ok(
                    "/api/compute-platform/login", {"username": name, "password": password},
                    headers={"Origin": "https://compute.example.test", "Content-Type": "application/json"},
                )
                direct = support.Client(int(port))
                login = direct.ok("/base/sso/exchange", issued)
                self.assertEqual(login["data"]["user"]["ID"], grant["data"]["user"]["ID"])
                self.assertEqual(login["data"]["user"]["authorityId"], role)
                self.assertEqual(direct.ok("/instance/getInstanceList")["code"], 0)
                clients.append((user, pulse, direct, login["data"]["user"]["ID"]))

            self.check_history(clients)
            with server.db() as db:
                db.execute("UPDATE users SET active=0 WHERE id=?", (clients[1][0]["id"],))
            for index, (_, _, compute, _) in enumerate(clients):
                status, result = compute.request("/instance/getInstanceList")
                self.assertEqual(status, 401 if index == 1 else 200)
                if index != 1:
                    self.assertEqual(result["code"], 0)
        print("verified", flush=True)


if __name__ == "__main__":
    unittest.main(defaultTest="ComputeBridge.test_both_services")
