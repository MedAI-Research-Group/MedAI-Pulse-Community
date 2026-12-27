from email.message import Message
import json
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TEMP = tempfile.TemporaryDirectory(prefix="medai-registration-")
DB_FILE = Path(TEMP.name) / "test.db"
os.environ["ZHIXING_DB_PATH"] = str(DB_FILE)
os.environ["ZHIXING_TEACHER_PASSWORD"] = "TeacherTest@123"
os.environ["ZHIXING_STUDENT_PASSWORD"] = "StudentTest@123"
sys.path.insert(0, str(ROOT / "app"))

import server  # noqa: E402


class FakeHandler(server.Handler):
    def __init__(self, body=None, ip="127.0.0.99"):
        self.body = body or {}
        self.response = None
        self.client_address = (ip, 12345)
        self.headers = Message()

    def read_json(self):
        return self.body

    def send_json(self, payload, status=200, **_kwargs):
        self.response = (status, payload)
        return self.response


server.init_db()
with server.db() as conn:
    teacher = dict(conn.execute("SELECT * FROM users WHERE username='teacher'").fetchone())
    group = dict(conn.execute("SELECT * FROM research_groups WHERE id=?", (teacher["group_id"],)).fetchone())

assert len(group["join_code"]) == 6
assert server.valid_username("student.one")
assert not server.valid_username("ab")

imported_output = {
    "title": "历史成果",
    "type": "论文",
    "responsible": "新同学",
    "import_source": {"filename": "outcomes.xlsx", "sheet": "论文", "row": 2},
}
queued_outputs = ("queued-output-1", "queued-output-2")
with server.db() as conn:
    for output_id in (*queued_outputs, "unqueued-output"):
        output_data = json.dumps({**imported_output, "id": output_id}, ensure_ascii=False)
        conn.execute(
            "INSERT INTO records(id,collection,owner_id,data_json,created_at,updated_at,group_id) "
            "VALUES(?, 'outputs', ?, ?, ?, ?, ?)",
            (output_id, teacher["id"], output_data, server.now_iso(), server.now_iso(), group["id"]),
        )
    conn.executemany(
        "INSERT INTO pending_output_owners(output_id,group_id,student_name,expected_owner_id) VALUES(?,?,?,?)",
        [(output_id, group["id"], "新同学", teacher["id"]) for output_id in queued_outputs],
    )

registration = FakeHandler({
    "username": "new_student",
    "name": "新同学",
    "email": "student@example.edu",
    "join_code": group["join_code"].lower(),
    "password": "StudentApply@123",
})
status, payload = registration.register_student()
assert status == 201, payload

duplicate = FakeHandler({
    "username": "NEW_STUDENT",
    "name": "重复用户",
    "join_code": group["join_code"],
    "password": "StudentApply@123",
})
status, payload = duplicate.register_student()
assert status == 409

wrong_group = FakeHandler({
    "username": "another_student",
    "name": "另一位同学",
    "join_code": "BAD999",
    "password": "StudentApply@123",
})
status, payload = wrong_group.register_student()
assert status == 404

with server.db() as conn:
    request_id = conn.execute("SELECT id FROM student_registrations WHERE username='new_student'").fetchone()[0]

approval_path = f"/api/student-registrations/{request_id}/approve"
invalid_group = FakeHandler({"group": ["医学视觉组"]})
assert invalid_group.student_registration_review(approval_path, teacher)[0] == 400
review = FakeHandler({"group": " 医学视觉组 "})
status, payload = review.student_registration_review(approval_path, teacher)
assert status == 200, payload
with server.db() as conn:
    student = dict(conn.execute("SELECT * FROM users WHERE username='new_student'").fetchone())
    member_rows = [dict(row) for row in conn.execute("SELECT * FROM records WHERE collection='members' AND group_id=?", (teacher["group_id"],))]
    expected = {output_id: student["id"] for output_id in queued_outputs}
    results = conn.execute(
        "SELECT id,owner_id,data_json FROM records WHERE id IN ('queued-output-1','queued-output-2','unqueued-output')"
    ).fetchall()
    for output in results:
        assert output["owner_id"] == expected.get(output["id"], teacher["id"])
        assert json.loads(output["data_json"]) == {**imported_output, "id": output["id"]}
    assert conn.execute("SELECT COUNT(*) FROM pending_output_owners").fetchone()[0] == 0
