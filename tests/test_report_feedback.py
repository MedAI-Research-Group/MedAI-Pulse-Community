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
TEMP=tempfile.TemporaryDirectory(prefix="medai-feedback-")
os.environ.update(ZHIXING_DB_PATH=str(Path(TEMP.name)/"test.db"),ZHIXING_ATTACHMENTS_PATH=str(Path(TEMP.name)/"attachments"),ZHIXING_TEACHER_PASSWORD="TeacherFeedback@123",ZHIXING_STUDENT_PASSWORD="StudentFeedback@123")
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


class FeedbackRules(unittest.TestCase):
    def test_server_clock_changes_only_with_comment(self):
        import report_feedback as feedback
        user=dict(id=1,name='导师')
        a=feedback.apply(dict(status='已批阅',comment='  '),None,user,'2026-11-04T10:00:00+00:00')
        self.assertEqual(a['status'],'待批阅');self.assertEqual(a['feedback_published_at'],'')
        b=feedback.apply(dict(comment='实验设计清楚'),a,user,'2026-11-04T10:01:00+00:00')
        self.assertEqual(b['status'],'已批阅');self.assertEqual(b['feedback_published_at'],'2026-11-04T10:01:00+00:00')
        c=feedback.apply({**b,'comment':'  实验设计清楚  ','deadline':'2026-12-01'},b,user,'2026-11-04T11:00:00+00:00')
        self.assertEqual(c['feedback_published_at'],b['feedback_published_at']);self.assertEqual(c['feedback_history'],b['feedback_history'])
        d=feedback.apply({**c,'comment':'请补充误差分析','revision_requested':True},c,user,'2026-11-04T12:00:00+00:00')
        self.assertEqual(d['feedback_published_at'],'2026-11-04T12:00:00+00:00');self.assertTrue(d['revision_requested'])
        e=feedback.apply({**d,'comment':''},d,user,'2026-11-04T13:00:00+00:00')
        self.assertEqual(e['status'],'待批阅');self.assertFalse(e['revision_requested']);self.assertEqual(e['feedback_published_at'],'')
        self.assertEqual([entry['action'] for entry in e['feedback_history']],['reviewed','reviewed','cleared'])


class FeedbackHTTP(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.clock_patch=patch("report_schedule.now",return_value=datetime(2026,11,8,12,tzinfo=server.report_schedule.BEIJING))
        cls.clock=cls.clock_patch.start()
        server.init_db()
        with server.db() as conn:
            conn.execute("UPDATE users SET force_password=0")
        cls.http=server.ThreadingHTTPServer(('127.0.0.1',0),server.Handler)
        cls.thread=threading.Thread(target=cls.http.serve_forever,daemon=True);cls.thread.start();cls.port=cls.http.server_port
    @classmethod
    def tearDownClass(cls):
        cls.http.shutdown();cls.http.server_close();cls.thread.join();gc.collect();TEMP.cleanup();cls.clock_patch.stop()

    def test_comments_determine_status_and_students_cannot_change_review(self):
        teacher,student=Client(self.port),Client(self.port)
        teacher.login('teacher','TeacherFeedback@123');student.login('student','StudentFeedback@123')
        d=student.ok('/reports/draft')
        rid=student.ok('/records/reports',dict(week_start=d['week_start'],source_version=d['source_version'],task_progress=[dict(id=t['id'],progress=0,note='继续推进') for t in d['task_progress']],week=45,summary='本周进展',comment='伪造导师评语',status='已批阅',deadline='2026-12-31',revision_requested=True,feedback_published_at='2000-01-01'))['id']
        path='/records/reports/'+rid
        def item():return next(r for r in teacher.ok('/state')['reports'] if r['id']==rid)
        self.assertEqual(item()['status'],'待批阅');self.assertEqual(item()['comment'],'')
        self.assertFalse(item().get('deadline'));self.assertFalse(item()['revision_requested'])
        teacher.ok(path,dict(status='已批阅'),'PUT')
        self.assertEqual(item()['status'],'待批阅')
        teacher.ok(path,dict(comment='  完成情况清楚  ',feedback_published_at='2000-01-01',feedback_history=[dict(comment='伪造历史')]),'PUT')
        reviewed=item();self.assertEqual(reviewed['status'],'已批阅');self.assertEqual(reviewed['comment'],'完成情况清楚')
        self.assertNotEqual(reviewed['feedback_published_at'],'2000-01-01');self.assertEqual(len(reviewed['feedback_history']),1)
        self.assertEqual(reviewed['feedback_by'],teacher.ok('/me')['user']['name'])
        teacher.ok(path,dict(deadline='2026-12-01',summary='补充数据说明'),'PUT')
        self.assertEqual(item()['feedback_published_at'],reviewed['feedback_published_at'])
        teacher.ok(path,dict(revision_requested=True),'PUT')
        self.assertEqual(item()['status'],'已批阅');self.assertTrue(item()['revision_requested'])
        student.ok(path,dict(summary='补充实验',comment='伪造评语',status='待批阅',revision_requested=False,deadline='invalid-student-date',feedback_published_at='2000-01-01'),'PUT')
        self.assertEqual(item()['comment'],'完成情况清楚');self.assertEqual(item()['feedback_published_at'],reviewed['feedback_published_at'])
        self.assertTrue(item()['revision_requested'])
        self.assertEqual(item()['deadline'],'2026-12-01')
        student.ok(f'/reports/{rid}/resubmit',{})
        pending=item();self.assertEqual(pending['status'],'待批阅');self.assertEqual(pending['comment'],'');self.assertEqual(pending['feedback_published_at'],'')
        self.assertEqual(pending['feedback_history'][0]['comment'],'完成情况清楚')
        teacher.ok(path,dict(comment='修改后通过'),'PUT')
        self.assertEqual(item()['status'],'已批阅');self.assertTrue(item()['feedback_published_at'])
        teacher.ok(path,dict(comment=' \n\t '),'PUT')
        cleared=item();self.assertEqual(cleared['status'],'待批阅');self.assertEqual(cleared['feedback_published_at'],'')
        self.assertEqual(cleared['feedback_history'][-1]['action'],'cleared')
        self.assertEqual(teacher.call(path,dict(comment=['非法格式']),'PUT')[0],400)
        self.assertEqual(teacher.call(path,dict(comment='x'*6001),'PUT')[0],400)
        # Normalization preserves historical review timestamps and revision requests.
        with server.db() as conn:
            raw=dict(id='legacy-feedback',member='历史学生',week=1,comment='历史评语',status='需修改',feedback_published_at='2025-01-01T08:00:00+00:00')
            uid=student.ok('/me')['user']['id'];gid=student.ok('/me')['user']['group_id']
            conn.execute(
                "INSERT INTO records(id,collection,owner_id,data_json,created_at,updated_at,group_id) VALUES(?,?,?,?,?,?,?)",
                ('legacy-feedback','reports',uid,json.dumps(raw),server.now_iso(),server.now_iso(),gid),
            )
            server.normalize_report_metadata(conn)
        old=next(r for r in teacher.ok('/state')['reports'] if r['id']=='legacy-feedback')
        self.assertEqual(old['status'],'已批阅');self.assertTrue(old['revision_requested']);self.assertEqual(old['feedback_published_at'],'2025-01-01T08:00:00+00:00')


if __name__=='__main__':unittest.main()
