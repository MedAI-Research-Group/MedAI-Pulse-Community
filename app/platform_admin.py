"""Platform-administrator console operations with strict multi-tenant boundaries."""
from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import platform
import re
import shutil
import sqlite3
import tarfile
import tempfile
import threading
import time
import zipfile
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import BinaryIO

if __package__:
    from . import finance
else:
    import finance

TENANT_SAFE_AUDIT_ACTIONS = frozenset({
    "login",
    "logout",
    "change_password",
    "compute_platform_launch",
    "create_account",
    "update_account",
    "update_account_roles",
    "delete_account",
    "approve_teacher_registration",
    "reject_teacher_registration",
    "approve_student_registration",
    "reject_student_registration",
    "create_workspace",
    "update_research_group",
    "platform_update_teacher",
    "platform_revoke_session",
    "platform_create_backup",
    "platform_download_backup",
    "platform_export_audit_logs",
    "platform_create_release_note",
    "platform_update_release_note",
    "platform_delete_release_note",
})

AUDIT_CATEGORY_LABELS = {
    "auth": "安全认证",
    "accounts": "账号与角色",
    "governance": "审批与空间",
    "ops": "运维与备份",
    "records": "业务记录",
}

ACTION_TO_CATEGORY = {
    "login": "auth",
    "logout": "auth",
    "change_password": "auth",
    "compute_platform_launch": "auth",
    "platform_revoke_session": "auth",
    "create_account": "accounts",
    "update_account": "accounts",
    "update_account_roles": "accounts",
    "delete_account": "accounts",
    "update_profile": "accounts",
    "platform_update_teacher": "accounts",
    "approve_teacher_registration": "governance",
    "reject_teacher_registration": "governance",
    "approve_student_registration": "governance",
    "reject_student_registration": "governance",
    "create_workspace": "governance",
    "update_research_group": "governance",
    "platform_bind_pending_output": "governance",
    "platform_dismiss_pending_output": "governance",
    "platform_create_release_note": "governance",
    "platform_update_release_note": "governance",
    "platform_delete_release_note": "governance",
    "platform_create_backup": "ops",
    "platform_download_backup": "ops",
    "platform_export_audit_logs": "ops",
    "import": "ops",
}

MAX_AUDIT_EXPORT_ROWS = 10_000
BEIJING_TIMEZONE = timezone(timedelta(hours=8))
MANUAL_BACKUP_RETENTION = 14
BACKUP_ID_PATTERN = re.compile(r"^(daily|manual|legacy)/([A-Za-z0-9._-]+)$")
BACKUP_LOCK = threading.Lock()
STEPUP_LOCK = threading.RLock()
STEPUP_ATTEMPTS: dict[tuple[int, str], list[float]] = {}
STEPUP_WINDOW_SECONDS = 900
STEPUP_ATTEMPT_LIMIT = 5
CSV_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


class BackupConflictError(RuntimeError):
    """Raised when another backup operation is already running."""


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def sanitize_user_agent(value: str | None) -> str:
    if not isinstance(value, str):
        return ""
    cleaned = "".join(ch for ch in value if ch.isprintable()).strip()
    return cleaned[:256]


def summarize_user_agent(ua: str) -> str:
    raw = (ua or "").strip()
    if not raw:
        return "未知设备"
    browser = "浏览器"
    if "Edg/" in raw:
        browser = "Edge"
    elif "Chrome/" in raw and "Chromium" not in raw:
        browser = "Chrome"
    elif "Firefox/" in raw:
        browser = "Firefox"
    elif "Safari/" in raw and "Chrome/" not in raw:
        browser = "Safari"
    elif "curl/" in raw.lower():
        browser = "curl"
    elif "python" in raw.lower():
        browser = "Python 客户端"
    os_name = ""
    if "Windows" in raw:
        os_name = "Windows"
    elif "iPhone" in raw or "iPad" in raw:
        os_name = "iOS"
    elif "Android" in raw:
        os_name = "Android"
    elif "Mac OS X" in raw or "Macintosh" in raw:
        os_name = "macOS"
    elif "Linux" in raw:
        os_name = "Linux"
    return f"{browser} · {os_name}" if os_name else browser


