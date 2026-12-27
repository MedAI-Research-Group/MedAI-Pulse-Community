"""Workspace appointments, occurrence notes and links to existing assigned todos."""
import hashlib
import json
import re
import secrets
from datetime import date, datetime, timedelta, timezone

import finance
import shared_resources
import tencent_meetings
import workspaces
from tmeet_client import CHINA

CLOSED = ("已完成", "已取消")
SLOT = "开放预约"
REQUEST = "appointment"
KINDS = ("组会", "项目讨论", "一对一", SLOT, "学术报告", REQUEST)
PUBLIC = ("组会", "学术报告", SLOT)


def ensure_schema(conn):
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schedule_notes'").fetchone():
        # Old appointment uploads were marked as group files. Preserve shared references.
        ids = set()
        for row in conn.execute("SELECT data_json FROM records WHERE collection='events'"):
            ids.update(shared_resources.attachment_ids(json.loads(row[0])))
        if ids:
            for row in conn.execute("SELECT data_json FROM records WHERE collection<>'events'"):
                ids.difference_update(shared_resources.attachment_ids(json.loads(row[0])))
            conn.executemany("UPDATE attachments SET visibility='event' WHERE id=? AND visibility='group'",
                             [(key,) for key in ids])
    conn.execute("""CREATE TABLE IF NOT EXISTS schedule_notes (
        event_id TEXT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
        content TEXT NOT NULL)""")
    conn.execute("""CREATE TABLE IF NOT EXISTS schedule_tasks (
        todo_id TEXT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
        source TEXT NOT NULL, event_id TEXT NOT NULL)""")
    conn.execute("CREATE INDEX IF NOT EXISTS schedule_origin ON schedule_tasks(source,event_id)")
    conn.execute("""CREATE TABLE IF NOT EXISTS schedule_alerts (
        record_id TEXT REFERENCES records(id) ON DELETE CASCADE, recipient INTEGER REFERENCES users(id) ON DELETE CASCADE,
        token TEXT UNIQUE NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(record_id, recipient))""")
    conn.execute("""CREATE TABLE IF NOT EXISTS schedule_requests (
        group_id INTEGER NOT NULL, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE, request_id TEXT NOT NULL,
        digest TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(group_id,user_id,request_id))""")


def now():
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def start(item):
    try:
        return datetime.strptime(f"{item['date']} {item['time']}", "%Y-%m-%d %H:%M").replace(tzinfo=CHINA)
    except (KeyError, ValueError):
        return None


def is_participant(item, uid):
    ids = item.get("participant_ids")
    return isinstance(ids, list) and uid in ids


def visible(row, item, user):
    return (row["group_id"] == user["group_id"] and
            (finance.can_manage_group(user) or row["owner_id"] == user["id"]
             or item.get("type") in PUBLIC or is_participant(item, user["id"])))


def event(conn, user, event_id):
    if not isinstance(event_id, str):
        raise ValueError("请选择日程")
    row = conn.execute("SELECT * FROM records WHERE id=? AND collection='events' AND group_id=?",
                       (event_id, user["group_id"])).fetchone()
    if row:
        item = json.loads(row["data_json"])
        if visible(row, item, user):
            return row, item
    raise LookupError("日程不存在或已无权查看")


def occupied(conn, group, slot, exclude=""):
    return conn.execute("""SELECT 1 FROM records WHERE collection='events' AND group_id=? AND id<>?
        AND json_extract(data_json,'$.slot_id')=? AND json_extract(data_json,'$.status') IN ('待确认','已确认')""",
                        (group, exclude, slot)).fetchone() is not None


def describe(conn, row, item, user):
    manager = finance.can_manage_group(user)
    mine = row["owner_id"] == user["id"]
    item.update(id=row["id"], owner_id=row["owner_id"], _version=row["updated_at"], _mine=mine,
                _can_edit=manager or (mine and item.get("status") not in CLOSED))
    if item.get("type") == SLOT and item.get("status") not in CLOSED:
        begins = start(item)
        item["_occupied"] = occupied(conn, row["group_id"], row["id"])
        item["status"] = "已预约" if item["_occupied"] else (
            "可预约" if begins and begins > datetime.now(CHINA) else "已过期")
    item["_has_note"] = bool(conn.execute("SELECT 1 FROM schedule_notes WHERE event_id=?", (row["id"],)).fetchone())
    return item


