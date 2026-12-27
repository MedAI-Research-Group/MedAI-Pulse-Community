"""Workspace-scoped group meeting import, independent of editable calendar records."""
import json
import logging
import re
import secrets
import threading
import time
import unicodedata
from datetime import datetime, timedelta, timezone

import tmeet_calendar as calendar
import shared_resources
import workspaces
from tmeet_client import LoginExpired, MeetingError, MeetingOffline, local_time


DEFAULT_MEMBER_GROUPS = ("医学视觉组", "医学语言组", "报告生成组", "数据要素组")
HISTORY_DAYS = 30
# Personal plans have a small daily call allowance. Carry the page cursor and
# unfinished minutes forward instead of draining the account in a single run.
PAGES_PER_RUN = 2
MINUTES_PER_RUN = 2
# Recording file IDs cannot contain a colon. Existing keys stay unchanged.
NOTE_PREFIX = "yuanbao:"


def ensure_schema(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS tencent_connections (
        group_id INTEGER NOT NULL REFERENCES research_groups(id) ON DELETE CASCADE,
        teacher_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        profile TEXT NOT NULL UNIQUE, account TEXT NOT NULL, nickname TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT '', pattern TEXT NOT NULL DEFAULT '',
        visibility TEXT NOT NULL DEFAULT 'private', shared_group TEXT NOT NULL DEFAULT '',
        next_run INTEGER NOT NULL DEFAULT 0, last_sync INTEGER NOT NULL DEFAULT 0,
        last_attempt INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '',
        cursor TEXT NOT NULL DEFAULT '', window_end INTEGER NOT NULL DEFAULT 0,
        expired INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(group_id, teacher_id)
    )""")
    conn.execute("""CREATE TABLE IF NOT EXISTS tencent_events (
        id TEXT PRIMARY KEY, group_id INTEGER NOT NULL REFERENCES research_groups(id) ON DELETE CASCADE,
        teacher_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        account TEXT NOT NULL, title TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER NOT NULL,
        visibility TEXT NOT NULL, shared_group TEXT NOT NULL,
        minute_status TEXT NOT NULL, files_json TEXT NOT NULL, removed INTEGER NOT NULL DEFAULT 0
    )""")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_tencent_events_group ON tencent_events(group_id, started DESC)")
    if not any(r[1] == "interval_minutes" for r in conn.execute("PRAGMA table_info(tencent_connections)")):
        conn.execute("ALTER TABLE tencent_connections ADD COLUMN interval_minutes INTEGER NOT NULL DEFAULT 720")
    columns = {r[1] for r in conn.execute("PRAGMA table_info(tencent_events)")}
    for name, default in (("phase", "TEXT NOT NULL DEFAULT 'ended'"), ("series_key", "TEXT NOT NULL DEFAULT ''"),
                          ("single_event", "INTEGER NOT NULL DEFAULT 0"), ("picked", "INTEGER NOT NULL DEFAULT 0"),
                          ("history_id", "TEXT NOT NULL DEFAULT ''"), ("join_url", "TEXT NOT NULL DEFAULT ''"),
                          ("meeting_code", "TEXT NOT NULL DEFAULT ''"), ("display_title", "TEXT NOT NULL DEFAULT ''"), ("supplement", "TEXT NOT NULL DEFAULT ''"),
                          ("group_override", "TEXT NOT NULL DEFAULT ''"),
                          ("scope_override", "INTEGER NOT NULL DEFAULT 0"), ("revision", "INTEGER NOT NULL DEFAULT 0")):
        if name not in columns:
            conn.execute(f"ALTER TABLE tencent_events ADD COLUMN {name} {default}")


def _teacher(conn, key):
    user = workspaces.fresh_user(conn, {"group_id": key[0], "id": key[1]})
    if not user or user["role"] != "teacher" or user["force_password"]:
        raise PermissionError("仅当前空间的教师可以管理腾讯会议连接。")
    return user


def _settings(conn, user, body):
    mode = body.get("mode")
    if mode not in ("keyword", "code", "all", "selected"):
        raise ValueError("请选择要同步的组会。")
    pattern = workspaces.text(body.get("pattern", ""), "匹配内容", 80, mode not in ("all", "selected"))
    if mode == "code":
        pattern = re.sub(r"[\s-]", "", pattern)
        if not re.fullmatch("[0-9]{9,12}", pattern):
            raise ValueError("请填写 9 至 12 位腾讯会议号。")
    if mode in ("all", "selected"):
        pattern = ""
    if body.get("visibility") == "private":
        return mode, pattern, "private", ""
    if body.get("visibility") not in ("subgroup", "group"):
        raise ValueError("请选择可见范围。")
    scope = shared_resources.scope(conn, body, user)
    return mode, pattern, scope["visibility"], scope["shared_group"]


def _source(key):
    return "yuanbao" if key.startswith(NOTE_PREFIX) else "record"


def _minute_source(files):
    available = {_source(key) for key, item in files.items() if item.get("text")}
    return "record" if "record" in available else "yuanbao" if "yuanbao" in available else None


def _group_names(conn, workspace):
    names = {str(json.loads(r[0]).get("group") or "").strip() for r in conn.execute(
        "SELECT data_json FROM records WHERE collection='members' AND group_id=?", (workspace,))}
    return set(DEFAULT_MEMBER_GROUPS) | (names - {""})


def meeting_group(title, names):
    """Classification is independent of the authorization and sharing rules."""
    def normalize(text):
        return re.sub(r"\s+", "", unicodedata.normalize("NFKC", text).casefold())

    text = normalize(title)
    labels = [(name, normalize(name)) for name in names]
    matches = {"sub:" + name for name, label in labels if label in text}
    # A short name inside a matched full name must not classify the same text twice.
    rest = text
    for _, label in sorted(labels, key=lambda item: -len(item[1])):
        rest = rest.replace(label, " ")
    for name, label in labels:
        if label.endswith("小组") and len(label) > 2 and label[:-2] + "组" in rest:
            matches.add("sub:" + name)
        if label.startswith("医学") and len(label) >= 5 and label[2:] in rest:
            matches.add("sub:" + name)
    if re.search(r"全课题组|全体组会|全组组会|大组会|全体会议|全员组会|全体例会|全组例会|全员会议", text):
        matches.add("all")
    return next(iter(matches)) if len(matches) == 1 else "unknown"


def visible_events(conn, user, event_id=None):
    """Use the same predicate for the calendar and the on-demand minute body."""
    group = shared_resources.member_group(conn, user)
    params = [user["group_id"], int(time.time()), user["id"], group]
    names = _group_names(conn, user["group_id"])
    columns = ("id,teacher_id,coalesce(nullif(display_title,''),title) AS title,title AS original_title,"
               "group_override,started,ended,"
               "visibility,shared_group,minute_status,phase,join_url,meeting_code,revision,supplement<>'' AS has_note")
    if event_id:
        columns += ",files_json,supplement"
        params.append(event_id)
    else:
        columns += """,CASE WHEN minute_status IN ('ready','partial') THEN
            CASE WHEN EXISTS(SELECT 1 FROM json_each(files_json) file
                WHERE file.key NOT LIKE 'yuanbao:%' AND coalesce(json_extract(file.value,'$.text'),'')<>'')
            THEN 'record' ELSE 'yuanbao' END END AS minute_source"""
    rows = conn.execute(
        f"SELECT {columns} FROM tencent_events WHERE group_id=? AND removed=0 "
        "AND (phase='ended' OR (phase='upcoming' AND ended>?)) "
        "AND (teacher_id=? OR visibility='group' OR "
        "(visibility='subgroup' AND shared_group<>'' AND shared_group=?)) "
        + ("AND id=? " if event_id else "") + "ORDER BY started DESC", params)
    events = []
    for row in rows:
        start = local_time(row["started"])
        audience = row["shared_group"] if row["visibility"] == "subgroup" else (
            "全课题组" if row["visibility"] == "group" else "仅自己")
        event = {
            "id": row["id"], "title": row["title"], "type": "组会", "status": "已完成",
            "date": start.strftime("%Y-%m-%d"), "time": start.strftime("%H:%M"),
            "duration": max(1, (row["ended"] - row["started"] + 59) // 60),
            "audience": audience, "location": "腾讯会议", "minute_status": row["minute_status"],
            "mine": row["teacher_id"] == user["id"],
            "_version": row["revision"], "_has_note": bool(row["has_note"]), "_source": "tencent",
        }
        event["meeting_group"] = row["group_override"] or meeting_group(row["original_title"], names)
        if event_id and event["mine"]:
            event["group_override"] = row["group_override"]
        if row["phase"] == "upcoming":
            event.update(status="已确认", join_url=row["join_url"], meeting_code=row["meeting_code"],
                         end_timestamp=row["ended"], minute_status="")
        if event_id:
            event["supplement"] = row["supplement"]
            files = json.loads(row["files_json"])
            source = _minute_source(files)
            event["minute_source"] = source
            event["minutes"] = [item["text"] for key, item in files.items()
                                if _source(key) == source and item.get("text")]
        else:
            event["minute_source"] = row["minute_source"]
        events.append(event)
    return events


def _item_start(record, field):
    try:
        return local_time(record.get(field)).timestamp()
    except (AttributeError, ValueError, TypeError, OverflowError, OSError):
        return 0


def _record_files(raw, previous):
    """Never request access, download recordings, or use another meeting's files."""
    records = raw.get("records") or []
    if not records:
        # tmeet enriches history on a best-effort basis. A temporary lookup
        # failure must not erase previously imported minutes.
        saved = {key: item for key, item in previous.items() if _source(key) == "record" and item.get("text")}
        return saved, "missing", False
    files = {}
    state = "missing"
    for record in sorted(records, key=lambda r: _item_start(r, "media_start_time")):
        if not isinstance(record, dict):
            continue
        status = str(record.get("state", ""))
        if status in ("1", "2") or status.startswith(("录制中", "转码中")):
            state = "pending"
            continue
        if record.get("permission_status") != "can_view":
            state = "restricted"
            continue
        if status != "3" and not status.startswith("转码完成"):
            continue
        file_id = str(record.get("record_file_id") or "")
        if not re.fullmatch("[A-Za-z0-9_.=-]{1,256}", file_id):
            continue
        if record.get("has_smart_minutes") in (False, "false", "0") and not previous.get(file_id, {}).get("text"):
            continue
        files[file_id] = previous.get(file_id, {})
    expected = raw.get("records_total_count")
    incomplete = len(records) > len(files) or (isinstance(expected, int) and expected > len(files))
    return files, state, incomplete


def _note_files(raw, previous):
    # Only use notes attached to this occurrence, never search by series or title.
    notes = raw.get("minutes")
    if not isinstance(notes, list) or not notes:
        return {key: item for key, item in previous.items()
                if _source(key) == "yuanbao" and item.get("text")}, False
    files = {}
    for note in sorted(notes, key=lambda n: _item_start(n, "minute_start_time")):
        if not isinstance(note, dict) or any(
                note.get(field) and str(note[field]) != str(raw.get(field))
                for field in ("meeting_id", "sub_meeting_id")):
            continue
        minute_id = note.get("minute_id")
        if isinstance(minute_id, str) and re.fullmatch("[A-Za-z0-9_.=-]{1,256}", minute_id):
            key = NOTE_PREFIX + minute_id
            files[key] = previous.get(key, {})
    expected = raw.get("minute_total_count")
    return files, isinstance(expected, int) and expected > len(files)


def _minute_status(files, incomplete, empty="unavailable"):
    source = _minute_source(files)
    if source:
        complete = all(item.get("text") for key, item in files.items() if _source(key) == source)
        return "ready" if complete and not incomplete[source] else "partial"
    if files:
        return "unavailable" if any(item.get("tries") for item in files.values()) else "pending"
    return empty


def _check_link(conn, link):
    key = link["group_id"], link["teacher_id"]
    _teacher(conn, key)
    if not conn.execute("SELECT 1 FROM tencent_connections WHERE group_id=? AND teacher_id=? "
                        "AND profile=? AND mode<>'' AND expired=0", (*key, link["profile"])).fetchone():
        raise PermissionError("连接已断开。")


def _save_page(conn, link, meetings, *, picked=False):
    if not conn.in_transaction:
        conn.execute("BEGIN IMMEDIATE")
    _check_link(conn, link)
    candidates, skipped = {}, False
    for raw in meetings:
        try:
            event = calendar.occurrence(link, raw, False)
        except (ValueError, OverflowError, OSError, TypeError):
            skipped = True
            continue
        history_id = event.id
        old = calendar.existing(conn, event, False)
        if (old and old["removed"]) or (not picked and not calendar.allowed(link, event, old)):
            continue
        event_id, title, start, end = event.id, event.title, event.start, event.end
        previous = json.loads(old["files_json"]) if old else {}
        files, empty, records_incomplete = _record_files(raw, previous)
        notes, notes_incomplete = _note_files(raw, previous)
        files.update(notes)
        incomplete = {"record": records_incomplete, "yuanbao": notes_incomplete}
        status = _minute_status(files, incomplete, empty)
        conn.execute("""INSERT INTO tencent_events
            (id,group_id,teacher_id,account,title,started,ended,visibility,shared_group,minute_status,files_json)
            VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
            title=excluded.title, started=excluded.started, ended=excluded.ended,
            visibility=CASE WHEN scope_override THEN visibility ELSE excluded.visibility END,
            shared_group=CASE WHEN scope_override THEN shared_group ELSE excluded.shared_group END,
            revision=revision+(phase<>'ended'),phase='ended',join_url='',meeting_code='',
            minute_status=excluded.minute_status, files_json=excluded.files_json""",
            (event_id, link["group_id"], link["teacher_id"], link["account"], title, start, end,
             link["visibility"], link["shared_group"], status, json.dumps(files, ensure_ascii=False)))
        if picked or history_id != event_id:
            conn.execute("UPDATE tencent_events SET picked=max(picked,?),history_id=? WHERE id=?",
                         (int(picked), history_id, event_id))
        has_record = _minute_source(files) == "record"
        due = {
            key: item.get("tries", 0)
            for key, item in files.items()
            if not item.get("text") and item.get("retry", 0) <= time.time()
            and not (has_record and _source(key) == "yuanbao")}
        candidates[event_id] = (start, due, incomplete)
    return candidates, skipped


def _minute_requests(candidates):
    # Give new meetings priority over retries. Within a meeting, try the
    # recordings first and keep chronological order for equal retries.
    order = sorted((min(due.values()), -start, event_id)
                   for event_id, (start, due, _) in candidates.items() if due)
    for _, _, event_id in order:
        _, due, incomplete = candidates[event_id]
        for key in sorted(due, key=lambda k: (_source(k) == "yuanbao", due[k])):
            yield event_id, key, due[key], incomplete


def _sync_upcoming(db, client, link, now):
    meetings = {}
    cursor = ""
    complete = True
    with db() as conn:
        _check_link(conn, link)
    for _ in range(10):
        rows, token = client.upcoming(link["profile"], cursor)
        if any(isinstance(r, dict) and r.get("has_more_sub_meeting") in (True, 1, "1") for r in rows):
            complete = False
        with db() as conn:
            _check_link(conn, link)
            for raw in calendar.expand(rows):
                try:
                    item = calendar.occurrence(link, raw, True)
                except (ValueError, TypeError, OverflowError, OSError):
                    complete = False
                    continue
                if item.end > now and calendar.allowed(link, item, calendar.existing(conn, item, True)):
                    meetings[item.id] = item
        if not token:
            break
        if token == cursor:
            raise MeetingError("腾讯会议分页异常，请稍后重试。")
        cursor = token
    else:
        complete = False

    # Preserve a verified link if a transient detail lookup fails for an unchanged time.
    with db() as conn:
        saved = {r["id"]: r for r in conn.execute(
            "SELECT id,join_url,started FROM tencent_events WHERE group_id=? AND teacher_id=? AND account=? "
            "AND phase='upcoming' AND removed=0 AND join_url<>''",
            (link["group_id"], link["teacher_id"], link["account"]))}
    # Only consult meeting details for missing links. A series can share one invitation.
    details = {}
    warning = "" if complete else "待开始会议列表不完整，已保留上次的日程。"
    for item in sorted(meetings.values(), key=lambda event: event.start):
        if item.url:
            continue
        previous = saved.get(item.id)
        if previous and previous["started"] == item.start:
            item.url = previous["join_url"]
            continue
        if item.series not in details and len(details) < 3:
            with db() as conn:
                _check_link(conn, link)
            details[item.series] = ""
            try:
                raw = client.details(link["profile"], item.meeting_id, item.sub_id)
                details[item.series] = calendar.join_link(raw)
            except (LoginExpired, MeetingOffline):
                raise
            except MeetingError as exc:
                warning = "暂未取得部分入会链接：" + str(exc)
        item.url = details.get(item.series, "")

    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        _check_link(conn, link)
        keys = link["group_id"], link["teacher_id"], link["account"]
        for row in conn.execute("SELECT id,ended FROM tencent_events WHERE group_id=? AND teacher_id=? AND account=? "
                                "AND phase='upcoming' AND removed=0", keys):
            if row["id"] not in meetings and (complete or row["ended"] <= now):
                conn.execute("UPDATE tencent_events SET phase='hidden',join_url='',meeting_code='',revision=revision+1 "
                             "WHERE id=?", (row["id"],))
        for item in meetings.values():
            calendar.save_upcoming(conn, link, item)
    return warning


def synchronize(db, client, link, now):
    end = local_time(link["window_end"] or now)
    start = end - timedelta(days=HISTORY_DAYS)
    cursor, warning = link["cursor"], ""
    try:
        warning = _sync_upcoming(db, client, link, now)
    except (LoginExpired, MeetingOffline):
        raise
    except MeetingError as exc:
        warning = "待开始会议同步失败：" + str(exc)
    candidates = {}
    for _ in range(PAGES_PER_RUN):
        with db() as conn:
            _check_link(conn, link)
        meetings, token = client.history(link["profile"], start, end, cursor)
        with db() as conn:
            pending, skipped = _save_page(conn, link, meetings)
        candidates.update(pending)
        if skipped:
            warning = "部分会议的时间或场次信息不完整，已跳过。"
        if token and token == cursor:
            raise MeetingError("腾讯会议分页异常，请稍后重试。")
        cursor = token
        if not cursor:
            break

    # Explicitly selected older meetings may be outside the normal rolling window.
    with db() as conn:
        _check_link(conn, link)
        for row in conn.execute("""SELECT id,started,files_json FROM tencent_events
            WHERE group_id=? AND teacher_id=? AND account=? AND picked=1 AND removed=0
            AND phase='ended' AND minute_status IN ('pending','unavailable','partial')""",
            (link["group_id"], link["teacher_id"], link["account"])):
            if row["id"] in candidates:
                continue
            files = json.loads(row["files_json"])
            due = {k: v.get("tries", 0) for k, v in files.items()
                   if not v.get("text") and v.get("retry", 0) <= now}
            candidates[row["id"]] = (row["started"], due, {"record": False, "yuanbao": False})
    errors = {}
    remaining = MINUTES_PER_RUN
    for event_id, file_id, tries, incomplete in _minute_requests(candidates):
        if not remaining:
            break
        source = _source(file_id)
        with db() as conn:
            _check_link(conn, link)
            row = conn.execute("SELECT files_json FROM tencent_events WHERE id=? AND removed=0", (event_id,)).fetchone()
            files = json.loads(row[0]) if row else {}
            if file_id not in files or (source == "yuanbao" and _minute_source(files) == "record"):
                continue
        remaining -= 1
        try:
            if source == "yuanbao":
                text = client.yuanbao_minutes(link["profile"], file_id.removeprefix(NOTE_PREFIX))
            else:
                text = client.minutes(link["profile"], file_id)
        except (LoginExpired, MeetingOffline):
            raise
        except MeetingError as exc:
            errors[event_id], text = str(exc), ""
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            _check_link(conn, link)
            row = conn.execute("SELECT files_json FROM tencent_events WHERE id=? AND removed=0", (event_id,)).fetchone()
            if not row:
                continue
            files = json.loads(row[0])
            if file_id not in files:
                continue
            if text:
                files[file_id] = {"text": text}
            else:
                delay = (1800, 12 * 3600, 86400, 3 * 86400, 7 * 86400)[min(tries, 4)]
                files[file_id] = {"tries": tries + 1, "retry": now + delay}
            status = _minute_status(files, incomplete)
            if status == "ready":
                errors.pop(event_id, None)
            conn.execute("UPDATE tencent_events SET files_json=?, minute_status=? WHERE id=?",
                         (json.dumps(files, ensure_ascii=False), status, event_id))
    return cursor, int(end.timestamp()) if cursor else 0, next(iter(errors.values()), warning)


class MeetingService:
    """One scheduler per server. No network I/O while holding a SQLite transaction."""

    def __init__(self, db, client):
        self.db = db
        self.client = client
        self.lock = threading.Lock()
        self.pending = {}
        self.running = None
        self.wake = threading.Event()
        self.previews = {}
        self.browsing = set()

    def read(self, user, event_id=None):
        key = user["group_id"], user["id"]
        with self.lock, self.db() as conn:
            conn.execute("BEGIN")
            fresh = workspaces.fresh_user(conn, user)
            if not fresh or fresh["force_password"]:
                raise PermissionError("请重新登录。")
            events = visible_events(conn, fresh, event_id)
            if event_id:
                return events[0] if events else None
            result = {"events": events}
            if fresh["role"] != "teacher":
                return result
            row = conn.execute("SELECT * FROM tencent_connections WHERE group_id=? AND teacher_id=?", key).fetchone()
            state = {"available": self.client.available, "status": "disconnected"}
            pending = self.pending.get(key)
            if row:
                state.update({field: row[field] for field in (
                    "nickname", "mode", "pattern", "visibility", "shared_group", "last_sync", "next_run", "error", "interval_minutes")})
                state["status"] = "expired" if row["expired"] else "active" if row["mode"] else "connected"
                state["syncing"] = bool(row["profile"] == self.running or
                                        (self.client.available and 0 < row["next_run"] <= time.time()))
                state["more"] = bool(row["cursor"])
                counts = conn.execute(
                    "SELECT COUNT(*), COUNT(CASE WHEN minute_status IN ('ready','partial') THEN 1 END) "
                    "FROM tencent_events WHERE group_id=? AND teacher_id=? AND account=? AND removed=0 "
                    "AND (phase='ended' OR (phase='upcoming' AND ended>?))",
                    (*key, row["account"], int(time.time()))).fetchone()
                state.update(imported=counts[0], with_minutes=counts[1])
            if pending:
                if pending.get("error"):
                    state["error"] = pending["error"]
                else:
                    state["status"] = "authorizing"
                    state["renewing"] = bool(row)
                    state.pop("error", None)
                    if pending["session"] == user["_session_token_hash"]:
                        state["auth_url"] = pending.get("url", "")
            return {**result, "connection": state}

    def _login(self, key, pending):
        profile = pending["profile"]

        def on_process(process):
            with self.lock:
                if self.pending.get(key) is not pending:
                    process.kill()
                else:
                    pending["process"] = process

        def on_link(url):
            with self.lock:
                if self.pending.get(key) is pending:
                    pending["url"] = url

        saved = False
        try:
            account, nickname = self.client.authorize(profile, on_link, on_process)
            with self.lock:
                if self.pending.get(key) is not pending:
                    return
                with self.db() as conn:
                    conn.execute("BEGIN IMMEDIATE")
                    _teacher(conn, key)
                    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
                    if not conn.execute("SELECT 1 FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>=?",
                                        (pending["session"], key[1], now)).fetchone():
                        raise MeetingError("平台登录已失效，请重新登录后连接腾讯会议。")
                    previous = pending.get("previous")
                    if previous:
                        changed = conn.execute(
                            "UPDATE tencent_connections SET profile=?,nickname=?,expired=0,error='',"
                            "next_run=CASE WHEN mode<>'' THEN ? ELSE 0 END "
                            "WHERE group_id=? AND teacher_id=? AND profile=? AND expired=1 AND account=?",
                            (profile, nickname, int(time.time()), *key, previous, account)).rowcount
                        if not changed:
                            raise MeetingError("账号不匹配，请使用原腾讯会议账号重新授权。")
                    else:
                        conn.execute("INSERT INTO tencent_connections(group_id,teacher_id,profile,account,nickname) "
                                     "VALUES(?,?,?,?,?)", (*key, profile, account, nickname))
                saved = True
                del self.pending[key]
            if previous:
                self._forget(previous)
                self.wake.set()
        except Exception as exc:
            with self.lock:
                if self.pending.get(key) is pending:
                    self.pending[key] = {"error": str(exc) if isinstance(exc, MeetingError) else
                                         "腾讯会议连接失败，请稍后重试。"}
        finally:
            if not saved:
                self._forget(profile)

    def _forget(self, profile):
        try:
            self.client.forget(profile)
        except OSError:
            logging.error("Could not clean up an inactive Tencent Meeting profile")

    def _expire(self, conn, profile):
        self.previews.pop(profile, None)
        conn.execute("UPDATE tencent_connections SET expired=1,next_run=0,error=? WHERE profile=?",
                     (str(LoginExpired()), profile))

    def _check_logins(self):
        # Reconcile a stale active flag after a restart without reading any meetings.
        with self.db() as conn:
            profiles = [r[0] for r in conn.execute("SELECT profile FROM tencent_connections WHERE expired=0")]
        for profile in profiles:
            if self.client.needs_login(profile):
                with self.lock, self.db() as conn:
                    self._expire(conn, profile)

    def browse(self, user, body):
        """Return an owner-only preview. Never accept titles, links or meeting IDs from the browser."""
        key = user["group_id"], user["id"]
        now = int(time.time())
        with self.lock, self.db() as conn:
            _teacher(conn, key)
            row = conn.execute("SELECT * FROM tencent_connections WHERE group_id=? AND teacher_id=?", key).fetchone()
            if row and row["expired"]:
                raise LoginExpired()
            if not row or not row["mode"] or not self.client.available:
                raise ValueError("请先连接腾讯会议并设置同步范围。")
            link = dict(row)
            profile = row["profile"]
            if profile == self.running or profile in self.browsing:
                raise RuntimeError("正在同步或读取会议，请稍后重试。")
            preview = self.previews.get(profile)
            if body.get("preview"):
                self._preview(user, row, body)
                if body.get("older") is True and not preview["cursors"]:
                    preview["end"] -= HISTORY_DAYS * 86400
                    preview["cursors"][False] = ""
            else:
                preview = {"token": secrets.token_hex(16), "session": user["_session_token_hash"],
                           "until": now + 900, "end": now, "items": {}, "cursors": {True: "", False: ""}}
            self.browsing.add(profile)
        try:
            warnings = []
            for scheduled, cursor in list(preview["cursors"].items()):
                with self.db() as conn:
                    _check_link(conn, link)
                try:
                    if scheduled:
                        rows, token = self.client.upcoming(profile, cursor)
                        rows = calendar.expand(rows)
                    else:
                        end = local_time(preview["end"])
                        rows, token = self.client.history(profile, end - timedelta(days=HISTORY_DAYS), end, cursor)
                except (LoginExpired, MeetingOffline):
                    raise
                except MeetingError as exc:
                    warnings.append(("待开始会议" if scheduled else "历史会议") + "暂时无法读取：" + str(exc))
                    continue
                if token and token == cursor:
                    raise MeetingError("腾讯会议分页异常，请重新读取。")
                with self.db() as conn:
                    for raw in rows:
                        try:
                            event = calendar.occurrence(link, raw, scheduled)
                        except (ValueError, TypeError, OverflowError, OSError):
                            continue
                        if scheduled and event.end <= now:
                            continue
                        calendar.existing(conn, event, scheduled)
                        # Retain only the minute lookup keys, never raw descriptions or passwords.
                        files = {}
                        if not scheduled:
                            files, _, _ = _record_files(raw, {})
                            files.update(_note_files(raw, {})[0])
                        preview["items"][event.id] = (event, scheduled, files)
                if token:
                    preview["cursors"][scheduled] = token
                else:
                    del preview["cursors"][scheduled]
            with self.lock, self.db() as conn:
                _check_link(conn, link)
                items = []
                names = _group_names(conn, key[0])
                for event, scheduled, _ in preview["items"].values():
                    existing = calendar.existing(conn, event, scheduled)
                    removed = bool(existing and existing["removed"])
                    if not removed:
                        category = (existing and existing["group_override"]) or meeting_group(event.title, names)
                        items.append({**event.summary(scheduled, bool(existing), removed), "meeting_group": category})
                self.previews[profile] = preview
                return {"preview": preview["token"], "items": items, "more": bool(preview["cursors"]),
                        "since": local_time(preview["end"] - HISTORY_DAYS * 86400).date().isoformat(),
                        "warning": " ".join(warnings)}
        except LoginExpired:
            with self.lock, self.db() as conn:
                self._expire(conn, profile)
            raise
        finally:
            with self.lock:
                self.browsing.discard(profile)

    def _preview(self, user, row, body):
        preview = self.previews.get(row["profile"])
        if (not preview or preview["until"] <= time.time() or preview["token"] != body.get("preview")
                or preview["session"] != user["_session_token_hash"]):
            raise RuntimeError("会议列表已过期，请重新选择会议。")
        return preview

    def _pick(self, conn, user, row, body, now):
        preview = self._preview(user, row, body)
        selected = body.get("ids")
        if (not isinstance(selected, list) or not 1 <= len(selected) <= 100
                or any(not isinstance(k, str) or k not in preview["items"] for k in selected)):
            raise ValueError("请从列表中选择 1 至 100 场会议。")
        link = dict(row)
        if "visibility" in body:
            _, _, link["visibility"], link["shared_group"] = _settings(conn, user, {**body, "mode":"all"})
        custom = (link["visibility"], link["shared_group"]) != (row["visibility"], row["shared_group"])
        for key in set(selected):
            item, scheduled, files = preview["items"][key]
            if calendar.existing(conn, item, scheduled) or (scheduled and item.end <= now):
                raise RuntimeError("会议状态已变化，请重新读取会议列表。")
            if scheduled:
                calendar.save_upcoming(conn, link, item, picked=True)
            else:
                raw = dict(subject=item.title, meeting_id=item.meeting_id, sub_meeting_id=item.sub_id,
                           start_time=item.start, end_time=item.end)
                _save_page(conn, link, [raw], picked=True)
                if files:
                    conn.execute("UPDATE tencent_events SET files_json=?,minute_status='pending' WHERE id=?",
                                 (json.dumps(files), key))
            if custom:
                conn.execute("UPDATE tencent_events SET scope_override=1 WHERE id=?", (key,))
        if body.get("selected_only") is True:
            conn.execute("UPDATE tencent_connections SET mode='selected',pattern='' WHERE profile=?", (row["profile"],))
        conn.execute("UPDATE tencent_connections SET next_run=?,cursor='',window_end=0 WHERE profile=?",
                     (now, row["profile"]))

    def change(self, user, action, body, audit):
        key = user["group_id"], user["id"]
        now = int(time.time())
        cleanup = None
        with self.lock:
            with self.db() as conn:
                conn.execute("BEGIN IMMEDIATE")
                teacher = _teacher(conn, key)
                row = conn.execute("SELECT * FROM tencent_connections WHERE group_id=? AND teacher_id=?", key).fetchone()
                pending = self.pending.get(key)
                if action in ("rename", "note", "share", "remove", "classify"):
                    event_id = body.get("id")
                    event = conn.execute("SELECT * FROM tencent_events WHERE id=? AND group_id=? AND teacher_id=? AND removed=0",
                                         (str(event_id), *key)).fetchone()
                    if not event:
                        raise ValueError("未找到可管理的腾讯会议。")
                    if body.get("version", 0 if action == "remove" else None) != event["revision"]:
                        raise RuntimeError("会议已有变化，请刷新后重试。")
                    if action == "note" and event["phase"] != "ended":
                        raise ValueError("会议结束后才可以补充纪要。")
                    if action == "remove":
                        conn.execute("UPDATE tencent_events SET removed=1,title='',started=0,ended=0,files_json='{}',join_url='',meeting_code='',"
                                     "visibility='private',shared_group='',display_title='',supplement='',group_override='' WHERE id=?", (event_id,))
                    elif action == "classify":
                        category = body.get("group_override")
                        if category not in ("", "all", "unknown") and category not in [
                                "sub:" + name for name in _group_names(conn, key[0])]:
                            raise ValueError("请选择本课题组已有的小组或全体组会。")
                        conn.execute("UPDATE tencent_events SET group_override=?,revision=revision+1 WHERE id=?",
                                     (category, event_id))
                    elif action == "share":
                        if not row or not row["mode"] or row["expired"] or row["account"] != event["account"]:
                            raise ValueError("请先连接原腾讯会议账号并开启同步。")
                        _, _, scope, group = _settings(conn, teacher, {**body, "mode": "all"})
                        conn.execute("UPDATE tencent_events SET visibility=?,shared_group=?,scope_override=1,"
                                     "revision=revision+1 WHERE id=?", (scope, group, event_id))
                    else:
                        field, label, limit = ("display_title", "会议名称", 300) if action == "rename" else (
                            "supplement", "补充纪要", 30000)
                        value = workspaces.text(body.get("content"), label, limit)
                        conn.execute(f"UPDATE tencent_events SET {field}=?,revision=revision+1 WHERE id=?", (value, event_id))
                elif action == "cancel":
                    if not pending or pending.get("error"):
                        raise RuntimeError("授权已结束，请刷新查看连接状态。")
                    if pending["session"] != user["_session_token_hash"]:
                        raise PermissionError("请在发起授权的窗口取消。")
                elif action == "disconnect":
                    # Older tabs send disconnect when cancelling a login.
                    if pending and pending.get("previous"):
                        raise RuntimeError("正在重新授权，请先取消授权。")
                    if row:
                        self.previews.pop(row["profile"], None)
                        conn.execute("DELETE FROM tencent_connections WHERE group_id=? AND teacher_id=?", key)
                        conn.execute("UPDATE tencent_events SET phase='hidden',join_url='',meeting_code='' "
                                     "WHERE group_id=? AND teacher_id=? AND phase='upcoming'", key)
                        conn.execute("UPDATE tencent_events SET visibility='private',shared_group='',scope_override=1,revision=revision+1 "
                                     "WHERE group_id=? AND teacher_id=?", key)
                        if self.running != row["profile"]:
                            cleanup = row["profile"]
                elif not self.client.available:
                    raise MeetingError("服务器未启用腾讯会议连接。")
                elif action in ("connect", "renew"):
                    if action == "renew" and (not row or not row["expired"]):
                        raise ValueError("仅授权失效的连接可以重新授权。")
                    if (action == "connect" and row) or (pending and not pending.get("error")):
                        raise ValueError("已有腾讯会议连接或授权请求，请刷新后查看。")
                elif action in ("configure", "sync", "pick"):
                    if not row or row["expired"]:
                        raise ValueError("请先连接有效的腾讯会议账号。")
                    if self.running == row["profile"] or row["profile"] in self.browsing:
                        raise ValueError("正在同步，请稍后再试。")
                    if action == "pick":
                        self._pick(conn, user, row, body, now)
                    elif action == "configure":
                        interval = body.get("interval_minutes", row["interval_minutes"])
                        if type(interval) is not int or interval not in calendar.INTERVALS:
                            raise ValueError("请选择有效的自动同步间隔。")
                        self.previews.pop(row["profile"], None)
                        settings = _settings(conn, teacher, body)
                        # A narrower rule immediately withdraws any previous audience.
                        if settings != tuple(row[k] for k in ("mode", "pattern", "visibility", "shared_group")):
                            conn.execute("UPDATE tencent_events SET visibility='private',shared_group='',revision=revision+1 "
                                         "WHERE group_id=? AND teacher_id=? AND account=?", (*key, row["account"]))
                        conn.execute("UPDATE tencent_connections SET mode=?, pattern=?, visibility=?, shared_group=?, "
                                     "interval_minutes=?, next_run=?, cursor='', window_end=0, error='' WHERE group_id=? AND teacher_id=?",
                                     (*settings, interval, now, *key))
                    else:
                        if not row["mode"]:
                            raise ValueError("请先设置同步范围。")
                        if now - row["last_attempt"] < 60:
                            raise ValueError("刚刚已尝试同步，请一分钟后再试。")
                        conn.execute("UPDATE tencent_connections SET next_run=?, error='' WHERE group_id=? AND teacher_id=?",
                                     (now, *key))
                else:
                    raise ValueError("不支持的腾讯会议操作。")
                audit(conn, teacher, "tencent_meeting_" + action, "events", group_id=key[0])
            if action in ("connect", "renew"):
                pending = {"profile": secrets.token_hex(16), "session": user["_session_token_hash"]}
                if action == "renew":
                    pending["previous"] = row["profile"]
                self.pending[key] = pending
                threading.Thread(target=self._login, args=(key, pending), name="tmeet-login", daemon=True).start()
            elif action in ("disconnect", "cancel"):
                self.pending.pop(key, None)
                if pending and pending.get("process") and pending["process"].poll() is None:
                    pending["process"].kill()
            elif action in ("configure", "sync", "pick"):
                self.wake.set()
        if cleanup:
            self._forget(cleanup)

    def run_due(self):
        if not self.client.available:
            return False
        now = int(time.time())
        with self.lock, self.db() as conn:
            for profile, preview in list(self.previews.items()):
                if preview["until"] <= now:
                    del self.previews[profile]
            if self.running:
                return False
            row = conn.execute("SELECT * FROM tencent_connections WHERE next_run>0 AND next_run<=? "
                               "AND mode<>'' AND expired=0 ORDER BY next_run LIMIT 1", (now,)).fetchone()
            if not row:
                return False
            link = dict(row)
            profile = link["profile"]
            if profile in self.browsing:
                return False
            interval = link["interval_minutes"] * 60
            conn.execute("UPDATE tencent_connections SET last_attempt=?,next_run=? WHERE profile=?",
                         (now, now + interval, profile))
            self.running = profile
        expired, cleanup, error = False, False, ""
        cursor, window_end, last_sync = "", 0, link["last_sync"]
        try:
            cursor, window_end, error = synchronize(self.db, self.client, link, now)
            last_sync = now
        except MeetingOffline as exc:
            interval = min(interval, 300)
            cursor, window_end = link["cursor"], link["window_end"]
            error = str(exc)
        except LoginExpired:
            expired = True
            error = str(LoginExpired())
        except PermissionError:
            expired = cleanup = True
            error = "课题组访问权限已变更，请确认权限后重新授权。"
        except MeetingError as exc:
            error = str(exc)
        except Exception as exc:
            logging.error("Tencent Meeting sync failed (%s)", type(exc).__name__)
            error = "同步暂未完成，稍后会自动重试。"
        finally:
            with self.lock, self.db() as conn:
                self.running = None
                changed = conn.execute("UPDATE tencent_connections SET last_sync=?,error=?,expired=?,next_run=?,"
                                       "cursor=?,window_end=? WHERE profile=?",
                                       (last_sync, error, int(expired), 0 if expired else now + interval,
                                        cursor, window_end, profile)).rowcount
                if expired:
                    self.previews.pop(profile, None)
                if cleanup and changed:
                    conn.execute("UPDATE tencent_events SET phase='hidden',join_url='',meeting_code='' "
                                 "WHERE group_id=? AND teacher_id=? AND account=? AND phase='upcoming'",
                                 (link["group_id"], link["teacher_id"], link["account"]))
                cleanup = cleanup or not changed
            if cleanup:
                self._forget(profile)
        return True

    def _clear_inactive_profiles(self):
        # A cancelled login, server restart or deleted account can leave an
        # encrypted profile without a connection. Only inspect our private root.
        with self.lock, self.db() as conn:
            active = {row[0] for row in conn.execute("SELECT profile FROM tencent_connections")}
            active.update(item.get("profile") for item in self.pending.values())
            active.add(self.running)
            stale = set(self.client.profiles()).difference(active)
        for profile in stale:
            self._forget(profile)

    def start(self):
        if not self.client.available:
            return

        def loop():
            try:
                self._check_logins()
            except Exception as exc:
                logging.error("Tencent Meeting login check unavailable (%s)", type(exc).__name__)
            cleanup_after = 0
            while True:
                try:
                    if time.monotonic() >= cleanup_after:
                        cleanup_after = time.monotonic() + 3600
                        self._clear_inactive_profiles()
                    if self.run_due():
                        continue
                except Exception as exc:
                    logging.error("Tencent Meeting scheduler unavailable (%s)", type(exc).__name__)
                self.wake.wait(60)
                self.wake.clear()

        threading.Thread(target=loop, name="tmeet-sync", daemon=True).start()
