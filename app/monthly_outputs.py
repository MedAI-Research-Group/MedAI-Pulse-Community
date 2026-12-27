"""Monthly output confirmations, scoped by workspace, student and Beijing month."""
import calendar
import json
import secrets
from datetime import datetime

import output_workflow as workflow

import report_schedule
import shared_resources


OPEN_DAY = 25


def opens(month):
    return f"{month}-{OPEN_DAY:02}"


def now():
    return datetime.now(report_schedule.BEIJING)


def shift(month, offset):
    year, number = map(int, month.split("-"))
    year, index = divmod(year * 12 + number - 1 + offset, 12)
    return f"{year:04}-{index + 1:02}"


def deadline(month):
    return f"{month}-{calendar.monthrange(*map(int, month.split('-')))[1]}"


def ensure_schema(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS monthly_outputs (
        group_id INTEGER NOT NULL, student_id INTEGER NOT NULL, month TEXT NOT NULL,
        name TEXT NOT NULL, subgroup TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}',
        submitted TEXT NOT NULL DEFAULT '', reminded TEXT NOT NULL DEFAULT '',
        PRIMARY KEY(group_id,student_id,month))""")
    conn.execute("""CREATE TABLE IF NOT EXISTS monthly_periods (
        group_id INTEGER PRIMARY KEY, month TEXT NOT NULL)""")
    conn.execute("INSERT OR IGNORE INTO monthly_periods SELECT id, ? FROM research_groups",
                 (now().strftime("%Y-%m"),))


def before_change(conn, group):
    """Close previous months before a mutation can change their roster or outputs."""
    clock = now()
    row = conn.execute("SELECT month FROM monthly_periods WHERE group_id=?", (group,)).fetchone()
    if not row or row[0] < clock.strftime("%Y-%m"):
        conn.execute("BEGIN IMMEDIATE")
        sync(conn, group, clock, include_outputs=False)


def sync(conn, group, clock, *, include_outputs=True):
    current = clock.strftime("%Y-%m")
    saved = conn.execute("SELECT month FROM monthly_periods WHERE group_id=?", (group,)).fetchone()
    month = saved[0] if saved else current
    if month < current or clock.day >= OPEN_DAY:
        groups = shared_resources.member_groups(shared_resources.member_entries(conn, group))
        students = conn.execute("SELECT id,name,created_at FROM users WHERE group_id=? AND active=1 AND role='student'",
                                (group,)).fetchall()
        while month < current or (month == current and clock.day >= OPEN_DAY):
            existing = {row["student_id"]: row for row in conn.execute(
                "SELECT student_id,name,subgroup,submitted FROM monthly_outputs WHERE group_id=? AND month=?",
                (group, month))}
            for student in students:
                uid = student["id"]
                old = existing.get(uid)
                subgroup = groups.get(uid, "")
                if old:
                    if not old["submitted"] and (old["name"], old["subgroup"]) != (student["name"], subgroup):
                        conn.execute("""UPDATE monthly_outputs SET name=?,subgroup=?
                            WHERE group_id=? AND student_id=? AND month=? AND submitted=''""",
                            (student["name"], subgroup, group, uid, month))
                elif local_month(student["created_at"]) <= month:
                    conn.execute("""INSERT OR IGNORE INTO monthly_outputs(group_id,student_id,month,name,subgroup)
                        VALUES(?,?,?,?,?)""", (group, uid, month, student["name"], subgroup))
            if month < current:
                conn.execute("""DELETE FROM monthly_outputs WHERE group_id=? AND month=? AND submitted=''
                    AND student_id NOT IN (SELECT id FROM users WHERE group_id=? AND active=1 AND role='student')""",
                    (group, month, group))
            if include_outputs or month < current:
                refresh(conn, group, month)
            month = shift(month, 1)
    if not saved or saved[0] < current:
        conn.execute("INSERT OR REPLACE INTO monthly_periods VALUES(?,?)", (group, current))


def local_month(value):
    try:
        stamp = datetime.fromisoformat(value)
        return stamp.astimezone(report_schedule.BEIJING).strftime("%Y-%m")
    except (TypeError, ValueError):
        return ""


def monthly_event(item, month):
    for event in reversed(item["history"]):
        if not isinstance(event, dict):
            continue
        if (event.get("month") or local_month(event.get("at"))) != month:
            continue
        kind = event.get("kind")
        if kind == "progress" and event.get("from_stage") == event.get("to_stage"):
            # The archive generates a transition label even for an attachment-only entry.
            stage = event.get("to_stage")
            if not event.get("content") or event["content"] == f"{stage} → {stage}":
                continue
        if kind in ("note", "progress", "submission", "revision") or (
                kind == "edited" and event.get("from_stage") != event.get("to_stage")):
            return event
    return {}


def summary(item):
    return dict(title=item["title"], type=item["type"], stage=item["stage"],
                info=item["description"], next_action=item["next_action"])


def checklist(conn, group, month):
    by_student = {}
    for row in conn.execute("SELECT * FROM records WHERE group_id=? AND collection='outputs'", (group,)):
        item = workflow.normalize(json.loads(row["data_json"]))
        created = item.get("confirmation_month") or local_month(row["created_at"])
        if created > month:
            continue
        fresh = created == month
        event = monthly_event(item, month)
        if not fresh and item["stage"] in workflow.COMPLETED and not event:
            continue
        entry = summary(item)
        entry.update(id=row["id"], info=event.get("content") or (entry["info"] if fresh else ""))
        student = by_student.setdefault(row["owner_id"], {"works": [], "added": []})
        student["added" if fresh else "works"].append(entry)
    return by_student


def refresh(conn, group, month):
    items = checklist(conn, group, month)
    for row in conn.execute("SELECT * FROM monthly_outputs WHERE group_id=? AND month=? AND submitted=''",
                            (group, month)).fetchall():
        data = json.loads(row["data"])
        data.update(items.get(row["student_id"], {"works": [], "added": []}))
        payload = json.dumps(data, ensure_ascii=False)
        if payload != row["data"]:
            conn.execute("UPDATE monthly_outputs SET data=? WHERE group_id=? AND student_id=? AND month=?",
                         (payload, group, row["student_id"], month))


def status(row, data):
    if row["submitted"]:
        active = any(work["stage"] not in workflow.COMPLETED for work in data["works"])
        return "已确认" if active or data["added"] else "已确认无新增"
    return "部分更新" if data.get("answer") or data.get("added") or any(w["info"] for w in data["works"]) else "未确认"


def follow_up(records, month, current):
    def label(period):
        row = records.get(period)
        return status(row, json.loads(row["data"])) if row else "无记录"

    history = [dict(month=m, status=label(m)) for m in (month, shift(month, -1), shift(month, -2))]
    end = shift(month, -1) if month == current and not records[month]["submitted"] else month
    cursor = end
    count = 0
    while label(cursor) == "已确认无新增":
        count += 1
        cursor = shift(cursor, -1)
    return dict(history=history, streak=count, since=shift(cursor, 1) if count else "", until=end,
                level="red" if count >= 5 else "yellow" if count >= 3 else "")


def page(conn, user, month, clock):
    current = clock.strftime("%Y-%m")
    group = user["group_id"]
    teacher = user["role"] == "teacher"
    history = {}
    months = {current}
    for row in conn.execute("""SELECT * FROM monthly_outputs WHERE group_id=? AND (? OR student_id=?)
                              AND (month<>? OR submitted<>'' OR student_id IN
                                   (SELECT id FROM users WHERE group_id=? AND active=1 AND role='student'))
                              ORDER BY month DESC, name""", (group, teacher, user["id"], current, group)):
        months.add(row["month"])
        history.setdefault(row["student_id"], {})[row["month"]] = row
    if month not in months:
        raise ValueError("没有该月的确认记录")
    rows = []
    for uid, records in history.items():
        row = records.get(month)
        if row is None:
            continue
        data = json.loads(row["data"])
        data.setdefault("drafts", [])
        label = status(row, data)
        if teacher:
            data["drafts"] = []
        rows.append(dict(id=uid, name=row["name"], group=row["subgroup"], status=label,
                         submitted=row["submitted"], reminded=row["reminded"], late=row["submitted"][:7] > month,
                         overdue=not row["submitted"] and month < current,
                         **(follow_up(records, month, current) if teacher else {}), **data))
    return dict(current=current, month=month, months=sorted(months, reverse=True), rows=rows,
                deadline=deadline(month), opens=opens(month), open=month < current or clock.day >= OPEN_DAY)


def prepare_new(draft, user, row, stamp):
    if not isinstance(draft, dict):
        raise ValueError("请检查新增成果")
    info = workflow.text(draft.get("info"), "本月进展", 6000, True)
    fields = {key: draft.get(key) for key in ("title", "type", "stage")}
    fields.update(description=info, next_action=draft.get("next_action", ""), year=int(row["month"][:4]),
                  responsible=user["name"], group=row["subgroup"])
    return workflow.prepare(fields, None, user, stamp)


def register(conn, user, item, month, stamp):
    uid = "o" + secrets.token_hex(12)
    item.update(id=uid, confirmation_month=month, submitted_by=user["name"])
    conn.execute("""INSERT INTO records(id,collection,owner_id,data_json,created_at,updated_at,group_id)
                    VALUES(?, 'outputs', ?, ?, ?, ?, ?)""",
                 (uid, user["id"], json.dumps(item, ensure_ascii=False), stamp, stamp, user["group_id"]))
    return dict(id=uid, **summary(item))


def progress(conn, user, month, data, body, stamp):
    entry = next((w for w in data["works"] if w["id"] == body.get("id")), None)
    if not entry:
        raise PermissionError("只能更新本人当月的成果")
    if entry["info"]:
        return
    mode = body.get("mode")
    info = workflow.text(body.get("info"), "进展或原因", 5000, True)
    activity = {"kind": "note"}
    if mode == "有新进展":
        if body.get("stage") not in workflow.workflow(entry["type"])["stages"]:
            raise ValueError("请选择对应阶段")
        entry["stage"] = body["stage"]
        entry["next_action"] = workflow.text(body.get("next_action"), "下一步计划", 1000, True)
        if month == stamp[:7]:
            activity.update(kind="progress", stage=entry["stage"], next_action=entry["next_action"])
        else:
            info += f"（阶段：{entry['stage']}，下一步：{entry['next_action']}）"
    elif mode == "暂停推进":
        resume = workflow.date_value(body.get("resume"), "预计恢复时间")
        if not resume:
            raise ValueError("请填写预计恢复时间")
        info += f"（预计恢复 {resume}）"
    elif mode != "暂无变化":
        raise ValueError("请选择进展类型")
    entry["info"] = activity["content"] = f"{month} {mode}：{info}"
    # A late confirmation records a note without reverting a newer stage or plan.
    record = conn.execute("""SELECT data_json FROM records WHERE collection='outputs' AND id=?
                             AND group_id=? AND owner_id=?""",
                          (entry["id"], user["group_id"], user["id"])).fetchone()
    if record:
        item = workflow.apply_activity(json.loads(record[0]), activity, user, stamp)
        item["history"][-1]["month"] = month
        conn.execute("UPDATE records SET data_json=?,updated_at=? WHERE id=?",
                     (json.dumps(item, ensure_ascii=False), stamp, entry["id"]))


def pending(conn, user, clock):
    if user["role"] != "student":
        return []
    sync(conn, user["group_id"], clock.astimezone(report_schedule.BEIJING), include_outputs=False)
    return [dict(month=row["month"], deadline=deadline(row["month"]), opens=opens(row["month"]), group=row["subgroup"],
                 reminded=row["reminded"]) for row in conn.execute(
        """SELECT month,subgroup,reminded FROM monthly_outputs WHERE group_id=? AND student_id=?
           AND submitted='' ORDER BY month""", (user["group_id"], user["id"]))]


def remind(conn, user, month, ids, clock):
    if user["role"] != "teacher" or month != clock.strftime("%Y-%m") or clock.day < OPEN_DAY:
        raise PermissionError("仅老师可以催办当前开放月份")
    if not isinstance(ids, list) or not all(type(uid) is int and 0 < uid < 2**63 for uid in ids):
        raise ValueError("请选择要提醒的学生")
    result = conn.executemany("""UPDATE monthly_outputs SET reminded=?
        WHERE group_id=? AND month=? AND student_id=? AND submitted='' AND reminded=''
        AND student_id IN (SELECT id FROM users WHERE group_id=? AND active=1 AND role='student')""",
        [(clock.isoformat(), user["group_id"], month, uid, user["group_id"]) for uid in set(ids)])
    return result.rowcount


def write(conn, user, month, body, clock):
    if body.get("action") == "remind":
        return remind(conn, user, month, body.get("ids"), clock)
    if user["role"] != "student":
        raise PermissionError("请由学生本人确认")
    key = (user["group_id"], user["id"], month)
    row = conn.execute("SELECT * FROM monthly_outputs WHERE group_id=? AND student_id=? AND month=?", key).fetchone()
    if not row:
        raise PermissionError("该月未开放或无需确认")
    if row["submitted"]:
        if body.get("action") != "submit":
            raise ValueError("该月已经确认，请刷新查看")
        return
    stamp = clock.isoformat()
    data = json.loads(row["data"])
    action = body.get("action")
    if action == "progress":
        progress(conn, user, month, data, body, stamp)
        conn.execute("UPDATE monthly_outputs SET data=? WHERE group_id=? AND student_id=? AND month=?",
                     (json.dumps(data, ensure_ascii=False), *key))
        return
    if action not in ("save", "submit"):
        raise ValueError("无效操作")
    answer = body.get("answer")
    drafts = body.get("drafts", [])
    if answer not in ("yes", "no") or not isinstance(drafts, list) or (answer == "no" and drafts):
        raise ValueError("请确认本月新增情况")
    prepared = [prepare_new(d, user, row, stamp) for d in drafts]
    data.update(answer=answer, drafts=[summary(d) for d in prepared])
    if action == "submit":
        if any(not w["info"] for w in data["works"]):
            raise ValueError("请先核对所有进行中的成果")
        if answer == "yes" and not prepared:
            raise ValueError("请至少登记一项新成果")
        data["added"].extend(register(conn, user, item, month, stamp) for item in prepared)
        data["drafts"] = []
    conn.execute("UPDATE monthly_outputs SET submitted=?,data=? WHERE group_id=? AND student_id=? AND month=?",
                 (stamp if action == "submit" else "", json.dumps(data, ensure_ascii=False), *key))


def overdue(conn, user):
    clock = now()
    return [task["month"] for task in pending(conn, user, clock) if task["month"] < clock.strftime("%Y-%m")]


def require_confirmed(conn, user):
    missing = overdue(conn, user)
    if missing:
        raise PermissionError("请先补交成果月度确认（" + "、".join(missing) + "），周报仍可保存草稿")
