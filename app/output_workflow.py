"""Outcome workflow rules shared by the API and browser (standard library only)."""
from copy import deepcopy
from datetime import date
import secrets


WORKFLOWS = {
    "论文": {
        "stages": ["选题", "实验与分析", "撰写", "导师审阅", "待投稿", "已投稿", "审稿中", "返修", "录用", "发表", "拒稿", "已撤稿"],
        "fields": [["corresponding_author", "通讯作者", "text"], ["version", "当前稿件版本", "text"], ["doi", "DOI", "text"]],
        "authors_label": "作者顺序",
    },
    "专利": {
        "stages": ["构思", "技术交底", "材料撰写", "内部审核", "提交申请", "受理", "审查/补正", "授权", "已结束"],
        "fields": [["applicant", "申请人", "text"], ["patent_type", "专利类型", "text"], ["agent", "代理机构 / 联系人", "text"], ["application_number", "申请号", "text"], ["application_date", "申请日期", "date"]],
        "authors_label": "发明人顺序",
    },
    "软著": {
        "stages": ["开发中", "材料准备", "内部审核", "提交登记", "受理", "补正", "登记完成", "已结束"],
        "fields": [["version", "软件版本", "text"], ["copyright_holder", "著作权人", "text"], ["developed_at", "开发完成日期", "date"], ["registration_number", "登记号", "text"]],
        "authors_label": "开发成员",
    },
}
OTHER_WORKFLOW = {"stages": ["准备中", "进行中", "已完成", "已结束"], "fields": [], "authors_label": "作者 / 贡献者"}
COMPLETED = {"发表", "授权", "登记完成", "已完成", "已结束", "已撤稿"}
COMMON_FIELDS = {"title": 300, "responsible": 100, "group": 40, "authors": 1000, "participants": 1000, "project": 300, "venue": 300, "next_action": 1000, "description": 6000, "url": 1500}
FIELD_LABELS = {"title":"成果名称", "responsible":"负责人", "group":"所属小组", "authors":"作者 / 发明人", "participants":"参与成员", "project":"关联项目", "venue":"目标期刊 / 平台", "next_action":"下一步", "description":"成果说明", "url":"链接"}


def canonical_type(value):
    return "软著" if value in {"软件", "软件著作权"} else value


def workflow(kind):
    return WORKFLOWS.get(kind, OTHER_WORKFLOW)


def normalize(item):
    result = deepcopy(item)
    result["type"] = canonical_type(str(result.get("type") or "论文"))
    stages = workflow(result["type"])["stages"]
    stage = str(result.get("stage") or result.get("status") or stages[0])
    aliases = {"已接收": "录用", "投稿中": "已投稿", "已发表": "发表", "已授权": "授权", "准备中": stages[0]}
    stage = aliases.get(stage, stage)
    if result["type"] == "软著":
        stage = {"发表":"登记完成", "授权":"登记完成", "录用":"受理", "已投稿":"提交登记"}.get(stage, stage)
    elif result["type"] == "专利":
        stage = {"发表":"授权", "录用":"受理", "已投稿":"提交申请"}.get(stage, stage)
    elif result["type"] not in WORKFLOWS and stage in {"发表", "授权", "录用", "登记完成"}:
        stage = "已完成"
    result["stage"] = stage if stage in stages else stages[0]
    result["status"] = result["stage"]
    result["responsible"] = result.get("responsible") or result.get("submitted_by") or ""
    for key in ("history", "tasks", "attachments"):
        if not isinstance(result.get(key), list):
            result[key] = []
        result[key] = [entry for entry in result[key] if isinstance(entry, dict)]
    for key in COMMON_FIELDS:
        result[key] = str(result.get(key) or "")
    if not isinstance(result.get("details"), dict):
        result["details"] = {}
    return result


def text(value, label, limit=1000, required=False):
    if not isinstance(value, str):
        raise ValueError(f"{label}需为文本")
    value = value.strip()
    if (required and not value) or len(value) > limit:
        raise ValueError(f"{label}需为{'1 至 ' if required else '不超过 '}{limit}个字符")
    return value


def date_value(value, label):
    value = text(value, label, 10)
    if value:
        try:
            if date.fromisoformat(value).isoformat() != value:
                raise ValueError
        except ValueError:
            raise ValueError(f"{label}日期格式应为 YYYY-MM-DD") from None
    return value


def event(user, timestamp, kind, content, **fields):
    return {"id": "oe" + secrets.token_hex(8), "kind": kind, "at": timestamp,
            "by": user["name"], "by_user_id": user["id"], "content": content, **fields}


