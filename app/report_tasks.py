"""Weekly task snapshots: carry unfinished work without rewriting past reports."""
from copy import deepcopy
from datetime import date, datetime, timedelta, timezone
import hashlib
import json
import re
import secrets

from output_workflow import text
import report_schedule

BEIJING = timezone(timedelta(hours=8))


def monday(value=None):
    day = date.fromisoformat(value) if value else datetime.now(BEIJING).date()
    return (day - timedelta(days=day.weekday())).isoformat()


def week_end(value):
    return (date.fromisoformat(monday(value)) + timedelta(days=6)).isoformat()


def period(item, created=""):
    if item.get("week_start"):
        return monday(item["week_start"])
    try:
        year = int(item.get("report_year") or created[:4])
        return date.fromisocalendar(year, int(item["week"]), 1).isoformat()
    except (ValueError, TypeError, KeyError):
        return ""


def account(conn, user, member_id=None):
    if user["role"] != "teacher":
        if member_id not in (None, "", str(user["id"]), user["id"]):
            raise PermissionError("只能读取自己的周报任务")
        return user
    try:
        uid = int(member_id or user["id"])
    except (TypeError, ValueError):
        raise ValueError("请选择汇报账号") from None
    if uid == user["id"]:
        import workspaces
        current = workspaces.fresh_user(conn, user)
        if not current:
            raise PermissionError("汇报账号不属于本空间或已停用")
        return current
    row = conn.execute("SELECT * FROM users WHERE id=? AND group_id=? AND active=1", (uid, user["group_id"])).fetchone()
    if not row:
        raise PermissionError("汇报账号不属于本课题组或已停用")
    return dict(row)


def lines(value):
    return [clean for line in str(value or "").splitlines() if (clean := re.sub(r"^\s*(?:[-*•]|\d+[.、)）])\s*", "", line).strip())]


def continuation_key(title):
    """Match explicit repeats of an unfinished task, including '继续…' plans."""
    return re.sub(r"^(?:继续\s*)+", "", title.strip()) or title.strip()


def draft(conn, user, week_start=None, member_id=None):
    config = report_schedule.load_config(conn, user["group_id"])
    if user["role"] == "teacher" and week_start:
        current = report_schedule.window(config=config)
        start = monday(week_start)
    else:
        current = report_schedule.selection(week_start, config=config)
        start = current["week_start"]
    member = account(conn, user, member_id)
    previous = []
    existing_id = ""
    for row in conn.execute("SELECT * FROM records WHERE collection='reports' AND group_id=? AND owner_id=? ORDER BY updated_at DESC,id DESC", (user["group_id"], member["id"])):
        item = json.loads(row["data_json"])
        item["id"] = row["id"]
        week = period(item, row["created_at"])
        if week == start:
            existing_id = row["id"]
        elif week and week < start:
            previous.append((week, row["updated_at"], item))
    source_week, source = "", None
    if previous:
        source_week, _, source = max(previous, key=lambda entry: (entry[0],entry[1],entry[2]["id"]))
    carried = []
    if source:
        for task in source.get("task_progress", []):
            if task.get("progress", 0) < 100:
                carried.append({"id": task["id"], "title": task["title"], "previous_progress": task["progress"],
                                "origin_report_id": task.get("origin_report_id") or source["id"], "source": "未完成结转"})
        planned = source.get("next_tasks")
        if not isinstance(planned, list):
            planned = [{"id": "legacy-"+hashlib.sha256(f"{source['id']}:{i}:{title}".encode()).hexdigest()[:20], "title": title} for i,title in enumerate(lines(source.get("next")))]
        ids = {task["id"] for task in carried}
        # Older reports may include a manually repeated plan with a different ID.
        continuing = {continuation_key(task["title"]) for task in carried}
        for task in planned:
            if task["id"] not in ids and continuation_key(task["title"]) not in continuing:
                carried.append({"id":task["id"], "title":task["title"], "previous_progress":0,
                                "origin_report_id":source["id"], "source":"上期下周计划"})
                ids.add(task["id"])
    fingerprint = hashlib.sha256(json.dumps([source["id"] if source else "", carried],ensure_ascii=False,sort_keys=True).encode()).hexdigest()
    year, week_number = report_schedule.number(start)
    return {"week_start":start, "week_end":week_end(start), "week":week_number, "report_year":year, "submission_window":current, "member":member["name"], "member_user_id":member["id"],
            "source_report_id":source["id"] if source else "", "source_week_start":source_week,
            "source_week_end":week_end(source_week) if source_week else "",
            "source_version":fingerprint, "task_progress":carried, "next_tasks":[], "existing_id":existing_id,
            "gap":bool(source_week and (date.fromisoformat(start)-date.fromisoformat(source_week)).days>7)}


