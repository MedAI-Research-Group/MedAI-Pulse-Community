"""CCFDDL public catalog, timezone conversion and persisted countdown selections."""
import calendar
from datetime import datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
import re
import threading
import time
import urllib.request

import finance
import shared_resources

SOURCE = "https://ccfddl.com/conference/allconf.json"
SOURCE_PAGE = "https://github.com/ccfddl/ccf-deadlines"
PHASES = {"deadline": "全文投稿截止", "abstract_deadline": "摘要提交截止", "rebuttal_deadline": "作者答辩截止", "decision_deadline": "录用通知"}
CACHE_SECONDS = 6 * 60 * 60
_lock = threading.Lock()
_cached = None
_cache_path = None
_attempt_at = None
_last_error = ""


def utc_now():
    return datetime.now(timezone.utc)


def timestamp():
    return utc_now().isoformat(timespec="seconds")


def to_utc(value, zone):
    """Never invent an instant for TBD, missing zones, or ambiguous Pacific times."""
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d\d-\d\d[ T]\d\d:\d\d(?::\d\d)?", value):
        return None
    try:
        local = datetime.fromisoformat(value)
        label = str(zone).strip()
        if label == "AoE":
            offset = -12 * 60
        elif label == "PT":
            if local.year < 2007:
                return None
            march = calendar.monthcalendar(local.year, 3)
            november = calendar.monthcalendar(local.year, 11)
            spring = datetime(local.year, 3, [week[calendar.SUNDAY] for week in march if week[calendar.SUNDAY]][1], 2)
            fall = datetime(local.year, 11, [week[calendar.SUNDAY] for week in november if week[calendar.SUNDAY]][0], 1)
            if spring <= local < spring + timedelta(hours=1) or fall <= local < fall + timedelta(hours=1):
                return None
            offset = -7 * 60 if spring + timedelta(hours=1) <= local < fall else -8 * 60
        else:
            match = re.fullmatch(r"(?:UTC|GMT)(?:([+-])(\d{1,2})(?::(\d{2}))?)?", label)
            if not match:
                return None
            hours, minutes = int(match[2] or 0), int(match[3] or 0)
            if hours > 14 or minutes > 59 or (hours == 14 and minutes):
                return None
            offset = (hours * 60 + minutes) * (-1 if match[1] == "-" else 1)
        return local.replace(tzinfo=timezone(timedelta(minutes=offset))).astimezone(timezone.utc).isoformat(timespec="seconds")
    except (TypeError, ValueError, OverflowError):
        return None


def normalize(data):
    if not isinstance(data, list) or not data:
        raise ValueError("会议数据格式不正确")
    editions, identifiers = [], set()
    for series in data:
        if not isinstance(series, dict) or not series.get("title"):
            continue
        title, category = str(series["title"]), str(series.get("sub") or "")
        conference_key = str(series.get("conference_key") or category + "/" + str(series.get("dblp") or title))
        ranks = series.get("rank") if isinstance(series.get("rank"), dict) else {}
        for edition in series.get("confs", []):
            if not isinstance(edition, dict) or type(edition.get("year")) is not int or not edition.get("id"):
                continue
            key = conference_key + ":" + str(edition["id"])
            if key in identifiers:
                continue
            identifiers.add(key)
            meta = {"id": key, "conference_key": conference_key, "edition_id": str(edition["id"]), "title": title,
                    "description": str(series.get("description") or ""), "year": edition["year"], "category": category,
                    "rank": str(ranks.get("ccf") or "未评级"), "website": safe_url(edition.get("link")),
                    "conference_dates": str(edition.get("date") or "日期待公布"), "place": str(edition.get("place") or ""), "events": []}
            timelines = edition.get("timeline") if isinstance(edition.get("timeline"), list) else []
            comment_counts = {}
            for node in timelines:
                if isinstance(node, dict):
                    comment = str(node.get("comment") or "").strip()
                    comment_counts[comment] = comment_counts.get(comment, 0) + 1
            for index, node in enumerate(timelines):
                if not isinstance(node, dict):
                    continue
                comment = str(node.get("comment") or "").strip()
                round_key = "comment:" + comment if comment and comment_counts[comment] == 1 else "round:" + str(index + 1)
                for phase, label in PHASES.items():
                    if phase not in node:
                        continue
                    original = str(node[phase] or "TBD")
                    zone = str(node.get("timezone") or edition.get("timezone") or "")
                    event_id = "ccfddl-" + hashlib.sha256((key + "|" + round_key + "|" + phase).encode()).hexdigest()[:24]
                    meta["events"].append({"id": event_id, "phase": phase, "label": label,
                        "round": index + 1, "round_label": comment or "第 " + str(index + 1) + " 轮",
                        "original_time": original, "timezone": zone, "deadline": to_utc(original, zone)})
            # Opening timestamps in this feed are derived and are NOT official event start times.
            editions.append(meta)
    if not editions:
        raise ValueError("数据源没有可识别的会议")
    return editions


