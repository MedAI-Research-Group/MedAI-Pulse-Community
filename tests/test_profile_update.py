import os
import sys
import tempfile
from email.message import Message
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TEMP = tempfile.TemporaryDirectory(prefix="medai-profile-update-")
DB_FILE = Path(TEMP.name) / "test.db"
os.environ["ZHIXING_DB_PATH"] = str(DB_FILE)
os.environ["ZHIXING_TEACHER_PASSWORD"] = "TeacherTest@123"
os.environ["ZHIXING_STUDENT_PASSWORD"] = "StudentTest@123"
sys.path.insert(0, str(ROOT / "app"))

import server  # noqa: E402


class FakeHandler(server.Handler):
    def __init__(self, body):
        self.body = body
        self.response = None
        self.client_address = ("127.0.0.1", 12345)
        self.headers = Message()

    def read_json(self):
        return self.body

    def send_json(self, payload, status=200, **_kwargs):
        self.response = (status, payload)
        return self.response


server.init_db()
with server.db() as conn:
    user = dict(conn.execute("SELECT * FROM users ORDER BY id LIMIT 1").fetchone())

handler = FakeHandler({
    "name": "资料测试用户",
    "title": "副教授",
    "institution": "测试大学",
    "research_area": "可信人工智能",
    "email": "profile@example.edu",
    "phone": "123456",
    "bio": "仅修改自己的个人资料。",
    "avatar_url": "https://example.edu/avatar.png",
    "role": "student",
    "group_id": 99999,
})
status, payload = handler.update_profile(user)
assert status == 200
assert payload["user"]["name"] == "资料测试用户"
assert payload["user"]["research_area"] == "可信人工智能"
assert payload["user"]["email"] == "profile@example.edu"
assert "email" not in server.public_user(payload["user"])
assert "phone" not in server.public_user(payload["user"])
with server.db() as conn:
    updated = dict(conn.execute("SELECT * FROM users WHERE id=?", (user["id"],)).fetchone())
assert updated["role"] == user["role"]
assert updated["group_id"] == user["group_id"]

bad = FakeHandler({"name": "测试", "avatar_url": "javascript:alert(1)"})
status, _payload = bad.update_profile(user)
assert status == 400

print("PROFILE_UPDATE_OK")
TEMP.cleanup()
