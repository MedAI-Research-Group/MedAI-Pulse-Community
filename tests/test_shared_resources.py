"""End-to-end resource projects, uploads, ownership and tenant isolation."""
import base64
import gc
import http.client
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest

ROOT=Path(__file__).resolve().parents[1]
TEMP=tempfile.TemporaryDirectory(prefix="medai-resources-")
os.environ.update(ZHIXING_DB_PATH=str(Path(TEMP.name)/"test.db"),ZHIXING_ATTACHMENTS_PATH=str(Path(TEMP.name)/"attachments"),ZHIXING_TEACHER_PASSWORD="TeacherResource@123",ZHIXING_STUDENT_PASSWORD="StudentResource@123")
sys.path.insert(0,str(ROOT/"app"))
import server


class Client:
    def __init__(self,port):self.port,self.cookie,self.csrf=port,"",""
    def call(self,path,body=None,method=None,raw=False):
        connection=http.client.HTTPConnection("127.0.0.1",self.port,timeout=12)
        connection.request(method or ("POST" if body is not None else "GET"),"/api"+path,json.dumps(body).encode() if body is not None else None,{"Content-Type":"application/json","Cookie":self.cookie,"X-CSRF-Token":self.csrf})
        response=connection.getresponse()
        if response.getheader("Set-Cookie"):self.cookie=response.getheader("Set-Cookie").split(";",1)[0]
        result=response.status,response.read();connection.close()
        return result if raw else (result[0],json.loads(result[1]))
    def ok(self,path,body=None,method=None):
        status,result=self.call(path,body,method);assert status==200,(status,result);return result
    def login(self,username,password):self.csrf=self.ok("/login",{"username":username,"password":password})["csrf"]


class ResourceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        server.init_db()
        with server.db() as conn:
            conn.execute("UPDATE users SET force_password=0")
        cls.http=server.ThreadingHTTPServer(("127.0.0.1",0),server.Handler)
        cls.thread=threading.Thread(target=cls.http.serve_forever,daemon=True);cls.thread.start();cls.port=cls.http.server_port
    @classmethod
    def tearDownClass(cls):
        cls.http.shutdown();cls.http.server_close();cls.thread.join();gc.collect();TEMP.cleanup()
    def test_project_upload_move_and_preservation(self):
        teacher,student,peer=Client(self.port),Client(self.port),Client(self.port)
        teacher.login("teacher","TeacherResource@123");student.login("student","StudentResource@123");peer.login("chen","StudentResource@123")
        project_id=teacher.ok("/records/resource_projects",{"name":"实验资料","description":"共享实验文档"})["id"]
        self.assertEqual(len(student.ok("/state")["resource_projects"]),1)
        self.assertEqual(teacher.call("/records/resource_projects",{"name":"实验资料"})[0],400)
        self.assertEqual(peer.call("/records/resource_projects/"+project_id,{"name":"篡改"},"PUT")[0],403)
        payload=b"item,value\nexample,1\n"
        status,result=student.call("/attachments",{"filename":"shared-data.csv","data":base64.b64encode(payload).decode()})
        self.assertEqual(status,201);attachment=result["attachment"]
        resource_id=student.ok("/records/literature",{"title":"共享数据样例","resource_project_id":project_id,"summary":"数据字段说明","category":"数据资料","attachments":[attachment],"submitted_by":"伪造分享人"})["id"]
        item=lambda:next(item for item in teacher.ok("/state")["literature"] if item["id"]==resource_id)
        self.assertNotEqual(item()["submitted_by"],"伪造分享人")
        self.assertEqual(item()["attachments"][0]["id"],attachment["id"])
        status,content=teacher.call("/attachments/"+attachment["id"],raw=True)
        self.assertEqual((status,content),(200,payload))
        student.ok("/literature/"+resource_id+"/read",{})
        peer.ok("/literature/"+resource_id+"/comment",{"content":"测试资源讨论"})
        peer.ok("/literature/"+resource_id+"/favorite",{})
        self.assertEqual(item()["download_count"],1)
        self.assertEqual(len(item()["readers"]),1)
        self.assertEqual(item()["favorite_count"],1)
        self.assertEqual(peer.call("/records/literature/"+resource_id,{"title":"越权修改"},"PUT")[0],403)
        self.assertEqual(peer.call("/records/literature/"+resource_id,method="DELETE")[0],403)
        self.assertEqual(teacher.call("/records/resource_projects/"+project_id,method="DELETE")[0],409)
        teacher.ok("/records/resource_projects/"+project_id,{"name":"实验工具和资料","description":"更新说明"},"PUT")
        self.assertEqual(item()["resource_project_id"],project_id)
        self.assertEqual(student.call("/records/literature/"+resource_id,{"resource_project_id":"missing"},"PUT")[0],400)
        # A legacy literature item retains its metadata, file and discussion when moved.
        with server.db() as conn:
            row=conn.execute("SELECT data_json FROM records WHERE id=?",(resource_id,)).fetchone()
            legacy=json.loads(row["data_json"]);legacy.update(authors="旧作者",year=2025)
            conn.execute("UPDATE records SET data_json=? WHERE id=?",(json.dumps(legacy,ensure_ascii=False),resource_id))
        student.ok("/records/literature/"+resource_id,{"resource_project_id":"","title":"移动后的资源"},"PUT")
        self.assertEqual((item()["authors"],item()["year"]),("旧作者",2025))
        self.assertEqual(len(item()["comments"]),1)
        self.assertEqual(len(item()["attachments"]),1)
        teacher.ok("/records/resource_projects/"+project_id,method="DELETE")
        mine=student.ok("/records/resource_projects",{"name":"学生自定义项目"})["id"]
        self.assertTrue(next(p for p in student.ok("/state")["resource_projects"] if p["id"]==mine)["_can_edit"])

        with server.db() as conn:
            group=conn.execute("INSERT INTO research_groups(name,created_at) VALUES('其他组',?)",(server.now_iso(),)).lastrowid
            password=conn.execute("SELECT password_hash FROM users WHERE username='student'").fetchone()[0]
            conn.execute("INSERT INTO users(username,name,role,password_hash,created_at,group_id,force_password) VALUES('outside_resource','其他组成员','student',?,?,?,0)",(password,server.now_iso(),group))
        outsider=Client(self.port);outsider.login("outside_resource","StudentResource@123")
        self.assertEqual(outsider.ok("/state")["resource_projects"],[])
        self.assertEqual(outsider.ok("/state")["literature"],[])
        self.assertEqual(outsider.call("/records/literature",{"title":"跨组引用","resource_project_id":mine})[0],400)
        self.assertEqual(outsider.call("/attachments/"+attachment["id"])[0],404)
        self.assertEqual(outsider.call("/literature/"+resource_id+"/comment",{"content":"越界"})[0],404)
        exported=teacher.ok("/export")
        self.assertTrue(any(p["id"]==mine for p in exported["resource_projects"]))
        self.assertTrue(any(r["id"]==resource_id for r in exported["literature"]))
        # Subgroup visibility applies to listings, exports, actions AND raw file URLs.
        accounts=teacher.ok("/state")["accounts"]
        def assign(username,group_name):
            account=next(a for a in accounts if a["username"]==username)
            member=next(item["id"] for item in teacher.ok("/state")["members"] if item["name"]==account["name"])
            teacher.ok("/records/members/"+member,{"group":group_name},"PUT")
        assign("student","影像组");assign("zhou","影像组");assign("chen","算法组")
        self.assertEqual(student.ok("/state")["current_member_group"],"影像组")
        same=Client(self.port);same.login("zhou","StudentResource@123")
        status,upload=student.call("/attachments",{"filename":"private-notes.md","data":base64.b64encode(b"private subgroup notes").decode(),"visibility":"subgroup","shared_group":"影像组"})
        self.assertEqual(status,201);private_file=upload["attachment"]
        private_id=student.ok("/records/literature",{"title":"小组内部资源","resource_project_id":mine,"visibility":"subgroup","shared_group":"影像组","attachments":[private_file]})["id"]
        self.assertTrue(any(r["id"]==private_id for r in same.ok("/state")["literature"]))
        self.assertFalse(any(r["id"]==private_id for r in peer.ok("/state")["literature"]))
        self.assertNotIn(private_id,json.dumps(peer.ok("/export")))
        self.assertEqual(same.call("/attachments/"+private_file["id"],raw=True)[0],200)
        self.assertEqual(peer.call("/attachments/"+private_file["id"])[0],404)
        peer.ok("/profile",{"name":"林知夏"},"PUT")
        self.assertEqual(peer.ok("/state")["current_member_group"],"算法组")
        self.assertFalse(any(r["id"]==private_id for r in peer.ok("/state")["literature"]))
        self.assertEqual(peer.call("/attachments/"+private_file["id"])[0],404)
        for action in ("read","favorite","comment"):
            self.assertEqual(peer.call("/literature/"+private_id+"/"+action,{"content":"不可见"})[0],404)
        self.assertEqual(same.call("/records/literature",{"title":"不能扩散他人附件","attachments":[private_file]})[0],400)
        self.assertEqual(teacher.call("/records/literature",{"title":"冲突范围复用","attachments":[private_file]})[0],400)
        self.assertEqual(peer.call("/attachments/"+private_file["id"])[0],404)
        self.assertEqual(student.call("/records/literature",{"title":"不能选其他小组","visibility":"subgroup","shared_group":"算法组"})[0],400)
        student.ok("/records/literature/"+private_id,{"visibility":"group"},"PUT")
        self.assertTrue(any(r["id"]==private_id for r in peer.ok("/state")["literature"]))
        self.assertEqual(peer.call("/attachments/"+private_file["id"],raw=True)[0],200)
        student.ok("/records/literature/"+private_id,{"visibility":"subgroup","shared_group":"影像组"},"PUT")
        self.assertEqual(peer.call("/attachments/"+private_file["id"])[0],404)
        assign("zhou","算法组")
        self.assertFalse(any(r["id"]==private_id for r in same.ok("/state")["literature"]))
        self.assertEqual(same.call("/attachments/"+private_file["id"])[0],404)
        self.assertTrue(any(r["id"]==private_id for r in teacher.ok("/state")["literature"]))
        teacher.ok("/records/literature/"+private_id,method="DELETE")
        teacher.ok("/records/literature/"+resource_id,method="DELETE")
        student.ok("/records/resource_projects/"+mine,method="DELETE")
        self.assertEqual(teacher.ok("/state")["literature"],[])


if __name__=="__main__":unittest.main()