def safe_url(value):
    from urllib.parse import urlparse
    value = str(value or "").strip()
    parsed = urlparse(value)
    return value if parsed.scheme in {"http", "https"} and parsed.netloc else ""


def catalog(cache_path, force=False, *, cached_only=False):
    global _cached, _cache_path, _attempt_at, _last_error
    path = str(Path(cache_path).resolve())
    with _lock:
        if _cache_path != path:
            _cached, _cache_path, _attempt_at, _last_error = None, path, None, ""
            try:
                disk = json.loads(Path(path).read_text(encoding="utf-8"))
                if disk.get("source") == SOURCE:
                    normalize(disk["data"])
                    if datetime.fromisoformat(disk["fetched_at"]).tzinfo is None:
                        raise ValueError("缓存时间缺少时区")
                    _cached = disk
            except (OSError, ValueError, TypeError, KeyError):
                pass
        age = (utc_now() - datetime.fromisoformat(_cached["fetched_at"])).total_seconds() if _cached else float("inf")
        recent_attempt = _attempt_at is not None and time.monotonic() - _attempt_at < 60
        if not cached_only and (force or not 0 <= age < CACHE_SECONDS or bool(_last_error)) and not recent_attempt:
            _attempt_at = time.monotonic()
            try:
                request = urllib.request.Request(SOURCE, headers={"User-Agent": "MedAI-Pulse/1.0 (conference countdowns)", "Accept": "application/json"})
                with urllib.request.urlopen(request, timeout=8) as response:
                    raw = response.read(8_000_001)
                if len(raw) > 8_000_000:
                    raise ValueError("会议数据超过大小限制")
                data = json.loads(raw)
                normalize(data)
                snapshot = {"source": SOURCE, "fetched_at": timestamp(), "data": data}
                file = Path(path)
                file.parent.mkdir(parents=True, exist_ok=True)
                temporary = file.with_suffix(".tmp")
                temporary.write_text(json.dumps(snapshot, ensure_ascii=False), encoding="utf-8")
                temporary.replace(file)
                _cached, _last_error = snapshot, ""
            except (OSError, ValueError, TypeError) as exc:
                _last_error = "公开数据源暂时无法同步，请稍后重试"  # Do not return internal paths or network details.
        age = (utc_now() - datetime.fromisoformat(_cached["fetched_at"])).total_seconds() if _cached else float("inf")
        return {"editions": normalize(_cached["data"]) if _cached else [], "fetched_at": _cached["fetched_at"] if _cached else None,
                "source": SOURCE, "source_page": SOURCE_PAGE, "stale": not 0 <= age < CACHE_SECONDS or bool(_last_error),
                "error": _last_error, "server_now": timestamp(), "refresh_hours": CACHE_SECONDS // 3600}


def find_event(data, event_id):
    for edition in data.get("editions", []):
        for event in edition["events"]:
            if event["id"] == event_id:
                return {**{key: value for key,value in edition.items() if key != "events"}, **event, "edition_key": edition["id"]}
    return None


def short_text(value, label, limit=300, required=False):
    if not isinstance(value, str) or len(value.strip()) > limit or (required and not value.strip()):
        raise ValueError(f"{label}需为{'1 至 ' if required else '不超过 '}{limit}个字符")
    return value.strip()


def make_legacy_student_watches_private(conn):
    """Keep pre-scope student watches editable by their creators."""
    watches = conn.execute(
        "SELECT r.id,r.owner_id,r.data_json FROM records r JOIN users u ON u.id=r.owner_id "
        "WHERE r.collection='conference_watches' AND u.role='student'",
    ).fetchall()
    for watch in watches:
        try:
            item = json.loads(watch["data_json"])
        except ValueError:
            continue
        if isinstance(item, dict) and "visibility" not in item:
            item.update(visibility="personal", shared_group="", recipient_user_id=watch["owner_id"])
            conn.execute(
                "UPDATE records SET data_json=? WHERE id=?",
                (json.dumps(item, ensure_ascii=False), watch["id"]),
            )


def includes_user(item, user, member_group):
    visibility = item.get("visibility", "group")
    if visibility == "group":
        return True
    if visibility == "subgroup":
        return bool(member_group) and item.get("shared_group") == member_group
    recipient = item.get("recipient_user_id")
    return visibility == "personal" and type(recipient) is int and recipient == user["id"]


def can_view(item, owner_id, user, member_group):
    return owner_id == user["id"] or includes_user(item, user, member_group)


def can_edit(item, owner_id, user):
    visibility = item.get("visibility", "group")
    if finance.can_manage_group(user):
        return visibility == "group" or owner_id == user["id"]
    return visibility == "personal" and owner_id == user["id"]


def scope_key(item, owner_id):
    visibility = item.get("visibility", "group")
    if visibility == "subgroup":
        return visibility, item.get("shared_group")
    if visibility == "personal":
        return visibility, item.get("recipient_user_id"), owner_id
    return (visibility,)


def prepare_scope(conn, body, previous, user, default_groups):
    group_manager = finance.can_manage_group(user)
    default_visibility = "group" if group_manager else "personal"
    previous = previous or {}
    visibility = body.get("visibility", previous.get("visibility", default_visibility))
    if visibility not in ("group", "subgroup", "personal"):
        raise ValueError("请选择会议可见范围")
    if not group_manager and visibility != "personal":
        raise PermissionError("学生只能创建自己可见的会议关注")

    scope = {"visibility": visibility, "shared_group": "", "recipient_user_id": None}
    if visibility == "subgroup":
        group = short_text(body.get("shared_group", previous.get("shared_group", "")), "指定小组", 40, True)
        if group not in default_groups and group != previous.get("shared_group"):
            shared_resources.scope(conn, {"visibility": "subgroup", "shared_group": group}, user)
        scope["shared_group"] = group
    elif visibility == "personal":
        recipient = body.get("recipient_user_id", previous.get("recipient_user_id") or user["id"])
        if isinstance(recipient, str) and re.fullmatch(r"[0-9]{1,19}", recipient):
            recipient = int(recipient)
        if type(recipient) is not int or not 0 < recipient <= 9223372036854775807:
            raise ValueError("请选择有效的个人账号")
        if not group_manager and recipient != user["id"]:
            raise PermissionError("学生只能创建自己可见的会议关注")
        if recipient != user["id"] and not conn.execute(
            "SELECT 1 FROM users WHERE id=? AND group_id=? AND active=1",
            (recipient, user["group_id"]),
        ).fetchone():
            raise ValueError("请选择当前工作空间内已启用的账号")
        scope["recipient_user_id"] = recipient
    return scope


def prepare(body, data, previous=None):
    mode = body.get("mode", "auto")
    note = short_text(body.get("note", ""), "备注", 1000)
    if mode == "auto":
        event_id = short_text(body.get("event_id", ""), "会议节点", 100, True)
        event = find_event(data or {}, event_id)
        fetched_at = (data or {}).get("fetched_at")
        if not event and previous and previous.get("mode") == "auto" and previous.get("event_id") == event_id:
            event = previous.get("snapshot")
            fetched_at = previous.get("source_fetched_at")
        if not event:
            raise ValueError("所选会议节点暂不可用，请刷新会议库或改为手动设置")
        return {"mode": "auto", "event_id": event_id, "snapshot": event, "note": note, "source_fetched_at": fetched_at}
    if mode != "manual":
        raise ValueError("请选择自动获取或手动设置")
    title = short_text(body.get("title", ""), "会议名称", 150, True)
    try:
        year = int(body.get("year"))
    except (TypeError, ValueError):
        raise ValueError("请填写会议年份") from None
    if not 2000 <= year <= 2200:
        raise ValueError("会议年份需在 2000 至 2200 之间")
    original = short_text(body.get("original_time", ""), "截止日期", 30, True)
    zone = short_text(body.get("timezone", "UTC+8"), "时区", 30, True)
    deadline = to_utc(original, zone)
    if not deadline:
        raise ValueError("截止时间或时区无效；夏令时切换时请使用明确的 UTC 偏移")
    website = short_text(body.get("website", ""), "官网链接", 1500)
    if website and not safe_url(website):
        raise ValueError("官网链接仅支持 http 或 https")
    label = short_text(body.get("label", "全文投稿截止"), "截止类型", 80, True)
    return {"mode": "manual", "event_id": "", "note": note, "snapshot": {"title": title, "year": year, "label": label,
        "deadline": deadline, "original_time": original.replace("T", " "), "timezone": zone,
        "website": website, "conference_dates": "", "place": "", "rank": "", "round_label": "手动设置"}}
