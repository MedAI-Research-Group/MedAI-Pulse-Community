"""Personal actions, deadline notices and calendar-based dashboard statistics."""
from datetime import date, datetime, time, timedelta, timezone
from collections import Counter, defaultdict
import hashlib
import json

import finance
import output_workflow
import report_feedback
import report_schedule
import shared_resources

BEIJING = timezone(timedelta(hours=8))
PROJECT_STATES = {"进行中", "已完成", "已暂停"}


def instant(value, end_of_day=True):
    try:
        if len(str(value)) == 10:
            return datetime.combine(date.fromisoformat(value), time.max if end_of_day else time.min, BEIJING)
        result = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return result if result.tzinfo else result.replace(tzinfo=BEIJING)
    except (TypeError, ValueError):
        return None


def project_status(item):
    if item.get("status") == "已暂停":
        return item["status"]
    try:
        if float(item.get("progress", 0)) >= 100:
            return "已完成"
    except (ValueError, TypeError):
        pass
    return item["status"] if item.get("status") in PROJECT_STATES else "进行中"


def todo_access(row, user):
    mine = row["owner_id"] == user["id"]
    assigner = row["assigned_by_id"]
    can_manage = (mine and assigner is None) or (finance.can_manage_group(user) and assigner == user["id"])
    return mine, can_manage


def report_roster(state):
    """Use account IDs for submissions; names only link unambiguous legacy profiles."""
    accounts = [user for user in state.get("accounts", []) if user["role"] == "student"]
    student_ids = {user["id"] for user in accounts}
    names = Counter(user["name"].strip() for user in accounts)
    linked = defaultdict(list)
    by_name = defaultdict(list)
    for member in state["members"]:
        if member.get("user_id") in student_ids:
            linked[member["user_id"]].append(member)
        by_name[str(member.get("name") or "").strip()].append(member)
    roster = []
    for user in accounts:
        if not user["active"]:
            continue
        name = user["name"].strip()
        profiles = linked[user["id"]]
        if (not profiles and name and names[name] == 1 and len(by_name[name]) == 1
                and by_name[name][0].get("user_id") not in student_ids):
            profiles = by_name[name]
        active = [member for member in profiles if member.get("status") == "在岗"]
        if not active:
            continue
        groups = {str(member.get("group") or "").strip() for member in active}
        joined = instant(active[0].get("joined"), False)
        created = instant(user.get("created_at"), False)
        since = max(filter(None, (joined, created)), default=None)
        roster.append({"id": user["id"], "name": name, "group": next(iter(groups)) if len(groups) == 1 else "",
                       "since": since.isoformat() if since else None})
    return roster


def dashboard(state, now):
    local = now.astimezone(BEIJING)
    monday = local.date() - timedelta(days=local.weekday())
    weeks = []
    for offset in range(7, -1, -1):
        start = monday - timedelta(weeks=offset)
        iso = start.isocalendar()
        weeks.append({"start": start.isoformat(), "end": (start + timedelta(days=6)).isoformat(),
                      "label": start.strftime("%m/%d"), "title": f"{iso.year} 年第 {iso.week} 周", "count": 0})
    undated = 0
    for report in state.get("reports", []):
        submitted = instant(report.get("submitted_at") or report.get("created_at"), False)
        if not submitted:
            undated += 1
            continue
        day = submitted.astimezone(BEIJING).date().isoformat()
        if submitted <= now:
            for week in weeks:
                if week["start"] <= day <= week["end"]:
                    week["count"] += 1
    projects = {status: 0 for status in ("进行中", "已完成", "已暂停")}
    for item in state.get("projects", []):
        projects[project_status(item)] += 1
    outputs = state.get("outputs", [])
    output_member_groups = state.get("output_member_groups", {})
    def breakdown(values):
        counts = {}
        for value in values:
            key = str(value or "未设置")
            counts[key] = counts.get(key, 0) + 1
        return counts
    submissions = {}
    if state.get("user", {}).get("role") == "teacher" and state.get("report_schedule"):
        submissions = {"report_roster": report_roster(state),
                       "report_periods": list(report_schedule.opened_periods(state["report_schedule"]))}
    return {**submissions, "year": local.year, "weeks": weeks, "undated_reports": undated, "projects": projects,
            "outputs_this_year": sum(str(item.get("year")) == str(local.year) for item in outputs),
            "output_types": breakdown(item.get("type") for item in outputs),
            "output_stages": breakdown(item.get("stage") for item in outputs),
            "output_groups": breakdown(
                str(item.get("group") or "").strip() or output_member_groups.get(item.get("id"))
                for item in outputs
            )}


