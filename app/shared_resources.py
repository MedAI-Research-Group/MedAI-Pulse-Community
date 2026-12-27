"""Validation for user-defined shared resource projects and their resources."""
import json
from urllib.parse import unquote

import finance


def field(body, key, label, limit, required=False):
    value = body.get(key, "")
    if not isinstance(value, str) or len(value.strip()) > limit or (required and not value.strip()):
        raise ValueError(f"{label}需为{'1 至 ' if required else '不超过 '}{limit}个字符")
    return value.strip()


def project(conn, body, group_id, record_id=None):
    name = field(body, "name", "项目名称", 80, True)
    description = field(body, "description", "项目说明", 1000)
    for row in conn.execute("SELECT id,data_json FROM records WHERE collection='resource_projects' AND group_id=?", (group_id,)):
        if row["id"] != record_id and json.loads(row["data_json"]).get("name", "").strip().casefold() == name.casefold():
            raise ValueError("已有同名资源项目，请使用其他名称")
    return {"name": name, "description": description}


def member_entries(conn, group_id, rows=None):
    students = {row["id"]: row["member_record_id"] for row in conn.execute(
        "SELECT id,member_record_id FROM users WHERE role='student' AND group_id=?", (group_id,))}
    pointers = {}
    for student_id, member_id in students.items():
        if member_id:
            pointers[member_id] = student_id if member_id not in pointers else None
    if rows is None:
        rows = conn.execute("SELECT id,owner_id,data_json FROM records WHERE collection='members' AND group_id=?", (group_id,))
    for row in rows:
        item = json.loads(row["data_json"])
        student_id = pointers.get(row["id"])
        if student_id is None and row["owner_id"] in students:
            student_id = row["owner_id"]
        legacy_id = item.get("user_id")
        if student_id is None and type(legacy_id) is int and legacy_id in students:
            student_id = legacy_id
        yield row, item, student_id


def member_groups(entries):
    groups = {}
    for _, item, student_id in entries:
        if student_id is not None:
            groups.setdefault(student_id, set()).add(str(item.get("group") or "").strip())
    return {student_id: next(iter(values)) if len(values) == 1 else "" for student_id, values in groups.items()}


def member_group_lookups(entries):
    """Prefer linked accounts and resolve legacy names only when the group is unambiguous."""
    entries = list(entries)
    named_groups = {}
    for _, member, _ in entries:
        name = str(member.get("name") or "").strip()
        if name:
            named_groups.setdefault(name, set()).add(str(member.get("group") or "").strip())
    by_name = {name: next(iter(values)) for name, values in named_groups.items() if len(values) == 1}
    return member_groups(entries), by_name


def member_group(conn, user):
    if user["role"] != "student":
        return ""
    return member_groups(member_entries(conn, user["group_id"])).get(user["id"], "")


def bind_legacy_members(conn):
    """One-time migration: resolve old member rows to stable account IDs."""
    for (group_id,) in conn.execute("SELECT DISTINCT group_id FROM users WHERE role='student'").fetchall():
        students = conn.execute("SELECT id,name,member_record_id FROM users WHERE role='student' AND group_id=?", (group_id,)).fetchall()
        entries = list(member_entries(conn, group_id))
        for user in students:
            if user["member_record_id"]:
                continue
            candidates = [row["id"] for row, _, student_id in entries if student_id == user["id"]]
            if not candidates and sum(candidate["name"] == user["name"] for candidate in students) == 1:
                candidates = [row["id"] for row, item, student_id in entries
                              if student_id is None and not item.get("user_id") and item.get("name") == user["name"]]
            if len(candidates) == 1:
                conn.execute("UPDATE users SET member_record_id=? WHERE id=?", (candidates[0], user["id"]))


def can_view(conn, item, user):
    return finance.can_manage_group(user) or item.get("visibility", "group") == "group" or (
        bool(item.get("shared_group")) and item.get("shared_group") == member_group(conn, user))


