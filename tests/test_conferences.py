"""Countdown catalog, UTC conversion, stale cache and HTTP permissions."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import gc
import http.client
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
TEMP=tempfile.TemporaryDirectory(prefix="medai-conferences-")
os.environ.update(ZHIXING_DB_PATH=str(Path(TEMP.name)/"test.db"),ZHIXING_ATTACHMENTS_PATH=str(Path(TEMP.name)/"attachments"),ZHIXING_TEACHER_PASSWORD="TeacherConference@123",ZHIXING_STUDENT_PASSWORD="StudentConference@123")
sys.path.insert(0,str(ROOT/"app"))
import server,conferences

FIXTURE=[{"title":"TESTCONF","description":"Test Conference","conference_key":"AI/testconf","sub":"AI","rank":{"ccf":"A"},"confs":[{"id":"testconf27","year":2027,"timezone":"AoE","link":"https://example.org/conference","date":"June 2027","place":"Test venue","opening":"2027-06-01 08:00:00","opening_is_derived":True,"timeline":[{"abstract_deadline":"2026-11-10 23:59:59","deadline":"2026-11-16 23:59:59","comment":"Main track"}]}]}]


class Client:
    def __init__(self,port):self.port,self.cookie,self.csrf=port,"",""
    def call(self,path,body=None,method=None):
        connection=http.client.HTTPConnection("127.0.0.1",self.port,timeout=10)
        connection.request(method or ("POST" if body is not None else "GET"),"/api"+path,json.dumps(body).encode() if body is not None else None,{"Content-Type":"application/json","Cookie":self.cookie,"X-CSRF-Token":self.csrf})
        response=connection.getresponse()
        if response.getheader("Set-Cookie"):self.cookie=response.getheader("Set-Cookie").split(";",1)[0]
        result=response.status,json.loads(response.read());connection.close();return result
    def ok(self,path,body=None,method=None):
        status,result=self.call(path,body,method);assert status==200,(status,result);return result
    def login(self,username,password):self.csrf=self.ok("/login",{"username":username,"password":password})["csrf"]


class RulesTests(unittest.TestCase):
    def test_timezones_unknown_dates_and_dst(self):
        self.assertEqual(conferences.to_utc("2026-11-10 23:59:59","AoE"),"2026-11-11T11:59:59+00:00")
        self.assertEqual(conferences.to_utc("2026-11-10 12:00:00","UTC+8"),"2026-11-10T04:00:00+00:00")
        self.assertEqual(conferences.to_utc("2026-06-15 12:00:00","PT"),"2026-06-15T19:00:00+00:00")
        self.assertEqual(conferences.to_utc("2026-01-15 12:00:00","PT"),"2026-01-15T20:00:00+00:00")
        for value,zone in [("TBD","AoE"),("2026-11-10","AoE"),("2026-02-30 12:00:00","UTC"),("2026-03-08 02:30:00","PT"),("2026-11-01 01:30:00","PT"),("2026-11-10 12:00:00","Unknown"),("2026-11-10 12:00:00","")]:
            self.assertIsNone(conferences.to_utc(value,zone))

    def test_identity_dates_and_manual_validation(self):
        initial=conferences.normalize(FIXTURE)
        event=next(event for event in initial[0]["events"] if event["phase"]=="deadline")
        changed=deepcopy(FIXTURE)
        changed[0]["confs"][0]["timeline"].insert(0,{"comment":"Another track","deadline":"TBD"})
        changed[0]["confs"][0]["timeline"][1]["deadline"]="2026-11-20 23:59:59"
        updated=conferences.find_event({"editions":conferences.normalize(changed)},event["id"])
        self.assertEqual(updated["original_time"],"2026-11-20 23:59:59")
        self.assertEqual(len(initial[0]["events"]),2,"Derived opening time must not become an official countdown")
        record=conferences.prepare({"mode":"auto","event_id":event["id"],"snapshot":{"deadline":"2099-01-01"}}, {"editions":initial,"fetched_at":"2026-11-04T00:00:00+00:00"})
        self.assertEqual(record["snapshot"]["deadline"],event["deadline"])
        offline = conferences.prepare({"event_id": event["id"], "note": "更新备注"}, {"editions": []}, record)
        self.assertEqual(offline["snapshot"], record["snapshot"])
        self.assertEqual(offline["source_fetched_at"], record["source_fetched_at"])
        with self.assertRaises(ValueError):conferences.prepare({"event_id":"missing"},{"editions":initial})
        manual=conferences.prepare({"mode":"manual","title":"Manual","year":2027,"original_time":"2027-01-01T12:00:37","timezone":"UTC+8"},None)
        self.assertEqual(manual["snapshot"]["deadline"],"2027-01-01T04:00:37+00:00")
        self.assertEqual(manual["event_id"],"")
        with self.assertRaises(ValueError):conferences.prepare({"mode":"manual","title":"Manual","year":2027,"original_time":"TBD"},None)

    def test_cache_preserves_last_fetch_when_network_fails(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/"catalog.json"
            now=datetime(2026,11,4,tzinfo=timezone.utc)
            with patch.object(conferences,"utc_now",return_value=now),patch.object(conferences.urllib.request,"urlopen",return_value=io.BytesIO(json.dumps(FIXTURE).encode())) as network:
                first=conferences.catalog(path);second=conferences.catalog(path)
                self.assertEqual(network.call_count,1)
                self.assertFalse(first["stale"]);self.assertEqual(first["fetched_at"],second["fetched_at"])
            with patch.object(conferences,"utc_now",return_value=now+timedelta(hours=7)),patch.object(conferences,"_attempt_at",None),patch.object(conferences.urllib.request,"urlopen",side_effect=OSError("offline")):
                stale=conferences.catalog(path)
                self.assertTrue(stale["stale"]);self.assertTrue(stale["editions"])
                self.assertEqual(stale["fetched_at"],first["fetched_at"])
                self.assertTrue(stale["error"])
            # A restart can still load the public disk snapshot while offline.
            conferences._cache_path=None
            with patch.object(conferences,"utc_now",return_value=now+timedelta(hours=8)),patch.object(conferences.urllib.request,"urlopen",side_effect=OSError("offline")):
                self.assertEqual(conferences.catalog(path)["fetched_at"],first["fetched_at"])


class HttpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        server.init_db()
        with server.db() as conn:
            conn.execute("UPDATE users SET force_password=0")
        (Path(TEMP.name)/"conference-cache.json").write_text(json.dumps({"source":conferences.SOURCE,"fetched_at":conferences.timestamp(),"data":FIXTURE}),encoding="utf-8")
        cls.http=server.ThreadingHTTPServer(("127.0.0.1",0),server.Handler);cls.thread=threading.Thread(target=cls.http.serve_forever,daemon=True);cls.thread.start();cls.port=cls.http.server_port
    @classmethod
    def tearDownClass(cls):cls.http.shutdown();cls.http.server_close();cls.thread.join();gc.collect();TEMP.cleanup()
    def test_conference_visibility_and_permissions_without_workbench_reminders(self):
        teacher,student,peer=(Client(self.port) for _ in range(3))
        self.assertEqual(student.call("/conferences/catalog")[0],401)
        teacher.login("teacher","TeacherConference@123");student.login("student","StudentConference@123")
        peer.login("zhou","StudentConference@123")
        student_id = student.ok("/me")["user"]["id"]
        peer_id = peer.ok("/me")["user"]["id"]
        teacher.ok("/records/members/m1", {"group": "医学视觉组"}, "PUT")
        teacher.ok("/records/members/m2", {"group": "医学语言组"}, "PUT")
        catalog=teacher.ok("/conferences/catalog")
        events=catalog["editions"][0]["events"]
        main=next(event for event in events if event["phase"]=="deadline")
        abstract=next(event for event in events if event["phase"]=="abstract_deadline")
        path = "/records/conference_watches"
        watch=teacher.ok(path,{"event_id":main["id"],"note":"计划投稿","snapshot":{"deadline":"2099-01-01"}})["id"]
        item=next(item for item in student.ok("/state")["conference_watches"] if item["id"]==watch)
        self.assertEqual(item["visibility"], "group")
        self.assertFalse(item["_can_edit"])
        self.assertEqual(item["snapshot"]["deadline"],main["deadline"])
        self.assertEqual(student.call(path+"/"+watch,{"mode":"manual"},"PUT")[0],403)
        self.assertEqual(student.call(path+"/"+watch,method="DELETE")[0],403)
        for requested in [
            {"visibility": "group"},
            {"visibility": "subgroup", "shared_group": "医学视觉组"},
            {"visibility": "personal", "recipient_user_id": peer_id},
        ]:
            self.assertEqual(student.call(path, {"event_id": main["id"], **requested})[0], 403)
        self.assertEqual(teacher.call(path, {
            "event_id": main["id"], "visibility": "subgroup", "shared_group": "不存在的分组",
        })[0], 400)

        subgroup = teacher.ok(path, {
            "event_id": main["id"], "visibility": "subgroup", "shared_group": "医学视觉组",
        })["id"]
        personal = teacher.ok(path, {
            "event_id": abstract["id"], "visibility": "personal", "recipient_user_id": student_id,
        })["id"]
        teacher_personal = teacher.ok(path, {
            "event_id": abstract["id"], "visibility": "personal",
        })["id"]
        student_watch = student.ok(path, {"event_id": main["id"], "note": "个人投稿计划"})["id"]
        with server.db() as db:
            legacy = json.loads(db.execute("SELECT data_json FROM records WHERE id=?", (student_watch,)).fetchone()[0])
            for key in ("visibility", "recipient_user_id", "shared_group"):
                legacy.pop(key)
            db.execute("UPDATE records SET data_json=? WHERE id=?", (json.dumps(legacy), student_watch))
        server.init_db()
        student.ok(path+"/"+student_watch, {"event_id": main["id"], "note": "继续维护个人关注"}, "PUT")
        self.assertEqual(student.call(path, {"event_id": main["id"]})[0], 409)
        self.assertEqual(teacher.call(path+"/"+student_watch, method="DELETE")[0], 404)
        self.assertEqual(peer.call(path+"/"+subgroup, method="DELETE")[0], 404)
        self.assertEqual(student.call(path+"/"+personal, method="DELETE")[0], 403)
        self.assertEqual(student.call(path+"/"+student_watch, {
            "event_id": main["id"], "visibility": "group",
        }, "PUT")[0], 403)

        def visible(client, route="/state"):
            return {item["id"] for item in client.ok(route)["conference_watches"]}

        self.assertEqual(visible(student), {watch, subgroup, personal, student_watch})
        self.assertEqual(visible(peer), {watch})
        self.assertEqual(visible(teacher), {watch, subgroup, personal, teacher_personal})
        self.assertEqual(visible(teacher, "/export"), visible(teacher))
        for client in (teacher, student, peer):
            self.assertFalse(any(item["source"] == "conference_watches" for item in client.ok("/workbench")["items"]))
            self.assertEqual(client.call("/workbench/action", {
                "key": "conference_watches:" + watch, "action": "read",
            })[0], 404)
        teacher.ok("/records/members/m2", {"group": "医学视觉组"}, "PUT")
        self.assertEqual(visible(peer), {watch, subgroup})
        teacher.ok(path+"/"+watch, {
            "event_id": main["id"], "visibility": "personal", "recipient_user_id": peer_id,
        }, "PUT")
        self.assertEqual(visible(student), {subgroup, personal, student_watch})
        self.assertEqual(visible(peer), {watch, subgroup})

        before=student.csrf;student.csrf="bad"
        self.assertEqual(student.call("/conferences/refresh",{})[0],403);student.csrf=before
        with server.db() as db:
            group=db.execute("INSERT INTO research_groups(name,created_at) VALUES('另一个课题组',?)",(server.now_iso(),)).lastrowid
            password=db.execute("SELECT password_hash FROM users WHERE username='teacher'").fetchone()[0]
            db.execute("INSERT INTO users(username,name,role,password_hash,created_at,group_id,force_password) VALUES('other_conference','另组教师','teacher',?,?,?,0)",(password,server.now_iso(),group))
        other=Client(self.port);other.login("other_conference","TeacherConference@123")
        self.assertEqual(visible(other), set())
        self.assertEqual(other.call(path+"/"+watch,method="DELETE")[0],404)
        self.assertEqual(teacher.call(path, {
            "event_id": main["id"], "visibility": "personal",
            "recipient_user_id": other.ok("/me")["user"]["id"],
        })[0], 400)
        other.ok(path,{"event_id":main["id"]})
        teacher.ok("/import", {"replace": True, "data": {"conference_watches": []}})
        self.assertEqual(visible(teacher), set())
        self.assertEqual(visible(student), {student_watch})
        student.ok(path+"/"+student_watch,method="DELETE")


if __name__=="__main__":unittest.main()