def attachment_visible(conn, file, user):
    for row in conn.execute("SELECT * FROM records WHERE group_id=? AND collection='events' AND instr(data_json,?)>0",
                            (user["group_id"], file["id"])):
        item = json.loads(row["data_json"])
        if file["id"] in shared_resources.attachment_ids({"attachments": item.get("attachments")}) and visible(row, item, user):
            return True
    return False


def attachments(conn, user, values, old):
    if not isinstance(values, list) or len(values) > 10:
        raise ValueError("最多添加 10 个附件")
    keep = shared_resources.attachment_ids({"attachments": old.get("attachments")})
    files = []
    for value in values:
        key = value.get("id") if isinstance(value, dict) else value
        if not isinstance(key, str):
            raise ValueError("附件编号无效")
        file = conn.execute("SELECT * FROM attachments WHERE id=? AND group_id=?", (str(key), user["group_id"])).fetchone()
        if not file or (key not in keep and (file["uploader_id"] != user["id"] or file["visibility"] not in ("group", "event"))):
            raise ValueError("附件已失效，请重新上传")
        if key not in keep and file["visibility"] == "event" and conn.execute(
                "SELECT 1 FROM records WHERE collection='events' AND instr(data_json,?)>0", (key,)).fetchone():
            raise ValueError("请单独上传该场日程的附件")
        if file["visibility"] == "group" and not conn.execute(
                "SELECT 1 FROM records WHERE collection<>'events' AND instr(data_json,?)>0", (key,)).fetchone():
            conn.execute("UPDATE attachments SET visibility='event' WHERE id=?", (key,))
        files.append({"id": key, "filename": file["filename"], "size": file["size"],
                      "mime_type": file["mime_type"], "url": "/api/attachments/" + key})
    return files


def recipients(conn, group):
    return [dict(row) for row in conn.execute(
        "SELECT u.* FROM users u JOIN research_groups g ON g.id=? WHERE u.active=1 AND (u.group_id=g.id OR u.id=g.owner_user_id)",
        (group,))]


def alert(conn, key, recipient, message):
    conn.execute("INSERT OR REPLACE INTO schedule_alerts VALUES(?,?,?,?,?)",
                 (key, recipient, secrets.token_hex(12), message, now()))


def notices(conn, user):
    result = []
    for row in conn.execute("""SELECT r.*,a.token,a.message FROM schedule_alerts a JOIN records r ON r.id=a.record_id
           WHERE a.recipient=? AND r.group_id=? ORDER BY a.created_at DESC""", (user["id"], user["group_id"])):
        item = json.loads(row["data_json"])
        if row["collection"] == "events":
            if not visible(row, item, user):
                continue
        elif row["owner_id"] != user["id"] or item.get("completed"):
            continue
        result.append({"id": row["id"], "source": row["collection"], "title": item.get("title"),
                       "token": row["token"], "message": row["message"], "date": item.get("date"),
                       "time": item.get("time"), "reason": item.get("reason", "")})
    return result


def notify(conn, user, key, owner, item, message):
    conn.execute("DELETE FROM schedule_alerts WHERE record_id=?", (key,))
    if item["type"] == SLOT:
        return
    for account in recipients(conn, user["group_id"]):
        if account["id"] == user["id"]:
            continue
        if (account["id"] == owner or is_participant(item, account["id"])
                or (item["type"] == REQUEST and finance.can_manage_group(account))
                or item["type"] in ("组会", "学术报告")):
            alert(conn, key, account["id"], message)


def check_version(version, body):
    if body.get("version") != version:
        raise RuntimeError("日程已有变化，请刷新后重新操作")