def scope(conn, body, user):
    visibility = body.get("visibility", "group")
    if visibility not in ("group", "subgroup"):
        raise ValueError("共享范围需为全课题组或自己小组")
    if visibility == "group":
        return {"visibility": "group", "shared_group": ""}
    group = field(body, "shared_group", "共享小组", 40, True)
    if not finance.can_manage_group(user):
        own_group = member_group(conn, user)
        if not own_group or group != own_group:
            raise ValueError("只能共享到自己所属的小组，请先确认成员分组")
    else:
        groups = {str(json.loads(row[0]).get("group") or "").strip() for row in conn.execute("SELECT data_json FROM records WHERE collection='members' AND group_id=?", (user["group_id"],))}
        if group not in groups:
            raise ValueError("请选择已有成员小组")
    return {"visibility": "subgroup", "shared_group": group}


def resource(conn, body, previous, user):
    group_id = user["group_id"]
    merged = {**(previous or {}), **body}
    result = {key: field(merged, key, label, limit, key == "title") for key,label,limit in (
        ("title", "资源名称", 300), ("summary", "资源说明", 6000), ("category", "资源类型", 80),
        ("tags", "关键词", 300), ("doi", "在线链接", 1500), ("resource_project_id", "资源项目", 100))}
    project_id = result["resource_project_id"]
    if project_id and not conn.execute("SELECT 1 FROM records WHERE id=? AND collection='resource_projects' AND group_id=?", (project_id,group_id)).fetchone():
        raise ValueError("所选资源项目不存在或不属于本课题组")
    if "attachments" in body:
        result["attachments"] = body["attachments"]
    result.update(scope(conn, merged, user))
    return result


def attachment_ids(item):
    """Find live and historical file references in a record's JSON fields."""
    result = set()

    def visit(value, field=""):
        file_list = field in {"attachments", "images"}
        if isinstance(value, dict):
            for key, child in value.items():
                visit(child, field if file_list and key in {"before", "after"} else key)
        elif isinstance(value, list):
            for child in value:
                if file_list:
                    attachment_id = child.get("id") if isinstance(child, dict) else child
                    if isinstance(attachment_id, str) and attachment_id and "/" not in attachment_id:
                        result.add(attachment_id)
                visit(child)
        elif isinstance(value, str) and value.startswith("/api/attachments/"):
            attachment_id = unquote(value.split("?", 1)[0].split("#", 1)[0].removeprefix("/api/attachments/"))
            if attachment_id and "/" not in attachment_id:
                result.add(attachment_id)

    visit(item)
    return result


def bind_files(conn, item, previous, user, record_id):
    """Keep file URLs protected by the same scope as their resource."""
    updates = []
    for attachment_id in attachment_ids({**(previous or {}), **item}):
        row = conn.execute("SELECT * FROM attachments WHERE id=? AND group_id=?", (attachment_id, user["group_id"])).fetchone()
        if not row or not can_view(conn, dict(row), user):
            raise ValueError("附件不存在或没有访问权限")
        desired = item["visibility"], item["shared_group"]
        if (row["visibility"], row["shared_group"]) == desired:
            continue
        if row["uploader_id"] != user["id"] and not finance.can_manage_group(user):
            raise ValueError("不能更改他人上传附件的共享范围，请重新上传自己的文件")
        for reference in conn.execute("SELECT id,data_json FROM records WHERE group_id=? AND instr(data_json,?)>0",
                                      (user["group_id"], attachment_id)):
            if reference["id"] != record_id and attachment_id in attachment_ids(json.loads(reference["data_json"])):
                raise ValueError("该附件也被其他记录使用，更改共享范围时请重新上传文件")
        updates.append((*desired, attachment_id))
    conn.executemany("UPDATE attachments SET visibility=?,shared_group=? WHERE id=?", updates)


def project_in_use(conn, project_id, group_id):
    for row in conn.execute("SELECT data_json FROM records WHERE collection='literature' AND group_id=?", (group_id,)):
        item = json.loads(row["data_json"])
        if (item.get("resource_project_id") or item.get("project_id")) == project_id:
            return True
    return False