def prepare(conn, body, existing, owner_id, user):
    """New UI opts into calendar periods; old API/backup formats remain readable."""
    if not body.get("week_start") and not existing:
        raise ValueError("请重新打开本周周报，使用系统生成的周次提交")
    structured = bool(body.get("week_start") or existing and existing.get("week_start"))
    if not structured:
        # Do not allow orphan task data on an unversioned legacy report.
        return {key:value for key,value in body.items() if key not in {"task_progress","next_tasks","source_version","source_report_id","source_week_start","member_user_id","report_year"}}
    body = deepcopy(body)
    start = monday(body.get("week_start") or existing["week_start"])
    if existing:
        if existing.get("week_start") and start != existing["week_start"] or body.get("member_user_id",owner_id) != owner_id:
            raise ValueError("已提交周报的周次和汇报账号不可更改")
        if "task_progress" not in body and "next_tasks" not in body:
            # A feedback or text-only edit must never rewrite the stored task snapshots.
            for field in ("week_start", "week", "report_year", "member", "member_user_id", "next",
                          "source_report_id", "source_week_start", "source_version"):
                body.pop(field, None)
            if "summary" in body:
                body["summary"] = text(body["summary"], "本周补充进展", 6000)
                if not body["summary"] and not existing.get("task_progress"):
                    raise ValueError("请至少添加一行本周进展")
            return body
        source = existing
    else:
        source = draft(conn,user,start,owner_id)
        if source["existing_id"]:
            raise RuntimeError("该账号本周已有周报，请编辑已有周报")
        if body.get("source_version") != source["source_version"]:
            raise RuntimeError("上期任务已变化，请重新打开本周周报后填写")
    expected = source.get("task_progress", [])
    supplied = body.get("task_progress", existing.get("task_progress", []) if existing else [])
    if not isinstance(supplied, list) or any(not isinstance(task,dict) for task in supplied):
        raise ValueError("本周进展完成情况格式不正确")
    expected_ids={task["id"] for task in expected}
    known=[task for task in supplied if task.get("id")]
    if len({task["id"] for task in known})!=len(known) or not expected_ids.issubset({task["id"] for task in known}) or any(task["id"] not in expected_ids for task in known):
        raise ValueError("不能遗漏结转任务或引用其他任务；新增任务请新增一行")
    # Unsubmitted current-week rows have no ID. IDs are assigned by the server.
    tasks={task["id"]:task for task in expected}
    progress=[]
    for update in supplied:
        task=tasks.get(update.get("id"))
        if task is None:
            task={"id":"rt"+secrets.token_hex(10),"title":text(update.get("title",""),"任务名称",500,True),"previous_progress":0,"source":"本周新增","origin_report_id":""}
        value=update.get("progress")
        status=update.get("status")
        if status is None: # Older API format remains readable; UI always supplies a status.
            if type(value) is not int or not 0<=value<=100:
                raise ValueError("每项任务都需填写 0–100 的整数完成度")
            status="已完成" if value==100 else "未开始" if value==0 else "进行中"
        if status not in {"未开始","进行中","已完成"}:
            raise ValueError("请选择未开始、进行中或已完成")
        if status=="进行中" and (type(value) is not int or not 1<=value<=99):
            raise ValueError("进行中的任务请填写 1–99 的整数完成度")
        value=100 if status=="已完成" else 0 if status=="未开始" else value
        images=update.get("images",task.get("images",[]))
        if not isinstance(images,list) or len(images)>10 or any(not isinstance(image,dict) or not str(image.get("mime_type","")).startswith("image/") for image in images):
            raise ValueError("每项任务最多上传 10 张成果图片")
        if status=="已完成" and not images and not (existing and task.get("progress")==100 and "status" not in task):
            raise ValueError("已完成任务必须上传成果图片："+task["title"])
        snapshot = {key: deepcopy(item) for key, item in task.items()
                    if key not in {"progress", "note", "status", "images", "continuation_note"}}
        snapshot.update(progress=value, status=status, images=images,
                        note=text(update.get("note", ""), "详细进展", 2000))
        if value < 100:
            arrangement = text(update.get("continuation_note", task.get("continuation_note", "")), "下周具体安排", 2000)
            if arrangement:
                snapshot["continuation_note"] = arrangement
        progress.append(snapshot)
    plans=body.get("next_tasks", existing.get("next_tasks", []) if existing else [])
    if not isinstance(plans,list) or len(plans)>100 or any(not isinstance(task,dict) for task in plans):
        raise ValueError("下周任务最多 100 项")
    old_plans={task["id"]:task for task in existing.get("next_tasks",[])} if existing else {}
    continuing = {continuation_key(task["title"]) for task in progress if task["progress"] < 100}
    next_tasks=[]
    for task in plans:
        title=text(task.get("title",""),"下周任务",500,True)
        old=old_plans.get(task.get("id"))
        if continuation_key(title) in continuing and not (old and old["title"] == title):
            raise ValueError(f"「{title}」已自动延续，无需重复添加")
        tid=old["id"] if old and old["title"]==title else "rt"+secrets.token_hex(10)
        if tid in {task["id"] for task in next_tasks}:
            raise ValueError("下周任务不能重复引用同一任务")
        next_tasks.append({"id":tid,"title":title})
    # Older history is a snapshot; a later report blocks task changes in its source.
    if existing and (progress!=existing.get("task_progress",[]) or next_tasks!=existing.get("next_tasks",[])):
        for row in conn.execute("SELECT data_json FROM records WHERE collection='reports' AND group_id=? AND owner_id=? AND id<>?",(user["group_id"],owner_id,existing["id"])):
            following=json.loads(row[0])
            if following.get("source_report_id")==existing["id"]:
                raise RuntimeError("该周任务已结转到后续周报，历史任务完成度和计划已锁定；请在最新周报中更新")
    if existing:
        year, week_number = existing.get("report_year"), existing["week"]
    else:
        year, week_number = report_schedule.number(start)
    body["week_numbering"] = existing.get("week_numbering", "") if existing else report_schedule.NUMBERING
    body.update({"week_start":start,"week":week_number,"report_year":year,"member":source["member"],"member_user_id":owner_id,
                 "source_report_id":source.get("source_report_id",""),"source_week_start":source.get("source_week_start",""),
                 "source_version":source.get("source_version",""),"task_progress":progress,"next_tasks":next_tasks,
                 "next":"\n".join(task["title"] for task in next_tasks)})
    supplementary=text(body.get("summary",existing.get("summary","") if existing else ""),"本周补充进展",6000)
    if not supplementary and not progress:
        raise ValueError("请至少添加一行本周进展")
    body["summary"]=supplementary
    return body
