"""HTTP coverage for multiple identities, financial isolation and exact amounts."""
import http.client
import gc
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import unittest

ROOT = Path(__file__).resolve().parents[1]
TEMP = tempfile.TemporaryDirectory(prefix="medai-finance-")
os.environ.update(ZHIXING_DB_PATH=str(Path(TEMP.name)/"test.db"), ZHIXING_ATTACHMENTS_PATH=str(Path(TEMP.name)/"attachments"),
                  ZHIXING_TEACHER_PASSWORD="TeacherFinance@123", ZHIXING_STUDENT_PASSWORD="StudentFinance@123")
sys.path.insert(0,str(ROOT/"app"))
import server
import finance


class Client:
    def __init__(self, port):
        self.port, self.cookie, self.csrf = port, "", ""

    def call(self, path, body=None, method=None):
        connection = http.client.HTTPConnection("127.0.0.1",self.port,timeout=10)
        connection.request(method or ("POST" if body is not None else "GET"),"/api"+path,
            json.dumps(body).encode() if body is not None else None,
            {"Content-Type":"application/json","Cookie":self.cookie,"X-CSRF-Token":self.csrf})
        response = connection.getresponse()
        if response.getheader("Set-Cookie"):
            self.cookie = response.getheader("Set-Cookie").split(";",1)[0]
        result = response.status,json.loads(response.read())
        connection.close()
        return result

    def ok(self, path, body=None, method=None):
        status,result = self.call(path,body,method)
        assert status == 200,(status,result)
        return result

    def login(self, name, password):
        self.csrf = self.ok("/login",{"username":name,"password":password})["csrf"]


def draft(**changes):
    return {"title":"测试差旅报销","handler":"测试经办人","applicants":"甲、乙","payee":"测试收款人",
            "initiated_at":"2026-11-03","category":"差旅费","amount":"123.45","status":"材料准备",**changes}


class FinanceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        server.init_db()
        with server.db() as conn:
            conn.execute("UPDATE users SET force_password=0")
        # Migration is repeatable and grants nobody finance access implicitly.
        server.init_db()
        cls.http = server.ThreadingHTTPServer(("127.0.0.1",0),server.Handler)
        cls.thread = threading.Thread(target=cls.http.serve_forever,daemon=True)
        cls.thread.start()
        cls.port = cls.http.server_port

    @classmethod
    def tearDownClass(cls):
        cls.http.shutdown();cls.http.server_close();cls.thread.join()
        gc.collect()  # sqlite context managers commit but do not close connections.
        TEMP.cleanup()

    def test_full_workflow_permissions_and_revoke(self):
        teacher,student = Client(self.port),Client(self.port)
        teacher.login("teacher","TeacherFinance@123");student.login("student","StudentFinance@123")
        state = teacher.ok("/state")
        teacher_id = state["user"]["id"]
        student_id = next(a["id"] for a in state["accounts"] if a["username"] == "student")
        self.assertEqual(state["user"]["roles"],["teacher"])
        self.assertEqual(teacher.call("/finance")[0],403)
        self.assertEqual(teacher.call("/finance",draft())[0],403)
        self.assertEqual(student.call(f"/accounts/{student_id}",{"extra_roles":["finance"]},"PUT")[0],403)
        student.ok("/profile",{"name":"学生自改资料","roles":["finance"],"extra_roles":["finance"]},"PUT")
        self.assertEqual(student.call("/finance")[0],403)
        self.assertEqual(teacher.call(f"/accounts/{student_id}",{"extra_roles":["teacher"]},"PUT")[0],400)
        teacher.ok(f"/accounts/{student_id}",{"extra_roles":["finance"]},"PUT")
        self.assertEqual(student.ok("/me")["user"]["roles"],["student","finance"])
        self.assertEqual(student.ok("/finance")["items"],[])
        record_id = student.ok("/finance",draft(history=[{"by":"伪造"}],amount_cents=999999))["id"]
        item = student.ok("/finance")["items"][0]
        self.assertEqual(item["amount_cents"],12345)
        self.assertEqual(len(item["history"]),1)
        self.assertNotEqual(item["history"][0]["by"],"伪造")
        self.assertNotIn("finance",teacher.ok("/export"))
        self.assertNotIn(record_id,json.dumps(teacher.ok("/state")))
        self.assertEqual(teacher.call("/records/finance",draft())[0],400)
        teacher.ok("/import",{"data":{"finance":[item]},"replace":True})
        self.assertEqual(len(student.ok("/finance")["items"]),1)

        # No implicit administrator bypass. Grant is explicit and keeps the base identity.
        teacher.ok(f"/accounts/{teacher_id}",{"extra_roles":["finance"]},"PUT")
        self.assertEqual(teacher.ok("/me")["user"]["roles"],["teacher","finance"])
        teacher.ok(f"/finance/{record_id}",draft(status="已到账",submitted_at="2026-11-04",received_at="2026-11-05",received_amount="120.10",version=item["version"]),"PUT")
        paid = teacher.ok("/finance")["items"][0]
        self.assertEqual(paid["received_cents"],12010)
        self.assertEqual(len(paid["history"]),2)
        self.assertEqual(paid["history"][-1]["changes"]["status"]["before"],"材料准备")
        self.assertEqual(student.call(f"/finance/{record_id}",draft(version=item["version"]),"PUT")[0],409)
        self.assertEqual(student.call(f"/finance/{record_id}",{"version":item["version"]},"DELETE")[0],409)
        csrf = student.csrf;student.csrf="bad"
        self.assertEqual(student.call(f"/finance/{record_id}",{"version":paid["version"]},"DELETE")[0],403)
        student.csrf=csrf

        # A finance identity in another research group cannot read/edit/delete this record.
        with server.db() as conn:
            group_id = conn.execute("INSERT INTO research_groups(name,created_at) VALUES('隔离财务组',?)",(server.now_iso(),)).lastrowid
            password = conn.execute("SELECT password_hash FROM users WHERE id=?",(teacher_id,)).fetchone()[0]
            outsider_id = conn.execute("INSERT INTO users(username,name,role,password_hash,created_at,group_id,extra_roles,force_password) VALUES('finance_other','他组财务','teacher',?,?,?,'[\"finance\"]',0)",(password,server.now_iso(),group_id)).lastrowid
        other = Client(self.port);other.login("finance_other","TeacherFinance@123")
        self.assertEqual(other.ok("/finance")["items"],[])
        self.assertEqual(other.call(f"/finance/{record_id}",draft(version=paid["version"]),"PUT")[0],404)
        self.assertEqual(other.call(f"/finance/{record_id}",{"version":paid["version"]},"DELETE")[0],404)
        self.assertEqual(teacher.call(f"/accounts/{outsider_id}",{"extra_roles":[]},"PUT")[0],404)

        # An already logged-in session loses finance access on its next request.
        teacher.ok(f"/accounts/{student_id}",{"extra_roles":[]},"PUT")
        self.assertEqual(student.ok("/me")["user"]["roles"],["student"])
        self.assertEqual(student.call("/finance")[0],403)
        self.assertEqual(student.call(f"/finance/{record_id}",{"version":paid["version"]},"DELETE")[0],403)
        teacher.ok(f"/finance/{record_id}",{"version":paid["version"]},"DELETE")
        self.assertEqual(teacher.ok("/finance")["items"],[])
        self.assertEqual(teacher.call(f"/finance/{record_id}",{"version":paid["version"]},"DELETE")[0],404)
        teacher.ok("/accounts",{"username":"dual_finance","name":"双身份","role":"student","password":"DualRole@123","extra_roles":["finance"]})
        dual = Client(self.port);dual.login("dual_finance","DualRole@123")
        self.assertEqual(dual.ok("/me")["user"]["roles"],["student","finance"])

    def test_amounts_and_required_arrival_fields(self):
        self.assertEqual(finance.prepare(draft(amount="0.10"))["amount_cents"],10)
        self.assertIsNone(finance.prepare(draft(amount=""))["amount_cents"])
        for value in ["-1","0","1.001","NaN","Infinity",True,{},"10000000000"]:
            with self.subTest(amount=value),self.assertRaises(ValueError):
                finance.prepare(draft(amount=value))
        for changes in [dict(status="已到账"),dict(status="审核中"),dict(status="unknown"),
                        dict(initiated_at="2026-99-99"),dict(submitted_at="2026-11-01"),
                        dict(received_at="2026-11-04"),dict(status="已到账",submitted_at="2026-11-04",received_at="2026-11-03",received_amount="100")]:
            with self.subTest(changes=changes),self.assertRaises(ValueError):
                finance.prepare(draft(**changes))


if __name__ == "__main__":
    unittest.main()