def collect(conn, user, now, conference_events=None, *, monthly=()):
    """No network calls. Always re-derive visibility and actions from current records."""
    users = [dict(row) for row in conn.execute("SELECT id,name FROM users WHERE (group_id=? OR id=?) AND active=1", (user["group_id"], user["id"]))]
    names_by_id = {account["id"]: account["name"] for account in users}
    groups_by_user, groups_by_name = shared_resources.member_group_lookups(
        shared_resources.member_entries(conn, user["group_id"]))
    names = {}
    for account in users:
        names.setdefault(account["name"], []).append(account["id"])
    def assigned(name):
        return names.get(str(name or "").strip()) == [user["id"]]
    teacher = user["role"] == "teacher"
    group_manager = finance.can_manage_group(user)
    items = []
    activity_by_key = {}
    review_config = None

    def unread_reply(item):
        return bool(item.get("student_reply") and item.get("teacher_seen_reply") is False)

    def add(row, item, category, title, assignee="", deadline="", *, mine=False, task_id="", complete=False, postpone=True, context="", completed=False, key_prefix=None, report_action=None):
        source = row["collection"]
        manager = teacher if source == "reports" else group_manager
        if not mine and not manager:
            return
        key = f"{key_prefix or source}:{row['id']}" + (f":{task_id}" if task_id else "")
        target = next((task for task in item.get("tasks", []) if task.get("id") == task_id), item)
        history = target.get("schedule_history", [])
        result = {"key": key, "source": source, "record_id": row["id"], "task_id": task_id,
                  "category": category, "title": str(title), "assignee": str(assignee or "未指定"),
                  "group": str(item.get("group") or "未分组"), "deadline": str(deadline or ""),
                  "context": context, "mine": mine, "can_complete": complete and not completed and (mine or manager),
                  "can_postpone": postpone and not completed and (mine or manager), "official": False, "history": history}
        if completed:
            result["completed"] = True
        due = None if completed else instant(deadline)
        result["overdue"] = bool(due and due < now)
        result["days_left"] = (due.astimezone(BEIJING).date() - now.astimezone(BEIJING).date()).days if due else None
        result["notice"] = None
        if due and mine:
            seconds = (due - now).total_seconds()
            days = result["days_left"]
            level = "overdue" if seconds < 0 else "today" if days == 0 else "1" if days <= 1 else "3" if days <= 3 else "7" if days <= 7 else None
            if level:
                # A changed deadline or a more urgent threshold is a new notice.
                fingerprint = hashlib.sha256(f"{key}|{deadline}|{level}".encode()).hexdigest()
                result["notice"] = {"id": fingerprint, "level": level}
        timestamps = (row["updated_at"], row["created_at"])
        if report_action:
            result["report_action"] = report_action
            timestamps += (item.get("resubmitted_at"), item.get("submitted_at"))
            if report_action == "reply":
                timestamps += (item.get("student_replied_at"),)
                # The report owns the read state, including reads from a later week's reference.
                result["notice"] = {"level": "reply", "read": False}
        else:
            timestamps += (item.get("updated_at"),)
        activity_by_key[key] = max(
            (at.timestamp() for value in timestamps if (at := instant(value, end_of_day=False)) is not None),
            default=float("-inf"),
        )
        items.append(result)

    for task in monthly:
        period = task["month"]
        stamp = task["reminded"] or task["opens"]
        row = dict(collection="outputs", id="monthly-" + period, updated_at=stamp, created_at=stamp)
        prefix = "老师催办 · " if task["reminded"] else ""
        add(row, task, "成果月度确认", prefix + period + " 成果月度确认", user["name"],
            task["deadline"], mine=True, postpone=False, key_prefix="monthly:" + stamp)
        items[-1]["monthly"] = period

    for raw in conn.execute("SELECT * FROM records WHERE group_id=?", (user["group_id"],)):
        row = dict(raw)
        item = json.loads(row["data_json"])
        source = row["collection"]
        owner = row["owner_id"]
        if source == "todos":
            mine, can_manage = todo_access(row, user)
            delegated = row["assigned_by_id"] is not None
            completed = bool(item.get("completed"))
            if (mine and not completed) or (delegated and can_manage):
                submission = item.get("submission") if isinstance(item.get("submission"), dict) else {}
                add(
                    row, item, "指派待办" if delegated else "个人待办", item.get("title", "待办"),
                    names_by_id.get(owner, item.get("owner")), submission.get("due") or item.get("date"),
                    mine=mine, complete=mine, postpone=can_manage and not submission,
                    context=str(item.get("note") or "") if delegated else "", completed=completed,
                )
                if submission:
                    items[-1]["submission"] = submission
        elif source == "outputs":
            item = output_workflow.normalize(item)
            own = owner == user["id"]
            if item["stage"] not in output_workflow.COMPLETED:
                if item.get("deadline") or item.get("next_action"):
                    add(row, item, "成果返修" if item["stage"] == "返修" else "成果推进", item.get("next_action") or "推进成果", item.get("responsible"), item.get("deadline"), mine=own, context=item["title"])
            for task in item["tasks"]:
                if not task.get("done"):
                    add(row, item, "成果任务", task.get("title", "成果待办"), task.get("assignee") or item.get("responsible"), task.get("deadline"), mine=own, task_id=task["id"], complete=True, context=item["title"])
        elif source == "reports":
            item=report_feedback.normalized(item)
            own = owner == user["id"]
            member, week = str(item.get("member") or "").strip(), item.get("week", "")
            item["group"] = groups_by_user.get(owner, groups_by_name.get(member, ""))
            review_due = ""
            if teacher and item["status"] == "待批阅":
                if review_config is None:
                    review_config = report_schedule.load_config(conn, user["group_id"])
                review_due = report_schedule.review_deadline(item.get("week_start"), review_config) or item.get("review_deadline", "")
            if teacher and unread_reply(item):
                add(row, item, "学生回复", f"{member} 回复了第 {week} 周的导师评语", user["name"],
                    review_due, mine=True, postpone=False, context=item["student_reply"][:120],
                    key_prefix="report_review", report_action="reply")
            elif teacher and item["status"] == "待批阅":
                summary = str(item.get("summary") or "").strip()
                tasks = item.get("task_progress")
                if not summary and isinstance(tasks, list):
                    summary = "；".join(str(task["title"]) for task in tasks
                                       if isinstance(task, dict) and task.get("title"))
                resubmitted = item.get("resubmitted_at")
                title = f"{member} 重新提交了第 {week} 周周报" if resubmitted else f"批阅 {member} 的第 {week} 周周报"
                add(row, item, "周报复审" if resubmitted else "周报批阅", title, user["name"],
                    review_due, mine=True, postpone=False, context=summary[:120],
                    key_prefix="report_review", report_action="resubmission" if resubmitted else "review")
            if (teacher or own) and item["revision_requested"]:
                add(row, item, "周报修改", f"修改第 {item.get('week', '')} 周周报", item.get("member"), item["revision_due_at"], mine=own, postpone=teacher, context=item.get("comment", "")[:120], key_prefix="report_revision")
            elif own and item.get("feedback_published_at") and not item.get("feedback_seen_at"):
                add(row, item, "周报反馈", f"查看第 {item.get('week', '')} 周导师反馈", user["name"], mine=True, postpone=False, key_prefix="report_feedback")
        elif source == "projects" and project_status(item) == "进行中":
            add(row, item, "项目里程碑", item.get("milestone") or item.get("name", "推进项目"), item.get("owner"), item.get("deadline"), mine=assigned(item.get("owner")), context=item.get("name", ""), postpone=group_manager)
        elif source == "events" and item.get("type") != "开放预约" and item.get("status") not in {"已完成", "已取消"}:
            due = f"{item.get('date')}T{item.get('time') or '23:59'}+08:00" if item.get("date") else ""
            future = instant(due)
            pending = item.get("status") == "待确认"
            own = (owner == user["id"] or item.get("type") in {"组会", "学术报告"}
                   or (isinstance(item.get("participant_ids"), list) and user["id"] in item["participant_ids"]))
            if pending and group_manager or not pending and future and future >= now:
                add(row, item, "讨论预约", ("确认：" if pending else "参加：") + item.get("title", "讨论预约"),
                    item.get("participants") or user["name"], due, mine=own or group_manager and (pending or item.get("type") == "appointment"),
                    postpone=False, context=item.get("location", ""))
    if finance.can_access(user):
        for raw in conn.execute("SELECT * FROM finance_records WHERE group_id=?", (user["group_id"],)):
            item = json.loads(raw["data_json"])
            if item.get("status") in {"材料准备", "退回补充"}:
                row = dict(raw) | {"collection": "finance"}
                add(row, item, "报销材料", item.get("title", "补齐报销材料"), item.get("handler"), item.get("deadline"), mine=assigned(item.get("handler")), context=item.get("materials") or item.get("note", ""))
    read = {row[0] for row in conn.execute("SELECT notice_id FROM workbench_notice_reads WHERE user_id=?", (user["id"],))}
    for item in items:
        if item["notice"] and item["notice"].get("id"):
            item["notice"]["read"] = item["notice"]["id"] in read

    def sort_key(item):
        key = item["key"]
        recent = (-activity_by_key[key], key)
        deadline = item["deadline"]
        if item.get("completed", False):
            return True, *recent
        if item["overdue"]:
            return False, 0, deadline or "9999", *recent
        if item.get("report_action"):
            return False, 1, *recent
        if deadline:
            return False, 2, deadline, *recent
        return False, 3, *recent

    items.sort(key=sort_key)
    mine = [item for item in items if item["mine"]]
    return {"items": items, "server_now": now.isoformat(), "can_team": group_manager,
            "counts": {"mine": len(mine), "overdue": sum(item["overdue"] for item in mine),
                       "soon": sum(not item["overdue"] and item["days_left"] is not None and 0 <= item["days_left"] <= 7 for item in mine),
                       "unread": sum(bool(item["notice"] and not item["notice"]["read"]) for item in mine)}}


