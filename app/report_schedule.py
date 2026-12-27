"""Server-owned reporting periods and submission windows, in Beijing time."""
from datetime import date, datetime, time, timedelta, timezone
import json
import re

import report_feedback

BEIJING = timezone(timedelta(hours=8))
FIRST_PERIOD = date(2026, 11, 2)
# The December 6–7 submission window is for the reporting week starting November 30.
RESTART_PERIOD = date(2026, 11, 30)
NUMBERING = "medai-annual-v1"
DEFAULT_CONFIG = {
    "paused": False,
    "pause_note": "",
    "open_day": 6,
    "open_time": "10:00",
    "close_day": 7,
    "close_time": "15:00",
    "override": None,
}
WEEK = timedelta(days=7)
WEEKDAYS = "一二三四五六日"


def ensure_schema(conn):
    columns = {row[1] for row in conn.execute("PRAGMA table_info(research_groups)")}
    if "report_schedule_json" not in columns:
        conn.execute("ALTER TABLE research_groups ADD COLUMN report_schedule_json TEXT NOT NULL DEFAULT ''")


def load_config(conn, group_id):
    row = conn.execute("SELECT report_schedule_json FROM research_groups WHERE id=?", (group_id,)).fetchone()
    return json.loads(row[0]) if row and row[0] else DEFAULT_CONFIG.copy()


def save_config(conn, group_id, payload):
    existing = load_config(conn, group_id)
    if (
        isinstance(payload, dict)
        and "override" not in payload
        and "reset" not in payload
        and existing.get("override")
        and datetime.fromisoformat(existing["override"]["closes_at"]) < now()
    ):
        existing["override"] = None
    saved = normalize_config(payload, existing)
    conn.execute("UPDATE research_groups SET report_schedule_json=? WHERE id=?",
                 (json.dumps(saved, ensure_ascii=False), group_id))
    return saved


def _recurring_bounds(start, config):
    return tuple(
        datetime.combine(start + timedelta(days=config[f"{edge}_day"]),
                         time.fromisoformat(config[f"{edge}_time"]), BEIJING)
        for edge in ("open", "close")
    )


def _override_datetime(value):
    try:
        if not isinstance(value, str) or not re.match(r"[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}", value):
            raise ValueError
        instant = datetime.fromisoformat(value)
        return instant.astimezone(BEIJING) if instant.tzinfo else instant.replace(tzinfo=BEIJING)
    except (ValueError, OverflowError):
        raise ValueError("临时调整需填写有效的 ISO 日期时间") from None


def _normalize_override(override, config):
    if not isinstance(override, dict) or override.keys() != {"week_start", "opens_at", "closes_at"}:
        raise ValueError("临时调整需填写汇报周期、开放时间和截止时间")
    try:
        start = date.fromisoformat(override["week_start"])
        if start.isoformat() != override["week_start"] or start.weekday() != 0 or start < FIRST_PERIOD:
            raise ValueError
    except (TypeError, ValueError):
        raise ValueError(f"临时调整的汇报周期须为 {FIRST_PERIOD.isoformat()} 起的周一日期") from None
    opens = _override_datetime(override["opens_at"])
    closes = _override_datetime(override["closes_at"])
    if opens < datetime.combine(start, time.min, BEIJING):
        raise ValueError("临时开放时间不能早于汇报周期的周一 00:00（北京时间）")
    if opens >= closes:
        raise ValueError("临时截止时间须晚于临时开放时间")
    if closes - opens >= WEEK:
        raise ValueError("临时提交窗口须短于 7 天")
    try:
        if start > FIRST_PERIOD and opens <= _recurring_bounds(start - WEEK, config)[1]:
            raise ValueError("临时开放时间须晚于上一期的截止时间")
        if closes >= _recurring_bounds(start + WEEK, config)[0]:
            raise ValueError("临时截止时间须早于下一期的开放时间")
    except OverflowError:
        raise ValueError("临时调整超出支持的日期范围") from None
    return {"week_start": start.isoformat(), "opens_at": opens.isoformat(), "closes_at": closes.isoformat()}


