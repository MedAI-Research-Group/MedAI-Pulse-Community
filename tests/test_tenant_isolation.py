import json
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TEMP = tempfile.TemporaryDirectory(prefix="medai-tenant-isolation-")
DB_FILE = Path(TEMP.name) / "test.db"
os.environ["ZHIXING_DB_PATH"] = str(DB_FILE)
os.environ["ZHIXING_TEACHER_PASSWORD"] = "TeacherTest@123"
os.environ["ZHIXING_STUDENT_PASSWORD"] = "StudentTest@123"
sys.path.insert(0, str(ROOT / "app"))

import server  # noqa: E402


server.init_db()
with server.db() as conn:
    group_a = conn.execute("SELECT id FROM research_groups ORDER BY id LIMIT 1").fetchone()[0]
    group_b = conn.execute(
        "INSERT INTO research_groups(name,created_at) VALUES(?,?)", ("隔离测试 B 组", server.now_iso())
    ).lastrowid
    teacher_b = conn.execute(
        "INSERT INTO users(username,name,role,password_hash,force_password,created_at,group_id) VALUES(?,?,?,?,0,?,?)",
        ("tenant_b_teacher", "B 组老师", "teacher", server.password_hash("TenantB@123"), server.now_iso(), group_b),
    ).lastrowid
    conn.execute("UPDATE research_groups SET owner_user_id=? WHERE id=?", (teacher_b, group_b))
    conn.execute(
        "INSERT INTO records(id,collection,owner_id,data_json,created_at,updated_at,group_id) VALUES(?,?,?,?,?,?,?)",
        ("tenant-b-project", "projects", teacher_b, json.dumps({"id": "tenant-b-project", "name": "B 组私有项目"}, ensure_ascii=False), server.now_iso(), server.now_iso(), group_b),
    )
    student_b = conn.execute(
        "INSERT INTO users(username,name,role,password_hash,force_password,created_at,group_id) VALUES(?,?,?,?,0,?,?)",
        ("tenant_b_student", "B 组学生", "student", server.password_hash("TenantB@123"), server.now_iso(), group_b),
    ).lastrowid
    for rid, collection, owner, payload in [
        ("tenant-b-announcement", "announcements", teacher_b, {"id":"tenant-b-announcement","title":"B 组公告","content":"私有"}),
        ("tenant-b-teacher-todo", "todos", teacher_b, {"id":"tenant-b-teacher-todo","title":"教师待办","date":"2026-08-26"}),
        ("tenant-b-student-todo", "todos", student_b, {"id":"tenant-b-student-todo","title":"学生待办","date":"2026-08-26"}),
        ("tenant-b-literature", "literature", student_b, {"id":"tenant-b-literature","title":"B 组私有文献","submitted_by":"B 组学生","attachments":[]}),
    ]:
        conn.execute(
            "INSERT INTO records(id,collection,owner_id,data_json,created_at,updated_at,group_id) VALUES(?,?,?,?,?,?,?)",
            (rid,collection,owner,json.dumps(payload,ensure_ascii=False),server.now_iso(),server.now_iso(),group_b),
        )
    conn.execute("INSERT INTO literature_reads(literature_id,user_id,read_at) VALUES(?,?,?)", ("tenant-b-literature", teacher_b, server.now_iso()))
    conn.execute("INSERT INTO literature_comments(literature_id,user_id,content,created_at) VALUES(?,?,?,?)", ("tenant-b-literature", student_b, "值得精读", server.now_iso()))
    conn.execute("INSERT INTO literature_favorites(literature_id,user_id,created_at) VALUES(?,?,?)", ("tenant-b-literature", teacher_b, server.now_iso()))
    teacher_a = dict(conn.execute("SELECT * FROM users WHERE username='teacher'").fetchone())
    teacher_b_row = dict(conn.execute("SELECT * FROM users WHERE id=?", (teacher_b,)).fetchone())

state_a = server.Handler.state_for(None, teacher_a)
state_b = server.Handler.state_for(None, teacher_b_row)

assert state_a["research_group"]["id"] == group_a
assert state_b["research_group"]["id"] == group_b
assert not any(item.get("id") == "tenant-b-project" for item in state_a["projects"])
assert [item["id"] for item in state_b["projects"]] == ["tenant-b-project"]
assert state_a["announcements"] == []
assert [item["id"] for item in state_b["announcements"]] == ["tenant-b-announcement"]
assert [item["id"] for item in state_b["todos"]] == ["tenant-b-teacher-todo"]
assert all(account["group_id"] == group_a for account in state_a["accounts"])
assert {account["username"] for account in state_b["accounts"]} == {"tenant_b_teacher", "tenant_b_student"}
assert {teacher["username"] for teacher in state_a["platform_teachers"]} >= {"teacher", "tenant_b_teacher"}
assert state_b["platform_teachers"] == []
assert state_a["literature"] == []
assert state_b["literature"][0]["readers"][0]["name"] == "B 组老师"
assert state_b["literature"][0]["comments"][0]["content"] == "值得精读"
assert state_b["literature"][0]["_can_edit"] is True
assert state_b["literature"][0]["favorite_count"] == 1
assert state_b["literature"][0]["_favorited"] is True
assert server.MAX_ATTACHMENT_BYTES == 25 * 1024 * 1024
print("TENANT_ISOLATION_OK")
TEMP.cleanup()