def fields(conn, user, old, body, manager):
    item = dict(old)
    item["title"] = workspaces.text(body.get("title", old.get("title")), "日程标题", 200)
    for key, label, limit in (("location", "地点", 2000), ("note", "备注", 10000),
                              ("date", "日期", 10), ("time", "时间", 5)):
        if key in body:
            item[key] = workspaces.text(body[key], label, limit, False)
    duration = body.get("duration", old.get("duration") or 30)
    if not str(duration).isdigit() or not 1 <= int(duration) <= 1440:
        raise ValueError("时长须为 1 至 1440 分钟")
    item["duration"] = int(duration)
    if manager and old.get("type") != REQUEST:
        kind = body.get("type", old.get("type") or "组会")
        if kind not in KINDS or kind == REQUEST or (old and (kind == SLOT) != (old.get("type") == SLOT)):
            raise ValueError("请选择有效的日程类型")
        item["type"] = kind
        ids = body.get("participant_ids", old.get("participant_ids", []))
        if not isinstance(ids, list) or any(type(uid) is not int for uid in ids):
            raise ValueError("参与人无效")
        if ids:
            accounts = {u["id"]: u["name"] for u in recipients(conn, user["group_id"]) if u["role"] == "student"}
            if any(uid not in accounts for uid in ids):
                raise ValueError("参与人已停用或不在当前工作空间")
            item["participants"] = "、".join(accounts[uid] for uid in dict.fromkeys(ids))
        else:
            item["participants"] = workspaces.text(body.get("participants", old.get("participants", "")), "参与人员", 1000, False)
        item["participant_ids"] = list(dict.fromkeys(ids))
    elif not manager:
        item.update(type=REQUEST, participants=user["name"])
    if "attachments" in body:
        item["attachments"] = attachments(conn, user, body["attachments"], old)
    return item


def reserve(conn, user, key, body, item, old):
    slot = body.get("slot_id", old.get("slot_id"))
    if slot is not None and not isinstance(slot, str):
        raise ValueError("时段编号无效")
    if slot:
        row, opening = event(conn, user, slot)
        if opening.get("type") != SLOT or opening.get("status") in CLOSED:
            raise RuntimeError("该时段已关闭，请重新选择")
        if slot != old.get("slot_id"):
            check_version(row["updated_at"], {"version": body.get("slot_version")})
        if occupied(conn, user["group_id"], slot, key):
            raise RuntimeError("该时段已被预约，请选择其他时间")
        item.update({name: opening.get(name) for name in ("date", "time", "duration", "location")})
        item["slot_id"] = slot
    else:
        item.pop("slot_id", None)
        if item.get("date") and item.get("time") and conn.execute("""
                SELECT 1 FROM records WHERE collection='events' AND group_id=?
                AND json_extract(data_json,'$.type')=? AND json_extract(data_json,'$.status') NOT IN ('已取消','已完成')
                AND json_extract(data_json,'$.date')=? AND json_extract(data_json,'$.time')=?""",
                (user["group_id"], SLOT, item["date"], item["time"])).fetchone():
            raise ValueError("该时间属于开放预约，请直接选择对应时段")
    begins = start(item)
    if not begins or begins <= datetime.now(CHINA):
        raise ValueError("请选择未来的有效日期和时间")