def normalize_config(payload, existing=None):
    if not isinstance(payload, dict):
        raise ValueError("周报提交设置须为对象")
    if "reset" in payload:
        if payload["reset"] is not True or len(payload) != 1:
            raise ValueError("恢复默认时仅可提交 reset: true")
        return DEFAULT_CONFIG.copy()
    if payload.keys() - DEFAULT_CONFIG.keys():
        raise ValueError("周报提交设置包含未知字段")
    config = {**DEFAULT_CONFIG, **(existing or {}), **payload}
    if type(config["paused"]) is not bool:
        raise ValueError("暂停提交须为布尔值")
    note = config["pause_note"]
    if not isinstance(note, str) or len(note.strip()) > 200:
        raise ValueError("暂停原因须为不超过 200 字的文本")
    config["pause_note"] = note.strip()
    for edge, label, last_day in (("open", "开放", 7), ("close", "截止", 13)):
        day, clock = config[f"{edge}_day"], config[f"{edge}_time"]
        if type(day) is not int or not 0 <= day <= last_day:
            raise ValueError(f"{label}日须为 0 至 {last_day} 的整数")
        if not isinstance(clock, str) or not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", clock):
            raise ValueError(f"{label}时间须为 00:00 至 23:59 的 HH:MM 格式")
    opens = (config["open_day"], config["open_time"])
    closes = (config["close_day"], config["close_time"])
    if opens >= closes:
        raise ValueError("截止时间须晚于开放时间")
    if closes >= (opens[0] + 7, opens[1]):
        raise ValueError("每周提交窗口须短于 7 天，避免与下一期重叠")
    if config["override"] is not None:
        config["override"] = _normalize_override(config["override"], config)
    return config


def now():
    return datetime.now(BEIJING)


def number(week_start):
    start = date.fromisoformat(week_start)
    if start < FIRST_PERIOD:
        iso = start.isocalendar()
        return iso.year, iso.week
    if start.year == FIRST_PERIOD.year:
        first = RESTART_PERIOD if start >= RESTART_PERIOD else FIRST_PERIOD
    else:
        jan1 = date(start.year, 1, 1)
        first = jan1 + timedelta(days=(-jan1.weekday()) % 7)
    return start.year, (start - first).days // 7 + 1


def _has_override(start, config):
    return config["override"] is not None and config["override"]["week_start"] == start.isoformat()


def _bounds(start, config):
    if _has_override(start, config):
        override = config["override"]
        return datetime.fromisoformat(override["opens_at"]), datetime.fromisoformat(override["closes_at"])
    return _recurring_bounds(start, config)


def review_deadline(week_start, config):
    """A review is due when submissions for the following reporting period close."""
    try:
        start = date.fromisoformat(week_start)
        if start.weekday() != 0:
            return ""
        _, closes = _bounds(start + WEEK, config)
    except (TypeError, ValueError, OverflowError):
        return ""
    return closes.isoformat()


def _max_override_close(opens, next_recurring_open):
    latest = min(next_recurring_open, opens + WEEK) - timedelta(minutes=1)
    return latest.replace(second=0, microsecond=0)


def _override_target(start, local, config, *, recommended):
    opens, closes = _bounds(start, config)
    default_opens, default_closes = _recurring_bounds(start, config)
    next_opens, _ = _recurring_bounds(start + WEEK, config)
    year, week = number(start.isoformat())
    if local < opens:
        status = "upcoming"
    elif local > closes:
        status = "closed"
    else:
        status = "open"
    return {"week_start": start.isoformat(), "week_end": (start + timedelta(days=6)).isoformat(),
            "report_year": year, "week": week, "opens_at": opens.isoformat(), "closes_at": closes.isoformat(),
            "default_opens_at": default_opens.isoformat(), "default_closes_at": default_closes.isoformat(),
            "max_closes_at": _max_override_close(opens, next_opens).isoformat(), "status": status,
            "override_active": _has_override(start, config), "recommended": recommended}


def _rule_label(config, custom_hours):
    if not custom_hours:
        return "每周日 10:00 至周一 15:00"
    open_day, close_day = config["open_day"], config["close_day"]
    opening = "汇报周期的下周一" if open_day == 7 else f"每周{WEEKDAYS[open_day]}"
    closing = ("下周" if close_day >= 7 else "周") + WEEKDAYS[close_day % 7]
    return f"{opening} {config['open_time']} 至{closing} {config['close_time']}"


