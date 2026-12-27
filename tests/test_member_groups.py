"""Verify persisted member groups, report resolution and tenant permissions."""
import json
import gc
import os
import sys
import tempfile
from email.message import Message
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "app"))

with tempfile.TemporaryDirectory(prefix="zhixing-member-groups-") as directory:
    os.environ["ZHIXING_DB_PATH"] = str(Path(directory) / "test.db")
    os.environ["ZHIXING_ATTACHMENTS_PATH"] = str(Path(directory) / "attachments")
    os.environ["ZHIXING_TEACHER_PASSWORD"] = "TeacherTest@123"
    os.environ["ZHIXING_STUDENT_PASSWORD"] = "StudentTest@123"
    import server

    server.init_db()
    with server.db() as conn:
        teacher = dict(conn.execute("SELECT * FROM users WHERE username='teacher'").fetchone())
        student = dict(conn.execute("SELECT * FROM users WHERE username='student'").fetchone())
        member = json.loads(conn.execute("SELECT data_json FROM records WHERE id='m1'").fetchone()[0])
        member["user_id"] = student["id"]
        conn.execute("UPDATE records SET data_json=? WHERE id='m1'", (json.dumps(member),))
        for record_id, owner_id, responsible, group_name in [
            ("student-output", student["id"], student["name"], ""),
            ("imported-output", teacher["id"], student["name"], ""),
            ("explicit-output", teacher["id"], student["name"], "报告生成组"),
            ("unknown-output", student["id"], "未匹配负责人", ""),
        ]:
            outcome = {"id": record_id, "title": "测试成果", "responsible": responsible, "group": group_name}
            conn.execute(
                "INSERT INTO records(id,collection,owner_id,data_json,created_at,updated_at,group_id) "
                "VALUES(?,'outputs',?,?,?,?,?)",
                (record_id, owner_id, json.dumps(outcome), server.now_iso(), server.now_iso(), teacher["group_id"]),
            )

    class Request(server.Handler):
        def __init__(self, group):
            self.group = group
            self.client_address = ("127.0.0.1", 12345)
            self.headers = Message()

        def read_json(self):
            return {"group": self.group}

        def send_json(self, body, status=200, **kwargs):
            return status, body

    def report_groups(account):
        state = server.Handler.state_for(None, account)
        return {report["id"]: report["_member_group"] for report in state["reports"]}

    assert Request("  医学影像组  ").records_write("/api/records/members/m1", "PUT", teacher)[0] == 200
    assert report_groups(teacher)["r1"] == "医学影像组"
    assert report_groups(student)["r1"] == "医学影像组"
    expected_options = ["医学视觉组", "医学语言组", "报告生成组", "数据要素组"]
    state = server.Handler.state_for(None, teacher)
    options = state["member_group_options"]
    assert options[:4] == expected_options
    assert "医学影像组" in options
    assert state["output_member_groups"]["student-output"] == "医学影像组"
    assert state["output_member_groups"]["imported-output"] == "医学影像组"
    assert "explicit-output" not in state["output_member_groups"]
    assert state["output_member_groups"]["unknown-output"] == "医学影像组"
    assert state["dashboard_stats"]["output_groups"]["医学影像组"] == 3
    assert state["dashboard_stats"]["output_groups"]["报告生成组"] == 1
    assert Request("医学视觉组").records_write("/api/records/members/m1", "PUT", teacher)[0] == 200
    regrouped = server.Handler.state_for(None, student)
    assert regrouped["output_member_groups"]["student-output"] == "医学视觉组"
    assert regrouped["output_member_groups"]["imported-output"] == "医学视觉组"
    assert next(item for item in regrouped["outputs"] if item["id"] == "student-output")["group"] == ""
    assert Request("医学影像组").records_write("/api/records/members/m1", "PUT", teacher)[0] == 200
    with server.db() as conn:
        conn.execute(
            "INSERT INTO records(id,collection,owner_id,data_json,created_at,updated_at,group_id) "
            "VALUES('same-name-member','members',?,?,?,?,?)",
            (teacher["id"], json.dumps({"name": student["name"], "group": "医学语言组"}),
             server.now_iso(), server.now_iso(), teacher["group_id"]),
        )
    matched_groups = server.Handler.state_for(None, teacher)["output_member_groups"]
    assert matched_groups["student-output"] == "医学影像组"
    assert "imported-output" not in matched_groups
    with server.db() as conn:
        member = json.loads(conn.execute("SELECT data_json FROM records WHERE id='m1'").fetchone()[0])
        assert member["group"] == "医学影像组" and member["name"] == "林知夏"
        server.update_linked_member(conn, student["id"], student["group_id"], name="改名后的学生")
    assert report_groups(teacher)["r1"] == "医学影像组"  # Stable account link survives a name change.
    assert Request("越权分组").records_write("/api/records/members/m1", "PUT", student)[0] == 403
    assert Request("组" * 41).records_write("/api/records/members/m1", "PUT", teacher)[0] == 400
    assert Request(["非法类型"]).records_write("/api/records/members/m1", "PUT", teacher)[0] == 400
    assert Request("").records_write("/api/records/members/m1", "PUT", teacher)[0] == 200
    assert report_groups(teacher)["r1"] == ""

    # Legacy reports without a student account resolve through the member name.
    assert Request("自定义理论组").records_write("/api/records/members/m2", "PUT", teacher)[0] == 200
    assert report_groups(teacher)["r2"] == "自定义理论组"
    with server.db() as conn:
        group_b = conn.execute("INSERT INTO research_groups(name,created_at) VALUES(?,?)", ("另一课题组", server.now_iso())).lastrowid
        other_teacher_id = conn.execute(
            "INSERT INTO users(username,name,role,password_hash,created_at,group_id) VALUES(?,?,'teacher',?,?,?)",
            ("other.teacher", "他组教师", teacher["password_hash"], server.now_iso(), group_b),
        ).lastrowid
        conn.execute("UPDATE research_groups SET owner_user_id=? WHERE id=?", (other_teacher_id, group_b))
        other_teacher = dict(conn.execute("SELECT * FROM users WHERE id=?", (other_teacher_id,)).fetchone())
        conn.execute(
            "INSERT INTO records(id,collection,owner_id,data_json,created_at,updated_at,group_id) VALUES(?,?,?,?,?,?,?)",
            ("other-member", "members", other_teacher_id, json.dumps({"name":"周牧野", "group":"其他租户私有分组"}),
             server.now_iso(), server.now_iso(), group_b),
        )
    assert report_groups(teacher)["r2"] == "自定义理论组"
    assert server.Handler.state_for(None, other_teacher)["member_group_options"] == [
        *expected_options,
        "其他租户私有分组",
    ]
    assert "其他租户私有分组" not in server.Handler.state_for(None, teacher)["member_group_options"]
    assert Request("跨组修改").records_write("/api/records/members/m2", "PUT", other_teacher)[0] == 404
    assert report_groups(teacher)["r2"] == "自定义理论组"
    # Old scores remain absent from responses and new scoring is ignored.
    class ReportRequest(Request):
        def read_json(self):
            return {"rating": 100, "status": "已批阅", "comment": "补充实验后结果完整。"}

    assert ReportRequest("").records_write("/api/records/reports/r1", "PUT", teacher)[0] == 200
    checked = server.Handler.state_for(None, teacher)
    report = next(item for item in checked["reports"] if item["id"] == "r1")
    assert "rating" not in report and report["comment"] == "补充实验后结果完整。"
    assert report["feedback_published_at"]
    with server.db() as conn:
        saved = json.loads(conn.execute("SELECT data_json FROM records WHERE id='r1'").fetchone()[0])
        assert "rating" not in saved
    conn.close()
    gc.collect()  # Release SQLite connection cycles before Windows removes the temporary directory.
    print("MEMBER_GROUPS_OK")