def save_event(conn, user, body, legacy=False):
    action = body["action"]
    manager = finance.can_manage_group(user)
    group = user["group_id"]
    creating = action == "create"
    if creating:
        key, owner, old = "e" + secrets.token_hex(12), user["id"], {}
    else:
        row, old = event(conn, user, body.get("id"))
        key, owner = row["id"], row["owner_id"]
        if not manager and (owner != user["id"] or old.get("status") in CLOSED or old.get("type") != REQUEST):
            raise PermissionError("无权修改这条日程")
        if not legacy or "version" in body or old.get("slot_id") or (old.get("type") == REQUEST and old.get("status") == "已确认"):
            check_version(row["updated_at"], body)
        if old.get("type") == SLOT and occupied(conn, group, key):
            raise RuntimeError("已有预约占用，请先处理关联申请")
    status = old.get("status", "已确认")
    if action == "delete":
        if not manager:
            raise PermissionError("请使用撤回或取消预约")
        if old.get("type") == REQUEST and status not in CLOSED and (old.get("slot_id") or old.get("date")):
            raise RuntimeError("请先取消这次预约")
        conn.execute("DELETE FROM records WHERE id=?", (key,))
        return key, shared_resources.attachment_ids(old)
    item = dict(old)
    if action in ("create", "edit"):
        if not creating and status in CLOSED:
            raise RuntimeError("该日程已结束，请重新预约")
        item = fields(conn, user, old, body, manager)
        if item["type"] == REQUEST:
            changed = any(old.get(k) != item.get(k) for k in ("date", "time", "duration"))
            if old.get("slot_id") and changed and "slot_id" not in body:
                raise ValueError("请重新选择开放时段或申请其他时间")
            if not legacy or old.get("slot_id") or body.get("slot_id") or (changed and start(item)) or (not creating and changed and status == "已确认"):
                reserve(conn, user, key, body, item, old)
            if creating or (not manager and any(old.get(k) != item.get(k) for k in ("date","time","duration","slot_id"))):
                status = "待确认"
            if legacy and manager and "status" in body and status != body["status"]:
                raise ValueError("请通过预约审批操作变更状态")
        else:
            if creating:
                status = body.get("status", "已确认") if legacy else "已确认"
            if status not in ("待确认","已确认",*CLOSED):
                raise ValueError("日程状态无效")
            if not legacy and not start(item):
                raise ValueError("日期或时间无效")
            if item["type"] == SLOT and (not start(item) or start(item) <= datetime.now(CHINA)):
                raise ValueError("开放时段必须在未来")
        message = "预约待确认" if status == "待确认" else ("新增日程" if creating else "日程已调整")
    elif action == "approve" and manager and status == "待确认" and old.get("type") != SLOT:
        if not start(old) or start(old) <= datetime.now(CHINA):
            raise ValueError("请先将预约调整到未来时间")
        status, message = "已确认", "预约已通过"
    elif action in ("reject", "cancel") and status not in CLOSED:
        if action == "reject" and (not manager or status != "待确认" or old.get("type") == SLOT):
            raise PermissionError("当前不能拒绝此预约")
        message = "预约未通过" if action == "reject" else ("申请已撤回" if not manager and status == "待确认" else "日程已取消")
        item.update(reason=workspaces.text(body.get("reason", ""), "原因", 500, False), outcome=message)
        status = "已取消"
    elif action == "finish" and manager and status == "已确认" and old.get("type") != SLOT:
        begins = start(old)
        if not begins or begins + timedelta(minutes=int(old.get("duration") or 30)) > datetime.now(CHINA):
            raise ValueError("请在日程结束后标记完成")
        status, message = "已完成", "日程已完成"
    elif action == "note" and manager and status == "已完成":
        content = workspaces.text(body.get("content"), "补充纪要", 30000)
        conn.execute("INSERT OR REPLACE INTO schedule_notes VALUES(?,?)", (key, content))
        message = "会议纪要已更新"
    else:
        raise PermissionError("当前不允许执行此操作")
    item.update(id=key, status=status)
    stamp = now()
    if creating:
        conn.execute("INSERT INTO records(id,collection,owner_id,data_json,created_at,updated_at,group_id) VALUES(?,'events',?,?,?,?,?)",
                     (key, owner, json.dumps(item, ensure_ascii=False), stamp, stamp, group))
    else:
        conn.execute("UPDATE records SET data_json=?,updated_at=? WHERE id=?",
                     (json.dumps(item, ensure_ascii=False), stamp, key))
    notify(conn, user, key, owner, item, message)
    return key, shared_resources.attachment_ids(old) - shared_resources.attachment_ids(item)


def detail(conn, user, source, key):
    if source == "tencent":
        rows = tencent_meetings.visible_events(conn, user, key)
        if not rows:
            raise LookupError("会议不存在或已取消共享")
        result = rows[0]
    elif source == "manual":
        row, item = event(conn, user, key)
        result = describe(conn, row, item, user)
        text = conn.execute("SELECT content FROM schedule_notes WHERE event_id=?", (key,)).fetchone()
        result["supplement"] = text[0] if text else ""
    else:
        raise ValueError("日程来源无效")
    result["related"] = []
    for todo in conn.execute("""SELECT r.* FROM schedule_tasks t JOIN records r ON t.todo_id=r.id
        WHERE t.source=? AND t.event_id=? AND r.group_id=? AND (r.owner_id=? OR r.assigned_by_id=?)
        ORDER BY r.created_at""", (source, key, user["group_id"], user["id"], user["id"])):
        item = json.loads(todo["data_json"])
        result["related"].append({k: item.get(k) for k in ("id", "title", "owner", "date", "completed")})
    return result


