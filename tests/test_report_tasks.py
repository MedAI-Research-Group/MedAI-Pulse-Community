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
TEMP=tempfile.TemporaryDirectory(prefix="medai-report-tasks-")
os.environ.update(ZHIXING_DB_PATH=str(Path(TEMP.name)/"test.db"),ZHIXING_ATTACHMENTS_PATH=str(Path(TEMP.name)/"attachments"),ZHIXING_TEACHER_PASSWORD="TeacherWeekly@123",ZHIXING_STUDENT_PASSWORD="StudentWeekly@123")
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


class WeeklyReportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.clock_patch=patch("report_schedule.now",return_value=datetime(2026,11,8,12,tzinfo=server.report_schedule.BEIJING))
        cls.clock=cls.clock_patch.start()
        server.init_db()
        with server.db() as conn:
            conn.execute("UPDATE users SET force_password=0")
        cls.http=server.ThreadingHTTPServer(("127.0.0.1",0),server.Handler)
        cls.thread=threading.Thread(target=cls.http.serve_forever,daemon=True);cls.thread.start();cls.port=cls.http.server_port
    @classmethod
    def tearDownClass(cls):
        cls.http.shutdown();cls.http.server_close();cls.thread.join();gc.collect();TEMP.cleanup();cls.clock_patch.stop()

    def test_compute_weekly_summary(self):
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        calls = []
        release = threading.Event()
        class Compute(BaseHTTPRequestHandler):
            def do_POST(self):
                calls.append((self.path, self.headers.get("X-MedAI-SSO-Secret"),
                              json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
                if len(calls) == 3:
                    release.wait(4)
                    return
                self.send_response(200)
                self.end_headers()
                if len(calls) == 4:
                    self.wfile.write(json.dumps({"code": 0, "data": {"card_hours": 1, "next_after": "500",
                        "runs": [{"id": str(i), "status": "成功"} for i in range(1, 501)]}}).encode())
                    return
                if len(calls) == 5:
                    self.wfile.write(json.dumps({"code": 0, "data": {"card_hours": 1,
                        "runs": [{"id": "501", "status": "失败"}]}}).encode())
                    return
                if len(calls) == 2:
                    self.wfile.write(b'{"code":0,"data":{"card_hours":0,"runs":[]}}')
                    return
                self.wfile.write(json.dumps({"code": 0, "data": {"card_hours": 1,
                    "runs": [{"id": "21", "status": "成功", "command": "private"}] * 2}}).encode())

        student = Client(self.port)
        student.login("student", "StudentWeekly@123")
        me = student.ok("/me")["user"]
        compute = ThreadingHTTPServer(("127.0.0.1", 0), Compute)
        self.addCleanup(compute.server_close)
        with self.subTest("authenticated weekly preview"):
            thread = threading.Thread(target=compute.serve_forever, daemon=True)
            thread.start()
            self.addCleanup(thread.join)
            self.addCleanup(compute.shutdown)
            self.addCleanup(release.set)
            url = f"http://127.0.0.1:{compute.server_port}"
            with patch.multiple(server, COMPUTE_URL=url, COMPUTE_INTERNAL_URL=url, COMPUTE_SSO_SECRET="x"*32):
                draft = student.ok("/reports/draft")
                self.assertTrue(draft.get("compute_weekly"))
                path = "/reports/compute-weekly?week_start=" + draft["week_start"]
                self.assertEqual(student.ok(path), {"card_hours": 1, "runs": [{"id": "21", "status": "成功"}]})
                self.assertEqual(calls, [("/base/sso/weekly-summary", "x"*32, {
                    "sub": f"medai-pulse:user:{me['id']}", "workspace_id": me["group_id"],
                    "session_version": 1, "week_start": draft["week_start"]})])
                self.assertEqual(student.call(path+"&member_id=99")[0], 400)
                self.assertEqual(student.call("/reports/compute-weekly?week_start=2020-01-06")[0], 400)
                self.assertEqual(len(calls), 1)
                self.assertEqual(student.ok(path), {"card_hours": 0, "runs": []})
                self.assertEqual(student.call(path)[0], 503)
                page = student.ok(path)
                self.assertEqual(len(page["runs"]), 500)
                self.assertEqual(page["next_after"], "500")
                self.assertEqual(student.ok(path + "&after=500")["runs"], [{"id": "501", "status": "失败"}])
                self.assertEqual(calls[-1][2]["after"], 500)
                self.assertEqual(student.call(path + "&after=-1")[0], 400)
                self.assertEqual(student.ok("/reports/draft")["week_start"], draft["week_start"])

    def test_weekly_progress_carryover_history_and_isolation(self):
        teacher,student=Client(self.port),Client(self.port)
        teacher.login("teacher","TeacherWeekly@123");student.login("student","StudentWeekly@123")
        status,uploaded=student.call('/attachments',dict(filename='result.png',data='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j/aUAAAAASUVORK5CYII='))
        self.assertEqual(status,201);evidence=uploaded['attachment']
        uid=student.ok('/me')['user']['id']
        group=student.ok('/me')['user']['group_id']
        # Remove only the disposable test account's seeded reports.
        with server.db() as conn:
            conn.execute("DELETE FROM records WHERE collection='reports' AND owner_id=?",(uid,))
        def travel(start):
            self.clock.return_value=datetime.fromisoformat(server.report_tasks.monday(start)).replace(tzinfo=server.report_schedule.BEIJING)+timedelta(days=6,hours=12)
        def draft(start):
            travel(start)
            return student.ok('/reports/draft?week_start='+server.report_tasks.monday(start))
        def submit(d,percents,plans,summary='本周实验进展'):
            return student.ok('/records/reports',dict(week_start=d['week_start'],source_version=d['source_version'],summary=summary,
                member_user_id=uid,task_progress=[dict(id=t['id'],progress=p,note='本周完成情况',images=[evidence] if p==100 else []) for t,p in zip(d['task_progress'],percents)],next_tasks=[dict(title=p) for p in plans]))['id']
        def get(rid):return next(r for r in student.ok('/state')['reports'] if r['id']==rid)
        first=draft('2026-12-21')
        self.assertEqual(first['task_progress'],[])
        self.assertEqual(first['week_end'],'2026-12-27')
        self.assertEqual(first['source_week_end'],'')
        a=student.ok('/records/reports',dict(week_start=first['week_start'],source_version=first['source_version'],summary='本周实验进展',task_progress=[dict(id='',title='本周临时任务',status='已完成',progress=100,note='临时验证已完成',images=[evidence])],next_tasks=[dict(title='完成外部验证'),dict(title='撰写回复信')]))['id']
        first_item=get(a)
        self.assertEqual(first_item['week'],4)
        self.assertEqual(first_item['next'],'完成外部验证\n撰写回复信')
        self.assertEqual(draft('2026-12-23')['existing_id'],a)
        # Titles and provenance come from the server, not forged browser input.
        second=draft('2026-12-28')
        self.assertEqual((second['week_end'],second['source_week_end']),('2027-01-03','2026-12-27'))
        self.assertEqual([t['title'] for t in second['task_progress']],['完成外部验证','撰写回复信'])
        payload=dict(week_start=second['week_start'],source_version=second['source_version'],summary='',task_progress=[dict(id=t['id'],title='假标题',progress=p,note='已做外部验证',images=[evidence] if p==100 else []) for t,p in zip(second['task_progress'],[100,40])],next_tasks=[dict(title='补充消融实验')])
        payload['task_progress'][1]['continuation_note'] = '  补充回复的实验数据  '
        for title in ['撰写回复信', '继续撰写回复信', '继续 撰写回复信']:
            status, error = student.call('/records/reports', {**payload, 'next_tasks':[dict(title=title)]})
            self.assertEqual(status, 400)
            self.assertIn('已自动延续', error['error'])
        self.assertEqual(student.call('/records/reports',{**payload,'task_progress':[None]}),
                         (400,{'error':'本周进展格式不正确'}))
        for value in [None,True,101,-1,2.5,'50']:
            bad=json.loads(json.dumps(payload));bad['task_progress'][0]['progress']=value
            self.assertEqual(student.call('/records/reports',bad)[0],400)
        bad={**payload,'task_progress':payload['task_progress'][:1]}
        self.assertEqual(student.call('/records/reports',bad)[0],400)
        missing=json.loads(json.dumps(payload));missing['task_progress'][0].update(status='已完成',images=[])
        self.assertEqual(student.call('/records/reports',missing)[0],400)
        forged=json.loads(json.dumps(payload));forged['task_progress'][0]['images']=[dict(id='fake',mime_type='image/png')]
        self.assertEqual(student.call('/records/reports',forged)[0],400)
        status,doc=student.call('/attachments',dict(filename='not-image.pdf',data='JVBERi1mYWtl'))
        self.assertEqual(status,201)
        wrong=json.loads(json.dumps(payload));wrong['task_progress'][0]['images']=[doc['attachment']]
        self.assertEqual(student.call('/records/reports',wrong)[0],400)
        status,fakepng=student.call('/attachments',dict(filename='fake.png',data='aGVsbG8='))
        self.assertEqual(status,201)
        wrong['task_progress'][0]['images']=[fakepng['attachment']]
        self.assertEqual(student.call('/records/reports',wrong)[0],400)
        b=student.ok('/records/reports',payload)['id'];b_item=get(b)
        self.assertEqual((b_item['week_end'],b_item['source_week_end']),('2027-01-03','2026-12-27'))
        with server.db() as conn:
            stored=json.loads(conn.execute("SELECT data_json FROM records WHERE id=?",(b,)).fetchone()[0])
            self.assertNotIn('week_end',stored)
            self.assertNotIn('source_week_end',stored)
        self.assertEqual(b_item['task_progress'][0]['title'],'完成外部验证')
        self.assertEqual(b_item['task_progress'][0]['progress'],100)
        self.assertEqual(b_item['task_progress'][1]['continuation_note'], '补充回复的实验数据')
        self.assertEqual(get(a)['next_tasks'],first_item['next_tasks'])
        self.assertEqual(student.call('/records/reports',payload)[0],409)
        # Cross-year carryover: completed work disappears, incomplete work retains its stable ID.
        third=draft('2027-01-04')
        self.assertEqual(third['report_year'],2027);self.assertEqual(third['week'],1)
        self.assertEqual([t['title'] for t in third['task_progress']],['撰写回复信','补充消融实验'])
        self.assertEqual(third['task_progress'][0]['id'],b_item['task_progress'][1]['id'])
        self.assertEqual(third['task_progress'][0]['previous_progress'],40)
        self.assertNotIn('continuation_note', third['task_progress'][0])
        # Simulate a legacy manually entered plan. Reads must not rewrite history.
        with server.db() as conn:
            original = conn.execute("SELECT data_json FROM records WHERE id=?", (b,)).fetchone()[0]
            legacy = json.loads(original)
            legacy['next_tasks'].append(dict(id='old-duplicate', title='继续撰写回复信'))
            conn.execute("UPDATE records SET data_json=? WHERE id=?", (json.dumps(legacy), b))
        self.assertEqual(draft('2027-01-04')['task_progress'], third['task_progress'])
        self.assertEqual(get(b)['next_tasks'][-1]['id'], 'old-duplicate')
        self.assertFalse(third['gap'])
        c=submit(third,[75,100],['整理投稿材料'],'')
        gap=draft('2027-01-18');self.assertTrue(gap['gap'])
        self.assertEqual([t['title'] for t in gap['task_progress']],['撰写回复信','整理投稿材料'])
        self.assertEqual(gap['task_progress'][0]['previous_progress'],75)
        # Future reports cannot be imported into a backdated report.
        self.assertEqual(draft('2026-12-14')['task_progress'],[])
        # Reviewing old reports remains allowed, but changing a source snapshot is blocked.
        teacher.ok('/records/reports/'+a,dict(comment='已审核',status='已批阅'),'PUT')
        self.assertEqual(teacher.call('/records/reports/'+a,dict(next_tasks=[dict(title='篡改上周计划')]),'PUT')[0],409)
        self.assertEqual(student.call('/records/reports/'+b,dict(week_start='2027-02-01'),'PUT')[0],403)
        travel('2027-01-04')
        teacher.ok('/records/reports/'+c,dict(comment='继续补齐回复信',status='需修改'),'PUT')
        existing=get(c)
        student.ok('/records/reports/'+c,dict(week_start=existing['week_start'],member_user_id=uid,summary='补充结果',task_progress=[dict(id=t['id'],progress=100,note='全部完成',images=[evidence]) for t in existing['task_progress']],next_tasks=existing['next_tasks']),'PUT')
        self.assertTrue(all(t['progress']==100 for t in get(c)['task_progress']))
        self.assertEqual([t['title'] for t in draft('2027-01-18')['task_progress']],['整理投稿材料'])
        # Stale source versions cannot submit a new report after the source changes.
        self.assertEqual(student.call('/records/reports',dict(week_start=gap['week_start'],source_version=gap['source_version'],summary='旧快照',task_progress=[],next_tasks=[]))[0],409)
        # Legacy multiline plans are readable and assigned by account ID, not text name.
        with server.db() as conn:
            conn.execute("INSERT INTO records(id,collection,owner_id,data_json,group_id,created_at,updated_at) VALUES('legacy','reports',?,?,?,'2026-12-01T00:00:00+00:00','2026-12-01T00:00:00+00:00')",(uid,json.dumps(dict(id='legacy',member='旧姓名',week=50,next='1. 老任务一\n- 老任务二'),ensure_ascii=False),group))
            password=conn.execute("SELECT password_hash FROM users WHERE id=?",(uid,)).fetchone()[0]
            otherid=conn.execute("INSERT INTO users(username,name,role,password_hash,created_at,group_id,force_password) VALUES('same_name','林知夏','student',?,?,?,0)",(password,server.now_iso(),group)).lastrowid
            gid=conn.execute("INSERT INTO research_groups(name,created_at) VALUES('他组',?)",(server.now_iso(),)).lastrowid
            outsideid=conn.execute("INSERT INTO users(username,name,role,password_hash,created_at,group_id,force_password) VALUES('outside_weekly','他组学生','student',?,?,?,0)",(password,server.now_iso(),gid)).lastrowid
        self.assertEqual([t['title'] for t in draft('2026-12-14')['task_progress']],['老任务一','老任务二'])
        same=Client(self.port);same.login('same_name','StudentWeekly@123')
        travel('2027-01-18')
        self.assertEqual(same.ok('/reports/draft?week_start=2027-01-18')['task_progress'],[])
        self.assertEqual(student.call('/reports/draft?member_id='+str(otherid))[0],403)
        self.assertEqual(teacher.call('/reports/draft?member_id='+str(outsideid))[0],403)
        # Permission and CSRF checks still protect the new API path.
        self.assertEqual(Client(self.port).call('/reports/draft')[0],401)
        saved=student.csrf;student.csrf='invalid'
        self.assertEqual(student.call('/records/reports',payload)[0],403);student.csrf=saved

    def test_prepare_rejects_malformed_progress_with_consistent_wording(self):
        existing=dict(week_start='2026-12-28', task_progress=[])
        with server.db() as conn, self.assertRaisesRegex(ValueError,'本周进展完成情况格式不正确'):
            server.report_tasks.prepare(conn,dict(task_progress=[None]),existing,2,dict(id=2,role='student'))


if __name__=='__main__':unittest.main()
