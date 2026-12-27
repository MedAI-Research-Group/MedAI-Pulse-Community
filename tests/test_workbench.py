"""Regression coverage for deadline transitions, assignments and calendar statistics."""
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sqlite3
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app"))
import workbench

NOW = datetime(2026, 11, 4, 12, 0, tzinfo=timezone.utc)


class WorkbenchTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.addCleanup(self.conn.close)
        self.conn.executescript("""
            CREATE TABLE research_groups(id INTEGER PRIMARY KEY,report_schedule_json TEXT DEFAULT '');
            INSERT INTO research_groups(id) VALUES(1),(2);
            CREATE TABLE users(id INTEGER PRIMARY KEY,name TEXT,group_id INTEGER,active INTEGER,role TEXT DEFAULT 'student',member_record_id TEXT DEFAULT '');
            CREATE TABLE records(id TEXT PRIMARY KEY,collection TEXT,owner_id INTEGER,data_json TEXT,group_id INTEGER,created_at TEXT,updated_at TEXT,assigned_by_id INTEGER);
            CREATE TABLE finance_records(id TEXT PRIMARY KEY,group_id INTEGER,data_json TEXT,created_at TEXT,updated_at TEXT);
            CREATE TABLE workbench_notice_reads(user_id INTEGER,notice_id TEXT,read_at TEXT,PRIMARY KEY(user_id,notice_id));
            INSERT INTO users(id,name,group_id,active) VALUES(1,'老师',1,1),(2,'学生甲',1,1),(3,'学生乙',1,1),(4,'学生甲',2,1);
            UPDATE users SET role='teacher' WHERE id=1;
        """)
        self.teacher = dict(id=1, name="老师", role="teacher", group_id=1, extra_roles="[]")
        self.student = dict(id=2, name="学生甲", role="student", group_id=1, extra_roles="[]")

    def add(self, rid, collection, owner=2, group_id=1, *, record_time=NOW.isoformat(), **item):
        item["id"] = rid
        self.conn.execute(
            "INSERT INTO records(id,collection,owner_id,data_json,group_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
            (rid,collection,owner,json.dumps(item),group_id,record_time,record_time),
        )

    def collect(self, user=None, now=NOW):
        return workbench.collect(self.conn,user or self.student,now)

    def test_assignments_completion_and_cross_tenant(self):
        self.add("paper", "outputs", 1, title="共享论文",type="论文",stage="撰写",responsible="学生乙", tasks=[dict(id="mine", title="补实验",assignee="学生甲",done=False,deadline="2026-11-05"),dict(id="other",title="写作",assignee="学生乙",done=False)])
        self.add("foreign", "todos", group_id=2, title="他组秘密",date="2026-11-05")
        self.add("private", "todos",owner=3,title="他人私有待办",date="2026-11-05")
        self.assertEqual(self.collect()["items"], [])
        with self.assertRaises(LookupError):
            workbench.mutate(self.conn,self.student,dict(key="outputs:paper:mine",action="complete"),NOW)
        self.conn.execute("UPDATE records SET owner_id=2 WHERE id='paper'")
        self.conn.execute("UPDATE users SET name='改名后的学生' WHERE id=2")
        self.student["name"] = "改名后的学生"
        workbench.mutate(self.conn,self.student,dict(key="outputs:paper:mine",action="complete"),NOW)
        stored = json.loads(self.conn.execute("SELECT data_json FROM records WHERE id='paper'").fetchone()[0])
        self.assertTrue(stored["tasks"][0]["done"])
        self.assertFalse(stored["tasks"][1]["done"])
        self.assertEqual(stored["history"][-1]["kind"],"task_done")
        self.assertEqual([item["key"] for item in self.collect()["items"]], ["outputs:paper:other"])
        self.assertNotIn("他人私有待办",json.dumps(self.collect(self.teacher),ensure_ascii=False))

    def test_notices_thresholds_read_and_postpone_history(self):
        self.add("todo","todos",title="返修回复信",date="2026-11-11")
        initial=self.collect()["items"][0]
        self.assertEqual(initial["notice"]["level"],"7")
        self.assertEqual(self.collect()["counts"]["unread"],1)
        workbench.mutate(self.conn,self.student,dict(key=initial["key"],action="read",notice_id=initial["notice"]["id"]),NOW)
        self.assertEqual(self.collect()["counts"]["unread"],0)
        self.assertEqual(self.collect(now=NOW+timedelta(days=4))["items"][0]["notice"]["level"],"3")
        self.assertEqual(self.collect(now=NOW+timedelta(days=6))["items"][0]["notice"]["level"],"1")
        self.assertEqual(self.collect(now=NOW+timedelta(days=7))["items"][0]["notice"]["level"],"today")
        self.assertEqual(self.collect(now=NOW+timedelta(days=8))["items"][0]["notice"]["level"],"overdue")
        body=dict(key=initial["key"],action="postpone",expected_deadline="2026-11-11",deadline="2026-11-15",reason="增加外部验证")
        workbench.mutate(self.conn,self.student,body,NOW)
        new=self.collect()["items"][0]
        self.assertEqual(new["deadline"],"2026-11-15")
        self.assertEqual(new["history"][0]["before"],"2026-11-11")
        self.assertEqual(new["history"][0]["reason"],"增加外部验证")
        self.assertIsNone(new["notice"])
        with self.assertRaises(RuntimeError):
            workbench.mutate(self.conn,self.student,body,NOW)
        for changes in [dict(reason=""),dict(deadline="2026-11-01"),dict(deadline="2026-99-99")]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                workbench.mutate(self.conn,self.student,{**body,"expected_deadline":"2026-11-15",**changes},NOW)

    def test_finance_permissions(self):
        finance_item=dict(id="f1",title="财务私密材料",handler="学生甲",status="退回补充",deadline="2026-11-05",version=1)
        self.conn.execute("INSERT INTO finance_records VALUES('f1',1,?,?,?)",(json.dumps(finance_item),NOW.isoformat(),NOW.isoformat()))
        self.assertNotIn("财务私密材料",json.dumps(self.collect(),ensure_ascii=False))
        dual={**self.student,"extra_roles":'["finance"]'}
        self.assertIn("财务私密材料",json.dumps(self.collect(dual),ensure_ascii=False))
        workbench.mutate(self.conn,dual,dict(key="finance:f1",action="postpone",expected_deadline="2026-11-05",deadline="2026-11-10",reason="等待发票"),NOW)
        item=json.loads(self.conn.execute("SELECT data_json FROM finance_records").fetchone()[0])
        self.assertEqual(item["version"],2)
        self.assertEqual(item["history"][0]["changes"]["deadline"]["before"],"2026-11-05")
        with self.assertRaises(LookupError):
            workbench.mutate(self.conn,self.student,dict(key="finance:f1",action="postpone"),NOW)

    def test_conference_watches_do_not_contribute_items_or_counts(self):
        event = dict(title="CVPR", year=2027, deadline="2026-11-05T01:00:00+00:00")
        self.add("cvpr", "conference_watches", owner=1, mode="auto", event_id="cvpr-main",
                 visibility="group", snapshot=event)
        events = {"cvpr-main": event}
        for user in (self.teacher, self.student):
            with self.subTest(role=user["role"]):
                result = workbench.collect(self.conn, user, NOW, conference_events=events)
                self.assertEqual(result["items"], [])
                self.assertEqual(result["counts"], dict(mine=0, overdue=0, soon=0, unread=0))
                with self.assertRaises(LookupError):
                    workbench.mutate(self.conn, user, dict(key="conference_watches:cvpr", action="read"),
                                     NOW, events=events)

    def test_reviews_follow_the_next_submission_close_but_student_revisions_do_not(self):
        self.add("review", "reports", week=2, week_start="2026-12-07", review_deadline="2000-01-01")
        self.add("again", "reports", week=2, week_start="2026-12-07", resubmitted_at="2026-12-15")
        self.add("reply", "reports", week=2, week_start="2026-12-07", comment="补充数据",
                 student_reply="已补充", teacher_seen_reply=False, revision_requested=True, revision_due_at="2026-12-23")
        cutoff = datetime.fromisoformat("2026-12-21T15:00:00+08:00")
        before = self.collect(self.teacher, cutoff)
        items = {item["key"]: item for item in before["items"]}
        self.assertEqual(items["report_review:reply"]["deadline"], "")
        self.assertEqual(items["report_revision:reply"]["deadline"], "2026-12-23")
        for key in ("report_review:review", "report_review:again"):
            self.assertEqual(items[key]["deadline"], cutoff.isoformat())
            self.assertFalse(items[key]["overdue"])
            self.assertEqual(items[key]["notice"]["level"], "today")
        late = self.collect(self.teacher, cutoff + timedelta(seconds=1))
        self.assertEqual((late["counts"]["overdue"], late["counts"]["soon"]), (2, 0))
        override = dict(week_start="2026-12-14", opens_at="2026-12-20T10:00:00+08:00",
                        closes_at="2026-12-21T18:30:00+08:00")
        workbench.report_schedule.save_config(self.conn, 1, {"override": override})
        changed = self.collect(self.teacher, cutoff + timedelta(seconds=1))
        self.assertEqual((changed["counts"]["overdue"], changed["counts"]["soon"]), (0, 2))
        updated = next(x for x in changed["items"] if x["key"] == "report_review:review")
        self.assertEqual(updated["deadline"], override["closes_at"])
        self.assertNotEqual(updated["notice"]["id"], items["report_review:review"]["notice"]["id"])
        self.assertEqual(self.collect(self.student, cutoff)["items"][0]["deadline"], "2026-12-23")

    def test_reviews_rank_by_latest_activity_ahead_of_other_open_items(self):
        old = "2026-11-02T12:00:00Z"
        report = dict(member="学生甲", week=45, record_time=old)
        self.add("reply", "reports", **report, submitted_at=old, comment="请补充细节",
                 student_reply="已补充", teacher_seen_reply=False, student_replied_at="2026-11-04T11:30:00Z")
        self.add("submitted", "reports", **report, submitted_at="2026-11-04T18:40:00+08:00",
                 summary="  ", task_progress=[dict(title="核对实验"), None, {}, dict(title="统计结果")])
        self.add("resubmitted", "reports", **report, submitted_at=old, resubmitted_at="2026-11-04T09:55:00Z")
        self.add("updated", "reports", member="学生甲", week=44, record_time="2026-11-04T09:00:00Z",
                 submitted_at="invalid")
        self.add("seen-reply", "reports", **report, submitted_at=old,
                 student_reply="已读回复", teacher_seen_reply=True, student_replied_at="2026-11-04T11:59:00Z")
        self.add("overdue", "todos", owner=1, date="2026-11-03")
        self.add("future-z", "todos", owner=1, date="2026-11-05", updated_at=NOW.isoformat(), record_time=old)
        self.add("future-a", "todos", owner=1, date="2026-11-05", record_time=old)
        self.add("undated-z", "outputs", owner=1, title="更新稿件", next_action="补写结果")
        self.add("undated-a", "outputs", owner=1, title="旧稿件", next_action="整理", record_time=old)
        self.add("done-z", "todos", completed=True, date="2026-11-06")
        self.add("done-a", "todos", completed=True, date="2026-11-01", record_time=old)
        self.conn.execute("UPDATE records SET assigned_by_id=1 WHERE id IN ('done-a','done-z')")

        items = self.collect(self.teacher)["items"]
        self.assertEqual([item["key"] for item in items], [
            "todos:overdue", "report_review:reply", "report_review:submitted", "report_review:resubmitted",
            "report_review:updated", "report_review:seen-reply", "todos:future-z", "todos:future-a",
            "outputs:undated-z", "outputs:undated-a", "todos:done-z", "todos:done-a",
        ])
        self.assertEqual(items[2]["context"], "核对实验；统计结果")
        self.assertEqual([i["report_action"] for i in items[1:4]], ["reply", "review", "resubmission"])
        self.assertIn("重新提交", items[3]["title"])
        self.assertEqual(items[1]["context"], "已补充")
        self.assertIn("回复", items[1]["title"])

    def test_unread_reply_and_resubmission_share_one_teacher_task(self):
        self.add("r", "reports", member="学生甲", week=1, summary="更新实验结果",
                 resubmitted_at=NOW.isoformat(), student_reply="补充了数据", teacher_seen_reply=False)
        result = self.collect(self.teacher)
        self.assertEqual((result["counts"]["mine"], result["counts"]["unread"]), (1, 1))
        self.assertEqual(result["items"][0]["report_action"], "reply")
        self.assertFalse(self.collect()["items"])
        with self.assertRaises(ValueError):
            workbench.mutate(self.conn, self.teacher, dict(key="report_review:r", action="read"), NOW)
        self.conn.execute("UPDATE records SET data_json=json_set(data_json, '$.teacher_seen_reply', json('true'))")
        result = self.collect(self.teacher)
        self.assertEqual((result["counts"]["mine"], result["counts"]["unread"]), (1, 0))
        self.assertEqual(result["items"][0]["report_action"], "resubmission")
        self.assertEqual(result["items"][0]["context"], "更新实验结果")

    def test_report_tasks_follow_the_current_student_group(self):
        self.add("member-a", "members", name="同名", group="医学语言组")
        self.add("member-b", "members", owner=3, name="同名", group="医学视觉组")
        self.add("legacy-member", "members", owner=1, name="历史学生", group="报告生成组")
        self.add("foreign-member", "members", owner=4, group_id=2, name="历史学生", group="其他课题组")
        self.add("reply", "reports", member="旧姓名", comment="请补充", student_reply="已补充",
                 teacher_seen_reply=False, revision_requested=True)
        self.add("review", "reports", owner=3, member="同名", group="旧分组")
        self.add("legacy", "reports", owner=None, member="历史学生")
        self.add("ambiguous", "reports", owner=None, member="同名")

        def groups(user):
            return {item["key"]: item["group"] for item in self.collect(user)["items"]}

        self.assertEqual(groups(self.teacher), {
            "report_review:reply": "医学语言组", "report_revision:reply": "医学语言组",
            "report_review:review": "医学视觉组", "report_review:legacy": "报告生成组",
            "report_review:ambiguous": "未分组",
        })
        self.conn.execute("UPDATE records SET data_json=json_set(data_json, '$.group', '数据要素组') WHERE id='member-a'")
        self.assertEqual(groups(self.teacher)["report_review:reply"], "数据要素组")
        self.assertEqual(groups(self.student), {"report_revision:reply": "数据要素组"})

    def test_report_and_project_actions(self):
        self.add("r","reports",member="学生甲",week=45,status="需修改",deadline="2026-11-03",comment="补充误差分析")
        self.add("p","projects",owner=1,name="完成项目",progress=100)
        self.add("paused","projects",owner=1,name="暂停项目",progress=30,status="已暂停")
        self.add("unused","events",owner=1,title="过期开放时段",type="开放预约",status="待确认",date="2026-01-01",time="10:00")
        self.assertEqual([item["key"] for item in self.collect()["items"]],["report_revision:r"])
        self.assertNotIn("过期开放时段",json.dumps(self.collect(self.teacher),ensure_ascii=False))
        workbench.mutate(self.conn,self.teacher,dict(key="report_revision:r",action="postpone",expected_deadline="2026-11-03",deadline="2026-11-07",reason="补实验"),NOW)
        self.assertEqual(self.collect()["counts"]["overdue"],0)
        with self.assertRaises(PermissionError):
            workbench.mutate(self.conn,self.student,dict(key="report_revision:r",action="complete"),NOW)

    def test_duplicate_names_do_not_assign_someone_elses_tasks(self):
        self.conn.execute("INSERT INTO users(id,name,group_id,active) VALUES(5,'学生甲',1,1)")
        self.add("paper","outputs",owner=1,title="同名测试",type="论文",responsible="学生甲",next_action="检查",deadline="2026-11-05")
        self.assertEqual(self.collect()["items"],[])
        self.assertEqual(len(self.collect(self.teacher)["items"]),1)

    def test_report_roster_and_latest_opened_period_are_teacher_only(self):
        schedule = workbench.report_schedule
        when = datetime.fromisoformat("2026-12-14T15:01:00+08:00")
        state = dict(user=self.teacher, report_schedule=schedule.window(when),
                     accounts=[dict(id=i, name=name, role="student", active=i != 4)
                               for i, name in enumerate(["甲", "乙", "丙", "丁", "同名", "同名"], 1)],
                     members=[dict(user_id=1, name="原名", group="一组", status="在岗"),
                              dict(user_id=99, name="乙", group="二组", status="在岗", joined="2026-12-02"),
                              dict(user_id=3, name="丙", status="离组"),
                              dict(user_id=4, name="丁", status="在岗"),
                              dict(name="同名", status="在岗")])
        stats = workbench.dashboard(state, when)
        self.assertEqual([(x["id"], x["group"]) for x in stats["report_roster"]], [(1, "一组"), (2, "二组")])
        self.assertTrue(stats["report_roster"][1]["since"].startswith("2026-12-02"))
        self.assertEqual([w["week_start"] for w in stats["report_periods"][:2]], ["2026-12-07", "2026-11-30"])
        later = datetime.fromisoformat("2026-12-20T10:00:00+08:00")
        state["report_schedule"] = schedule.window(later)
        self.assertEqual(workbench.dashboard(state, later)["report_periods"][0]["week"], 3)
        state["user"] = self.student
        self.assertNotIn("report_roster", workbench.dashboard(state, later))

    def test_calendar_statistics_across_year_and_monday_boundary(self):
        now=datetime(2027,1,3,16,5,tzinfo=timezone.utc) # Monday Jan 4, Beijing.
        state=dict(projects=[dict(progress=100),dict(progress=10),dict(progress=100,status="已暂停")],
                   outputs=[dict(year=2027,type="论文",stage="撰写",group="影像组"),dict(year=2026,type="专利",stage="授权",group="")],
                   reports=[dict(submitted_at="2027-01-03T15:59:00+00:00"),dict(created_at="2027-01-03T16:01:00+00:00"),dict(week=1),dict(created_at="2026-01-01T00:00:00+00:00")])
        stats=workbench.dashboard(state,now)
        self.assertEqual(stats["year"],2027)
        self.assertEqual(stats["outputs_this_year"],1)
        self.assertEqual(stats["projects"],{"进行中":1,"已完成":1,"已暂停":1})
        self.assertEqual(len(stats["weeks"]),8)
        self.assertEqual(stats["weeks"][-1]["start"],"2027-01-04")
        self.assertEqual(stats["weeks"][-1]["count"],1)
        self.assertEqual(stats["weeks"][-2]["count"],1)
        self.assertEqual(stats["undated_reports"],1)


if __name__ == "__main__":
    unittest.main()