def ensure_platform_admin_schema(conn: sqlite3.Connection) -> None:
    """Idempotently migrate audit_log and sessions for platform administration."""
    audit_columns = {row["name"] for row in conn.execute("PRAGMA table_info(audit_log)")}
    for column, definition in {
        "group_id": "INTEGER",
        "actor_username": "TEXT",
        "actor_name": "TEXT",
        "client_ip": "TEXT",
    }.items():
        if column not in audit_columns:
            conn.execute(f"ALTER TABLE audit_log ADD COLUMN {column} {definition}")

    conn.execute(
        """
        UPDATE audit_log
        SET actor_username = (SELECT username FROM users WHERE users.id = audit_log.user_id),
            actor_name     = (SELECT name FROM users WHERE users.id = audit_log.user_id),
            group_id       = COALESCE(group_id, (SELECT group_id FROM users WHERE users.id = audit_log.user_id))
        WHERE actor_username IS NULL AND user_id IS NOT NULL
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at DESC, id DESC)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_audit_log_action_created ON audit_log(action, created_at DESC)")

    session_columns = {row["name"] for row in conn.execute("PRAGMA table_info(sessions)")}
    for column, definition in {
        "session_id": "TEXT",
        "client_ip": "TEXT",
        "user_agent": "TEXT",
        "last_seen_at": "TEXT",
    }.items():
        if column not in session_columns:
            conn.execute(f"ALTER TABLE sessions ADD COLUMN {column} {definition}")

    used_ids = {
        row["session_id"]
        for row in conn.execute("SELECT session_id FROM sessions WHERE session_id IS NOT NULL AND session_id<>''")
    }
    missing = conn.execute(
        "SELECT token_hash, created_at FROM sessions WHERE session_id IS NULL OR session_id=''"
    ).fetchall()
    for row in missing:
        candidate = hashlib.sha256(row["token_hash"].encode()).hexdigest()[:16]
        nonce = 0
        while candidate in used_ids:
            nonce += 1
            candidate = hashlib.sha256(f"{row['token_hash']}:{nonce}".encode()).hexdigest()[:16]
        used_ids.add(candidate)
        conn.execute(
            "UPDATE sessions SET session_id=?, last_seen_at=COALESCE(NULLIF(last_seen_at,''), ?) WHERE token_hash=?",
            (candidate, row["created_at"], row["token_hash"]),
        )
    conn.execute("UPDATE sessions SET last_seen_at=created_at WHERE last_seen_at IS NULL OR last_seen_at=''")
    conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_session_id ON sessions(session_id)")


def record_stepup_attempt(user_id: int, ip: str) -> bool:
    key = (user_id, ip)
    with STEPUP_LOCK:
        now = time.monotonic()
        recent = [ts for ts in STEPUP_ATTEMPTS.get(key, []) if now - ts < STEPUP_WINDOW_SECONDS]
        if len(recent) >= STEPUP_ATTEMPT_LIMIT:
            STEPUP_ATTEMPTS[key] = recent
            return False
        STEPUP_ATTEMPTS[key] = recent
        return True


def record_stepup_failure(user_id: int, ip: str) -> None:
    key = (user_id, ip)
    with STEPUP_LOCK:
        now = time.monotonic()
        recent = [ts for ts in STEPUP_ATTEMPTS.get(key, []) if now - ts < STEPUP_WINDOW_SECONDS]
        recent.append(now)
        STEPUP_ATTEMPTS[key] = recent


def clear_stepup_failures(user_id: int, ip: str) -> None:
    with STEPUP_LOCK:
        STEPUP_ATTEMPTS.pop((user_id, ip), None)


def sqlite_integrity(db_file: Path, *, immutable: bool = False) -> str:
    if not db_file.is_file():
        return "missing"
    suffix = "?mode=ro&immutable=1" if immutable else "?mode=ro"
    try:
        with closing(sqlite3.connect(db_file.as_uri() + suffix, uri=True, timeout=2)) as ro_conn:
            rows = ro_conn.execute("PRAGMA integrity_check").fetchall()
            return "ok" if rows == [("ok",)] else "; ".join(str(r[0]) for r in rows[:3])
    except sqlite3.Error as exc:
        return f"error: {exc}"


def dir_stats(directory: Path) -> tuple[int, int]:
    if not directory.is_dir():
        return 0, 0
    count = 0
    total_bytes = 0
    for item in directory.rglob("*"):
        if item.is_file() and not item.is_symlink():
            try:
                total_bytes += item.stat().st_size
            except OSError:
                continue
            count += 1
    return count, total_bytes


def _file_size(path: Path) -> int:
    try:
        return path.stat().st_size
    except FileNotFoundError:
        return 0


def _managed_groups(actor: dict) -> tuple[str, int]:
    if finance.is_teacher_platform_admin(actor):
        return "g.owner_user_id = ?", actor["id"]
    return "g.id = ?", actor["group_id"]


def overview(
    conn: sqlite3.Connection,
    actor: dict,
    *,
    db_path: Path,
    attachments_dir: Path,
    backup_dir: Path,
    started_at: str,
    config_flags: dict,
) -> dict:
    now_str = utc_now_iso()
    teacher_admin = finance.is_teacher_platform_admin(actor)
    group_filter, group_key = _managed_groups(actor)
    att_count, att_bytes = dir_stats(attachments_dir)
    disk_target = backup_dir
    while not disk_target.is_dir() and disk_target != disk_target.parent:
        disk_target = disk_target.parent
    disk = shutil.disk_usage(disk_target)

    workspaces_rows = conn.execute(
        """
        SELECT
          g.id,
          g.name,
          g.workspace_label,
          g.owner_user_id,
          g.created_at,
          COALESCE(owner.name, '') AS owner_name,
          COALESCE(owner.username, '') AS owner_username,
          COUNT(u.id) AS active_users,
          COUNT(CASE WHEN u.role = 'teacher' THEN 1 END) AS teacher_count,
          COUNT(CASE WHEN u.role = 'student' THEN 1 END) AS student_count
        FROM research_groups g
        LEFT JOIN users owner ON owner.id = g.owner_user_id
        LEFT JOIN users u ON (u.group_id = g.id OR u.id = g.owner_user_id) AND u.active = 1
        GROUP BY g.id
        ORDER BY g.id
        """
    ).fetchall()

    counts_row = conn.execute(
        f"""
        SELECT
          (SELECT COUNT(*) FROM research_groups) AS workspaces,
          (SELECT COUNT(*) FROM users) AS total_users,
          (SELECT COUNT(*) FROM users WHERE active=1) AS active_users,
          (SELECT COUNT(*) FROM users WHERE active=1 AND role='teacher') AS active_teachers,
          (SELECT COUNT(*) FROM users WHERE active=1 AND role='student') AS active_students,
          (SELECT COUNT(*) FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.expires_at >= ? AND u.active=1) AS active_sessions,
          CASE WHEN ? THEN (SELECT COUNT(*) FROM teacher_registrations WHERE status='pending')
                       ELSE 0 END AS pending_teacher_registrations,
          (SELECT COUNT(*) FROM student_registrations WHERE status='pending') AS pending_student_registrations,
          (SELECT COUNT(*) FROM pending_output_owners p JOIN research_groups g ON g.id = p.group_id
            WHERE {group_filter}) AS pending_output_claims
        """,
        (now_str, teacher_admin, group_key),
    ).fetchone()

    return {
        "can_manage_teachers": teacher_admin,
        "service": {
            "python_version": platform.python_version(),
            "sqlite_version": sqlite3.sqlite_version,
            "started_at": started_at,
            "server_now": now_str,
        },
        "storage": {
            "db_size": _file_size(db_path),
            "wal_size": _file_size(db_path.with_name(db_path.name + "-wal")),
            "shm_size": _file_size(db_path.with_name(db_path.name + "-shm")),
            "integrity": sqlite_integrity(db_path, immutable=False),
            "attachments_count": att_count,
            "attachments_bytes": att_bytes,
            "disk_free_bytes": disk.free,
            "disk_total_bytes": disk.total,
        },
        "metrics": dict(counts_row),
        "workspaces": [dict(r) for r in workspaces_rows],
        "config": {
            "cookie_secure": bool(config_flags.get("cookie_secure")),
            "trust_proxy": bool(config_flags.get("trust_proxy")),
            "admin_contact_email": str(config_flags.get("admin_contact_email") or ""),
            "smtp_configured": bool(config_flags.get("smtp_configured")),
            "smtp_host": str(config_flags.get("smtp_host") or ""),
            "backup_dir": str(backup_dir),
            "backup_dir_exists": backup_dir.is_dir(),
        },
    }


def list_sessions(conn: sqlite3.Connection, current_session_id: str, now_str: str, user_id: int | None = None) -> dict:
    sql = (
        "SELECT s.session_id, s.user_id, s.client_ip, s.user_agent, s.created_at, s.last_seen_at, s.expires_at, "
        "u.username, u.name, u.role, u.is_platform_admin, u.extra_roles, "
        "EXISTS(SELECT 1 FROM research_groups g WHERE g.owner_user_id = u.id) AS owns_workspace "
        "FROM sessions s JOIN users u ON u.id = s.user_id "
        "WHERE s.expires_at >= ? AND u.active = 1"
    )
    args: list = [now_str]
    if user_id is not None:
        sql += " AND s.user_id = ?"
        args.append(user_id)
    sql += " ORDER BY COALESCE(s.last_seen_at, s.created_at) DESC, s.created_at DESC"
    items = []
    for row in conn.execute(sql, args).fetchall():
        ua = sanitize_user_agent(row["user_agent"])
        items.append({
            "session_id": row["session_id"],
            "user_id": row["user_id"],
            "username": row["username"],
            "name": row["name"],
            "role": row["role"],
            "is_platform_admin": bool(row["is_platform_admin"]),
            "is_admin_role": finance.has_admin_role(row),
            "protected": finance.is_protected_account(row),
            "client_ip": row["client_ip"] or "",
            "user_agent": ua[:160],
            "device_summary": summarize_user_agent(ua),
            "created_at": row["created_at"],
            "last_seen_at": row["last_seen_at"] or row["created_at"],
            "expires_at": row["expires_at"],
            "is_current": row["session_id"] == current_session_id,
        })
    return {"current_session_id": current_session_id, "items": items}


def _user_id(value: object) -> int | None:
    if isinstance(value, str) and re.fullmatch(r"[0-9]{1,19}", value):
        value = int(value)
    return value if type(value) is int and 0 < value <= 2**63 - 1 else None


def _can_revoke_sessions(actor: dict, target: sqlite3.Row) -> bool:
    return (target["id"] == actor["id"] or finance.is_teacher_platform_admin(actor)
            or not finance.is_protected_account(target))


def revoke_sessions_action(conn: sqlite3.Connection, actor: dict, current_session_id: str, body: dict) -> tuple[int, str]:
    actor_id = actor["id"]
    mode = body.get("mode")
    now = utc_now_iso()
    user_fields = "u.*, EXISTS(SELECT 1 FROM research_groups g WHERE g.owner_user_id = u.id) AS owns_workspace"
    denied = "仅教师平台管理员可强制下线教师或管理员会话"
    if mode == "single":
        sid = body.get("session_id")
        if not isinstance(sid, str) or not sid.strip():
            raise ValueError("请指定要下线的会话")
        sid = sid.strip()
        if sid == current_session_id:
            raise ValueError("不能下线当前正在使用的会话")
        row = conn.execute(
            f"SELECT {user_fields} FROM sessions s JOIN users u ON u.id=s.user_id "
            "WHERE s.session_id=? AND s.expires_at>=?", (sid, now),
        ).fetchone()
        if not row:
            raise LookupError("会话不存在或已过期")
        if not _can_revoke_sessions(actor, row):
            raise PermissionError(denied)
        res = conn.execute("DELETE FROM sessions WHERE session_id=?", (sid,))
        return res.rowcount, f"single:{sid}:user:{row['id']}"

    if mode == "user":
        user_id = _user_id(body.get("user_id"))
        if user_id is None:
            raise ValueError("请指定有效的目标用户")
        row = conn.execute(f"SELECT {user_fields} FROM users u WHERE u.id=?", (user_id,)).fetchone()
        if not row:
            raise LookupError("目标账号不存在")
        if not _can_revoke_sessions(actor, row):
            raise PermissionError(denied)
        if user_id == actor_id:
            res = conn.execute(
                "DELETE FROM sessions WHERE user_id=? AND session_id IS NOT ? AND expires_at>=?",
                (user_id, current_session_id, now),
            )
        else:
            res = conn.execute("DELETE FROM sessions WHERE user_id=? AND expires_at>=?", (user_id, now))
        return res.rowcount, f"user:{user_id}"

    if mode == "others":
        if finance.is_teacher_platform_admin(actor):
            res = conn.execute("DELETE FROM sessions WHERE session_id IS NOT ? AND expires_at>=?", (current_session_id, now))
        else:
            targets = conn.execute(
                f"SELECT s.token_hash, {user_fields} FROM sessions s JOIN users u ON u.id=s.user_id "
                "WHERE s.session_id IS NOT ? AND s.expires_at>=?", (current_session_id, now),
            ).fetchall()
            res = conn.executemany(
                "DELETE FROM sessions WHERE token_hash=?",
                ((row["token_hash"],) for row in targets if _can_revoke_sessions(actor, row)),
            )
        return res.rowcount, "others"

    raise ValueError("不支持的会话下线模式")


def audit_category(action: str) -> str:
    return ACTION_TO_CATEGORY.get(action, "records")


def _category_clause(category: str) -> tuple[str, list[str]]:
    if not category or category == "all":
        return "", []
    if category == "records":
        non_record = list(ACTION_TO_CATEGORY)
        placeholders = ",".join("?" for _ in non_record)
        return f"a.action NOT IN ({placeholders})", non_record
    matching = [k for k, v in ACTION_TO_CATEGORY.items() if v == category]
    if not matching:
        return "1=0", []
    placeholders = ",".join("?" for _ in matching)
    return f"a.action IN ({placeholders})", matching


def _audit_date_bound(value: str, *, end_of_day: bool) -> str:
    try:
        timestamp = datetime.fromisoformat(value)
        if re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
            timestamp = timestamp.replace(tzinfo=BEIJING_TIMEZONE)
            if end_of_day:
                timestamp = timestamp.replace(hour=23, minute=59, second=59)
        elif timestamp.tzinfo is None:
            timestamp = timestamp.replace(tzinfo=timezone.utc)
        return timestamp.astimezone(timezone.utc).isoformat()
    except (ValueError, OverflowError):
        raise ValueError("请输入有效的审计日期或时间") from None


def query_audit_logs(conn: sqlite3.Connection, actor: dict, params: dict[str, list[str]], *, for_export: bool = False) -> dict:
    safe_actions = sorted(TENANT_SAFE_AUDIT_ACTIONS)
    safe_placeholders = ",".join("?" for _ in safe_actions)
    # Historical records can lack a group after their actor account was deleted.
    # Group-less events must qualify for the same allowlist as other unowned events.
    if finance.is_teacher_platform_admin(actor):
        group_filter = "a.group_id IN (SELECT id FROM research_groups WHERE owner_user_id=?)"
        group_key = actor["id"]
    else:
        group_filter = "a.group_id = ?"
        group_key = actor["group_id"]
    visibility_sql = f"({group_filter} OR a.action IN ({safe_placeholders}))"
    visibility_args = [group_key, *safe_actions]
    where_clauses = [visibility_sql]
    args = visibility_args.copy()

    category = (params.get("category", [""])[0] or "").strip()
    cat_sql, cat_args = _category_clause(category)
    if cat_sql:
        where_clauses.append(cat_sql)
        args.extend(cat_args)

    action = (params.get("action", [""])[0] or "").strip()
    if action:
        where_clauses.append("a.action = ?")
        args.append(action)

    q = (params.get("q", [""])[0] or "").strip().lower()
    if q:
        like = f"%{q}%"
        where_clauses.append(
            "(lower(COALESCE(a.actor_username, u.username, '')) LIKE ? "
            "OR lower(COALESCE(a.actor_name, u.name, '')) LIKE ? "
            "OR lower(a.action) LIKE ? "
            "OR lower(a.target) LIKE ? "
            "OR lower(COALESCE(a.client_ip, '')) LIKE ?)"
        )
        args.extend([like, like, like, like, like])

    date_from = (params.get("from", [""])[0] or "").strip()
    if date_from:
        where_clauses.append("a.created_at >= ?")
        args.append(_audit_date_bound(date_from, end_of_day=False))

    date_to = (params.get("to", [""])[0] or "").strip()
    if date_to:
        where_clauses.append("a.created_at <= ?")
        args.append(_audit_date_bound(date_to, end_of_day=True))

    where_sql = " AND ".join(where_clauses)
    total = conn.execute(
        f"SELECT COUNT(*) FROM audit_log a LEFT JOIN users u ON u.id = a.user_id WHERE {where_sql}",
        args,
    ).fetchone()[0]

    try:
        page = max(1, int(params.get("page", ["1"])[0] or "1"))
    except ValueError:
        page = 1
    try:
        page_size = min(100, max(1, int(params.get("page_size", ["20"])[0] or "20")))
    except ValueError:
        page_size = 20

    limit = MAX_AUDIT_EXPORT_ROWS if for_export else page_size
    offset = 0 if for_export else min((page - 1) * page_size, total)

    rows = conn.execute(
        f"""
        SELECT
          a.id,
          a.user_id,
          COALESCE(a.actor_username, u.username, '') AS actor_username,
          COALESCE(a.actor_name, u.name, '') AS actor_name,
          a.action,
          a.target,
          a.group_id,
          CASE
            WHEN a.group_id IS NULL THEN '平台全局'
            WHEN g.id IS NULL THEN '空间 ' || a.group_id
            WHEN COALESCE(g.workspace_label, '') <> '' THEN g.name || '（' || g.workspace_label || '）'
            ELSE g.name
          END AS workspace_name,
          COALESCE(a.client_ip, '') AS client_ip,
          a.created_at
        FROM audit_log a
        LEFT JOIN users u ON u.id = a.user_id
        LEFT JOIN research_groups g ON g.id = a.group_id
        WHERE {where_sql}
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT ? OFFSET ?
        """,
        [*args, limit, offset],
    ).fetchall()

    items = []
    for r in rows:
        cat = audit_category(r["action"])
        items.append({
            "id": r["id"],
            "user_id": r["user_id"],
            "actor_username": r["actor_username"],
            "actor_name": r["actor_name"],
            "category": cat,
            "category_label": AUDIT_CATEGORY_LABELS.get(cat, "业务记录"),
            "action": r["action"],
            "target": r["target"],
            "group_id": r["group_id"],
            "workspace_name": r["workspace_name"],
            "client_ip": r["client_ip"],
            "created_at": r["created_at"],
        })

    if for_export:
        return {"items": items, "total": total, "truncated": total > MAX_AUDIT_EXPORT_ROWS}

    return {
        "items": items,
        "total": total,
        "page": page,
        "page_size": page_size,
        "categories": [{"value": k, "label": v} for k, v in AUDIT_CATEGORY_LABELS.items()],
        "actions": [row[0] for row in conn.execute(
            f"SELECT DISTINCT a.action FROM audit_log a WHERE {visibility_sql} ORDER BY a.action",
            visibility_args,
        )],
    }


def csv_safe(value: object) -> str:
    text = "" if value is None else str(value)
    if text and text[0] in CSV_FORMULA_PREFIXES:
        return "'" + text
    return text


def format_audit_csv(items: list[dict]) -> bytes:
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["ID", "时间", "分类", "动作", "操作人姓名", "操作人账号", "所属空间", "来源IP", "目标"])
    for item in items:
        writer.writerow([
            item["id"],
            csv_safe(item["created_at"]),
            csv_safe(item["category_label"]),
            csv_safe(item["action"]),
            csv_safe(item["actor_name"]),
            csv_safe(item["actor_username"]),
            csv_safe(item["workspace_name"]),
            csv_safe(item["client_ip"]),
            csv_safe(item["target"]),
        ])
    return ("\ufeff" + buf.getvalue()).encode("utf-8")


def list_pending_outputs(conn: sqlite3.Connection, actor: dict) -> dict:
    group_filter, group_key = _managed_groups(actor)
    rows = conn.execute(
        f"""
        SELECT
          p.output_id,
          p.group_id,
          p.student_name,
          p.expected_owner_id,
          g.name AS group_name,
          g.workspace_label,
          r.owner_id AS current_owner_id,
          r.data_json,
          COALESCE(u.name, '') AS current_owner_name,
          COALESCE(u.username, '') AS current_owner_username
        FROM pending_output_owners p
        JOIN research_groups g ON g.id = p.group_id
        JOIN records r ON r.id = p.output_id AND r.group_id = p.group_id AND r.collection = 'outputs'
        LEFT JOIN users u ON u.id = r.owner_id AND (u.group_id = g.id OR u.id = g.owner_user_id)
        WHERE {group_filter}
        ORDER BY p.group_id, p.student_name, p.output_id
        """,
        (group_key,),
    ).fetchall()

    items = []
    for row in rows:
        try:
            data = json.loads(row["data_json"])
        except json.JSONDecodeError:
            data = {}
        if not isinstance(data, dict):
            data = {}
        year = data.get("year")
        items.append({
            "output_id": row["output_id"],
            "title": str(data.get("title") or row["output_id"]),
            "type": str(data.get("type") or ""),
            "year": year if type(year) in (int, str) else "",
            "responsible": str(data.get("responsible") or row["student_name"]),
            "group_id": row["group_id"],
            "group_name": row["group_name"],
            "workspace_label": row["workspace_label"] or row["group_name"],
            "student_name": row["student_name"],
            "expected_owner_id": row["expected_owner_id"],
            "current_owner_id": row["current_owner_id"],
            "current_owner_name": row["current_owner_name"],
            "current_owner_username": row["current_owner_username"],
        })

    students = conn.execute(
        f"""
        SELECT u.id, u.username, u.name, u.group_id
        FROM users u
        JOIN research_groups g ON g.id = u.group_id
        WHERE {group_filter} AND u.role = 'student' AND u.active = 1
        ORDER BY u.group_id, u.name, u.username
        """,
        (group_key,),
    ).fetchall()
    candidates_by_group: dict[str, list[dict]] = {}
    for s in students:
        key = str(s["group_id"])
        candidates_by_group.setdefault(key, []).append({
            "id": s["id"],
            "username": s["username"],
            "name": s["name"],
        })
    return {"items": items, "candidates_by_group": candidates_by_group}


def bind_pending_output(conn: sqlite3.Connection, actor: dict, output_id: str, student_id_raw: object, now_str: str) -> dict:
    student_id = _user_id(student_id_raw)
    if student_id is None:
        raise ValueError("请选择有效的学生账号")

    group_filter, group_key = _managed_groups(actor)
    claim = conn.execute(
        f"""
        SELECT p.group_id, r.owner_id, r.data_json
        FROM pending_output_owners p
        JOIN research_groups g ON g.id = p.group_id
        JOIN records r ON r.id = p.output_id AND r.group_id = p.group_id AND r.collection = 'outputs'
        WHERE p.output_id = ? AND {group_filter}
        """,
        (output_id, group_key),
    ).fetchone()
    if not claim:
        raise LookupError("待认领成果不存在或已处理")
    student = conn.execute(
        "SELECT name FROM users WHERE id=? AND group_id=? AND role='student' AND active=1",
        (student_id, claim["group_id"]),
    ).fetchone()
    if not student:
        raise ValueError("所选学生不存在、已停用或不属于该课题组空间")

    try:
        data = json.loads(claim["data_json"])
    except json.JSONDecodeError:
        raise ValueError("成果记录格式无效") from None
    if not isinstance(data, dict):
        raise ValueError("成果记录格式无效")
    data.update(responsible=student["name"], updated_at=now_str)

    conn.execute(
        "UPDATE records SET owner_id=?, data_json=?, updated_at=? WHERE id=? AND group_id=?",
        (student_id, json.dumps(data, ensure_ascii=False), now_str, output_id, claim["group_id"]),
    )
    conn.execute("DELETE FROM pending_output_owners WHERE output_id=?", (output_id,))
    return {
        "output_id": output_id,
        "group_id": claim["group_id"],
        "from_owner_id": claim["owner_id"],
        "to_owner_id": student_id,
        "student_name": student["name"],
    }


def dismiss_pending_output(conn: sqlite3.Connection, actor: dict, output_id: str) -> dict:
    group_filter, group_key = _managed_groups(actor)
    claim = conn.execute(
        f"""
        SELECT p.group_id, p.student_name
        FROM pending_output_owners p
        JOIN research_groups g ON g.id = p.group_id
        WHERE p.output_id = ? AND {group_filter}
        """,
        (output_id, group_key),
    ).fetchone()
    if not claim:
        raise LookupError("待认领记录不存在或已处理")
    conn.execute("DELETE FROM pending_output_owners WHERE output_id=?", (output_id,))
    return {"output_id": output_id, "group_id": claim["group_id"], "student_name": claim["student_name"]}


def parse_backup_id(backup_id: object) -> tuple[str, str]:
    if not isinstance(backup_id, str):
        raise ValueError("备份编号无效")
    match = BACKUP_ID_PATTERN.fullmatch(backup_id)
    if not match:
        raise ValueError("备份编号格式无效")
    kind, name = match.groups()
    if name in {".", ".."} or name.startswith("."):
        raise ValueError("备份名称无效")
    if kind == "legacy" and name in {"daily", "manual"}:
        raise ValueError("备份路径无效")
    return kind, name


def resolve_backup_dir(backup_root: Path, backup_id: str) -> Path:
    kind, name = parse_backup_id(backup_id)
    root = backup_root.resolve()
    parent = root if kind == "legacy" else _unlinked_backup_path(root / kind, root)
    resolved = _unlinked_backup_path(parent / name, root)
    db_file = resolved / "zhixing.db"
    _unlinked_backup_path(db_file, root)
    if not resolved.is_dir() or not db_file.is_file():
        raise LookupError("备份不存在或缺少数据库文件")
    return resolved


def _unlinked_backup_path(path: Path, root: Path) -> Path:
    if path.is_symlink():
        raise PermissionError("拒绝访问符号链接备份路径")
    resolved = path.resolve()
    if not resolved.is_relative_to(root) or resolved != path:
        raise PermissionError("拒绝访问越界或重定向的备份路径")
    return resolved


def _inspect_backup_entry(entry_dir: Path, kind: str, *, integrity: str | None = None) -> dict | None:
    if not entry_dir.is_dir() or entry_dir.is_symlink() or entry_dir.resolve() != entry_dir:
        return None
    backup_id = f"{kind}/{entry_dir.name}"
    if entry_dir.name.startswith(".") or not BACKUP_ID_PATTERN.fullmatch(backup_id):
        return None
    db_file = entry_dir / "zhixing.db"
    if not db_file.is_file() or db_file.is_symlink():
        return None
    att_tar = entry_dir / "attachments.tar.gz"
    has_att_tar = att_tar.is_file() and not att_tar.is_symlink()
    att_dir = entry_dir / "attachments"
    has_att_dir = att_dir.is_dir() and not att_dir.is_symlink() and att_dir.resolve() == att_dir
    try:
        db_stat = db_file.stat()
        att_size = att_tar.stat().st_size if has_att_tar else dir_stats(att_dir)[1] if has_att_dir else 0
    except FileNotFoundError:
        return None
    mtime = db_stat.st_mtime
    return {
        "id": backup_id,
        "kind": kind,
        "kind_label": {"daily": "自动", "manual": "手动", "legacy": "历史"}.get(kind, kind),
        "name": entry_dir.name,
        "created_at": datetime.fromtimestamp(mtime, tz=timezone.utc).isoformat(timespec="seconds"),
        "db_size": db_stat.st_size,
        "attachments_size": att_size,
        "has_attachments": has_att_tar or has_att_dir,
        "integrity": integrity if integrity is not None else sqlite_integrity(db_file, immutable=True),
        "_sort_mtime": mtime,
    }


def list_backups(backup_root: Path) -> dict:
    root = backup_root.resolve()
    items: list[dict] = []
    if root.is_dir():
        for kind in ("daily", "manual"):
            subdir = root / kind
            if subdir.is_dir() and not subdir.is_symlink() and subdir.resolve() == subdir:
                for child in subdir.iterdir():
                    entry = _inspect_backup_entry(child, kind)
                    if entry:
                        items.append(entry)
        for child in root.iterdir():
            if child.name in {"daily", "manual"}:
                continue
            entry = _inspect_backup_entry(child, "legacy")
            if entry:
                items.append(entry)
    items.sort(key=lambda x: (x["_sort_mtime"], x["id"]), reverse=True)
    for item in items:
        item.pop("_sort_mtime", None)
    return {"backup_dir": str(backup_root), "items": items}


def create_manual_backup(db_path: Path, attachments_dir: Path, backup_root: Path) -> dict:
    if not BACKUP_LOCK.acquire(blocking=False):
        raise BackupConflictError("已有备份任务正在执行，请稍后再试")
    try:
        root = backup_root.resolve()
        manual_root = _unlinked_backup_path(root / "manual", root)
        manual_root.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
        target = manual_root / stamp
        suffix = 1
        while target.exists() or target.is_symlink():
            suffix += 1
            target = manual_root / f"{stamp}-{suffix}"
        stage = Path(tempfile.mkdtemp(prefix=f".tmp-{stamp}-", dir=manual_root))
        try:
            os.chmod(stage, 0o700)
        except OSError:
            pass
        try:
            dest_db = stage / "zhixing.db"
            with closing(sqlite3.connect(db_path.as_uri() + "?mode=ro", uri=True, timeout=10)) as src, closing(
                sqlite3.connect(dest_db)
            ) as dst:
                src.backup(dst)
            if sqlite_integrity(dest_db, immutable=True) != "ok":
                raise RuntimeError("备份数据库完整性校验未通过")
            dest_tar = stage / "attachments.tar.gz"
            with tarfile.open(dest_tar, "w:gz") as tar:
                if attachments_dir.is_dir():
                    tar.add(attachments_dir, arcname="attachments",
                            filter=lambda member: member if member.isdir() or member.isfile() or member.islnk() else None)
                else:
                    info = tarfile.TarInfo("attachments")
                    info.type = tarfile.DIRTYPE
                    info.mode = 0o750
                    tar.addfile(info)
            try:
                os.chmod(dest_db, 0o600)
                os.chmod(dest_tar, 0o600)
            except OSError:
                pass
            stage.rename(target)
        except BaseException:
            shutil.rmtree(stage, ignore_errors=True)
            raise

        existing = sorted(
            [
                d
                for d in manual_root.iterdir()
                if d.is_dir() and not d.is_symlink() and d.resolve() == d and not d.name.startswith(".")
                and BACKUP_ID_PATTERN.fullmatch(f"manual/{d.name}")
                and (d / "zhixing.db").is_file() and not (d / "zhixing.db").is_symlink()
            ],
            key=lambda d: ((d / "zhixing.db").stat().st_mtime_ns, d.name),
            reverse=True,
        )
        for stale in existing[MANUAL_BACKUP_RETENTION:]:
            shutil.rmtree(stale, ignore_errors=True)

        entry = _inspect_backup_entry(target, "manual", integrity="ok")
        if not entry:
            raise RuntimeError("备份目录校验失败")
        entry.pop("_sort_mtime", None)
        return entry
    finally:
        BACKUP_LOCK.release()


def build_sanitized_backup_zip(
    backup_root: Path, backup_id: str, *, output: BinaryIO | None = None,
) -> tuple[bytes | BinaryIO, str]:
    backup_dir = resolve_backup_dir(backup_root, backup_id)
    src_db = backup_dir / "zhixing.db"
    with tempfile.TemporaryDirectory(prefix="zhixing-export-") as tmp:
        tmp_dir = Path(tmp)
        sanitized_db = tmp_dir / "zhixing.db"
        src_wal = src_db.with_name("zhixing.db-wal")
        _unlinked_backup_path(src_wal, backup_dir)
        if src_wal.is_file() and src_wal.stat().st_size:
            # Recover committed pages from a legacy snapshot inside the private temporary directory.
            shutil.copyfile(src_db, sanitized_db)
            shutil.copyfile(src_wal, sanitized_db.with_name(src_wal.name))
        else:
            with closing(sqlite3.connect(src_db.as_uri() + "?mode=ro&immutable=1", uri=True, timeout=5)) as src, closing(
                sqlite3.connect(sanitized_db)
            ) as dst:
                src.backup(dst)
        with closing(sqlite3.connect(sanitized_db, timeout=5)) as conn:
            conn.execute("PRAGMA journal_mode=DELETE")
            tables = {name.lower() for (name,) in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if "sessions" in tables:
                conn.execute("DELETE FROM sessions")
            # Personal meeting imports and feedback have private audiences.
            # Keep the server backup intact, but omit them from downloadable copies.
            sanitized = ["sessions_cleared"]
            excluded = set()
            if "schedule_notes" in tables:
                excluded = {row[0] for row in conn.execute("SELECT storage_name FROM attachments WHERE visibility='event'")}
                conn.execute("DELETE FROM attachments WHERE visibility='event'")
                conn.execute("DELETE FROM records WHERE collection='events'")
            for name in ("schedule_alerts", "schedule_notes", "schedule_requests", "schedule_tasks",
                         "tencent_connections", "tencent_events", "feedback_images",
                         "feedback_updates", "platform_feedback"):
                if name in tables:
                    conn.execute(f"DELETE FROM {name}")
                    sanitized.append(name + "_cleared")
            if "sqlite_sequence" in tables:
                conn.execute("DELETE FROM sqlite_sequence WHERE name='sessions' COLLATE NOCASE")
            conn.commit()
            conn.execute("VACUUM")
        if sqlite_integrity(sanitized_db, immutable=True) != "ok":
            raise RuntimeError("导出净化数据库完整性校验失败")

        zip_buffer = io.BytesIO() if output is None else output
        with zipfile.ZipFile(zip_buffer, "w", compression=zipfile.ZIP_DEFLATED, strict_timestamps=False) as zf:
            zf.write(sanitized_db, arcname="zhixing.db")
            att_tar = backup_dir / "attachments.tar.gz"
            att_dir = backup_dir / "attachments"
            if excluded and att_tar.is_file() and not att_tar.is_symlink():
                with tarfile.open(att_tar, "r:gz") as src, zf.open("attachments.tar.gz", "w", force_zip64=True) as out, \
                        tarfile.open(fileobj=out, mode="w|gz") as dst:
                    for entry in src:
                        if entry.isdir():
                            dst.addfile(entry)
                        elif entry.isfile() and Path(entry.name).name not in excluded:
                            with src.extractfile(entry) as content:
                                dst.addfile(entry, content)
            elif att_tar.is_file() and not att_tar.is_symlink():
                zf.write(att_tar, arcname="attachments.tar.gz", compress_type=zipfile.ZIP_STORED)
            elif att_dir.is_dir() and not att_dir.is_symlink() and att_dir.resolve() == att_dir:
                for child in sorted(att_dir.rglob("*")):
                    if child.is_file() and child.name not in excluded and not child.is_symlink() and child.resolve() == child:
                        zf.write(child, arcname=str(Path("attachments") / child.relative_to(att_dir)))
            manifest = {
                "backup_id": backup_id,
                "exported_at": utc_now_iso(),
                "sanitized": sanitized,
            }
            zf.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
        safe_stub = backup_id.replace("/", "-")
        zip_buffer.seek(0)
        return (zip_buffer.getvalue() if output is None else output), f"zhixing-backup-{safe_stub}.zip"
