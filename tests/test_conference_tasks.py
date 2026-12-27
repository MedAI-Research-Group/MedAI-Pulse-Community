"""Exercise submission assignment with real sessions and an isolated catalog."""
from unittest.mock import patch

import test_backend_security as support

server = support.server
WATCH = "/api/records/conference_watches"
ASSIGN = "/api/conferences/assign"
MANUAL = dict(mode="manual", title="MICCAI", year=2099, original_time="2099-03-10 23:59:59",
              timezone="AoE", website="https://example.org/conf", note="内部备注")


class SubmissionTests(support.DatabaseCase):
    def setUp(self):
        super().setUp()
        self.enterContext(patch.multiple(server, PASSWORD_ITERATIONS=10000, LOGIN_ATTEMPTS={}))
        server.init_db()
        with server.db() as conn:
            conn.execute("UPDATE users SET force_password=0")
        port = support.start_server(self).server_port
        self.teacher, self.student, self.peer = [support.Client(port) for _ in range(3)]
        self.teacher_id = self.teacher.login("teacher", support.TEACHER_PASSWORD)["id"]
        self.a = self.student.login("student", support.STUDENT_PASSWORD)["id"]
        self.b = self.peer.login("zhou", support.STUDENT_PASSWORD)["id"]
        self.watch = self.teacher.ok(WATCH, MANUAL)["id"]
        self.body = dict(watch_id=self.watch, expected_title="MICCAI",
                         expected_deadline="2099-03-11T11:59:59+00:00",
                         due="2099-03-04T19:59:59+08:00", note="交初稿", assignee_ids=[self.a, self.b])

    def tasks(self, client):
        return [t for t in client.ok("/api/state")["todos"] if t.get("submission")]

    def test_individual_assignment_completion_and_reschedule(self):
        result = self.teacher.ok(ASSIGN, dict(self.body, assignee_ids=[self.a, self.a, self.b]))
        self.assertEqual(result["count"], 2)
        self.assertEqual(len(self.tasks(self.teacher)), 2)
        one, = self.tasks(self.student)
        self.assertEqual(one["owner_id"], self.a)
        self.assertEqual(one["note"], "交初稿")
        self.assertEqual(one["submission"]["website"], MANUAL["website"])
        self.assertEqual(one["date"], "2099-03-04")
        task, = [t for t in self.student.ok("/api/workbench")["items"] if t.get("submission")]
        self.assertEqual(task["deadline"], self.body["due"])
        self.assertFalse(task["can_postpone"])
        self.assertTrue(task["can_complete"])
        self.assertEqual(self.peer.post("/api/workbench/action", dict(action="complete", key=task["key"]))[0], 404)
        self.student.ok("/api/workbench/action", dict(action="complete", key=task["key"]))
        self.teacher.ok(WATCH + "/" + self.watch, dict(MANUAL, original_time="2099-03-12 23:59:59"), "PUT")
        progress = {t["owner_id"]: t for t in self.tasks(self.teacher)}
        self.assertTrue(progress[self.a]["completed"])
        self.assertEqual(progress[self.a]["date"], "2099-03-04")
        self.assertEqual(progress[self.b]["submission"]["due"], "2099-03-06T19:59:59+08:00")
        self.teacher.ok("/api/records/todos/" + progress[self.b]["id"], method="DELETE")
        self.assertEqual(self.tasks(self.peer), [])
        self.assertEqual(len(self.tasks(self.student)), 1)

    def test_access_atomicity_and_visibility(self):
        self.assertEqual(self.student.post(ASSIGN, self.body)[0], 403)
        for changes in [dict(assignee_ids=[]), dict(assignee_ids=[self.a, self.teacher_id]),
                        dict(assignee_ids=[self.a, 999999]), dict(assignee_ids=[False]),
                        dict(due="2000-01-01T00:00:00Z"), dict(due="2099-03-12T00:00:00Z")]:
            self.assertEqual(self.teacher.post(ASSIGN, dict(self.body, **changes))[0], 400)
        self.assertEqual(self.teacher.post(ASSIGN, dict(self.body, expected_title="old"))[0], 409)
        self.assertFalse(self.tasks(self.teacher))
        self.teacher.ok(ASSIGN, dict(self.body, assignee_ids=[self.a]))
        self.assertEqual(self.teacher.post(ASSIGN, self.body)[0], 409)
        self.assertEqual(self.tasks(self.peer), [])
        self.assertIn(self.watch, [w["id"] for w in self.peer.ok("/api/state")["conference_watches"]])
        task, = self.tasks(self.student)
        self.assertEqual(self.student.post("/api/records/todos/" + task["id"], dict(date="2099-04-01"), "PUT")[0], 403)
        self.teacher.ok(WATCH + "/" + self.watch, method="DELETE")
        self.assertEqual(self.tasks(self.student)[0]["date"], task["date"])

    def test_catalog_update_outage_and_shifted_official_time(self):
        event = dict(id="round2", label="全文投稿截止", round_label="第二轮", deadline=self.body["expected_deadline"])
        catalog = dict(editions=[dict(id="edition", title="MICCAI", year=2099, events=[event])])
        with patch.object(server.conferences, "catalog", return_value=catalog):
            watch = self.teacher.ok(WATCH, dict(mode="auto", event_id=event["id"]))["id"]
            self.teacher.ok(ASSIGN, dict(self.body, watch_id=watch, expected_event_id=event["id"]))
            event["deadline"] = "2099-03-15T16:12:00+00:00"
            self.assertTrue(self.teacher.ok("/api/conferences/refresh", {})["tasks_changed"])
            self.assertNotIn("tasks_changed", self.teacher.ok("/api/conferences/catalog"))
            event["deadline"] = None
            self.teacher.ok("/api/conferences/refresh", {})
            catalog["editions"] = []
            self.teacher.ok("/api/conferences/catalog")
            self.teacher.ok(WATCH + "/" + watch, dict(mode="auto", event_id=event["id"], note="更新备注"), "PUT")
        item, = self.tasks(self.student)
        self.assertEqual(item["submission"]["due"], "2099-03-09T00:12:00+08:00")
        self.assertEqual(item["date"], "2099-03-09")
