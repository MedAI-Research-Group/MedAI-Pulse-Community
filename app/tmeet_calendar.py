"""Normalize read-only Tencent Meeting occurrences, without copying passwords or recordings."""
import hashlib
import json
import re
from dataclasses import dataclass
from urllib.parse import urlsplit

from tmeet_client import local_time

INTERVALS = (15, 30, 60, 120, 360, 720, 1440)
CANCELLED = {"已取消", "已删除", "已回收", "非法状态", "MEETING_STATE_CANCELLED",
             "MEETING_STATE_ENDED", "MEETING_STATE_RECYCLED", "MEETING_STATE_INVALID"}


def join_link(raw):
    for field in ("join_url", "join_meeting_url", "meeting_url", "url"):
        value = raw.get(field)
        if not isinstance(value, str) or len(value) > 2048 or re.search(r"[\s\\\x00-\x1f]", value):
            continue
        try:
            url = urlsplit(value)
        except ValueError:
            continue
        if (url.scheme == "https" and url.netloc in ("meeting.tencent.com", "meeting.qq.com")
                and re.fullmatch(r"/(?:dm|dw|s)/[a-zA-Z0-9_-]+/?", url.path)):
            return value
    return ""


def expand(rows):
    """List can return a whole series, or individual rows with sub_meeting_id."""
    for row in rows:
        if not isinstance(row, dict):
            yield {}
            continue
        if str(row.get("status")) in CANCELLED:
            continue
        children = row.get("sub_meetings")
        if not isinstance(children, list) or not children or row.get("sub_meeting_id"):
            yield row
            continue
        for child in children:
            if not isinstance(child, dict) or not child.get("sub_meeting_id"):
                yield {}
                continue
            if str(child.get("status")) in CANCELLED | {"1", "已删除"}:
                continue
            yield {**row, "sub_meeting_id": child["sub_meeting_id"],
                   "start_time": child.get("start_time"), "end_time": child.get("end_time")}


@dataclass
class Occurrence:
    id: str
    series: str
    title: str
    start: int
    end: int
    code: str
    url: str
    meeting_id: str
    sub_id: str

    def matches(self, link):
        mode = link["mode"]
        return (mode == "all" or (mode == "keyword" and link["pattern"].casefold() in self.title.casefold())
                or (mode == "code" and self.code == link["pattern"]))

    def summary(self, scheduled, added, removed):
        start = local_time(self.start)
        return dict(id=self.id, title=self.title, date=start.strftime("%Y-%m-%d"), time=start.strftime("%H:%M"),
                    upcoming=scheduled, added=added, removed=removed)


def occurrence(link, raw, scheduled):
    if not isinstance(raw, dict):
        raise ValueError
    title = str(raw.get("subject") or "").strip()
    code = re.sub(r"[\s-]", "", str(raw.get("meeting_code") or ""))
    start, end = (int(local_time(raw.get(field)).timestamp()) for field in ("start_time", "end_time"))
    mid = str(raw.get("meeting_id") or "")
    sub = str(raw.get("sub_meeting_id") or (raw.get("current_sub_meeting_id") if scheduled else "") or "")
    if not mid or len(mid) > 256 or len(sub) > 256 or start <= 0 or end < start:
        raise ValueError
    keys = [link["group_id"], link["teacher_id"], link["account"], mid]
    # Preserve legacy history IDs. A separate series key lets us match a moved meeting.
    series = hashlib.sha256(json.dumps(keys).encode()).hexdigest()
    event_id = "tm_" + hashlib.sha256(json.dumps([*keys, sub or str(start)]).encode()).hexdigest()
    return Occurrence(event_id, series, title[:300] or "腾讯会议组会", start, end,
                      code if re.fullmatch(r"\d{9,12}", code) else "",
                      join_link(raw) if scheduled else "", mid, sub)


def existing(conn, item, scheduled):
    row = conn.execute("SELECT * FROM tencent_events WHERE id=?", (item.id,)).fetchone()
    if row:
        return row
    # Some history responses omit the sub-ID or report the actual start time.
    # Never equate two different sub-IDs or guess between overlapping occurrences.
    if not scheduled:
        row = conn.execute("SELECT * FROM tencent_events WHERE history_id=?", (item.id,)).fetchone()
        if row:
            item.id = row["id"]
            return row
    if item.sub_id:
        return None
    predicate = "single_event=1" if scheduled else "started<=? AND ended>=?"
    args = () if scheduled else (item.start + 1800, item.start - 1800)
    rows = conn.execute(f"""SELECT * FROM tencent_events WHERE series_key=? AND phase!='ended'
                           AND {predicate} LIMIT 2""", (item.series, *args)).fetchall()
    if len(rows) == 1:
        item.id = rows[0]["id"]
        return rows[0]
    return None


def allowed(link, item, row):
    if row and row["removed"]:
        return False
    return item.matches(link) or bool(row and (row["picked"] or link["mode"] == "selected"))


def save_upcoming(conn, link, item, picked=False):
    old = existing(conn, item, True)
    if old and (old["removed"] or old["phase"] == "ended"):
        return False
    if not picked and not allowed(link, item, old):
        return False
    conn.execute("""INSERT INTO tencent_events
        (id,group_id,teacher_id,account,title,started,ended,visibility,shared_group,minute_status,files_json,
         phase,series_key,single_event,join_url,meeting_code,picked)
        VALUES(?,?,?,?,?,?,?,?,?,'pending','{}','upcoming',?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET
        revision=revision+(started<>excluded.started OR ended<>excluded.ended OR title<>excluded.title
            OR phase<>'upcoming' OR join_url<>excluded.join_url),
        title=excluded.title,started=excluded.started,ended=excluded.ended,phase='upcoming',
        join_url=excluded.join_url,meeting_code=excluded.meeting_code,picked=max(picked,excluded.picked),
        visibility=CASE WHEN scope_override THEN visibility ELSE excluded.visibility END,
        shared_group=CASE WHEN scope_override THEN shared_group ELSE excluded.shared_group END""",
        (item.id, link["group_id"], link["teacher_id"], link["account"], item.title, item.start, item.end,
         link["visibility"], link["shared_group"], item.series, int(not item.sub_id), item.url, item.code, int(picked)))
    return True
