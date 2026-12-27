"""Account-wide suggestions and bug reports, separate from workspace records."""
import base64
import json
import re

import workspaces

MODULES = ("周报", "研究项目", "科研成果", "我的待办", "日历与计划", "日程预约", "会议倒计时",
           "公告", "组内共享资源", "成员", "算力平台", "财务管理", "账号与权限", "工作空间设置", "其他模块")
KINDS = ("功能建议", "Bug 反馈")
STATUSES = ("待处理", "处理中", "已解决")
IMAGE_BYTES = 10 * 1024 * 1024
MAX_BODY = 3 * ((IMAGE_BYTES + 2) // 3) * 4 + 65536
PAGE_SIZE = 20


def ensure_schema(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS platform_feedback (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL, modules TEXT NOT NULL, content TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT '待处理', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 0, unread INTEGER NOT NULL DEFAULT 0
    )""")
    conn.execute("""CREATE INDEX IF NOT EXISTS feedback_by_author
                    ON platform_feedback(author_id,unread,updated_at)""")
    conn.execute("""CREATE TABLE IF NOT EXISTS feedback_updates (
        feedback_id INTEGER NOT NULL REFERENCES platform_feedback(id) ON DELETE CASCADE,
        version INTEGER NOT NULL, status TEXT NOT NULL, reply TEXT NOT NULL, created_at TEXT NOT NULL,
        PRIMARY KEY(feedback_id,version)
    )""")
    # Do not put private screenshots in the general workspace attachment store.
    conn.execute("""CREATE TABLE IF NOT EXISTS feedback_images (
        feedback_id INTEGER NOT NULL REFERENCES platform_feedback(id) ON DELETE CASCADE,
        position INTEGER NOT NULL, mime TEXT NOT NULL, content BLOB NOT NULL,
        PRIMARY KEY(feedback_id,position)
    )""")


def _image(encoded):
    if not isinstance(encoded, str) or len(encoded) > ((IMAGE_BYTES + 2) // 3) * 4:
        raise ValueError("每张截图不能超过 10 MB")
    try:
        data = base64.b64decode(encoded, validate=True)
    except ValueError:
        raise ValueError("截图数据无效") from None
    if len(data) > IMAGE_BYTES:
        raise ValueError("每张截图不能超过 10 MB")
    if data.startswith(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR") and len(data) >= 33:
        return "image/png", data
    if data.startswith(b"\xff\xd8\xff") and len(data) >= 16:
        return "image/jpeg", data
    if data.startswith(b"RIFF") and data[8:16] in (b"WEBPVP8 ", b"WEBPVP8L", b"WEBPVP8X"):
        return "image/webp", data
    raise ValueError("请上传 PNG、JPG 或 WebP 截图")


def parse_submission(body):
    kind = body.get("kind")
    modules = body.get("modules", [])
    content = workspaces.text(body.get("content"), "反馈内容", 1000)
    if kind not in KINDS:
        raise ValueError("请选择反馈类型")
    if (not isinstance(modules, list) or len(modules) > len(MODULES)
            or any(item not in MODULES for item in modules)):
        raise ValueError("请选择有效的反馈范围")
    images = body.get("images", [])
    if not isinstance(images, list) or len(images) > 3:
        raise ValueError("最多添加 3 张截图")
    return kind, json.dumps(list(dict.fromkeys(modules)), ensure_ascii=False), content, [_image(i) for i in images]


def create(conn, user, submission, now):
    kind, modules, content, images = submission
    item_id = conn.execute(
        "INSERT INTO platform_feedback(author_id,kind,modules,content,created_at,updated_at) VALUES(?,?,?,?,?,?)",
        (user["id"], kind, modules, content, now, now)).lastrowid
    conn.executemany("INSERT INTO feedback_images VALUES(?,?,?,?)",
                     [(item_id, n, mime, data) for n, (mime, data) in enumerate(images)])
    return item_id


def unread_count(conn, user):
    return conn.execute("SELECT count(*) FROM platform_feedback WHERE author_id=? AND unread=1",
                        (user["id"],)).fetchone()[0]


def listing(conn, user, params, manage):
    where, args = [], []
    page = params.get("page", ["1"])[0]
    if not re.fullmatch("[1-9][0-9]{0,7}", page):
        raise ValueError("页码无效")
    if not manage:
        where.append("f.author_id=?")
        args.append(user["id"])
    else:
        for key in ("kind", "status"):
            if params.get(key):
                where.append(f"f.{key}=?")
                args.append(params[key][0])
        module = params.get("module", [""])[0]
        if module == "整个平台":
            where.append("f.modules='[]'")
        elif module:
            where.append("EXISTS (SELECT 1 FROM json_each(f.modules) WHERE value=?)")
            args.append(module)
        keyword = params.get("q", [""])[0].strip()
        if keyword:
            where.append("(instr(lower(f.content),lower(?)) OR instr(lower(u.name),lower(?)) "
                         "OR instr(lower(u.username),lower(?)))")
            args.extend([keyword] * 3)
    query = " FROM platform_feedback f JOIN users u ON u.id=f.author_id"
    if where:
        query += " WHERE " + " AND ".join(where)
    total = conn.execute("SELECT count(*)" + query, args).fetchone()[0]
    fields = "f.id,f.kind,f.modules,f.content,f.status,f.version,f.created_at,f.updated_at"
    fields += ",u.name,u.username" if manage else ",f.unread"
    order = "f.updated_at DESC,f.id DESC" if manage else "f.unread DESC,f.updated_at DESC,f.id DESC"
    rows = conn.execute(f"SELECT {fields},(SELECT count(*) FROM feedback_images WHERE feedback_id=f.id) AS images"
                        + query + " ORDER BY " + order + " LIMIT ? OFFSET ?",
                        [*args, PAGE_SIZE, (int(page) - 1) * PAGE_SIZE])
    items = []
    for row in rows:
        item = dict(row)
        item["modules"] = json.loads(item["modules"])
        item["updates"] = [dict(update) for update in conn.execute(
            "SELECT version,status,reply,created_at FROM feedback_updates WHERE feedback_id=? ORDER BY version DESC",
            (item["id"],))]
        items.append(item)
    return {"items": items, "total": total, "pages": (total + PAGE_SIZE - 1) // PAGE_SIZE}


def image(conn, user, item_id, position, manage):
    return conn.execute(
        "SELECT i.mime,i.content FROM feedback_images i JOIN platform_feedback f ON f.id=i.feedback_id "
        "WHERE f.id=? AND i.position=? AND (f.author_id=? OR ?)",
        (item_id, position, user["id"], manage)).fetchone()


def change(conn, user, item_id, body, now, manage):
    row = conn.execute("SELECT author_id,status,version FROM platform_feedback WHERE id=?", (item_id,)).fetchone()
    if not row or (not manage and row["author_id"] != user["id"]):
        raise LookupError("未找到该反馈")
    version = body.get("version")
    if type(version) is not int or version != row["version"]:
        raise RuntimeError("反馈已有更新，请刷新后再试")
    if not manage:
        conn.execute("UPDATE platform_feedback SET unread=0 WHERE id=?", (item_id,))
        return
    status = body.get("status")
    reply = workspaces.text(body.get("reply", ""), "管理员回复", 1000, False)
    if status not in STATUSES:
        raise ValueError("请选择有效的处理状态")
    if not reply and status == row["status"]:
        raise ValueError("请填写回复或更改处理状态")
    conn.execute("INSERT INTO feedback_updates VALUES(?,?,?,?,?)", (item_id, version + 1, status, reply, now))
    conn.execute("UPDATE platform_feedback SET status=?,version=version+1,updated_at=?,unread=1 WHERE id=?",
                 (status, now, item_id))
