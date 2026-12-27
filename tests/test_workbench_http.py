"""End-to-end API coverage using a disposable database and real HTTP sessions."""
from datetime import datetime, timedelta, timezone
import http.client
import gc
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
TEMP=tempfile.TemporaryDirectory(prefix="medai-workbench-")
os.environ.update(ZHIXING_DB_PATH=str(Path(TEMP.name)/"test.db"),ZHIXING_ATTACHMENTS_PATH=str(Path(TEMP.name)/"attachments"),ZHIXING_TEACHER_PASSWORD="TeacherWorkbench@123",ZHIXING_STUDENT_PASSWORD="StudentWorkbench@123")
sys.path.insert(0,str(ROOT/"app"))
import server


class Client:
    def __init__(self,port):
        self.port,self.cookie,self.csrf=port,"",""
    def call(self,path,body=None,method=None):
        connection=http.client.HTTPConnection("127.0.0.1",self.port,timeout=10)
        connection.request(method or ("POST" if body is not None else "GET"),"/api"+path,json.dumps(body).encode() if body is not None else None,{"Content-Type":"application/json","Cookie":self.cookie,"X-CSRF-Token":self.csrf})
        response=connection.getresponse()
        if response.getheader("Set-Cookie"): self.cookie=response.getheader("Set-Cookie").split(";",1)[0]
        result=response.status,json.loads(response.read());connection.close();return result
    def ok(self,path,body=None,method=None):
        status,result=self.call(path,body,method)
        assert status==200,(path,status,result)
        return result
    def login(self,name,password):
        self.csrf=self.ok("/login",dict(username=name,password=password))["csrf"]


class WorkbenchHTTPTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.clock_patch=patch("report_schedule.now",return_value=datetime(2026,11,8,12,tzinfo=server.report_schedule.BEIJING))
        cls.clock=cls.clock_patch.start()
        server.init_db();server.init_db()
        with server.db() as conn:
            conn.execute("UPDATE users SET force_password=0")
        cls.http=server.ThreadingHTTPServer(("127.0.0.1",0),server.Handler)
        cls.thread=threading.Thread(target=cls.http.serve_forever,daemon=True);cls.thread.start()
        cls.port=cls.http.server_port
    @classmethod
    def tearDownClass(cls):
        cls.http.shutdown();cls.http.server_close();cls.thread.join()
        gc.collect();TEMP.cleanup();cls.clock_patch.stop()

    def test_teacher_assigns_todo_to_one_student(self):
        teacher, student, peer = (Client(self.port) for _ in range(3))
        teacher.login("teacher", "TeacherWorkbench@123")
        student.login("student", "StudentWorkbench@123")
        peer.login("zhou", "StudentWorkbench@123")
        student_account = student.ok("/me")["user"]
        peer_id = peer.ok("/me")["user"]["id"]
        due = (datetime.now(timezone(timedelta(hours=8))).date() + timedelta(days=3)).isoformat()
        task = {"title": "核对实验记录", "date": due, "note": "汇总本周结果"}
        key = "/records/todos"

        self.assertEqual(student.call(key, {**task, "assignee_id": peer_id})[0], 403)
        self.assertEqual(teacher.call(key, {**task, "assignee_id": True})[0], 400)
        with server.db() as conn:
            other_group = conn.execute(
                "INSERT INTO research_groups(name,created_at) VALUES('任务隔离空间',?)", (server.now_iso(),)
            ).lastrowid
            outside_id = conn.execute(
                "INSERT INTO users(username,name,role,password_hash,created_at,group_id) "
                "SELECT 'outside_todo_student',name,role,password_hash,created_at,? FROM users WHERE id=?",
                (other_group, student_account["id"]),
            ).lastrowid
        self.assertEqual(teacher.call(key, {**task, "assignee_id": outside_id})[0], 400)
        teacher.ok(f"/accounts/{peer_id}", {"active": False}, "PUT")
        self.assertEqual(teacher.call(key, {**task, "assignee_id": peer_id})[0], 400)
        teacher.ok(f"/accounts/{peer_id}", {"active": True}, "PUT")
        self.assertEqual(peer.call("/state")[0], 401)
        peer.login("zhou", "StudentWorkbench@123")
        private_id = student.ok(key, {**task, "title": "本人计划"})["id"]
        assigned_id = teacher.ok(key, {**task, "assignee_id": student_account["id"], "priority": "高"})["id"]
        workbench_key = "todos:" + assigned_id

        def todo(client):
            return next(item for item in client.ok("/workbench")["items"] if item["key"] == workbench_key)

        assigned = todo(student)
        self.assertTrue(assigned["mine"])
        self.assertTrue(assigned["can_complete"])
        self.assertFalse(assigned["can_postpone"])
        self.assertEqual(assigned["context"], task["note"])
        self.assertEqual(assigned["notice"]["level"], "3")
        follow_up = todo(teacher)
        self.assertFalse(follow_up["mine"])
        self.assertTrue(follow_up["can_postpone"])
        self.assertEqual(follow_up["assignee"], student_account["name"])
        self.assertNotIn(private_id, json.dumps(teacher.ok("/state")["todos"]))
        self.assertNotIn(private_id, json.dumps(teacher.ok("/workbench")["items"]))
        self.assertNotIn(assigned_id, json.dumps(peer.ok("/state")["todos"]))
        self.assertNotIn(assigned_id, json.dumps(peer.ok("/workbench")["items"]))

        record = key + "/" + assigned_id
        self.assertEqual(student.call(record, {"title": "改了指派内容"}, "PUT")[0], 403)
        self.assertEqual(student.call(record, {}, "DELETE")[0], 403)
        self.assertEqual(teacher.call(record, {"assignee_id": peer_id}, "PUT")[0], 400)
        self.assertEqual(peer.call("/workbench/action", {"key": workbench_key, "action": "complete"})[0], 404)
        teacher.ok(record, {"title": "补充核对实验记录"}, "PUT")
        self.assertEqual(todo(student)["title"], "补充核对实验记录")

        student.ok("/workbench/action", {"key": workbench_key, "action": "complete"})
        self.assertTrue(todo(teacher)["completed"])
        self.assertNotIn(assigned_id, json.dumps(student.ok("/workbench")["items"]))
        stored_todo = next(item for item in student.ok("/state")["todos"] if item["id"] == assigned_id)
        self.assertTrue(stored_todo["completed"])
        self.assertFalse(stored_todo["_can_edit"])
        self.assertNotIn("priority", stored_todo)

    def test_new_submissions_and_replies_lead_open_workbench(self):
        teacher, student, peer = (Client(self.port) for _ in range(3))
        teacher.login("teacher", "TeacherWorkbench@123")
        student.login("student", "StudentWorkbench@123")
        peer.login("zhou", "StudentWorkbench@123")
        today = datetime.now(timezone(timedelta(hours=8))).date()
        due = today + timedelta(days=2)
        future = teacher.ok("/records/todos", dict(title="下周实验", date=due.isoformat()))["id"]
        undated = teacher.ok("/records/outputs", dict(title="实验论文", type="论文", next_action="撰写结果"))["id"]
        watch = teacher.ok("/records/conference_watches", dict(
            mode="manual", title="测试会议", year=due.year, original_time=f"{due} 18:00", timezone="UTC+8",
        ))["id"]

        def submit(client, title):
            draft = client.ok("/reports/draft")
            tasks = [dict(id=task["id"], progress=0) for task in draft["task_progress"]]
            tasks.append(dict(title=title, status="未开始"))
            return client.ok("/records/reports", dict(
                week_start=draft["week_start"], source_version=draft["source_version"], task_progress=tasks,
            ))["id"]

        with patch("report_schedule.now", return_value=datetime(2026, 11, 15, 12, tzinfo=server.report_schedule.BEIJING)):
            with patch("server.now_iso", return_value="2026-11-15T04:00:00+00:00") as timestamp:
                older = submit(peer, "验证指标")
                timestamp.return_value = "2026-11-15T04:01:00+00:00"
                newer = submit(student, "整理结果")

                def relevant_items():
                    # Keep the pending reviews inside their review window regardless of the test date.
                    with patch("server.datetime", wraps=datetime) as clock:
                        clock.now.return_value = datetime(2026, 11, 15, 5, tzinfo=timezone.utc)
                        items = teacher.ok("/workbench")["items"]
                    self.assertNotIn(watch, {item["record_id"] for item in items})
                    return [item for item in items if item["record_id"] in {older, newer, future, undated}]

                items = relevant_items()
                self.assertEqual([item["key"] for item in items], [
                    "report_review:" + newer, "report_review:" + older, "todos:" + future, "outputs:" + undated,
                ])
                self.assertIn("整理结果", items[0]["context"])
                self.assertEqual(items[0]["deadline"], "2026-11-23T15:00:00+08:00")

                teacher.ok("/records/reports/" + older, dict(comment="请补充上周数据"), "PUT")
                timestamp.return_value = "2026-11-15T04:02:00+00:00"
                peer.ok(f"/reports/{older}/reply", dict(reply="数据已整理"))
                self.assertEqual([item["key"] for item in relevant_items()], [
                    "report_review:" + older, "report_review:" + newer, "todos:" + future, "outputs:" + undated,
                ])
                reply = relevant_items()[0]
                self.assertEqual((reply["report_action"], reply["context"]), ("reply", "数据已整理"))
                self.assertFalse(reply["notice"]["read"])
                teacher.ok(f"/reports/{older}/reply-read", {})
                self.assertNotIn(older, {item["record_id"] for item in relevant_items()})
                peer.ok(f"/reports/{older}/reply", dict(reply="已补充图片"))
                self.assertEqual(relevant_items()[0]["context"], "已补充图片")

    def test_statistics_tasks_postponements_and_access_revocation(self):
        teacher,student=Client(self.port),Client(self.port)
        teacher.login("teacher","TeacherWorkbench@123");student.login("student","StudentWorkbench@123")
        state=teacher.ok("/state");teacher_id=state["user"]["id"]
        student_id=student.ok("/me")["user"]["id"];student_name=student.ok("/me")["user"]["name"]
        teacher.ok("/records/projects/p3",dict(progress=100),"PUT")
        teacher.ok("/records/projects",dict(name="暂停项目",progress=30,status="已暂停"))
        stats=teacher.ok("/state")["dashboard_stats"]
        self.assertEqual(stats["projects"],{"进行中":2,"已完成":1,"已暂停":1})
        self.assertEqual(len(stats["weeks"]),8)
        self.assertEqual(stats["year"],datetime.now(timezone(timedelta(hours=8))).year)

        today=datetime.now(timezone(timedelta(hours=8))).date()
        due=(today+timedelta(days=3)).isoformat();later=(today+timedelta(days=6)).isoformat()
        d=student.ok("/reports/draft")
        report_id=student.ok("/records/reports",dict(week_start=d["week_start"],source_version=d["source_version"],task_progress=[dict(id=t["id"],progress=0,note="继续推进") for t in d["task_progress"]],week=45,summary="真实提交日期测试",submitted_at="2000-01-01"))["id"]
        teacher.ok("/records/reports/"+report_id,dict(status="需修改",comment="补充验证",deadline=due),"PUT")
        report=next(item for item in student.ok("/state")["reports"] if item["id"]==report_id)
        self.assertNotIn("2000",report["submitted_at"])
        wb=student.ok("/workbench")
        target=next(item for item in wb["items"] if item["key"]=="report_revision:"+report_id)
        self.assertTrue(target["mine"])
        self.assertFalse(target["can_postpone"])
        notice_id=target["notice"]["id"]
        student.ok("/workbench/action",dict(key=target["key"],action="read",notice_id=notice_id))
        postpone = dict(key=target["key"],action="postpone",expected_deadline=due,deadline=later,reason="等待外部验证数据")
        self.assertEqual(student.call("/workbench/action",postpone)[0],403)
        teacher.ok("/workbench/action",postpone)
        self.assertEqual(teacher.call("/workbench/action",postpone)[0],409)
        student.ok("/records/reports/"+report_id,dict(summary="更新实验",deadline="2000-01-01",schedule_history=[]),"PUT")
        report=next(item for item in student.ok("/state")["reports"] if item["id"]==report_id)
        self.assertEqual(report["deadline"],later)
        self.assertEqual(report["schedule_history"][0]["reason"],"等待外部验证数据")
        self.assertTrue(next(item for item in student.ok("/workbench")["items"] if item["key"]==target["key"])["notice"]["id"]!=notice_id)
        student.ok(f"/reports/{report_id}/resubmit",{})
        self.assertFalse(any(item["key"]==target["key"] for item in student.ok("/workbench")["items"]))
        self.assertTrue(any(item["key"]=="report_review:"+report_id for item in teacher.ok("/workbench")["items"]))
        teacher.ok("/records/reports/"+report_id,dict(comment="请继续补充验证",revision_requested=True),"PUT")
        student.ok(f"/reports/{report_id}/reply", {"reply": "已开始修改"})
        keys = {item["key"] for item in teacher.ok("/workbench")["items"] if item["record_id"] == report_id}
        self.assertEqual(keys, {"report_review:"+report_id, "report_revision:"+report_id})

        paper_id=teacher.ok("/records/outputs",dict(title="导师创建的论文",type="论文",responsible="其他人",stage="返修"))["id"]
        teacher.ok(f"/outputs/{paper_id}/activity",dict(kind="task",content="补实验",assignee=student_name,deadline=due))
        target=next(item for item in teacher.ok("/workbench")["items"] if item["record_id"]==paper_id)
        self.assertEqual(student.call(f"/outputs/{paper_id}/activity",dict(kind="note",content="不能编辑整个成果"))[0],403)
        self.assertEqual(student.call("/workbench/action",dict(key=target["key"],action="complete"))[0],404)
        teacher.ok("/workbench/action",dict(key=target["key"],action="complete"))
        self.assertFalse(any(item["record_id"]==paper_id for item in student.ok("/workbench")["items"]))

        self.assertEqual(teacher.call("/records/projects",dict(name="非法状态",status=["已暂停"]))[0],400)
        self.assertEqual(student.call("/workbench/action",dict(key="report_revision:"+report_id,action=[]))[0],400)
        csrf=student.csrf;student.csrf="invalid"
        self.assertEqual(student.call("/workbench/action",dict(key=target["key"],action="complete"))[0],403);student.csrf=csrf

        teacher.ok(f"/accounts/{student_id}",dict(extra_roles=["finance"]),"PUT")
        fid=student.ok("/finance",dict(title="财务身份私密报销",handler=student_name,initiated_at=today.isoformat(),status="材料准备",deadline=due))["id"]
        self.assertIn(fid,json.dumps(student.ok("/workbench")))
        self.assertNotIn(fid,json.dumps(teacher.ok("/workbench")))
        teacher.ok(f"/accounts/{student_id}",dict(extra_roles=[]),"PUT")
        self.assertNotIn(fid,json.dumps(student.ok("/workbench")))
        self.assertEqual(student.call("/workbench/action",dict(key="finance:"+fid,action="postpone",expected_deadline=due,deadline=later,reason="越权"))[0],404)
        with server.db() as conn:
            gid=conn.execute("INSERT INTO research_groups(name,created_at) VALUES('隔离组',?)",(server.now_iso(),)).lastrowid
            password=conn.execute("SELECT password_hash FROM users WHERE id=?",(teacher_id,)).fetchone()[0]
            conn.execute("INSERT INTO users(username,name,role,password_hash,created_at,group_id,force_password) VALUES('outside','他组老师','teacher',?,?,?,0)",(password,server.now_iso(),gid))
        outsider=Client(self.port);outsider.login("outside","TeacherWorkbench@123")
        self.assertNotIn(report_id,json.dumps(outsider.ok("/workbench")))
        self.assertEqual(outsider.call("/workbench/action",dict(key="report_revision:"+report_id,action="postpone"))[0],404)


if __name__=="__main__":
    unittest.main()