def mutate(conn, user, body, now, events=None, *, monthly=()):
    if not isinstance(body, dict) or not isinstance(body.get("key"), str):
        raise ValueError("请选择有效的待办")
    data = collect(conn, user, now, events, monthly=monthly)
    target = next((item for item in data["items"] if item["key"] == body["key"]), None)
    if not target:
        raise LookupError("待办已处理、已删除或无权访问，请刷新后重试")
    action = body.get("action")
    if not isinstance(action, str):
        raise ValueError("请选择有效操作")
    if action == "read":
        notice = target["notice"]
        if not notice or not notice.get("id") or body.get("notice_id") != notice["id"]:
            raise ValueError("提醒已变化，请刷新后重试")
        conn.execute("INSERT OR IGNORE INTO workbench_notice_reads(user_id,notice_id,read_at) VALUES(?,?,?)", (user["id"], notice["id"], now.isoformat()))
        return
    if action not in {"complete", "postpone"} or not target["can_" + action]:
        raise PermissionError("没有权限执行此操作")
    table = "finance_records" if target["source"] == "finance" else "records"
    row = conn.execute(f"SELECT * FROM {table} WHERE id=? AND group_id=?", (target["record_id"], user["group_id"])).fetchone()
    if target["source"] == "outputs" and not finance.can_manage_group(user) and row["owner_id"] != user["id"]:
        raise PermissionError("仅课题组管理人员或成果创建者可更新过程")
    item = json.loads(row["data_json"])
    subject = next(task for task in item["tasks"] if task["id"] == target["task_id"]) if target["task_id"] else item
    if action == "complete":
        if target["task_id"]:
            item = output_workflow.apply_activity(item, {"kind": "task_done", "task_id": target["task_id"], "done": True}, user, now.isoformat())
        else:
            item["completed"] = True
    else:
        if body.get("expected_deadline") != target["deadline"]:
            raise RuntimeError("截止日期已被他人更新，请刷新后重试")
        new = output_workflow.date_value(body.get("deadline"), "新的截止日期")
        reason = output_workflow.text(body.get("reason"), "延期原因", 1000, True)
        previous_due = instant(target["deadline"])
        if not new or instant(new) < now or previous_due and instant(new) <= previous_due:
            raise ValueError("新日期需晚于原截止日期，且不能早于今天")
        change = {"at": now.isoformat(), "by": user["name"], "user_id": user["id"], "before": target["deadline"], "after": new, "reason": reason}
        subject.setdefault("schedule_history", []).append(change)
        subject["date" if target["source"] == "todos" else "deadline"] = new
        if target["source"] == "reports":
            item["revision_due_at"] = new
        elif target["source"] == "outputs":
            item.setdefault("history", []).append(output_workflow.event(user, now.isoformat(), "postponed", "延期：" + reason, task_id=target["task_id"], changes={"deadline": {"before": target["deadline"], "after": new}}))
        elif target["source"] == "finance":
            item.setdefault("history", []).append({"at": now.isoformat(), "by": user["name"], "user_id": user["id"], "action": "延期：" + reason, "changes": {"deadline": {"before": target["deadline"], "after": new}}})
            item["version"] += 1
    item["updated_at"] = now.isoformat()
    conn.execute(f"UPDATE {table} SET data_json=?,updated_at=? WHERE id=? AND group_id=?", (json.dumps(item, ensure_ascii=False), now.isoformat(), target["record_id"], user["group_id"]))