def prepare(body, existing, user, timestamp):
    """Ordinary edits cannot replace history or tasks supplied by the server."""
    previous = normalize(existing) if existing else None
    kind = canonical_type(text(body.get("type", previous["type"] if previous else "论文"), "成果类型", 30, True))
    if previous and previous["type"] != kind:
        raise ValueError("已建档成果的类型不可更改，请按对应类型另建成果")
    if not previous and kind not in WORKFLOWS and kind not in {"数据集", "报告", "奖项"}:
        raise ValueError("请选择论文、专利或软著")
    result = deepcopy(previous) if previous else {"type": kind, "attachments": [], "history": [], "tasks": [], "details": {}}
    for key, limit in COMMON_FIELDS.items():
        if key in body or not previous:
            result[key] = text(body.get(key, ""), FIELD_LABELS[key], limit, key == "title")
    if not result.get("title"):
        raise ValueError("请填写成果名称")
    if not previous and not result["responsible"]:
        result["responsible"] = user["name"]
    if "year" in body:
        try:
            year = int(body["year"])
        except (TypeError, ValueError):
            raise ValueError("年份应为整数") from None
        if not 1900 <= year <= 2200:
            raise ValueError("年份应在 1900 至 2200 之间")
        result["year"] = year
    elif not previous:
        result["year"] = int(timestamp[:4])
    if "deadline" in body or not previous:
        result["deadline"] = date_value(body.get("deadline", ""), "截止日期")
    details = body.get("details", {})
    if not isinstance(details, dict):
        raise ValueError("成果详细信息格式不正确")
    for key, label, field_type in workflow(kind)["fields"]:
        if key in details:
            result["details"][key] = date_value(details[key], label) if field_type == "date" else text(details[key], label, 500)
    if "attachments" in body:
        result["attachments"] = body["attachments"]  # Attachment ownership is validated by the API.
    stage = body.get("stage", previous["stage"] if previous else workflow(kind)["stages"][0])
    if stage not in workflow(kind)["stages"]:
        raise ValueError("当前阶段不属于该成果类型的流程")
    result["stage"] = result["status"] = stage
    if not previous:
        result["history"] = [event(user, timestamp, "created", "建立成果档案", to_stage=stage)]
        result["created_at"] = timestamp
    else:
        changes = [key for key in [*COMMON_FIELDS, "year", "deadline", "details", "attachments", "stage"] if result.get(key) != previous.get(key)]
        if changes:
            labels = {"title":"名称", "responsible":"负责人", "group":"小组", "authors":"作者 / 发明人", "participants":"参与成员", "project":"关联项目", "venue":"目标期刊 / 平台", "next_action":"下一步", "description":"说明", "url":"链接", "year":"年份", "deadline":"截止日期", "details":"类型专属资料", "attachments":"附件", "stage":"阶段"}
            result["history"].append(event(user, timestamp, "edited", "更新" + "、".join(labels[key] for key in changes), from_stage=previous["stage"], to_stage=stage, attachments=deepcopy(previous.get("attachments", [])) if "attachments" in changes else [], changes={key:{"before":previous.get(key), "after":deepcopy(result.get(key))} for key in changes}))
    result["updated_at"] = timestamp
    result.pop("_can_edit", None)
    return result


def apply_activity(item, body, user, timestamp):
    result = normalize(item)
    kind = text(body.get("kind", "note"), "过程记录类型", 30, True)
    if kind not in {"progress", "submission", "revision", "note", "task", "task_done"}:
        raise ValueError("未知的过程记录类型")
    content = text(body.get("content", ""), "过程说明", 6000, kind in {"note", "task"})
    old_stage = result["stage"]
    fields = {}
    if kind in {"submission", "revision"} and result["type"] != "论文":
        raise ValueError("投稿和返修记录仅适用于论文")
    if kind == "task":
        task = {"id":"ot" + secrets.token_hex(8), "title":text(content, "待办任务", 300, True), "assignee":text(body.get("assignee", ""), "任务负责人", 100), "deadline":date_value(body.get("deadline", ""), "任务截止日期"), "done":False, "created_at":timestamp}
        result["tasks"].append(task)
        fields["task"] = deepcopy(task)
    elif kind == "task_done":
        task = next((task for task in result["tasks"] if task["id"] == body.get("task_id")), None)
        if not task:
            raise ValueError("待办任务不存在")
        if not isinstance(body.get("done"), bool):
            raise ValueError("任务完成状态格式不正确")
        if task["done"] == body["done"]:
            return result
        task.update({"done":body["done"], "completed_at":timestamp if body["done"] else ""})
        content = ("完成任务：" if task["done"] else "重新打开任务：") + task["title"]
        fields["task"] = deepcopy(task)
    else:
        if kind == "submission":
            result["venue"] = text(body.get("venue", ""), "投稿期刊 / 会议", 300, True)
            fields.update({"venue":result["venue"], "round":1 + sum(entry.get("kind") == "submission" for entry in result["history"])})
            stage = "已投稿"
        elif kind == "revision":
            latest_submission = max((index for index, entry in enumerate(result["history"]) if entry.get("kind") == "submission"), default=-1)
            if latest_submission == -1:
                raise ValueError("请先补录本轮投稿，再记录返修")
            fields.update({"venue":result.get("venue", ""), "round":1 + sum(entry.get("kind") == "revision" for entry in result["history"][latest_submission + 1:]), "submission_round":sum(entry.get("kind") == "submission" for entry in result["history"])})
            stage = "返修"
        else:
            stage = body.get("stage", old_stage) if kind == "progress" else old_stage
        if stage not in workflow(result["type"])["stages"]:
            raise ValueError("该阶段不属于此成果类型")
        result["stage"] = result["status"] = stage
        fields.update({"from_stage":old_stage, "to_stage":stage})
        for key in ("deadline", "next_action"):
            if key in body:
                result[key] = date_value(body[key], "截止日期") if key == "deadline" else text(body[key], "下一步", 1000)
                fields[key] = result[key]
        fields["version"] = text(body.get("version", ""), "材料 / 稿件版本", 100)
        if fields["version"]:
            result["details"]["version"] = fields["version"]
    fields["attachments"] = body.get("attachments", [])
    result["history"].append(event(user, timestamp, kind, content or f"{old_stage} → {result['stage']}", **fields))
    result["updated_at"] = timestamp
    return result
