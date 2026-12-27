"""Published platform updates and per-account read receipts."""
import json

import finance


AUDIENCES = ("admin", "student", "all")
STATUSES = ("draft", "published")
ORDER = "ORDER BY published_at DESC, id DESC"


def ensure_schema(conn, manifest_path, now):
    conn.execute("""CREATE TABLE IF NOT EXISTS release_notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        release_key TEXT UNIQUE,
        version TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        audience TEXT NOT NULL CHECK (audience IN ('admin', 'student', 'all')),
        status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published')),
        source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('builtin', 'manual')),
        author_id INTEGER,
        author_name TEXT NOT NULL DEFAULT '',
        published_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )""")
    conn.execute("""CREATE TABLE IF NOT EXISTS release_note_reads (
        release_note_id INTEGER NOT NULL REFERENCES release_notes(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        read_at TEXT NOT NULL,
        PRIMARY KEY (release_note_id, user_id)
    )""")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_release_note_reads_user ON release_note_reads(user_id)")
    conn.execute("CREATE TABLE IF NOT EXISTS deleted_builtin_release_notes (release_key TEXT PRIMARY KEY)")
    for entry in json.loads(manifest_path.read_text(encoding="utf-8")):
        key = entry["release_key"]
        if not isinstance(key, str) or not key.strip():
            raise ValueError("内置更新公告需要唯一标识")
        fields = validated_fields(entry)
        published_at = (entry.get("published_at") or now) if fields["status"] == "published" else None
        conn.execute(
            """INSERT INTO release_notes
            (release_key, version, title, content, audience, status, source, published_at, created_at, updated_at)
            SELECT :key, :version, :title, :content, :audience, :status, 'builtin', :published_at, :now, :now
            WHERE NOT EXISTS (SELECT 1 FROM deleted_builtin_release_notes WHERE release_key=:key)
            ON CONFLICT(release_key) DO NOTHING""",
            {**fields, "key": key, "published_at": published_at, "now": now},
        )


def release_note_visible_to_user(audience, user):
    return (
        audience == "all"
        or (audience == "admin" and finance.can_manage_group(user))
        or (audience == "student" and user["role"] == "student")
    )


def state(conn, user):
    visible = []
    unread = []
    for row in conn.execute(
        "SELECT id, version, title, content, audience, published_at, r.read_at "
        "FROM release_notes LEFT JOIN release_note_reads r ON r.release_note_id=release_notes.id AND r.user_id=? "
        f"WHERE status='published' {ORDER}", (user["id"],),
    ):
        if release_note_visible_to_user(row["audience"], user):
            note = dict(row)
            is_read = note.pop("read_at") is not None
            visible.append(note)
            if not is_read:
                unread.append(note)
    return {"release_notes": visible, "unread_release_notes": unread}


def mark_read(conn, user, body, now):
    notes = state(conn, user)
    if "ids" in body:
        ids = body["ids"]
        visible = {note["id"] for note in notes["release_notes"]}
        if not isinstance(ids, list) or any(type(note_id) is not int or note_id not in visible for note_id in ids):
            raise ValueError("只能标记当前可见的已发布更新公告")
        ids = list(dict.fromkeys(ids))
    else:
        ids = [note["id"] for note in notes["unread_release_notes"]]
    conn.executemany(
        "INSERT INTO release_note_reads VALUES (?,?,?) ON CONFLICT DO NOTHING",
        [(note_id, user["id"], now) for note_id in ids],
    )
    return ids


def list_for_admin(conn):
    active_users = conn.execute("SELECT id, role, extra_roles FROM users WHERE active=1").fetchall()
    targets = {
        audience: {user["id"] for user in active_users if release_note_visible_to_user(audience, user)}
        for audience in AUDIENCES
    }
    readers = {}
    for note_id, user_id in conn.execute("SELECT release_note_id, user_id FROM release_note_reads"):
        readers.setdefault(note_id, set()).add(user_id)
    return [
        {**dict(row), "target_count": len(targets[row["audience"]]),
         "read_count": len(targets[row["audience"]].intersection(readers.get(row["id"], ())))}
        for row in conn.execute(f"SELECT * FROM release_notes {ORDER}")
    ]


def validated_fields(values, current=None):
    fields = {}
    for name, minimum, maximum, label in (
        ("version", 0, 40, "版本"), ("title", 1, 120, "标题"), ("content", 1, 4000, "内容"),
    ):
        value = values.get(name, current[name] if current is not None else "")
        if not isinstance(value, str) or not minimum <= len(value.strip()) <= maximum:
            raise ValueError(f"{label}长度需为 {minimum}–{maximum} 个字符")
        fields[name] = value.strip()
    fields["audience"] = values.get("audience", current["audience"] if current is not None else None)
    fields["status"] = values.get("status", current["status"] if current is not None else "published")
    if fields["audience"] not in AUDIENCES:
        raise ValueError("请选择有效的更新公告受众")
    if fields["status"] not in STATUSES:
        raise ValueError("请选择有效的更新公告状态")
    if "reset_reads" in values and type(values["reset_reads"]) is not bool:
        raise ValueError("重新提醒设置需为布尔值")
    return fields


def save(conn, user, body, now, current):
    fields = validated_fields(body, current)
    published_at = current["published_at"] if current is not None else None
    if fields["status"] == "published" and published_at is None:
        published_at = now
    fields.update(now=now, published_at=published_at)
    if current is None:
        note_id = conn.execute(
            """INSERT INTO release_notes
            (version, title, content, audience, status, author_id, author_name, published_at, created_at, updated_at)
            VALUES (:version, :title, :content, :audience, :status, :author_id, :author_name, :published_at, :now, :now)""",
            {**fields, "author_id": user["id"], "author_name": user["name"]},
        ).lastrowid
    else:
        note_id = current["id"]
        conn.execute(
            """UPDATE release_notes SET version=:version, title=:title, content=:content, audience=:audience,
            status=:status, published_at=:published_at, updated_at=:now WHERE id=:id""",
            {**fields, "id": note_id},
        )
        if body.get("reset_reads"):
            conn.execute("DELETE FROM release_note_reads WHERE release_note_id=?", (note_id,))
    return dict(conn.execute("SELECT * FROM release_notes WHERE id=?", (note_id,)).fetchone())


def delete(conn, note):
    if note["source"] == "builtin":
        conn.execute("INSERT OR IGNORE INTO deleted_builtin_release_notes VALUES (?)", (note["release_key"],))
    conn.execute("DELETE FROM release_notes WHERE id=?", (note["id"],))
