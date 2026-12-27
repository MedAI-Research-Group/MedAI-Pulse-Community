"""HTTP regression: resubmission, revision rounds, immutable history and permissions."""
import base64
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
import http.client
import json
import os
from pathlib import Path
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]


class Client:
    def __init__(self, port):
        self.port, self.cookie, self.csrf = port, "", ""

    def call(self, path, body=None, method=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=12)
        headers = {"Content-Type":"application/json", "Cookie":self.cookie, "X-CSRF-Token":self.csrf}
        connection.request(method or ("POST" if body is not None else "GET"), "/api" + path, json.dumps(body).encode() if body is not None else None, headers)
        response = connection.getresponse()
        if response.getheader("Set-Cookie"):
            self.cookie = response.getheader("Set-Cookie").split(";", 1)[0]
        status, result = response.status, json.loads(response.read())
        connection.close()
        return status, result

    def login(self, username, password):
        status, result = self.call("/login", {"username":username, "password":password})
        assert status == 200, result
        self.csrf = result["csrf"]

    def ok(self, path, body=None, method=None):
        status, result = self.call(path, body, method)
        assert status == 200, (path, status, result)
        return result


with tempfile.TemporaryDirectory(prefix="medai-workflow-") as directory:
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    env = {**os.environ, "ZHIXING_HOST":"127.0.0.1", "ZHIXING_PORT":str(port), "ZHIXING_DB_PATH":str(Path(directory)/"test.db"), "ZHIXING_ATTACHMENTS_PATH":str(Path(directory)/"attachments"), "ZHIXING_TEACHER_PASSWORD":"TeacherWorkflow@123", "ZHIXING_STUDENT_PASSWORD":"StudentWorkflow@123", "PYTHONUTF8":"1"}
    process = subprocess.Popen([sys.executable, str(ROOT/"app/server.py")], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    try:
        teacher, student = Client(port), Client(port)
        for _ in range(80):
            try:
                if teacher.call("/health")[0] == 200:
                    break
            except (OSError, ValueError):
                time.sleep(.1)
        else:
            raise AssertionError("Test server failed to start")
        teacher.login("teacher", "TeacherWorkflow@123")
        student.login("student", "StudentWorkflow@123")
        for client, current in ((teacher, "TeacherWorkflow@123"), (student, "StudentWorkflow@123")):
            client.ok("/change-password", {"current_password": current, "new_password": current + "!"})
        state = teacher.ok("/state")
        assert set(state["output_workflows"]) == {"论文", "专利", "软著"}
        legacy = {item["type"]:item for item in state["outputs"]}
        assert legacy["论文"]["stage"] == "录用" and legacy["数据集"]["stage"] == "已完成"

        paper_id = student.ok("/records/outputs", {"title":"测试论文全过程", "type":"论文", "responsible":"林知夏", "group":"医学影像组", "year":2026, "stage":"撰写", "authors":"林知夏, 王老师", "history":[{"content":"伪造历史"}], "tasks":[{"title":"伪造任务"}]})["id"]
        path = f"/outputs/{paper_id}/activity"
        def paper():
            return next(item for item in teacher.ok("/state")["outputs"] if item["id"] == paper_id)
        assert len(paper()["history"]) == 1 and paper()["tasks"] == []

        status, upload = student.call("/attachments", {"filename":"manuscript-v1.txt", "data":base64.b64encode(b"test manuscript version one").decode()})
        assert status == 201, upload
        attachment = upload["attachment"]
        student.ok(path, {"kind":"submission", "venue":"期刊 A", "version":"v1", "content":"首次投稿", "attachments":[attachment]})
        student.ok(path, {"kind":"progress", "stage":"拒稿", "content":"范围不符，准备转投"})
        student.ok(path, {"kind":"submission", "venue":"期刊 B", "version":"v2", "content":"调整后转投"})
        deadline = (date.today()+timedelta(days=16)).isoformat()
        student.ok(path, {"kind":"revision", "version":"v3", "deadline":deadline, "next_action":"张同学补充外部验证", "content":"第一轮返修"})
        student.ok(path, {"kind":"revision", "version":"v4", "deadline":deadline, "content":"第二轮返修"})
        item = paper()
        submissions = [entry for entry in item["history"] if entry["kind"] == "submission"]
        revisions = [entry for entry in item["history"] if entry["kind"] == "revision"]
        assert [entry["venue"] for entry in submissions] == ["期刊 A", "期刊 B"]
        assert [entry["round"] for entry in submissions] == [1, 2]
        assert [(entry["submission_round"], entry["round"]) for entry in revisions] == [(2, 1), (2, 2)]
        assert item["stage"] == "返修" and item["next_action"] == "张同学补充外部验证"
        assert submissions[0]["attachments"][0]["id"] == attachment["id"]

        before_history = item["history"]
        student.ok(f"/records/outputs/{paper_id}", {"title":"更新后的论文名称", "history":[], "tasks":[], "by":"假冒管理员"}, "PUT")
        assert paper()["history"][:len(before_history)] == before_history
        assert paper()["history"][-1]["by"] != "假冒管理员"
        student.ok(f"/records/outputs/{paper_id}", {"attachments":[attachment]}, "PUT")
        student.ok(f"/records/outputs/{paper_id}", {"attachments":[]}, "PUT")
        assert paper()["history"][-1]["attachments"][0]["id"] == attachment["id"]
        student.ok(path, {"kind":"task", "content":"补充外部验证", "assignee":"张同学", "deadline":deadline})
        task_id = paper()["tasks"][0]["id"]
        student.ok(path, {"kind":"task_done", "task_id":task_id, "done":True})
        assert paper()["tasks"][0]["done"] is True
        task_history_count = len(paper()["history"])
        student.ok(path, {"kind":"task_done", "task_id":task_id, "done":True})
        assert len(paper()["history"]) == task_history_count
        before = len(paper()["history"])
        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(lambda content: student.ok(path, {"kind":"note", "content":content}), ["并发记录一", "并发记录二"]))
        assert len(paper()["history"]) == before+2
        assert student.call(path, {"kind":"progress", "stage":"授权"})[0] == 400
        assert student.call(path, {"kind":"note", "content":"无效日期", "deadline":"2026-99-99"})[0] == 400
        assert student.call(f"/records/outputs/{paper_id}", {"type":"专利"}, "PUT")[0] == 400
        assert student.call(path, {"kind":["非法类型"]})[0] == 400

        patent_id = teacher.ok("/records/outputs", {"title":"测试专利", "type":"专利", "stage":"技术交底", "details":{"patent_type":"发明专利","applicant":"测试大学"}})["id"]
        assert teacher.call(f"/outputs/{patent_id}/activity", {"kind":"submission","venue":"期刊 C"})[0] == 400
        assert student.call(f"/outputs/{patent_id}/activity", {"kind":"note","content":"越权修改"})[0] == 403
        teacher.ok(f"/outputs/{patent_id}/activity", {"kind":"progress","stage":"审查/补正","content":"收到审查通知"})
        software_id = teacher.ok("/records/outputs", {"title":"测试软著", "type":"软著", "stage":"材料准备", "details":{"version":"V1.0","developed_at":"2026-10-01"}})["id"]
        teacher.ok(f"/outputs/{software_id}/activity", {"kind":"progress","stage":"登记完成","content":"证书已归档"})

        # Cross-tenant access must stay blocked for this new write endpoint.
        with sqlite3.connect(env["ZHIXING_DB_PATH"]) as connection:
            password_hash = connection.execute("SELECT password_hash FROM users WHERE username='student'").fetchone()[0]
            group_b = connection.execute("INSERT INTO research_groups(name,created_at) VALUES('隔离组',datetime('now'))").lastrowid
            connection.execute("INSERT INTO users(username,name,role,password_hash,force_password,active,created_at,group_id) VALUES(?,?,?,?,0,1,datetime('now'),?)", ("other_student","另一个学生","student",password_hash,group_b))
        connection.close()
        outsider = Client(port);outsider.login("other_student", "StudentWorkflow@123!")
        assert outsider.call(path, {"kind":"note","content":"跨组修改"})[0] == 404
        assert not any(item["id"] == paper_id for item in outsider.ok("/state")["outputs"])
        exported = next(item for item in teacher.ok("/export")["outputs"] if item["id"] == paper_id)
        assert len(exported["history"]) == len(paper()["history"]) and exported["tasks"][0]["done"]
        # Deletion uses the same owner/teacher policy and tenant boundary as editing.
        delete_path = f"/records/outputs/{paper_id}"
        assert outsider.call(delete_path, method="DELETE")[0] in {403, 404}
        assert student.call(f"/records/outputs/{patent_id}", method="DELETE")[0] == 403
        csrf = teacher.csrf
        teacher.csrf = "invalid"
        assert teacher.call(delete_path, method="DELETE")[0] == 403
        teacher.csrf = csrf
        assert paper()["history"] == exported["history"]
        teacher.ok(delete_path, method="DELETE")
        assert student.call(attachment["url"].removeprefix("/api"))[0] == 404
        assert not any(item["id"] == paper_id for item in student.ok("/state")["outputs"])
        assert not any(item["id"] == paper_id for item in teacher.ok("/export")["outputs"])
        assert any(item["id"] == patent_id for item in teacher.ok("/state")["outputs"])
        assert teacher.call(delete_path, method="DELETE")[0] == 404
        print("OUTPUT_LIFECYCLE_OK")
    finally:
        process.terminate()
        process.communicate(timeout=10)
