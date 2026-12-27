"""Submission assignments are ordinary delegated todos with a linked deadline."""
from datetime import datetime, timedelta, timezone
import json
import secrets

import conferences
import finance
import shared_resources

BEIJING = timezone(timedelta(hours=8))


def pending(conn, group_id=None, watch_id=None):
    sql = ("SELECT id,group_id,owner_id,data_json FROM records WHERE collection='todos' "
           "AND assigned_by_id IS NOT NULL AND data_json LIKE '%\"submission\"%'")
    args = ()
    if group_id is not None:
        sql += " AND group_id=?"
        args = (group_id,)
    for row in conn.execute(sql, args).fetchall():
        item = json.loads(row["data_json"])
        link = item.get("submission")
        if not isinstance(link, dict) or item.get("completed"):
            continue
        if watch_id is None or link.get("watch_id") == watch_id:
            yield row, item


def instant(value):
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        if dt.tzinfo:
            return dt.astimezone(BEIJING)
    except (ValueError, OverflowError):
        pass
    raise ValueError("请选择已公布截止时间的会议节点")


def details(event, watch_id, lead_seconds):
    official = instant(event.get("deadline"))
    due = official - timedelta(seconds=lead_seconds)
    title = f"投稿 · {event['title']} {event['year']} · {event['label']}"
    if event.get("round_label") and event["round_label"] != "手动设置":
        title += " · " + event["round_label"]
    return {
        "title": title, "date": due.date().isoformat(),
        "submission": {
            "watch_id": watch_id, "website": conferences.safe_url(event.get("website")),
            "official": official.isoformat(), "due": due.isoformat(), "lead_seconds": lead_seconds,
        },
    }


def assign(conn, user, body, catalog, now):
    if not finance.can_manage_group(user):
        raise PermissionError("仅课题组管理人员可指派投稿")
    watch_id = conferences.short_text(body.get("watch_id"), "会议节点", 150, True)
    group = user["group_id"]
    row = conn.execute("SELECT * FROM records WHERE collection='conference_watches' AND id=? AND group_id=?",
                       (watch_id, group)).fetchone()
    if not row:
        raise LookupError("会议节点不存在")
    watch = json.loads(row["data_json"])
    if not conferences.can_edit(watch, row["owner_id"], user):
        raise PermissionError("无权指派该会议的投稿")
    event = watch["snapshot"]
    if watch.get("mode") == "auto":
        event = conferences.find_event(catalog, watch["event_id"]) or event
    if (body.get("expected_deadline") != event.get("deadline") or
            body.get("expected_event_id", "") != watch.get("event_id", "") or
            body.get("expected_title") != event.get("title")):
        raise RuntimeError("会议节点已变化，请刷新后重新指派")
    official = instant(event.get("deadline"))
    due = instant(body.get("due") or event.get("deadline"))
    if not now < due <= official:
        raise ValueError("内部截稿时间必须晚于当前时间，且不晚于会议截止时间")
    fields = details(event, watch_id, int((official - due).total_seconds()))
    note = conferences.short_text(body.get("note", ""), "投稿要求", 1000)
    ids = body.get("assignee_ids")
    if not isinstance(ids, list) or not ids or any(type(uid) is not int or not 0 < uid < 2**63 for uid in ids):
        raise ValueError("请选择要指派的学生")
    students = {u["id"]: u["name"] for u in conn.execute(
        "SELECT id,name FROM users WHERE group_id=? AND active=1 AND role='student'", (group,))}
    if not set(ids) <= students.keys():
        raise ValueError("只能指派给本工作空间已启用的学生")
    assigned = {r["owner_id"] for r, _ in pending(conn, group, watch_id)}
    if assigned.intersection(ids):
        raise RuntimeError("所选学生已有该节点的未完成待办，请刷新后重试")
    groups, _ = shared_resources.member_group_lookups(shared_resources.member_entries(conn, group))
    stamp = now.isoformat()
    for uid in dict.fromkeys(ids):
        key = "t" + secrets.token_hex(12)
        item = dict(fields, id=key, note=note, owner=students[uid], assigned_by=user["name"],
                    completed=False, group=groups.get(uid) or "未分组")
        conn.execute("INSERT INTO records(id,collection,owner_id,data_json,created_at,updated_at,group_id,assigned_by_id)"
                     " VALUES(?,'todos',?,?,?,?,?,?)",
                     (key, uid, json.dumps(item, ensure_ascii=False), stamp, stamp, group, user["id"]))
    return len(set(ids))


def update_todo(conn, row, item, event):
    link = item["submission"]
    lead = link.get("lead_seconds")
    if type(lead) is not int or not 0 <= lead <= 201 * 366 * 86400:
        return False
    fields = details(event, link["watch_id"], lead)
    if all(item.get(k) == v for k, v in fields.items()):
        return False
    item.update(fields)
    conn.execute("UPDATE records SET data_json=?, updated_at=? WHERE id=?",
                 (json.dumps(item, ensure_ascii=False), conferences.timestamp(), row["id"]))
    return True


def on_edit(conn, group, watch_id, previous, updated):
    tasks = list(pending(conn, group, watch_id))
    if not tasks:
        return
    if (previous.get("mode"), previous.get("event_id")) != (updated["mode"], updated["event_id"]):
        raise ValueError("该节点仍有投稿待办，请另行添加不同的会议或轮次")
    # Catalog sync handles auto events. The saved snapshot can be older than a known extension.
    if updated["mode"] == "manual":
        for row, item in tasks:
            update_todo(conn, row, item, updated["snapshot"])


def automatic(conn):
    watches = {}
    for row, item in pending(conn):
        watch_id = item["submission"].get("watch_id")
        if not isinstance(watch_id, str):
            continue
        key = (row["group_id"], watch_id)
        if key not in watches:
            watch = conn.execute("SELECT data_json FROM records WHERE group_id=? AND id=? AND collection='conference_watches'",
                                 key).fetchone()
            watches[key] = json.loads(watch[0]) if watch else {}
        if watches[key].get("mode") == "auto":
            yield watches[key], row, item


def sync(conn, catalog):
    # Keep the last known dates during an outage, a removed round or a TBD.
    if not catalog.get("editions"):
        return False
    changed = False
    events = {}
    for watch, row, item in automatic(conn):
        key = watch["event_id"]
        if key not in events:
            events[key] = conferences.find_event(catalog, key)
        event = events[key]
        if event and event.get("deadline"):
            changed |= update_todo(conn, row, item, event)
    return changed
