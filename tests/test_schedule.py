"""Appointment and meeting follow-up flows through independent HTTP sessions."""
from concurrent.futures import ThreadPoolExecutor
import io
import secrets
import tarfile
import unittest
import zipfile

from test_tencent_meetings import MeetingFixture, API, meeting, server

SCHEDULE = "/api/schedule"
FUTURE = dict(date="2099-01-16", time="13:30", duration=30, location="办公室")
MANUAL = SCHEDULE + "/manual/"


def command(action, event=None, **data):
    ref = {"id": event["id"], "version": event["_version"]} if event else {}
    return dict(action=action, request_id=secrets.token_hex(12), **ref, **data)


class ScheduleHTTP(MeetingFixture):
    def setUp(self):
        super().setUp()
        with server.db() as conn:
            conn.execute("UPDATE users SET extra_roles='[]' WHERE username='zhou'")
        self.members = [c.ok("/api/me")["user"]["id"] for c in (self.student, self.outside)]

    def make_slot(self, time="13:30"):
        key = self.teacher.ok(SCHEDULE, command("create", title="答疑", type="开放预约",
                                                **{**FUTURE, "time": time}))["id"]
        return self.student.ok(MANUAL + key)

    def request(self, slot, **kwargs):
        return command("create", title="个人汇报", slot_id=slot["id"], slot_version=slot["_version"], **kwargs)

    def test_single_winner_release_and_close(self):
        slot = self.make_slot()
        users = (self.student, self.outside)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda c: c.post(SCHEDULE, self.request(slot)), users))
        self.assertEqual(sorted(r[0] for r in results), [200, 409])
        n = next(i for i, r in enumerate(results) if r[0] == 200)
        path = MANUAL + results[n][1]["id"]
        self.assertEqual(users[1-n].request(path)[0], 404)
        self.assertNotIn("个人汇报", str(users[1-n].ok("/api/workbench")))
        self.assertEqual(self.teacher.post(SCHEDULE, command("cancel", slot))[0], 409)
        self.teacher.ok(SCHEDULE, command("reject", self.teacher.ok(path), reason="请换时间"))
        self.assertEqual(users[n].ok(path)["reason"], "请换时间")
        self.assertEqual(users[n].ok(MANUAL + slot["id"])["status"], "可预约")
        self.assertEqual(users[n].post(SCHEDULE, command("edit", users[n].ok(path), title="改写"))[0], 403)
        key = users[n].ok(SCHEDULE, self.request(slot))["id"]
        users[n].ok(SCHEDULE, command("cancel", users[n].ok(MANUAL + key)))
        self.assertEqual(self.teacher.ok(MANUAL + key)["outcome"], "申请已撤回")
        self.teacher.ok(SCHEDULE, command("cancel", slot))
        self.assertEqual(self.student.post(SCHEDULE, self.request(slot))[0], 409)

    def test_reschedule_and_privacy(self):
        slot = self.make_slot()
        file = self.student.ok("/api/attachments", dict(filename="private.txt", data="YWJj", visibility="event"))["attachment"]
        create = self.request(slot, attachments=[file["id"]], note="私人说明")
        key = self.student.ok(SCHEDULE, create)["id"]
        self.assertEqual(self.student.ok(SCHEDULE, create)["id"], key)
        path = MANUAL + key
        self.assertNotIn("私人说明", str(self.outside.ok("/api/state")))
        self.assertEqual(self.outside.request(file["url"], raw=True)[0], 404)
        self.assertEqual(self.teacher.request(file["url"], raw=True)[1], b"abc")
        self.assertEqual(self.outside.post(SCHEDULE, command("approve", self.teacher.ok(path)))[0], 404)

        def tasks(client):
            return [i for i in client.ok("/api/workbench")["items"] if i["record_id"] == key]

        self.assertTrue(tasks(self.teacher)[0]["mine"])
        self.assertFalse(tasks(self.student))
        pending = self.teacher.ok(path)
        self.teacher.ok(SCHEDULE, command("approve", pending))
        self.assertEqual(self.teacher.post(SCHEDULE, command("reject", pending))[0], 409)
        self.assertEqual(len(tasks(self.student)), 1)
        self.assertEqual(self.student.ok(SCHEDULE + "/notices")["items"][0]["message"], "预约已通过")
        other = self.make_slot("16:00")
        self.outside.ok(SCHEDULE, self.request(other))
        change = command("edit", self.student.ok(path), slot_id=other["id"], slot_version=other["_version"])
        self.assertEqual(self.student.post(SCHEDULE, change)[0], 409)
        self.assertEqual(self.student.ok(path)["status"], "已确认")
        self.student.ok(SCHEDULE, command("edit", self.student.ok(path), time="15:00", slot_id=None))
        self.assertEqual(self.student.ok(path)["status"], "待确认")
        self.assertFalse(tasks(self.student))
        self.assertEqual(self.student.ok(MANUAL + slot["id"])["status"], "可预约")
        self.teacher.ok(SCHEDULE, command("edit", self.teacher.ok(path), time="15:10"))
        self.assertEqual(self.student.ok(path)["status"], "待确认")
        self.teacher.ok(SCHEDULE, command("approve", self.teacher.ok(path)))
        self.assertIn("15:10", tasks(self.student)[0]["deadline"])
        self.teacher.ok(SCHEDULE, command("cancel", self.teacher.ok(path), reason="出差"))
        self.assertFalse(tasks(self.student))
        notice, = self.student.ok(SCHEDULE + "/notices")["items"]
        self.assertEqual(notice["reason"], "出差")
        self.student.ok(SCHEDULE, dict(action="read", token=notice["token"]))
        self.assertFalse(self.student.ok(SCHEDULE + "/notices")["items"])
        space = self.teacher.ok("/api/workspaces", {"label": "独立空间", "current_label": "原始空间"})
        self.assertEqual(self.teacher.request(path, headers={"X-Workspace-ID": str(space["id"])})[0], 404)

    def test_manual_minutes_and_new_event(self):
        values = dict(title="研究汇报", type="项目讨论", participant_ids=self.members[:1],
                      date="2020-01-03", time="18:30", duration=60)
        path = MANUAL + self.teacher.ok(SCHEDULE, command("create", **values))["id"]
        self.teacher.ok(SCHEDULE, command("finish", self.teacher.ok(path)))
        self.teacher.ok(SCHEDULE, command("note", self.teacher.ok(path), content="会议结论"))
        self.assertEqual(self.student.ok(path)["supplement"], "会议结论")
        self.assertNotIn("会议结论", str(self.student.ok("/api/state")))
        self.assertEqual(self.outside.request(path)[0], 404)
        create = command("create", **{**values, **FUTURE}, supplement="无效", status="已完成")
        new = self.teacher.ok(SCHEDULE, create)
        self.assertEqual(self.teacher.ok(SCHEDULE, create), new)
        copied = self.student.ok(MANUAL + new["id"])
        self.assertEqual((copied["supplement"], copied["status"], copied["related"]), ("", "已确认", []))
        self.assertEqual(self.student.ok(path)["status"], "已完成")

    def test_private_material_is_absent_from_downloadable_backup(self):
        upload = self.teacher.ok("/api/attachments", dict(filename="restricted.txt",
                                 data="YWJj", visibility="event"))["attachment"]
        result = self.teacher.ok(SCHEDULE, command("create", type="一对一", title="内部讨论",
                                 date="2020-01-03", time="18:30", attachments=[upload["id"]]))
        path = MANUAL + result["id"]
        self.teacher.ok(SCHEDULE, command("finish", self.teacher.ok(path)))
        self.teacher.ok(SCHEDULE, command("note", self.teacher.ok(path), content="内部结论"))
        root = self.path.parent / "backups"
        backup = server.platform_admin.create_manual_backup(self.path, server.ATTACHMENTS_DIR, root)
        archive, _ = server.platform_admin.build_sanitized_backup_zip(root, backup["id"])
        with zipfile.ZipFile(io.BytesIO(archive)) as zf:
            for value in ("内部讨论", "内部结论", "restricted.txt"):
                self.assertNotIn(value.encode(), zf.read("zhixing.db"))
            if "attachments.tar.gz" in zf.namelist():
                with tarfile.open(fileobj=io.BytesIO(zf.read("attachments.tar.gz"))) as files:
                    self.assertNotIn(upload["id"], str(files.getnames()))
            self.assertNotIn(upload["id"], str(zf.namelist()))
        self.assertEqual(self.teacher.request(upload["url"], raw=True)[1], b"abc")

    def test_occurrence_controls_and_assigned_tasks(self):
        self.provider.pages[""] = ([meeting(), meeting("second", 11)], "")
        self.connect()
        self.assertTrue(self.service.run_due())
        event, other = self.teacher.ok(API)["events"]
        path = API + "/" + event["id"]

        def update(action, **body):
            self.teacher.ok(API + "/" + action, dict(id=event["id"], version=self.teacher.ok(path)["_version"], **body))

        update("rename", content="单次改名")
        update("note", content="独立补充")
        update("share", visibility="subgroup", shared_group="视觉小组")
        self.run_again()
        self.assertEqual(self.teacher.ok(API + "/" + other["id"])["title"], other["title"])
        item = self.student.ok(path)
        self.assertEqual((item["title"], item["minutes"], item["supplement"]), ("单次改名", ["纪要正文 file1"], "独立补充"))
        self.assertEqual(self.outside.request(path)[0], 404)
        tasks = [dict(title=f"任务 {n}", assignee_id=uid, date="2099-01-20") for n, uid in enumerate(self.members)]
        body = command("assign", item, source="tencent", tasks=tasks)
        self.assertEqual(self.student.post(SCHEDULE, body)[0], 403)
        tasks[1]["assignee_id"] = -1
        status, result = self.teacher.post(SCHEDULE, body)
        self.assertEqual(status, 400)
        self.assertIn("第 2 项", result["error"])
        self.assertFalse(self.teacher.ok(path)["related"])
        tasks[1]["assignee_id"] = self.members[1]
        for _ in range(2):
            self.teacher.ok(SCHEDULE, body)
        self.assertEqual(len(self.teacher.ok(path)["related"]), 2)
        task, = self.student.ok(path)["related"]

        def assigned(client):
            return next(t for t in client.ok("/api/state")["todos"] if t["title"].startswith("任务 "))

        self.assertEqual(assigned(self.student)["_meeting"]["id"], item["id"])
        self.assertNotIn("_meeting", assigned(self.outside))
        self.student.ok("/api/workbench/action", {"key": "todos:" + task["id"], "action": "complete"})
        self.assertTrue(next(t for t in self.teacher.ok(path)["related"] if t["id"] == task["id"])["completed"])
        update("share", visibility="private")
        self.run_again()
        self.assertEqual(self.student.request(path)[0], 404)
        self.assertNotIn("_meeting", assigned(self.student))
        update("remove")
        self.run_again()
        self.assertEqual(self.teacher.request(path)[0], 404)
        self.assertNotIn("_meeting", assigned(self.teacher))
        self.assertEqual(assigned(self.student)["title"], "任务 0")


if __name__ == "__main__":
    unittest.main()
