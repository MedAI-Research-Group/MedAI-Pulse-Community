"""One teacher identity can manage several independently isolated research spaces."""


def ensure_schema(conn):
    columns = {row[1] for row in conn.execute("PRAGMA table_info(research_groups)")}
    if "workspace_label" not in columns:
        conn.execute("ALTER TABLE research_groups ADD COLUMN workspace_label TEXT NOT NULL DEFAULT ''")


def scope(conn, user, target=None):
    home = user.get("_home_group_id", user["group_id"])
    if target in (None, ""):
        target = home
    if isinstance(target, bool) or len(str(target)) > 19 or not str(target).isdigit() or not 1 <= int(target) <= 9223372036854775807:
        raise PermissionError("请选择有效的管理空间")
    target = int(target)
    if target != home and (user["role"] != "teacher" or not conn.execute(
        "SELECT 1 FROM research_groups WHERE id=? AND owner_user_id=?", (target, user["id"])
    ).fetchone()):
        raise PermissionError("没有权限访问这个管理空间")
    if not conn.execute("SELECT 1 FROM research_groups WHERE id=?", (target,)).fetchone():
        raise PermissionError("管理空间已不存在")
    return {**user, "_home_group_id": home, "group_id": target}


def fresh_user(conn, user):
    row = conn.execute("SELECT * FROM users WHERE id=? AND active=1", (user["id"],)).fetchone()
    if not row:
        return None
    try:
        return scope(conn, dict(row), user["group_id"])
    except PermissionError:
        return None


def available(conn, user):
    home = user.get("_home_group_id", user["group_id"])
    rows = conn.execute(
        "SELECT id,name,workspace_label,owner_user_id FROM research_groups "
        "WHERE id=? OR (?='teacher' AND owner_user_id=?) ORDER BY id",
        (home, user["role"], user["id"]),
    )
    return [dict(row) for row in rows]


def text(value, label, limit, required=True):
    if not isinstance(value, str) or len(value.strip()) > limit or (required and not value.strip()):
        raise ValueError(f"{label}需为{'1 至 ' if required else '不超过 '}{limit}个字的文本")
    return value.strip()


def create(conn, user, body, timestamp, new_code):
    if user["role"] != "teacher":
        raise PermissionError("只有课题组负责人可以创建管理空间")
    current = conn.execute("SELECT * FROM research_groups WHERE id=? AND owner_user_id=?", (user["group_id"], user["id"])).fetchone()
    if not current:
        raise PermissionError("只有当前空间负责人可以创建管理空间")
    label = text(body.get("label"), "空间名称", 40)
    name = text(body.get("name", current["name"]), "课题组名称", 80)
    current_label = text(body.get("current_label", current["workspace_label"]), "当前空间名称", 40, False)
    if current_label == label or any((row["workspace_label"] or row["name"]) == label for row in available(conn, user)):
        raise ValueError("已有同名管理空间，请使用其他名称")
    if current_label and any(row["id"] != current["id"] and (row["workspace_label"] or row["name"]) == current_label for row in available(conn, user)):
        raise ValueError("当前空间名称与其他空间重复")
    group_id = conn.execute(
        "INSERT INTO research_groups(name,workspace_label,owner_user_id,join_code,created_at) VALUES(?,?,?,?,?)",
        (name, label, user["id"], new_code(conn), timestamp),
    ).lastrowid
    if current_label != current["workspace_label"]:
        conn.execute("UPDATE research_groups SET workspace_label=? WHERE id=?", (current_label, current["id"]))
    return group_id