def window(instant=None, config=None):
    config = normalize_config(config) if config is not None else DEFAULT_CONFIG.copy()
    local = (instant or now()).astimezone(BEIJING)
    cal_monday = local.date() - timedelta(days=local.weekday())
    prev_monday = cal_monday - WEEK
    prev_bounds = _bounds(prev_monday, config) if prev_monday >= FIRST_PERIOD else None
    start = max(cal_monday, FIRST_PERIOD)
    if prev_bounds is not None and local <= prev_bounds[1]:
        start = prev_monday
    opens, closes = _bounds(start, config)
    target_starts = (start, start + WEEK)
    if start == cal_monday and prev_bounds is not None and local < opens:
        cal_opens, _ = _recurring_bounds(cal_monday, config)
        if local <= _max_override_close(prev_bounds[0], cal_opens):
            prefer_prev = local - prev_bounds[1] <= cal_opens - local
            target_starts = (prev_monday, cal_monday) if prefer_prev else (cal_monday, prev_monday)
    year, week = number(start.isoformat())
    override_active = _has_override(start, config)
    custom_hours = any(config[field] != DEFAULT_CONFIG[field]
                       for field in ("open_day", "open_time", "close_day", "close_time"))
    return {"week_start": start.isoformat(), "week_end": (start + timedelta(days=6)).isoformat(),
            "report_year": year, "week": week, "opens_at": opens.isoformat(),
            "closes_at": closes.isoformat(), "is_open": not config["paused"] and opens <= local <= closes,
            "server_now": local.isoformat(), "timezone": "Asia/Shanghai", "numbering": NUMBERING,
            "paused": config["paused"], "pause_note": config["pause_note"],
            "rule_label": _rule_label(config, custom_hours), "is_custom": custom_hours or override_active,
            "override_active": override_active, "config": config,
            "override_targets": [_override_target(target, local, config, recommended=index == 0)
                                 for index, target in enumerate(target_starts)]}


def opened_periods(schedule):
    """Keep the last reporting period visible until the next one opens."""
    start = date.fromisoformat(schedule["week_start"])
    local = datetime.fromisoformat(schedule["server_now"])
    config = schedule["config"]
    while start >= FIRST_PERIOD:
        opens, closes = _bounds(start, config)
        if opens <= local:
            year, week = number(start.isoformat())
            yield {"week_start": start.isoformat(), "report_year": year, "week": week,
                   "closes_at": closes.isoformat()}
        start -= WEEK


def _check_requested_week(current, requested):
    if requested not in (None, "", current["week_start"]):
        raise PermissionError("周报日期和周次由系统固定，学生不能选择其他周")


def selection(requested=None, instant=None, config=None):
    current = window(instant, config)
    _check_requested_week(current, requested)
    return current


def revision_deadline(value):
    if value in (None, ""):
        return None
    if not isinstance(value, str):
        raise ValueError("修改截止时间格式不正确")
    try:
        if len(value) == 10:
            return datetime.combine(date.fromisoformat(value), time.max, BEIJING)
        deadline = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return deadline if deadline.tzinfo else deadline.replace(tzinfo=BEIJING)
    except ValueError:
        raise ValueError("修改截止时间格式不正确") from None


def revision_open(item, instant):
    try:
        due = revision_deadline(item["revision_due_at"])
        return due is None or instant <= due
    except ValueError:
        return False


def require_submission(item=None, requested=None, instant=None, *, allow_revision=False, config=None):
    instant = instant or now()
    if allow_revision and item is not None:
        feedback = report_feedback.normalized(item)
        if feedback["revision_requested"]:
            if requested not in (None, "", item.get("week_start")):
                raise PermissionError("已提交周报的周次不可更改")
            if not revision_open(feedback, instant):
                raise PermissionError("已超过修改截止时间，请联系导师")
            return window(instant, config)
    current = window(instant, config)
    if current["paused"]:
        if current["pause_note"]:
            raise PermissionError(f"当前周报提交已暂停：{current['pause_note']}")
        raise PermissionError("当前周报提交已暂停，请联系管理员恢复")
    _check_requested_week(current, requested)
    if item is not None and (item.get("week_start") != current["week_start"] or item.get("week_numbering") != NUMBERING):
        raise PermissionError("历史周报已锁定，只能在规定时间提交当期周报")
    if not current["is_open"]:
        raise PermissionError(f"当前不在周报提交时间内：{current['rule_label']}（北京时间）")
    return current


def editable(item, current):
    item = report_feedback.normalized(item)
    if item["revision_requested"]:
        return revision_open(item, datetime.fromisoformat(current["server_now"]))
    return bool(current["is_open"] and item.get("week_start") == current["week_start"]
                and item.get("week_numbering") == NUMBERING
                and not item["comment"])