def link_todos(conn, user, state):
    links = {r["todo_id"]: r for r in conn.execute(
        "SELECT t.* FROM schedule_tasks t JOIN records r ON r.id=t.todo_id WHERE r.group_id=?", (user["group_id"],))}
    if not links:
        return
    allowed = {"manual": {e["id"] for e in state["events"]},
               "tencent": {e["id"] for e in tencent_meetings.visible_events(conn, user)}}
    for todo in state["todos"]:
        row = links.get(todo["id"])
        if row and row["event_id"] in allowed[row["source"]]:
            todo["_meeting"] = {"id": row["event_id"], "source": row["source"]}


def assign(conn, user, body):
    key, source = body.get("id"), body.get("source")
    if not isinstance(key, str) or not key or not finance.can_manage_group(user):
        raise PermissionError("无权指派会议待办")
    meeting = detail(conn, user, source, key)
    if meeting["status"] != "已完成" or (source == "tencent" and not meeting["mine"]):
        raise PermissionError("只能为自己管理的已完成会议指派待办")
    check_version(meeting["_version"], body)
    tasks = body.get("tasks")
    if not isinstance(tasks, list) or not 1 <= len(tasks) <= 50:
        raise ValueError("每次可分配 1 至 50 项待办")
    students = {r["id"]: r for r in recipients(conn, user["group_id"]) if r["role"] == "student"}
    for n, task in enumerate(tasks, 1):
        if not isinstance(task, dict) or type(task.get("assignee_id")) is not int or task["assignee_id"] not in students:
            raise ValueError(f"第 {n} 项需选择本空间已启用的学生")
        student = students[task["assignee_id"]]
        title = workspaces.text(task.get("title"), f"第 {n} 项任务内容", 500)
        try:
            due = date.fromisoformat(str(task.get("date"))).isoformat()
        except ValueError:
            raise ValueError(f"第 {n} 项截止日期无效") from None
        todo = "t" + secrets.token_hex(12)
        data = dict(id=todo, title=title, owner=student["name"], assigned_by=user["name"], date=due, completed=False)
        stamp = now()
        conn.execute("""INSERT INTO records(id,collection,owner_id,data_json,created_at,updated_at,group_id,assigned_by_id)
                        VALUES(?,'todos',?,?,?,?,?,?)""",
                     (todo, student["id"], json.dumps(data, ensure_ascii=False), stamp, stamp, user["group_id"], user["id"]))
        conn.execute("INSERT INTO schedule_tasks VALUES(?,?,?)", (todo, source, key))
        alert(conn, todo, student["id"], "新的指派待办")
    return key


def change(conn, user, body, legacy=False):
    if body.get("action") == "read":
        conn.execute("""DELETE FROM schedule_alerts WHERE recipient=? AND token=? AND record_id IN
                     (SELECT id FROM records WHERE group_id=?)""", (user["id"], str(body.get("token")), user["group_id"]))
        return "", set()
    request = body.get("request_id")
    if not legacy:
        if not isinstance(request, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{8,100}", request):
            raise ValueError("缺少请求标识，请重新提交")
        scope = user["group_id"], user["id"], request
        digest = hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()
        replay = conn.execute("SELECT digest,result FROM schedule_requests WHERE group_id=? AND user_id=? AND request_id=?", scope).fetchone()
        if replay:
            if replay["digest"] != digest:
                raise RuntimeError("该请求已提交，请刷新")
            return replay["result"], set()
    if body.get("action") == "assign":
        key, garbage = assign(conn, user, body), set()
    else:
        if body.get("action") not in ("create", "edit", "delete", "cancel", "approve", "reject", "finish", "note"):
            raise ValueError("不支持的日程操作")
        key, garbage = save_event(conn, user, body, legacy)
    if not legacy:
        conn.execute("INSERT INTO schedule_requests VALUES(?,?,?,?,?)", (*scope, digest, key))
    return key, garbage
