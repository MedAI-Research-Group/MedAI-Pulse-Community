"""Tencent schedule imports using isolated accounts and the read-only fake provider."""
import time
import unittest
from unittest.mock import patch

from test_tencent_meetings import API, SUBGROUP, PRIVATE, MeetingFixture, meeting, server
from tmeet_client import MeetingError, TMeet

LINK = "https://meeting.tencent.com/dm/example"
FUTURE = dict(meeting(), start_time="2099-12-10T20:00:00+08:00", end_time="2099-12-10T21:00:00+08:00",
              url=LINK, password="never expose", status="待开始", records=[])


class CalendarHTTP(MeetingFixture):
    def setUp(self):
        super().setUp()
        self.provider.pages[""] = ([], "")

    def test_upcoming_moves_and_becomes_minutes_on_same_entry(self):
        self.provider.upcoming.return_value = ([FUTURE], "")
        self.connect({**SUBGROUP, "interval_minutes": 30})
        now = int(time.time())
        self.run_again()
        calendar = self.teacher.ok(API)
        self.assertEqual(calendar["connection"]["interval_minutes"], 30)
        self.assertAlmostEqual(calendar["connection"]["next_run"], now + 1800, delta=5)
        item, = self.student.ok(API)["events"]
        self.assertEqual((item["status"], item["join_url"]), ("已确认", LINK))
        path = API + "/" + item["id"]
        self.assertNotIn("never expose", str(self.student.ok(path)))
        self.assertEqual(self.outside.request(path)[0], 404)
        self.assertEqual(self.teacher.post(API + "/note", dict(id=item["id"], version=0, content="提前"))[0], 400)
        self.teacher.ok(API + "/rename", dict(id=item["id"], version=0, content="改名"))
        self.provider.upcoming.return_value = ([dict(FUTURE, start_time="2099-12-10T20:40:00+08:00")], "")
        self.run_again()
        self.assertEqual(self.student.ok(path)["time"], "20:40")
        self.provider.upcoming.return_value = ([], "")
        self.provider.pages[""] = ([meeting()], "")
        self.run_again()
        self.run_again()
        ended, = self.student.ok(API)["events"]
        self.assertEqual((ended["status"], ended["id"], ended["title"]), ("已完成", item["id"], "改名"))
        self.assertNotIn("join_url", ended)
        self.assertEqual(self.student.ok(path)["minutes"], ["纪要正文 file1"])

    def test_series_fallback_restrictions_and_cancel(self):
        raw = dict(FUTURE, sub_meeting_id="", url="https://meeting.tencent.com.evil/dm/xyz", sub_meetings=[
            dict(sub_meeting_id=str(n), status=int(n == 3), start_time=f"2099-12-1{n}T14:00:00Z",
                 end_time=f"2099-12-1{n}T15:00:00Z") for n in range(1, 4)])
        self.provider.upcoming.return_value = ([raw], "")
        self.provider.details.return_value = {"join_url": LINK}
        self.connect(SUBGROUP)
        self.run_again()
        events = self.student.ok(API)["events"]
        self.assertEqual(len(events), 2)
        self.provider.details.assert_called_once()
        self.assertEqual([i["join_url"] for i in events], [LINK, LINK])
        self.provider.upcoming.side_effect = MeetingError("暂时失败")
        self.run_again()
        self.assertEqual(len(self.student.ok(API)["events"]), 2)
        self.provider.upcoming.side_effect = None
        self.provider.upcoming.return_value = ([dict(raw, status="已取消")], "")
        self.run_again()
        self.assertEqual(self.student.ok(API)["events"], [])
        self.assertEqual(self.teacher.request(API + "/" + events[0]["id"])[0], 404)

    def test_pick_is_private_paginated_and_limited_to_the_authorized_session(self):
        self.connect({**SUBGROUP, "mode": "selected"})
        self.provider.pages = {"": ([meeting()], "second"), "second": ([meeting("other", 11)], "")}
        self.provider.upcoming.return_value = ([dict(FUTURE, sub_meeting_id="next")], "")
        self.run_again()
        self.assertFalse(self.teacher.ok(API)["events"])
        for who in (self.student, self.outside):
            self.assertEqual(who.post(API + "/browse", {})[0], 403)
        page = self.teacher.ok(API + "/browse", {})
        self.assertTrue(page["more"])
        self.assertNotIn(LINK, str(page))
        self.assertNotIn("never expose", str(page))
        page = self.teacher.ok(API + "/browse", {"preview": page["preview"]})
        self.assertFalse(page["more"])
        self.assertEqual(len(page["items"]), 3)
        self.assertFalse(self.student.ok(API)["events"])
        payload = dict(preview=page["preview"], ids=[i["id"] for i in page["items"][:2]], selected_only=True)
        self.assertEqual(self.login("teacher").post(API + "/pick", payload)[0], 409)
        self.assertEqual(self.teacher.post(API + "/pick", {**payload,"ids":payload["ids"]+["fake"]})[0], 400)
        self.teacher.ok(API + "/pick", payload)
        self.assertEqual(self.teacher.post(API + "/pick", payload)[0], 409)
        self.run_again()
        self.assertEqual(len(self.student.ok(API)["events"]), 2)
        self.assertEqual(self.student.ok(API + "/" + payload["ids"][1])["minutes"], ["纪要正文 file1"])
        self.assertFalse(self.outside.ok(API)["events"])
        self.teacher.ok(API + "/disconnect", {})
        self.assertFalse(self.student.ok(API)["events"])
        self.assertNotIn(LINK, str(self.teacher.ok(API)))

    def test_older_pick_uses_specific_audience_without_sharing_other_meetings(self):
        self.connect(PRIVATE)
        self.run_again()
        first = self.teacher.ok(API + "/browse", {})
        self.provider.pages[""] = ([meeting("older", 3, title="往期讨论")], "")
        earlier = self.teacher.ok(API + "/browse", dict(preview=first["preview"], older=True))
        self.assertLess(earlier["since"], first["since"])
        item, = earlier["items"]
        self.teacher.ok(API + "/pick", dict(preview=earlier["preview"], ids=[item["id"]], selected_only=True,
                                           visibility="subgroup", shared_group="视觉小组"))
        self.provider.pages[""] = ([meeting("extra", 4)], "")
        self.run_again()
        visible, = self.student.ok(API)["events"]
        self.assertEqual(visible["title"], "往期讨论")
        self.assertEqual(self.student.ok(API + "/" + visible["id"])["minutes"], ["纪要正文 file1"])
        self.assertFalse(self.outside.ok(API)["events"])
        self.assertEqual(self.teacher.ok(API)["connection"]["mode"], "selected")
        self.assertEqual(len(self.teacher.ok(API)["events"]), 1)

    def test_invalid_intervals_and_link_fields(self):
        self.connect(PRIVATE)
        for value in (0, False, 22, 999999, "30"):
            self.assertEqual(self.teacher.post(API + "/configure", {**PRIVATE,"interval_minutes":value})[0], 400)
        self.provider.upcoming.return_value = ([dict(FUTURE, url="https://meeting.tencent.com/recording/some")], "")
        self.provider.details.return_value = {"join_url": "https://meeting.tencent.com@outside.invalid/dm/key"}
        self.run_again()
        item, = self.teacher.ok(API)["events"]
        self.assertEqual(item["join_url"], "")
        self.assertEqual(item["meeting_code"], FUTURE["meeting_code"])
        self.assertEqual(self.teacher.ok(API)["connection"]["interval_minutes"], 720)

    def test_single_meeting_reschedule_then_late_history(self):
        raw = dict(FUTURE, sub_meeting_id="")
        self.provider.upcoming.return_value = ([raw], "")
        self.connect(SUBGROUP)
        self.run_again()
        item, = self.teacher.ok(API)["events"]
        self.provider.upcoming.return_value = ([dict(raw, start_time="2099-12-10T20:05:00+08:00")], "")
        self.run_again()
        moved, = self.teacher.ok(API)["events"]
        self.assertEqual((moved["id"],moved["time"]), (item["id"],"20:05"))
        self.provider.upcoming.return_value = ([], "")
        self.provider.pages[""] = ([dict(raw, start_time="2099-12-10T20:08:00+08:00")], "")
        for _ in range(2):
            self.run_again()
            ended, = self.teacher.ok(API)["events"]
            self.assertEqual((ended["status"],ended["id"]), ("已完成", item["id"]))


class ReadOnlyCli(unittest.TestCase):
    def test_list_and_details(self):
        client = TMeet("/bin/tmeet", "/unused")
        with patch.object(client, "_read", return_value={"meeting_info_list":[FUTURE]}) as read:
            self.assertEqual(client.upcoming("p","next"),([FUTURE],""))
            read.assert_called_once_with("p","meeting","list","--show-all-sub","1","--page-size","20","--page-token=next")
            self.assertEqual(client.details("p","series","first"),FUTURE)
            read.assert_called_with("p","meeting","get","--meeting-id=series","--sub-meeting-id=first")
            read.return_value={"meeting_number":0}
            self.assertEqual(client.upcoming("p",""),([],""))


if __name__ == "__main__":
    unittest.main()