assert student["group_id"] == teacher["group_id"]
assert student["role"] == "student"
linked_members = [row for row in member_rows if json.loads(row["data_json"]).get("user_id") == student["id"]]
assert len(linked_members) == 1
member = json.loads(linked_members[0]["data_json"])
assert member["status"] == "在岗"
assert member["group"] == "医学视觉组"
student_state = server.Handler.state_for(None, student)
assert "join_code" not in student_state["research_group"]
assert student_state["current_member_group"] == "医学视觉组"
editable_outputs = {output["id"] for output in student_state["outputs"] if output["_can_edit"]}
assert editable_outputs == set(queued_outputs)

registration_ip = "127.0.0.98"
student_by_number = {
    **registration.body,
    "username": "2026000123",
    "join_code": group["join_code"],
}
teacher_application = {
    "username": teacher["username"],
    "name": "测试教师",
    "institution": "测试学校",
    "group_name": "测试课题组",
    "email": "teacher@example.edu",
    "password": "TeacherApply@123",
}
invalid_student = FakeHandler(
    {**student_by_number, "username": student_by_number["email"]}, registration_ip
)
invalid_teacher = FakeHandler(
    {**teacher_application, "username": teacher_application["email"]}, registration_ip
)
for _ in range(6):
    assert invalid_student.register_student()[0] == 400
    assert invalid_teacher.register_teacher()[0] == 400

used_teacher_account = FakeHandler(teacher_application, registration_ip)
for _ in range(5):
    assert used_teacher_account.register_teacher()[0] == 409
assert used_teacher_account.register_teacher()[0] == 429

student_application = FakeHandler(student_by_number, registration_ip)
assert student_application.register_student()[0] == 201

unknown_code = "ABC234" if group["join_code"] != "ABC234" else "ABC235"
unknown_group = FakeHandler({**student_by_number, "join_code": unknown_code}, registration_ip)
for _ in range(4):
    assert unknown_group.register_student()[0] == 404
assert student_application.register_student()[0] == 429
assert invalid_student.register_student()[0] == 400

with server.db() as conn:
    second_request = conn.execute(
        "SELECT id FROM student_registrations WHERE username=?", (student_by_number["username"],)
    ).fetchone()[0]
    conn.execute(
        "INSERT INTO pending_output_owners(output_id,group_id,student_name,expected_owner_id) VALUES(?,?,?,?)",
        ("unqueued-output", group["id"], "新同学", teacher["id"]),
    )
assert FakeHandler().student_registration_review(
    f"/api/student-registrations/{second_request}/approve", teacher
)[0] == 200
with server.db() as conn:
    assert conn.execute("SELECT owner_id FROM records WHERE id='unqueued-output'").fetchone()[0] == teacher["id"]
    assert conn.execute("SELECT COUNT(*) FROM pending_output_owners").fetchone()[0] == 1

settings = FakeHandler({"name": "自定义科研团队", "regenerate_code": True})
status, payload = settings.update_research_group(teacher)
assert status == 200, payload
assert payload["research_group"]["name"] == "自定义科研团队"
assert payload["research_group"]["join_code"] != group["join_code"]

with server.db() as conn:
    other_group = conn.execute("INSERT INTO research_groups(name,join_code,created_at) VALUES(?,?,?)", ("其他课题组",server.new_group_code(conn),server.now_iso())).lastrowid
    other_teacher_id = conn.execute("INSERT INTO users(username,name,role,password_hash,force_password,created_at,group_id) VALUES(?,?,?,?,0,?,?)", ("other_teacher","其他老师","teacher",server.password_hash("OtherTeacher@123"),server.now_iso(),other_group)).lastrowid
    conn.execute("UPDATE research_groups SET owner_user_id=? WHERE id=?", (other_teacher_id,other_group))
    other_teacher = dict(conn.execute("SELECT * FROM users WHERE id=?", (other_teacher_id,)).fetchone())

not_owner = FakeHandler({"name": "越权改名"})
status, _payload = not_owner.update_research_group(other_teacher | {"group_id": teacher["group_id"]})
assert status == 403

print("REGISTRATION_FLOW_OK")
TEMP.cleanup()
