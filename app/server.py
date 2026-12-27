"""Zhixing Research Hub local multi-user server (Python standard library only)."""
from __future__ import annotations

import hashlib
import hmac
import base64
import ipaddress
import json
import mimetypes
import os
import re
import secrets
import shutil
import smtplib
import sqlite3
import ssl
import tempfile
import threading
import time
import output_workflow
import finance
import shared_resources
import conferences
import conference_tasks
import workbench
import report_tasks
import compute_weekly
import report_feedback
import report_schedule
import monthly_outputs
import compute_outputs
import schedule
import platform_feedback
import platform_admin
import release_notes
import workspaces
import compute_research
import tencent_meetings
from tmeet_client import LoginExpired, TMeet, MeetingError
from contextlib import closing, contextmanager
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from http import cookies
from http.client import HTTPConnection, HTTPSConnection, HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer as BaseThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlparse

ROOT = Path(__file__).resolve().parent
DB_PATH = Path(os.environ.get("ZHIXING_DB_PATH", str(ROOT.parent / "data" / "zhixing.db"))).expanduser().resolve()
HOST = os.environ.get("ZHIXING_HOST", "127.0.0.1")
PORT = int(os.environ.get("ZHIXING_PORT", "8765"))
SERVER_STARTED_AT = datetime.now(timezone.utc).isoformat(timespec="seconds")
BACKUP_DIR_ENV = os.environ.get("ZHIXING_BACKUP_DIR", "").strip()
BACKUP_DIR = Path(BACKUP_DIR_ENV).expanduser().resolve() if BACKUP_DIR_ENV else None
COOKIE_SECURE = os.environ.get("ZHIXING_COOKIE_SECURE", "0") == "1"
TEACHER_PASSWORD = os.environ.get("ZHIXING_TEACHER_PASSWORD", "")
STUDENT_PASSWORD = os.environ.get("ZHIXING_STUDENT_PASSWORD", "")
SESSION_SECONDS = 12 * 60 * 60
PASSWORD_ITERATIONS = 600_000
LEGACY_PASSWORD_ITERATIONS = 210_000
COLLECTIONS = {"members", "reports", "projects", "outputs", "events", "announcements", "todos", "literature", "resource_projects", "conference_watches"}
LOGIN_ATTEMPTS: dict[str, list[float]] = {}
LOGIN_ATTEMPTS_LOCK = threading.Lock()
LOGIN_WINDOW_SECONDS = 300
LOGIN_ATTEMPT_LIMIT = 8
REGISTRATION_ATTEMPTS: dict[tuple[str, str], list[float]] = {}
REGISTRATION_ATTEMPTS_LOCK = threading.Lock()
REGISTRATION_WINDOW_SECONDS = 3600
REGISTRATION_ATTEMPT_LIMIT = 5
TRUST_PROXY = os.environ.get("ZHIXING_TRUST_PROXY") == "1"
TRUSTED_PROXIES = tuple(ipaddress.ip_network(value.strip(), strict=False) for value in
                        os.environ.get("ZHIXING_TRUSTED_PROXIES", "").split(",") if value.strip())
PASSWORD_CHANGE_PATHS = {"/api/health", "/api/public-config", "/api/me", "/api/logout", "/api/change-password"}
ATTACHMENTS_DIR = Path(os.environ.get("ZHIXING_ATTACHMENTS_PATH", str(DB_PATH.parent / "attachments"))).expanduser().resolve()
MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024
MAX_JSON_BYTES = 36_000_000
ALLOWED_ATTACHMENT_EXTENSIONS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf", ".doc", ".docx", ".txt", ".md", ".zip", ".xls", ".xlsx", ".csv", ".ppt", ".pptx", ".7z", ".rar", ".py", ".ipynb", ".json", ".yaml", ".yml"}
USERNAME_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{2,31}$")
RECORD_ID_PATTERN = re.compile(r"[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}")
GROUP_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
DEFAULT_MEMBER_GROUPS = tencent_meetings.DEFAULT_MEMBER_GROUPS
ADMIN_CONTACT_EMAIL = os.environ.get("ZHIXING_ADMIN_CONTACT_EMAIL", "").strip()
SMTP_HOST = os.environ.get("ZHIXING_SMTP_HOST", "").strip()
SMTP_PORT = int(os.environ.get("ZHIXING_SMTP_PORT", "465"))
SMTP_USERNAME = os.environ.get("ZHIXING_SMTP_USERNAME", "").strip()
SMTP_PASSWORD = os.environ.get("ZHIXING_SMTP_PASSWORD", "")
SMTP_FROM = os.environ.get("ZHIXING_SMTP_FROM", SMTP_USERNAME).strip()
SMTP_USE_SSL = os.environ.get("ZHIXING_SMTP_USE_SSL", "1") == "1"
COMPUTE_URL = os.environ.get("ZHIXING_COMPUTE_URL", "").strip()
COMPUTE_SSO_SECRET = os.environ.get("ZHIXING_COMPUTE_SSO_SECRET", "")
COMPUTE_INTERNAL_URL = os.environ.get("ZHIXING_COMPUTE_INTERNAL_URL", "").strip()
ATTACHMENTS_TABLE = """CREATE TABLE IF NOT EXISTS {name} (
  id TEXT PRIMARY KEY,
  group_id INTEGER NOT NULL,
  uploader_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  storage_name TEXT NOT NULL UNIQUE,
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'group',
  shared_group TEXT NOT NULL DEFAULT ''
)"""


def backup_dir():
    return BACKUP_DIR or (DB_PATH.parent / "backups")


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def is_compute_base_url(value):
    try:
        url = urlparse(value)
        return (url.scheme in {"http", "https"} and bool(url.hostname)
                and url.username is None and url.password is None
                and not any(char.isspace() or char in "\\?#" for char in value)
                and (url.port is None or url.port > 0))
    except ValueError:
        return False


def compute_enabled():
    return is_compute_base_url(COMPUTE_URL) and len(COMPUTE_SSO_SECRET.strip()) >= 32


COMPUTE_LOGIN_PATH = "/api/compute-platform/login"


def compute_login_origin():
    if not compute_enabled():
        return None
    url = urlparse(COMPUTE_URL)
    return f"{url.scheme}://{url.netloc}"


def compute_role(user):
    return "admin" if finance.is_platform_admin(user) else "member"


def revoke_compute_codes(conn, user_id):
    version = conn.execute(
        "UPDATE users SET compute_session_version=compute_session_version+1 WHERE id=? RETURNING compute_session_version",
        (user_id,),
    ).fetchone()
    conn.execute("DELETE FROM compute_sso_codes WHERE user_id=? AND used_at IS NULL", (user_id,))
    return version[0] if version else None


def sync_compute_user(user_id, active, role, version):
    if not compute_enabled() or not is_compute_base_url(COMPUTE_INTERNAL_URL):
        return
    url = urlparse(COMPUTE_INTERNAL_URL.rstrip("/"))
    client = HTTPSConnection if url.scheme == "https" else HTTPConnection
    payload = json.dumps({
        "sub": f"medai-pulse:user:{user_id}", "active": active,
        "compute_role": role, "session_version": version,
    })
    with closing(client(url.hostname, url.port, timeout=2)) as conn:
        try:
            conn.request("POST", f"{url.path}/base/sso/sync-user", body=payload, headers={
                "Content-Type": "application/json", "X-MedAI-SSO-Secret": COMPUTE_SSO_SECRET,
            })
            with conn.getresponse() as response:
                if not 200 <= response.status < 300:
                    print(f"算力账号同步失败 user_id={user_id} status={response.status}", flush=True)
        except (OSError, HTTPException, ValueError) as exc:
            print(f"算力账号同步失败 user_id={user_id} error={type(exc).__name__}", flush=True)


def notify_teacher_registration(application):
    """Send a best-effort notice without making registration depend on SMTP."""
    if not (ADMIN_CONTACT_EMAIL and SMTP_HOST and SMTP_USERNAME and SMTP_PASSWORD and SMTP_FROM):
        return

    def deliver():
        message = EmailMessage()
        message["Subject"] = f"[课题组平台] 新教师注册申请：{application['username']}"
        message["From"] = SMTP_FROM
        message["To"] = ADMIN_CONTACT_EMAIL
        message.set_content(
            "收到一条新的教师课题组注册申请，请登录平台管理员账号审核。\n\n"
            f"账号：{application['username']}\n姓名：{application['name']}\n"
            f"课题组：{application['group_name']}\n单位：{application['institution']}\n"
            f"联系邮箱：{application['email']}\n提交时间：{application['created_at']}\n"
        )
        try:
            if SMTP_USE_SSL:
                with smtplib.SMTP_SSL(SMTP_HOST, SMTP_PORT, timeout=15, context=ssl.create_default_context()) as client:
                    client.login(SMTP_USERNAME, SMTP_PASSWORD)
                    client.send_message(message)
            else:
                with smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=15) as client:
                    client.starttls(context=ssl.create_default_context())
                    client.login(SMTP_USERNAME, SMTP_PASSWORD)
                    client.send_message(message)
        except Exception as exc:
            print(f"教师注册通知邮件发送失败：{type(exc).__name__}")

    threading.Thread(target=deliver, name="teacher-registration-email", daemon=True).start()


@contextmanager
def db():
    with closing(sqlite3.connect(DB_PATH, timeout=10)) as conn, conn:
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=ON")
        yield conn


def conference_catalog(force=False):
    data = conferences.catalog(DB_PATH.parent / "conference-cache.json", force=force)
    with db() as conn:
        if next(conference_tasks.automatic(conn), None):
            conn.execute("BEGIN IMMEDIATE")
            if conference_tasks.sync(conn, data):
                return {**data, "tasks_changed": True}
    return data


def refresh_submission_deadlines():
    # Refresh even if nobody has the countdown page open. The catalog caches for six hours.
    while True:
        try:
            with db() as conn:
                needed = next(conference_tasks.automatic(conn), None) is not None
            if needed:
                conference_catalog()
        except (sqlite3.Error, ValueError, OSError) as exc:
            print("投稿截止同步失败", type(exc).__name__, flush=True)
        time.sleep(900)


MEETINGS = tencent_meetings.MeetingService(db, TMeet(
    os.environ.get("ZHIXING_TMEET_BIN", ""),
    Path(os.environ.get("ZHIXING_TMEET_DIR") or Path.home() / ".local" / "state" / "medai-pulse" / "tmeet")
    .expanduser().resolve() / hashlib.sha256(str(DB_PATH).encode()).hexdigest()[:16],
))


def password_hash(password: str):
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PASSWORD_ITERATIONS)
    return f"pbkdf2_sha256${PASSWORD_ITERATIONS}${salt.hex()}${digest.hex()}"


def password_ok(password: str, encoded: str):
    try:
        parts = encoded.split("$")
        if len(parts) == 4 and parts[0] == "pbkdf2_sha256":
            iterations, salt_hex, expected = int(parts[1]), parts[2], parts[3]
        else:
            salt_hex, expected = parts
            iterations = LEGACY_PASSWORD_ITERATIONS
        actual = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt_hex), iterations).hex()
        return hmac.compare_digest(actual, expected)
    except (ValueError, TypeError):
        return False


def password_needs_rehash(encoded: str):
    return not encoded.startswith(f"pbkdf2_sha256${PASSWORD_ITERATIONS}$")


def has_control_characters(value):
    return any(ord(character) < 32 or ord(character) == 127 for character in value)


def safe_web_url(value, *, allow_relative=False):
    if value in (None, ""):
        return True
    if not isinstance(value, str) or has_control_characters(value) or "\\" in value:
        return False
    value = value.strip()
    if allow_relative and value.startswith("/"):
        decoded = unquote(value)
        return not decoded.startswith("//") and "\\" not in decoded and not has_control_characters(decoded)
    try:
        parsed = urlparse(value)
        return parsed.scheme in {"http", "https"} and bool(parsed.hostname) and not any(c.isspace() for c in parsed.netloc)
    except ValueError:
        return False


def validate_backup_links(value):
    if isinstance(value, dict):
        for key, item in value.items():
            if key in {"url", "doi", "link", "website"} or key.endswith("_url"):
                links = item.values() if isinstance(item, dict) and set(item) <= {"before", "after"} else (item,)
                if not all(safe_web_url(link, allow_relative=True) for link in links):
                    raise ValueError(f"{key} 仅允许使用 http、https 或站内链接")
            else:
                validate_backup_links(item)
    elif isinstance(value, list):
        for item in value:
            validate_backup_links(item)


def validate_bootstrap_passwords():
    for password in (TEACHER_PASSWORD, STUDENT_PASSWORD):
        normalized = re.sub(r"[^a-z0-9]", "", password.casefold())
        if (len(password.strip()) < 12 or normalized in {"teacherpassword", "studentpassword", "defaultpassword"}
                or normalized.startswith(("replacewith", "changeme", "yourpassword", "yoursecurepassword",
                                          "yourteacherpassword", "yourstudentpassword"))):
            raise RuntimeError(
                "首次启动必须设置 ZHIXING_TEACHER_PASSWORD 和 ZHIXING_STUDENT_PASSWORD，"
                "且密码至少 12 位，不能使用占位密码"
            )


def migrate_attachments(conn):
    # The table rebuild must leave the foreign keys from literature_downloads in place.
    conn.execute("PRAGMA foreign_keys=OFF")
    try:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            columns = {row["name"]: row for row in conn.execute("PRAGMA table_info(attachments)")}
            uploader_fk = next((row for row in conn.execute("PRAGMA foreign_key_list(attachments)")
                                if row["from"] == "uploader_id"), None)
            if columns["uploader_id"]["notnull"] or not uploader_fk or uploader_fk["on_delete"] != "SET NULL":
                schema = conn.execute("SELECT sql FROM sqlite_schema WHERE tbl_name='attachments' "
                                      "AND type IN ('index','trigger') AND sql IS NOT NULL").fetchall()
                conn.execute(ATTACHMENTS_TABLE.format(name="attachments_rebuilt"))
                names = ",".join(f'"{name}"' for name in columns)
                conn.execute(f"INSERT INTO attachments_rebuilt({names}) SELECT {names} FROM attachments")
                conn.execute("DROP TABLE attachments")
                conn.execute("ALTER TABLE attachments_rebuilt RENAME TO attachments")
                for definition in schema:
                    conn.execute(definition["sql"])
            else:
                for name, default in (("visibility", "group"), ("shared_group", "")):
                    if name not in columns:
                        conn.execute(f"ALTER TABLE attachments ADD COLUMN {name} TEXT NOT NULL DEFAULT '{default}'")
            for table in ("attachments", "literature_downloads"):
                if conn.execute(f"PRAGMA foreign_key_check({table})").fetchone():
                    raise sqlite3.IntegrityError(f"附件迁移后外键校验失败：{table}")
    finally:
        conn.execute("PRAGMA foreign_keys=ON")


def init_db():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    ATTACHMENTS_DIR.mkdir(parents=True, exist_ok=True)
    os.chmod(ATTACHMENTS_DIR, 0o750)
    with db() as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.executescript(f"""
        CREATE TABLE IF NOT EXISTS users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT NOT NULL UNIQUE COLLATE NOCASE,
          name TEXT NOT NULL,
          role TEXT NOT NULL CHECK(role IN ('teacher','student')),
          password_hash TEXT NOT NULL,
          force_password INTEGER NOT NULL DEFAULT 1,
          active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          group_id INTEGER,
          is_platform_admin INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS research_groups (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          owner_user_id INTEGER,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sessions (
          token_hash TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          csrf_token TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS compute_sso_codes (
          code_hash TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL,
          compute_role TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          used_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_compute_sso_codes_user ON compute_sso_codes(user_id);
        CREATE INDEX IF NOT EXISTS idx_compute_sso_codes_expiry ON compute_sso_codes(expires_at);
        CREATE TABLE IF NOT EXISTS records (
          id TEXT PRIMARY KEY,
          collection TEXT NOT NULL,
          owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          data_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          group_id INTEGER,
          assigned_by_id INTEGER REFERENCES users(id) ON DELETE SET NULL
        );
        CREATE TABLE IF NOT EXISTS pending_output_owners (
          output_id TEXT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
          group_id INTEGER NOT NULL REFERENCES research_groups(id) ON DELETE CASCADE,
          student_name TEXT NOT NULL,
          expected_owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS workbench_notice_reads (
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          notice_id TEXT NOT NULL,
          read_at TEXT NOT NULL,
          PRIMARY KEY(user_id,notice_id)
        );
        CREATE TABLE IF NOT EXISTS finance_records (
          id TEXT PRIMARY KEY,
          group_id INTEGER NOT NULL REFERENCES research_groups(id),
          data_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_finance_group ON finance_records(group_id,updated_at);
        CREATE INDEX IF NOT EXISTS idx_records_collection_owner ON records(collection, owner_id);
        CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
        CREATE TABLE IF NOT EXISTS audit_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          action TEXT NOT NULL,
          target TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS announcement_reads (
          announcement_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          read_at TEXT NOT NULL,
          PRIMARY KEY(announcement_id,user_id)
        );
        {ATTACHMENTS_TABLE.format(name="attachments")};
        CREATE TABLE IF NOT EXISTS attachment_file_deletions (
          storage_name TEXT PRIMARY KEY
        );
        CREATE INDEX IF NOT EXISTS idx_attachments_group ON attachments(group_id);
        CREATE TABLE IF NOT EXISTS literature_reads (
          literature_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          read_at TEXT NOT NULL,
          PRIMARY KEY(literature_id,user_id)
        );
        CREATE TABLE IF NOT EXISTS literature_comments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          literature_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          content TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS literature_favorites (
          literature_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at TEXT NOT NULL,
          PRIMARY KEY(literature_id,user_id)
        );
        CREATE TABLE IF NOT EXISTS literature_downloads (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          literature_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
          attachment_id TEXT NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          downloaded_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_literature_downloads ON literature_downloads(literature_id,downloaded_at);
        CREATE INDEX IF NOT EXISTS idx_literature_comments_item ON literature_comments(literature_id,created_at);
        CREATE TABLE IF NOT EXISTS teacher_registrations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT NOT NULL UNIQUE COLLATE NOCASE,
          name TEXT NOT NULL,
          institution TEXT NOT NULL DEFAULT '',
          group_name TEXT NOT NULL DEFAULT '',
          email TEXT NOT NULL DEFAULT '',
          password_hash TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
          created_at TEXT NOT NULL,
          reviewed_at TEXT NOT NULL DEFAULT '',
          reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL
        );
        CREATE TABLE IF NOT EXISTS student_registrations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT NOT NULL UNIQUE COLLATE NOCASE,
          name TEXT NOT NULL,
          email TEXT NOT NULL DEFAULT '',
          password_hash TEXT NOT NULL,
          group_id INTEGER NOT NULL REFERENCES research_groups(id) ON DELETE CASCADE,
          status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
          created_at TEXT NOT NULL,
          reviewed_at TEXT NOT NULL DEFAULT '',
          reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL
        );
        CREATE TABLE IF NOT EXISTS username_registry (
          username TEXT PRIMARY KEY COLLATE NOCASE,
          source TEXT NOT NULL,
          reserved_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_student_registrations_group_status ON student_registrations(group_id,status,created_at);
        """)
        migrate_attachments(conn)
        conn.execute("BEGIN IMMEDIATE")
        user_columns = {row["name"] for row in conn.execute("PRAGMA table_info(users)")}
        for column, definition in {
            "compute_session_version": "INTEGER NOT NULL DEFAULT 1",
            "extra_roles": "TEXT NOT NULL DEFAULT '[]'",
            "member_record_id": "TEXT NOT NULL DEFAULT ''",
            "title": "TEXT NOT NULL DEFAULT ''",
            "institution": "TEXT NOT NULL DEFAULT ''",
            "research_area": "TEXT NOT NULL DEFAULT ''",
            "email": "TEXT NOT NULL DEFAULT ''",
            "phone": "TEXT NOT NULL DEFAULT ''",
            "bio": "TEXT NOT NULL DEFAULT ''",
            "avatar_url": "TEXT NOT NULL DEFAULT ''",
        }.items():
            if column not in user_columns:
                conn.execute(f"ALTER TABLE users ADD COLUMN {column} {definition}")
        seeded = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0
        if seeded:
            validate_bootstrap_passwords()
            conn.execute("INSERT INTO users(username,name,role,password_hash,force_password,created_at) VALUES(?,?,?,?,?,?)", ("teacher", "王老师", "teacher", password_hash(TEACHER_PASSWORD), 1, now_iso()))
            teacher_id = conn.execute("SELECT id FROM users WHERE username='teacher'").fetchone()[0]
            students = [("student", "林知夏"), ("zhou", "周牧野"), ("chen", "陈一然"), ("song", "宋清和"), ("xu", "许言蹊")]
            for username, name in students:
                conn.execute("INSERT INTO users(username,name,role,password_hash,force_password,created_at) VALUES(?,?,?,?,?,?)", (username, name, "student", password_hash(STUDENT_PASSWORD), 1, now_iso()))
            seed_records(conn, teacher_id)
        ensure_tenant_schema(conn, bootstrap_admin=seeded)
        workspaces.ensure_schema(conn)
        platform_feedback.ensure_schema(conn)
        tencent_meetings.ensure_schema(conn)
        schedule.ensure_schema(conn)
        report_schedule.ensure_schema(conn)
        monthly_outputs.ensure_schema(conn)
        compute_outputs.ensure_schema(conn)
        platform_admin.ensure_platform_admin_schema(conn)
        release_notes.ensure_schema(conn, ROOT / "release_notes.json", now_iso())
        conferences.make_legacy_student_watches_private(conn)
        if seeded or "member_record_id" not in user_columns:
            shared_resources.bind_legacy_members(conn)
        conn.execute("INSERT OR IGNORE INTO username_registry(username,source,reserved_at) SELECT username,'user',created_at FROM users")
        conn.execute("INSERT OR IGNORE INTO username_registry(username,source,reserved_at) SELECT username,'teacher_registration',created_at FROM teacher_registrations WHERE status!='rejected'")
        conn.execute("INSERT OR IGNORE INTO username_registry(username,source,reserved_at) SELECT username,'student_registration',created_at FROM student_registrations WHERE status!='rejected'")
        normalize_report_metadata(conn)
        conn.execute("PRAGMA optimize")
    if DB_PATH.exists():
        os.chmod(DB_PATH, 0o640)
    finish_attachment_deletions()


def ensure_tenant_schema(conn, *, bootstrap_admin=False):
    """Migrate earlier single-group databases to isolated research-group tenants."""
    user_columns = {row[1] for row in conn.execute("PRAGMA table_info(users)")}
    record_columns = {row[1] for row in conn.execute("PRAGMA table_info(records)")}
    registration_columns = {row[1] for row in conn.execute("PRAGMA table_info(teacher_registrations)")}
    if "group_id" not in user_columns:
        conn.execute("ALTER TABLE users ADD COLUMN group_id INTEGER")
    bootstrap_admin = bootstrap_admin or "is_platform_admin" not in user_columns
    if "is_platform_admin" not in user_columns:
        conn.execute("ALTER TABLE users ADD COLUMN is_platform_admin INTEGER NOT NULL DEFAULT 0")
    if "group_id" not in record_columns:
        conn.execute("ALTER TABLE records ADD COLUMN group_id INTEGER")
    if "assigned_by_id" not in record_columns:
        conn.execute("ALTER TABLE records ADD COLUMN assigned_by_id INTEGER REFERENCES users(id) ON DELETE SET NULL")
    if "group_name" not in registration_columns:
        conn.execute("ALTER TABLE teacher_registrations ADD COLUMN group_name TEXT NOT NULL DEFAULT ''")
    group_columns = {row[1] for row in conn.execute("PRAGMA table_info(research_groups)")}
    if "join_code" not in group_columns:
        conn.execute("ALTER TABLE research_groups ADD COLUMN join_code TEXT")
    group = conn.execute("SELECT id FROM research_groups ORDER BY id LIMIT 1").fetchone()
    if group:
        group_id = group[0]
    else:
        group_id = conn.execute("INSERT INTO research_groups(name,created_at) VALUES(?,?)", ("MedAI课题组", now_iso())).lastrowid
    conn.execute("UPDATE users SET group_id=? WHERE group_id IS NULL", (group_id,))
    conn.execute("UPDATE records SET group_id=? WHERE group_id IS NULL", (group_id,))
    admin = conn.execute("SELECT id FROM users WHERE username='teacher' ORDER BY id LIMIT 1").fetchone()
    if admin:
        if bootstrap_admin:
            conn.execute("UPDATE users SET is_platform_admin=1 WHERE id=?", (admin[0],))
        conn.execute("UPDATE research_groups SET owner_user_id=COALESCE(owner_user_id,?) WHERE id=?", (admin[0], group_id))
    for row in conn.execute("SELECT id FROM research_groups WHERE join_code IS NULL OR join_code='' ").fetchall():
        conn.execute("UPDATE research_groups SET join_code=? WHERE id=?", (new_group_code(conn), row[0]))
    conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_research_groups_join_code ON research_groups(join_code COLLATE NOCASE)")


def new_group_code(conn):
    for _ in range(100):
        code = "".join(secrets.choice(GROUP_CODE_ALPHABET) for _ in range(6))
        if not conn.execute("SELECT 1 FROM research_groups WHERE join_code=?", (code,)).fetchone():
            return code
    raise RuntimeError("无法生成唯一课题组识别码")


def valid_username(username):
    return bool(USERNAME_PATTERN.fullmatch(username))


def account_key(value):
    if isinstance(value, str) and re.fullmatch(r"[0-9]{1,19}", value):
        value = int(value)
    return value if type(value) is int and 0 < value <= 9223372036854775807 else None


def account_access_changes(body, target_id, actor_id):
    if "active" in body and type(body["active"]) is not bool:
        raise ValueError("账号启用状态需为布尔值")
    active = body.get("active")
    if target_id == actor_id and active is False:
        raise ValueError("不能停用当前账号")
    password = body.get("password")
    if "password" in body and (not isinstance(password, str) or len(password) < 8 or password.isalpha() or password.isdigit()):
        raise ValueError("密码至少 8 位，且需同时包含字母和数字/符号")
    return password, active


def apply_account_access_changes(conn, target_id, password, active):
    if password is not None:
        revoke_compute_codes(conn, target_id)
        conn.execute("UPDATE users SET password_hash=?,force_password=1 WHERE id=?", (password_hash(password), target_id))
    if active is not None:
        conn.execute("UPDATE users SET active=? WHERE id=?", (int(active), target_id))
    if password is not None or active is False:
        revoke_sessions(conn, target_id)


def client_ip(peer, headers):
    def parse(value):
        try:
            address = ipaddress.ip_address(value.strip())
        except ValueError:
            return None
        return getattr(address, "ipv4_mapped", None) or address

    def trusted(address):
        return address.is_loopback or any(address in network for network in TRUSTED_PROXIES)

    address = parse(peer)
    if not address or not TRUST_PROXY or not trusted(address):
        return str(address) if address else peer
    real = parse(headers.get("X-Real-IP", ""))
    if real and not trusted(real):
        return str(real)
    forwarded = headers.get_all("X-Forwarded-For", [])
    for value in reversed(",".join(forwarded).split(",")):
        candidate = parse(value)
        if candidate is None:
            break
        if not trusted(candidate):
            return str(candidate)
    return str(address)


def begin_login_attempt(ip):
    with LOGIN_ATTEMPTS_LOCK:
        now = time.monotonic()
        recent = [attempt for attempt in LOGIN_ATTEMPTS.get(ip, []) if now - attempt < LOGIN_WINDOW_SECONDS]
        if len(recent) >= LOGIN_ATTEMPT_LIMIT:
            return None
        LOGIN_ATTEMPTS[ip] = [*recent, now]
        return now


def finish_login_attempt(ip, attempt):
    with LOGIN_ATTEMPTS_LOCK:
        recent = LOGIN_ATTEMPTS.get(ip, [])
        if attempt in recent:
            recent.remove(attempt)
        if not recent:
            LOGIN_ATTEMPTS.pop(ip, None)


def allow_registration_attempt(kind: str, ip: str) -> bool:
    key = (kind, ip)
    with REGISTRATION_ATTEMPTS_LOCK:
        now = time.monotonic()
        recent = [
            attempt
            for attempt in REGISTRATION_ATTEMPTS.get(key, [])
            if now - attempt < REGISTRATION_WINDOW_SECONDS
        ]
        if len(recent) >= REGISTRATION_ATTEMPT_LIMIT:
            return False
        recent.append(now)
        REGISTRATION_ATTEMPTS[key] = recent
        return True


def username_taken(conn, username):
    return bool(conn.execute("SELECT 1 FROM username_registry WHERE username=?", (username,)).fetchone())


def reserve_username(conn, username, source):
    try:
        conn.execute("INSERT INTO username_registry(username,source,reserved_at) VALUES(?,?,?)", (username,source,now_iso()))
        return True
    except sqlite3.IntegrityError:
        return False


def normalize_report_metadata(conn):
    """Backfill notification fields for databases created by earlier versions."""
    for row in conn.execute("SELECT id,data_json FROM records WHERE collection='reports'"):
        report = json.loads(row["data_json"])
        changed = False
        defaults = {
            "feedback_seen_at": "",
            "student_reply": "",
            "student_replied_at": "",
            "teacher_seen_reply": True,
        }
        if "feedback_published_at" not in report:
            report["feedback_published_at"] = now_iso() if report.get("comment") or report.get("rating") else ""
            changed = True
        for key, value in defaults.items():
            if key not in report:
                report[key] = value
                changed = True
        normalized=report_feedback.normalized(report)
        if normalized!=report:
            report=normalized
            changed=True
        if changed:
            conn.execute("UPDATE records SET data_json=? WHERE id=?", (json.dumps(report, ensure_ascii=False), row["id"]))


def seed_records(conn, teacher_id):
    user_ids = {r["name"]: r["id"] for r in conn.execute("SELECT id,name FROM users")}
    seed = {
      "members": [
        {"id":"m1","name":"林知夏","role":"博士生","area":"多模态学习","status":"在岗","email":"lin@example.edu","joined":"2024-09-01"},
        {"id":"m2","name":"周牧野","role":"硕士生","area":"医学影像","status":"讨论中","email":"zhou@example.edu","joined":"2025-09-01"},
        {"id":"m3","name":"陈一然","role":"博士生","area":"可信 AI","status":"在岗","email":"chen@example.edu","joined":"2026-03-01"},
        {"id":"m4","name":"宋清和","role":"研究助理","area":"数据工程","status":"外出","email":"song@example.edu","joined":"2025-06-15"},
        {"id":"m5","name":"许言蹊","role":"硕士生","area":"知识图谱","status":"远程","email":"xu@example.edu","joined":"2025-09-01"}],
      "reports": [
        {"id":"r1","member":"林知夏","week":2,"summary":"完成数据清洗管线，模型 AUC 提升 2.4%。","blocker":"外部验证集授权尚未完成。","next":"进行三中心外部验证。","status":"待批阅","comment":""},
        {"id":"r2","member":"周牧野","week":2,"summary":"消融实验完成 6/8，注意力模块对小样本更有效。","blocker":"训练资源排队。","next":"补完长尾场景实验。","status":"已批阅","comment":"实验设计清楚，请补充置信区间。"},
        {"id":"r3","member":"陈一然","week":2,"summary":"复现基线并提交第一版实验记录。","blocker":"评价指标定义待确认。","next":"统一评价脚本。","status":"需修改","comment":"先对齐指标口径再扩大实验。"}],
      "projects": [
        {"id":"p1","name":"多模态辅助诊断模型","owner":"林知夏","group":"智能诊断组","progress":72,"risk":"中","deadline":"2026-09-12","milestone":"完成外部验证","description":"面向影像与文本的联合诊断模型。"},
        {"id":"p2","name":"小样本可信学习","owner":"陈一然","group":"可信学习组","progress":48,"risk":"低","deadline":"2026-10-02","milestone":"完成论文初稿","description":"探索不确定性估计与分布偏移。"},
        {"id":"p3","name":"临床知识图谱平台","owner":"许言蹊","group":"知识工程组","progress":31,"risk":"高","deadline":"2026-09-28","milestone":"完成实体消歧","description":"构建可追踪的临床知识基础设施。"}],
      "outputs": [
        {"id":"o1","title":"Trustworthy Multimodal Learning under Distribution Shifts","type":"论文","authors":"林知夏、陈一然、王老师","venue":"IEEE TMI","year":2026,"status":"已接收","url":""},
        {"id":"o2","title":"MedShift-Bench","type":"数据集","authors":"周牧野、宋清和","venue":"OpenLab","year":2026,"status":"已发表","url":""}],
      "events": [
        {"id":"e1","title":"智能诊断项目讨论","type":"项目讨论","date":"2026-08-25","time":"10:30","duration":60,"participants":"林知夏、周牧野、王老师","location":"会议室 A","status":"已确认"},
        {"id":"e2","title":"教师开放预约时段","type":"开放预约","date":"2026-08-28","time":"14:00","duration":120,"participants":"可预约","location":"办公室 512","status":"待确认"}]
    }
    for collection, items in seed.items():
        for item in items:
            owner = user_ids.get(item.get("member")) if collection == "reports" else teacher_id
            conn.execute("INSERT INTO records(id,collection,owner_id,data_json,created_at,updated_at) VALUES(?,?,?,?,?,?)", (item["id"], collection, owner, json.dumps(item, ensure_ascii=False), now_iso(), now_iso()))


_UNSET = object()


def audit(conn, user_id, action, target, *, group_id=_UNSET, client_ip="", actor_username=None, actor_name=None):
    if user_id is not None and (actor_username is None or actor_name is None or group_id is _UNSET):
        actor = conn.execute("SELECT username, name, group_id FROM users WHERE id=?", (user_id,)).fetchone()
        if actor:
            if actor_username is None:
                actor_username = actor["username"]
            if actor_name is None:
                actor_name = actor["name"]
            if group_id is _UNSET:
                group_id = actor["group_id"]
    resolved_group_id = None if group_id is _UNSET else group_id
    conn.execute(
        "INSERT INTO audit_log(user_id,action,target,group_id,actor_username,actor_name,client_ip,created_at) VALUES(?,?,?,?,?,?,?,?)",
        (user_id, action, target, resolved_group_id, actor_username, actor_name, client_ip or "", now_iso()),
    )


def revoke_sessions(conn, user_id, keep=None):
    conn.execute("DELETE FROM sessions WHERE user_id=? AND (? IS NULL OR token_hash<>?)", (user_id, keep, keep))


def collect_unreferenced_attachments(conn, group_id, candidates):
    """Remove metadata under the record write lock and queue files for removal after commit."""
    if not candidates:
        return
    for row in conn.execute("SELECT data_json FROM records WHERE group_id=?", (group_id,)):
        candidates.difference_update(shared_resources.attachment_ids(json.loads(row["data_json"])))
        if not candidates:
            return
    candidates.difference_update(row["attachment_id"] for row in conn.execute(
        "SELECT d.attachment_id FROM literature_downloads d JOIN records r ON r.id=d.literature_id WHERE r.group_id=?",
        (group_id,),
    ))
    for attachment_id in candidates:
        row = conn.execute("SELECT storage_name FROM attachments WHERE id=? AND group_id=?", (attachment_id, group_id)).fetchone()
        if row:
            conn.execute("INSERT OR IGNORE INTO attachment_file_deletions VALUES(?)", (row["storage_name"],))
            conn.execute("DELETE FROM attachments WHERE id=? AND group_id=?", (attachment_id, group_id))


def record_attachment_ids(conn, row, item):
    references = shared_resources.attachment_ids(item)
    if row["collection"] == "literature":
        references.update(download["attachment_id"] for download in conn.execute(
            "SELECT attachment_id FROM literature_downloads WHERE literature_id=?", (row["id"],)))
    return references


def attachment_path(storage_name):
    target = ATTACHMENTS_DIR / storage_name
    try:
        parent = target.resolve().parent
    except RuntimeError as exc:
        raise OSError("附件存储路径无效") from exc
    if target.parent != ATTACHMENTS_DIR or parent != ATTACHMENTS_DIR:
        raise OSError("附件存储路径无效")
    return target


def finish_attachment_deletions():
    with db() as conn:
        for (storage_name,) in conn.execute("SELECT storage_name FROM attachment_file_deletions").fetchall():
            try:
                attachment_path(storage_name).unlink(missing_ok=True)
            except OSError:
                continue  # Retry on the next record deletion or startup.
            conn.execute("DELETE FROM attachment_file_deletions WHERE storage_name=?", (storage_name,))


def assign_pending_output_owners(conn, student_id, group_id, reviewer_id, *, reviewer_ip=""):
    """Bind explicitly queued outputs to one approved account in their workspace."""
    approved = conn.execute(
        "SELECT u.name AS account_name, r.name AS approved_name "
        "FROM users u JOIN student_registrations r ON r.username=u.username AND r.group_id=u.group_id "
        "WHERE u.id=? AND u.group_id=? AND u.role='student' AND u.active=1 AND r.status='approved'",
        (student_id, group_id),
    ).fetchone()
    if not approved:
        return 0
    name = approved["approved_name"].strip()
    if not name or approved["account_name"].strip() != name:
        return 0

    outputs = conn.execute(
        "SELECT r.id,r.data_json,p.expected_owner_id "
        "FROM pending_output_owners p JOIN records r ON r.id=p.output_id AND r.group_id=p.group_id "
        "WHERE p.group_id=? AND p.student_name=? AND r.collection='outputs' AND r.owner_id=p.expected_owner_id",
        (group_id, name),
    ).fetchall()
    if not outputs:
        return 0

    duplicate = conn.execute(
        "SELECT 1 FROM users WHERE group_id=? AND trim(name)=? AND id<>? "
        "UNION ALL SELECT 1 FROM student_registrations WHERE group_id=? AND trim(name)=? AND status='pending' "
        "LIMIT 1",
        (group_id, name, student_id, group_id, name),
    ).fetchone()
    if duplicate:
        return 0

    assigned = 0
    for row in outputs:
        try:
            output = json.loads(row["data_json"])
        except json.JSONDecodeError:
            continue
        if not isinstance(output, dict) or str(output.get("responsible") or "").strip() != name:
            continue
        if not isinstance(output.get("import_source"), dict):
            continue
        updated = conn.execute(
            "UPDATE records SET owner_id=? WHERE id=? AND group_id=? AND owner_id=?",
            (student_id, row["id"], group_id, row["expected_owner_id"]),
        )
        if updated.rowcount != 1:
            continue
        conn.execute("DELETE FROM pending_output_owners WHERE output_id=?", (row["id"],))
        audit(conn, reviewer_id, "output_owner_reassignment", json.dumps({
            "id": row["id"],
            "workspace_id": group_id,
            "from_owner_id": row["expected_owner_id"],
            "to_owner_id": student_id,
        }), group_id=group_id, client_ip=reviewer_ip)
        assigned += 1
    return assigned


def normalize_member_group(value):
    if not isinstance(value, str) or len(value.strip()) > 40:
        raise ValueError("小组名称需为不超过 40 个字的文本")
    return value.strip()


def ensure_member_record(conn, user_id, group_id, name, email="", area="", title="", *, subgroup=""):
    """Create exactly one member row linked to a student account."""
    for row, _, student_id in shared_resources.member_entries(conn, group_id):
        if student_id == user_id:
            conn.execute("UPDATE users SET member_record_id=? WHERE id=?", (row["id"], user_id))
            return row["id"]
    record_id = f"m{int(time.time()*1000):x}{secrets.token_hex(3)}"
    payload = {
        "id": record_id,
        "user_id": user_id,
        "name": name,
        "role": title or "学生",
        "area": area,
        "status": "在岗",
        "email": email,
        "joined": datetime.now(timezone.utc).date().isoformat(),
    }
    if subgroup:
        payload["group"] = subgroup
    conn.execute(
        "INSERT INTO records(id,collection,owner_id,data_json,created_at,updated_at,group_id) VALUES(?,?,?,?,?,?,?)",
        (record_id,"members",user_id,json.dumps(payload,ensure_ascii=False),now_iso(),now_iso(),group_id),
    )
    conn.execute("UPDATE users SET member_record_id=? WHERE id=?", (record_id, user_id))
    return record_id


def update_linked_member(conn, user_id, group_id, **changes):
    for row, item, student_id in shared_resources.member_entries(conn, group_id):
        if student_id == user_id:
            item.update({key: value for key, value in changes.items() if value is not None})
            conn.execute("UPDATE records SET data_json=?,updated_at=? WHERE id=?", (json.dumps(item,ensure_ascii=False),now_iso(),row["id"]))


class ThreadingHTTPServer(BaseThreadingHTTPServer):
    def __init__(self, server_address, handler_class, bind_and_activate=True, *, max_workers=32):
        self.worker_slots = threading.BoundedSemaphore(max_workers)
        super().__init__(server_address, handler_class, bind_and_activate)

    def process_request(self, request, client_address):
        if not self.worker_slots.acquire(blocking=False):
            try:
                request.settimeout(0.1)
                request.sendall(b"HTTP/1.0 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            except OSError:
                pass
            finally:
                self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.worker_slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.worker_slots.release()


class Handler(BaseHTTPRequestHandler):
    server_version = "ZhixingHub/1.0"

    def setup(self):
        super().setup()
        self.connection.settimeout(30)

    def log_message(self, fmt, *args):
        print(f"[{self.log_date_time_string()}] {self.client_address[0]} {fmt % args}")

    def do_GET(self):
        path = urlparse(self.path).path
        if path.startswith("/api/"):
            return self.api_get(path)
        return self.serve_static(path)

    def compute_login_allowed(self):
        origin = compute_login_origin()
        return bool(origin and self.headers.get_all("Origin") == [origin])

    def do_OPTIONS(self):
        if (self.path != COMPUTE_LOGIN_PATH or not self.compute_login_allowed()
                or self.headers.get("Access-Control-Request-Method") != "POST"):
            return self.send_json({"error": "不允许跨站请求"}, 403)
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", compute_login_origin())
        self.send_header("Access-Control-Allow-Methods", "POST")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Vary", "Origin")
        self.end_headers()

    def do_POST(self):
        return self.api_write("POST")

    def do_PUT(self):
        return self.api_write("PUT")

    def do_DELETE(self):
        return self.api_write("DELETE")

    def read_json(self, *, expect_object=True, max_bytes=MAX_JSON_BYTES):
        lengths = [value.strip(" \t") for value in self.headers.get_all("Content-Length", [])]
        if self.headers.get("Transfer-Encoding") is not None or len(lengths) != 1 or not re.fullmatch(r"[0-9]+", lengths[0]):
            self.send_json({"error": "请求需包含有效的 Content-Length"}, 400)
            return None
        digits = lengths[0].lstrip("0") or "0"
        if len(digits) > len(str(max_bytes)) or int(digits) > max_bytes:
            self.send_json({"error": "请求内容过大"}, 413)
            return None
        length = int(digits)
        try:
            raw = self.rfile.read(length)
        except TimeoutError:
            self.send_json({"error": "读取请求内容超时"}, 408)
            return None
        if len(raw) != length:
            self.send_json({"error": "请求内容不完整"}, 400)
            return None
        try:
            value = json.loads(raw)
        except (ValueError, RecursionError):
            self.send_json({"error": "请求内容需为有效的 JSON"}, 400)
            return None
        if expect_object and not isinstance(value, dict):
            self.send_json({"error": "请求内容需为 JSON 对象"}, 400)
            return None
        return value

    def send_json(self, payload, status=200, cookie=None):
        body = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_security_headers()
        if self.path == COMPUTE_LOGIN_PATH and self.command == "POST" and self.compute_login_allowed():
            self.send_header("Access-Control-Allow-Origin", compute_login_origin())
            self.send_header("Vary", "Origin")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(body)

    def send_security_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'")

    def request_ip(self):
        return client_ip(self.client_address[0], self.headers)

    def write_audit(self, conn, user_or_id, action, target, *, group_id=_UNSET, actor_username=None, actor_name=None):
        user_id = user_or_id
        if isinstance(user_or_id, (dict, sqlite3.Row)):
            user_id = user_or_id["id"]
            if actor_username is None:
                actor_username = user_or_id["username"]
            if actor_name is None:
                actor_name = user_or_id["name"]
        audit(conn, user_id, action, target, group_id=group_id, client_ip=self.request_ip(),
              actor_username=actor_username, actor_name=actor_name)

    def send_download(self, content, content_type, filename, *, status=200):
        safe_name = "".join(c for c in filename if c not in '"/\\' and ord(c) >= 32 and ord(c) != 127).strip() or "attachment"
        fallback = re.sub(r"[^A-Za-z0-9 ._-]", "", safe_name).strip()
        if not fallback or fallback.startswith("."):
            fallback = "attachment" + re.sub(r"[^A-Za-z0-9._-]", "", Path(safe_name).suffix)
        if isinstance(content, bytes):
            length = len(content)
        else:
            length = content.seek(0, os.SEEK_END)
            content.seek(0)
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(length))
        disposition = f'attachment; filename="{fallback}"; filename*=UTF-8\'\'{quote(safe_name, safe="")}'
        # Keep the final serialized header on one line, including for legacy names.
        self.send_header("Content-Disposition", disposition.replace("\r", "").replace("\n", ""))
        self.send_header("Cache-Control", "private, no-store")
        self.send_security_headers()
        self.end_headers()
        if isinstance(content, bytes):
            self.wfile.write(content)
        else:
            shutil.copyfileobj(content, self.wfile)

    def current_user(self):
        jar = cookies.SimpleCookie(self.headers.get("Cookie", ""))
        morsel = jar.get("__Host-zhixing_session" if COOKIE_SECURE else "zhixing_session")
        if not morsel or (COOKIE_SECURE and not morsel.value.startswith("v2.")):
            return None
        token_hash = hashlib.sha256(morsel.value.encode()).hexdigest()
        request_url = urlparse(self.path)
        platform_request = request_url.path.startswith("/api/platform/")
        compute_launch = request_url.path == "/api/compute-platform/launch"
        with db() as conn:
            row = conn.execute(
                "SELECT u.*,s.csrf_token,s.expires_at,s.session_id,s.last_seen_at "
                "FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?",
                (token_hash,),
            ).fetchone()
            now = now_iso()
            if not row or row["expires_at"] < now or (row["active"] != 1 and not (platform_request or compute_launch)):
                conn.execute("DELETE FROM sessions WHERE token_hash=?", (token_hash,))
                return None
            user = {**dict(row), "_session_token_hash": token_hash, "_session_id": row["session_id"]}
            if row["active"] != 1:
                return user
            last_seen = row["last_seen_at"]
            try:
                seen_at = datetime.fromisoformat(last_seen or "")
                if seen_at.tzinfo is None:
                    seen_at = seen_at.replace(tzinfo=timezone.utc)
            except ValueError:
                seen_at = None
            if seen_at is None or datetime.fromisoformat(now) - seen_at >= timedelta(seconds=300):
                try:
                    conn.execute("PRAGMA busy_timeout=100")
                    conn.execute("UPDATE sessions SET last_seen_at=? WHERE token_hash=? AND last_seen_at IS ?",
                                 (now, token_hash, last_seen))
                    conn.commit()
                except sqlite3.OperationalError:
                    conn.rollback()
            target = "" if platform_request or compute_launch else self.headers.get("X-Workspace-ID")
            if request_url.path.startswith("/api/attachments/"):
                target = parse_qs(request_url.query).get("workspace_id", [target])[0]
            try:
                return workspaces.scope(conn, user, target)
            except PermissionError as exc:
                return {**user, "_workspace_error": str(exc)}

    def must_change_password(self, user, path):
        if user and user.get("force_password") and path not in PASSWORD_CHANGE_PATHS:
            self.send_json({"error": "当前账号需先修改临时密码", "code": "force_password_required", "force_password": True}, 403)
            return True
        return False

    def require_user(self, csrf=False):
        user = self.current_user()
        if not user:
            self.send_json({"error": "请先登录"}, 401)
            return None
        if self.must_change_password(user, urlparse(self.path).path):
            return None
        if user.get("_workspace_error"):
            self.send_json({"error": user["_workspace_error"]}, 403)
            return None
        if csrf and not hmac.compare_digest(self.headers.get("X-CSRF-Token", "").encode(), user["csrf_token"].encode()):
            self.send_json({"error": "安全校验失败，请刷新后重试", "code": "csrf_invalid"}, 403)
            return None
        return user

    def require_platform_admin(self, user):
        if not user or user["active"] != 1 or not finance.is_platform_admin(user):
            self.send_json({"error": "仅平台管理员可访问该功能"}, 403)
            return False
        return True

    def fresh_platform_admin(self, conn, user, *, teacher_only_error=None):
        fresh = workspaces.fresh_user(conn, user)
        if teacher_only_error:
            if not fresh or not finance.is_teacher_platform_admin(fresh):
                self.send_json({"error": teacher_only_error}, 403)
                return None
        elif not self.require_platform_admin(fresh):
            return None
        if self.must_change_password(fresh, urlparse(self.path).path):
            return None
        if not conn.execute(
            "SELECT 1 FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>=?",
            (user["_session_token_hash"], fresh["id"], now_iso()),
        ).fetchone():
            self.send_json({"error": "请先登录"}, 401)
            return None
        return fresh

    def api_get(self, path):
        if path == "/api/health":
            healthy = False
            if (ROOT / "index.html").is_file():
                try:
                    with closing(sqlite3.connect(DB_PATH.as_uri() + "?mode=ro", uri=True, timeout=2)) as conn:
                        healthy = conn.execute("SELECT 1 FROM users LIMIT 1").fetchone() == (1,)
                except sqlite3.Error:
                    pass
            return self.send_json({"ok": healthy, "service": "zhixing"}, 200 if healthy else 503)
        if path == "/api/public-config":
            return self.send_json({"admin_contact_email": ADMIN_CONTACT_EMAIL})
        if path == "/api/username-available":
            if self.must_change_password(self.current_user(), path):
                return
            username = str(parse_qs(urlparse(self.path).query).get("username", [""])[0]).strip()
            if not valid_username(username):
                return self.send_json({"available": False, "message": "账号需为 3–32 位字母、数字、点、横线或下划线，且以字母或数字开头"})
            with db() as conn:
                available = not username_taken(conn, username)
            return self.send_json({"available": available, "message": "账号可用" if available else "该账号已被使用或正在审核"})
        if path == "/api/me":
            user = self.current_user()
            if user and user.get("_workspace_error"):
                return self.send_json({"error": user["_workspace_error"]}, 403)
            return self.send_json({"user": own_user(user), "csrf": user["csrf_token"] if user else None})
        user = self.require_user()
        if not user:
            return
        if path.startswith("/api/platform/"):
            if path == "/api/platform/feedback" or path.startswith("/api/platform/feedback/"):
                return self.platform_feedback_request(path, user, manage=True)
            return self.platform_admin_get(path, user)
        if path == "/api/feedback" or path.startswith("/api/feedback/"):
            return self.platform_feedback_request(path, user)
        if path.startswith("/api/schedule/"):
            return self.schedule_request(path, user)
        if path == "/api/tencent-meetings" or path.startswith("/api/tencent-meetings/"):
            return self.tencent_meeting_request(path, user)
        if path == "/api/conferences/catalog":
            return self.send_json(conference_catalog())
        if path == "/api/finance":
            return self.finance_read(user)
        if path == "/api/monthly-outputs":
            return self.monthly_request(user)
        if path == "/api/workbench":
            with db() as conn:
                clock = datetime.now(timezone.utc)
                result = workbench.collect(conn, user, clock, monthly=monthly_outputs.pending(conn, user, clock))
                result["schedule_notices"] = schedule.notices(conn, user)
                result["feedback_unread"] = platform_feedback.unread_count(conn, user)
                return self.send_json(result)

        if path == "/api/reports/compute-weekly":
            params = parse_qs(urlparse(self.path).query, keep_blank_values=True)
            after = params.get("after", ["0"])
            if (set(params) - {"week_start", "after"} or len(params.get("week_start", [])) != 1
                    or len(after) != 1 or not re.fullmatch(r"0|[1-9][0-9]{0,18}", after[0])
                    or int(after[0]) >= 2**63):
                return self.send_json({"error": "请选择周报周期"}, 400)
            week = params["week_start"][0]
            if user["role"] != "student" or not compute_enabled() or not is_compute_base_url(COMPUTE_INTERNAL_URL):
                return self.send_json({"error": "无法获取算力摘要"}, 403)
            with db() as conn:
                config = report_schedule.load_config(conn, user["group_id"])
                if week != report_schedule.selection(config=config)["week_start"]:
                    return self.send_json({"error": "周报周期已变更"}, 400)
            result = compute_weekly.fetch(COMPUTE_INTERNAL_URL, COMPUTE_SSO_SECRET, user, week, int(after[0]))
            fresh = self.current_user()
            if not fresh or fresh.get("_workspace_error") or fresh["force_password"] or any(
                fresh[k] != user[k] for k in ("id", "group_id", "role", "compute_session_version")
            ):
                return self.send_json({"error": "算力授权已变更"}, 403)
            if result is None:
                return self.send_json({"error": "无法获取算力摘要，可继续手动填写"}, 503)
            return self.send_json(result)
        if path == "/api/reports/draft":
            params = parse_qs(urlparse(self.path).query)
            try:
                with db() as conn:
                    result = report_tasks.draft(conn, user, params.get("week_start", [None])[0], params.get("member_id", [None])[0])
                    result["monthly_due"] = monthly_outputs.overdue(conn, user)
                    if user["role"] == "student" and compute_enabled() and is_compute_base_url(COMPUTE_INTERNAL_URL):
                        result["compute_weekly"] = True
            except (ValueError, TypeError, PermissionError) as exc:
                return self.send_json({"error": str(exc)}, 403 if isinstance(exc, PermissionError) else 400)
            return self.send_json(result)
        if path.startswith("/api/attachments/"):
            return self.download_attachment(path, user)
        if path == "/api/state":
            return self.send_json(self.state_for(user))
        if path == "/api/accounts":
            with db() as conn:
                conn.execute("BEGIN")
                fresh = workspaces.fresh_user(conn, user)
                if not fresh or not finance.can_manage_group(fresh):
                    return self.send_json({"error": "权限不足"}, 403)
                users = [public_user(dict(x)) for x in conn.execute("SELECT * FROM users WHERE group_id=? OR id=? ORDER BY role,name", (fresh["group_id"], fresh["id"]))]
                registrations = []
                if finance.is_teacher_platform_admin(fresh):
                    registrations = [public_registration(dict(x)) for x in conn.execute("SELECT * FROM teacher_registrations ORDER BY created_at DESC")]
            return self.send_json({"accounts": users, "teacher_registrations": registrations})
        if path == "/api/export":
            return self.send_json(self.state_for(user))
        return self.send_json({"error": "接口不存在"}, 404)

    def platform_admin_get(self, path, user):
        if not self.require_platform_admin(user):
            return
        params = parse_qs(urlparse(self.path).query)
        exporting = path == "/api/platform/audit-logs/export"
        export_format = params.get("format", ["csv"])[0]
        if exporting and export_format not in {"csv", "json"}:
            return self.send_json({"error": "导出格式需为 csv 或 json"}, 400)
        user_id = None
        if path == "/api/platform/sessions" and "user_id" in params:
            user_id = account_key(params["user_id"][0])
            if user_id is None:
                return self.send_json({"error": "请指定有效的目标用户"}, 400)
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE" if exporting else "BEGIN")
            fresh = self.fresh_platform_admin(conn, user)
            if not fresh:
                return
            if path == "/api/platform/overview":
                result = self.platform_overview(conn, fresh)
            elif path == "/api/platform/sessions":
                result = platform_admin.list_sessions(conn, user["_session_id"], now_iso(), user_id)
            elif path == "/api/platform/pending-outputs":
                result = platform_admin.list_pending_outputs(conn, fresh)
            elif path == "/api/platform/release-notes":
                result = {"items": release_notes.list_for_admin(conn)}
            elif path == "/api/platform/backups":
                try:
                    result = platform_admin.list_backups(backup_dir())
                except OSError:
                    return self.send_json({"error": "无法读取备份清单"}, 500)
            elif path in {"/api/platform/audit-logs", "/api/platform/audit-logs/export"}:
                try:
                    result = platform_admin.query_audit_logs(conn, fresh, params, for_export=exporting)
                except ValueError as exc:
                    return self.send_json({"error": str(exc)}, 400)
                if exporting:
                    target = json.dumps({"format": export_format, "count": len(result["items"])})
                    self.write_audit(conn, fresh, "platform_export_audit_logs", target, group_id=None)
            else:
                return self.send_json({"error": "接口不存在"}, 404)
        if exporting:
            filename = f"zhixing-audit-logs.{export_format}"
            if export_format == "csv":
                return self.send_download(platform_admin.format_audit_csv(result["items"]), "text/csv; charset=utf-8", filename)
            return self.send_download(json.dumps(result, ensure_ascii=False).encode(), "application/json", filename)
        return self.send_json(result)

    def platform_overview(self, conn, user):
        domain = SMTP_HOST.partition(".")[2]
        masked_host = "***" if SMTP_HOST else ""
        if re.fullmatch(r"[A-Za-z0-9.-]+", domain):
            masked_host = f"***.{domain}"
        return platform_admin.overview(
            conn, user, db_path=DB_PATH, attachments_dir=ATTACHMENTS_DIR, backup_dir=backup_dir(),
            started_at=SERVER_STARTED_AT, config_flags={
                "cookie_secure": COOKIE_SECURE,
                "trust_proxy": TRUST_PROXY,
                "admin_contact_email": ADMIN_CONTACT_EMAIL,
                "smtp_configured": bool(SMTP_HOST and SMTP_USERNAME and SMTP_PASSWORD and SMTP_FROM),
                "smtp_host": masked_host,
            },
        )

    def api_write(self, method):
        path = urlparse(self.path).path
        if self.path == COMPUTE_LOGIN_PATH and method == "POST":
            if not self.compute_login_allowed():
                return self.send_json({"error": "未允许该算力平台登录"}, 403)
            if self.headers.get_content_type() != "application/json":
                return self.send_json({"error": "请求需为 JSON"}, 415)
            return self.login(for_compute=True)
        if path == "/api/internal/compute-sso/verify" and method == "POST":
            return self.compute_sso_verify()
        if path in {"/api/internal/compute-sso/status", "/api/internal/compute-sso/report-scope"} and method == "POST":
            return self.compute_sso_status(report_scope=path.endswith("/report-scope"))
        if method == "POST" and path in {"/api/login", "/api/register/teacher", "/api/register/student"}:
            if self.must_change_password(self.current_user(), path):
                return
        if path == "/api/login" and method == "POST":
            return self.login()
        if path == "/api/register/teacher" and method == "POST":
            return self.register_teacher()
        if path == "/api/register/student" and method == "POST":
            return self.register_student()
        user = self.require_user(csrf=True)
        if not user:
            return
        experiment = re.fullmatch(r"/api/outputs/([^/]+)/experiments", path)
        if experiment and method == "POST":
            body = self.read_json(max_bytes=12 * 1024)
            if body is None:
                return
            url = COMPUTE_INTERNAL_URL if compute_enabled() and is_compute_base_url(COMPUTE_INTERNAL_URL) else ""
            try:
                return self.send_json(compute_outputs.handle(
                    db, self.write_audit, user, experiment[1], body, url, COMPUTE_SSO_SECRET))
            except PermissionError:
                return self.send_json({"error": "实验不可用或未获授权"}, 403)
            except ConnectionError:
                return self.send_json({"error": "算力服务暂不可用"}, 503)
            except ValueError:
                return self.send_json({"error": f"请选择有效实验，每项成果最多关联 {compute_outputs.MAX_LINKS} 个批次"}, 400)
        if path.startswith(("/api/records/", "/api/outputs/", "/api/accounts", "/api/student-registrations/",
                            "/api/platform/pending-outputs", "/api/import", "/api/profile")):
            with db() as conn:
                monthly_outputs.before_change(conn, user["group_id"])
        if path in {"/api/compute-platform/launch", "/api/compute-platform/usage"} and method == "POST":
            return self.compute_platform_launch(user, usage=path.endswith("/usage"))
        if path.startswith("/api/platform/"):
            if path.startswith("/api/platform/feedback/") and method == "POST":
                return self.platform_feedback_request(path, user, manage=True, write=True)
            return self.platform_admin_write(path, method, user)
        if (path == "/api/feedback" or path.startswith("/api/feedback/")) and method == "POST":
            return self.platform_feedback_request(path, user, write=True)
        if path == "/api/release-notes/read" and method == "POST":
            return self.release_notes_read(user)
        if path == "/api/conferences/refresh" and method == "POST":
            return self.send_json(conference_catalog(force=True))
        if path == "/api/conferences/assign" and method == "POST":
            return self.assign_submission(user)
        if path == "/api/logout" and method == "POST":
            return self.logout(user)
        if path == "/api/change-password" and method == "POST":
            return self.change_password(user)
        if path == "/api/profile" and method == "PUT":
            return self.update_profile(user)
        if path == "/api/research-group" and method == "PUT":
            return self.update_research_group(user)
        if path == "/api/monthly-outputs" and method == "POST":
            return self.monthly_request(user, write=True)
        if path == "/api/report-schedule" and method == "PUT":
            return self.update_report_schedule(user)
        if path == "/api/schedule" and method == "POST":
            return self.schedule_request(path, user, write=True)
        if path.startswith("/api/tencent-meetings/") and method == "POST":
            return self.tencent_meeting_request(path, user, write=True)
        if path == "/api/workspaces" and method == "POST":
            return self.create_workspace(user)
        if path == "/api/workbench/action" and method == "POST":
            return self.workbench_write(user)
        if path == "/api/finance" or path.startswith("/api/finance/"):
            return self.finance_write(path, method, user)
        if path == "/api/accounts" or path.startswith("/api/accounts/"):
            return self.accounts_write(path, method, user)
        if path.startswith("/api/teacher-registrations/") and method == "POST":
            return self.teacher_registration_review(path, user)
        if path.startswith("/api/student-registrations/") and method == "POST":
            return self.student_registration_review(path, user)
        if path == "/api/import" and method == "POST":
            return self.import_data(user)
        if path.startswith("/api/reports/") and method == "POST":
            return self.feedback_write(path, user)
        if path.startswith("/api/outputs/") and method == "POST":
            return self.output_activity_write(path, user)
        if path.startswith("/api/announcements/") and method == "POST":
            return self.announcement_write(path, user)
        if path == "/api/attachments" and method == "POST":
            return self.upload_attachment(user)
        if path.startswith("/api/literature/") and method == "POST":
            return self.literature_write(path, user)
        if path.startswith("/api/records/"):
            return self.records_write(path, method, user)
        return self.send_json({"error": "接口不存在"}, 404)

    def platform_feedback_request(self, path, user, *, manage=False, write=False):
        prefix = "/api/platform/feedback" if manage else "/api/feedback"
        suffix = path[len(prefix):]
        image = re.fullmatch(r"/([1-9][0-9]{0,17})/images/([0-2])", suffix)
        update = re.fullmatch(r"/([1-9][0-9]{0,17})" + ("" if manage else "/read"), suffix)
        create = write and not manage and not suffix
        if manage and not self.require_platform_admin(user):
            return
        if (write and not (create or update)) or (not write and suffix and not image and suffix != "/unread"):
            return self.send_json({"error": "接口不存在"}, 404)
        try:
            if write:
                body = self.read_json(max_bytes=platform_feedback.MAX_BODY if create else 16384)
                if body is None:
                    return
                if create:
                    submission = platform_feedback.parse_submission(body)
            with db() as conn:
                conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
                if manage:
                    fresh = self.fresh_platform_admin(conn, user)
                    if not fresh:
                        return
                else:
                    fresh = workspaces.fresh_user(conn, user)
                    if not fresh or not conn.execute(
                            "SELECT 1 FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>=?",
                            (user["_session_token_hash"], user["id"], now_iso())).fetchone():
                        return self.send_json({"error": "请重新登录"}, 401)
                    if self.must_change_password(fresh, path):
                        return
                if create:
                    item_id = platform_feedback.create(conn, fresh, submission, now_iso())
                    self.write_audit(conn, fresh, "feedback_create", str(item_id), group_id=fresh["group_id"])
                    result = {"id": item_id}
                elif write:
                    item_id = int(update[1])
                    platform_feedback.change(conn, fresh, item_id, body, now_iso(), manage)
                    if manage:
                        self.write_audit(conn, fresh, "feedback_update", str(item_id), group_id=fresh["group_id"])
                    result = {"ok": True}
                elif image:
                    data = platform_feedback.image(conn, fresh, int(image[1]), int(image[2]), manage)
                    if not data:
                        raise LookupError("未找到该截图")
                elif suffix == "/unread":
                    result = {"unread": platform_feedback.unread_count(conn, fresh)}
                else:
                    params = parse_qs(urlparse(self.path).query)
                    result = platform_feedback.listing(conn, fresh, params, manage)
        except (ValueError, LookupError, RuntimeError) as exc:
            status = 404 if isinstance(exc, LookupError) else 409 if isinstance(exc, RuntimeError) else 400
            return self.send_json({"error": str(exc)}, status)
        if image:
            self.send_response(200)
            self.send_header("Content-Type", data["mime"])
            self.send_header("Content-Length", str(len(data["content"])))
            self.send_header("Cache-Control", "private, no-store")
            self.send_security_headers()
            self.end_headers()
            return self.wfile.write(data["content"])
        return self.send_json(result, 201 if create else 200)

    def schedule_request(self, path, user, *, write=False, legacy=None):
        garbage = set()
        try:
            if write:
                body = legacy if legacy is not None else self.read_json(max_bytes=300000)
                if body is None:
                    return
            with db() as conn:
                conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
                fresh = workspaces.fresh_user(conn, user)
                if not fresh or fresh["force_password"]:
                    raise PermissionError("请重新登录")
                if write:
                    key, garbage = schedule.change(conn, fresh, body, legacy is not None)
                    if key:
                        self.write_audit(conn, fresh, "schedule_" + body["action"], key, group_id=fresh["group_id"])
                    collect_unreferenced_attachments(conn, fresh["group_id"], garbage.copy())
                    for file_id in garbage:
                        if not conn.execute("SELECT 1 FROM records WHERE group_id=? AND collection='events' AND instr(data_json,?)>0",
                                            (fresh["group_id"], file_id)).fetchone():
                            conn.execute("UPDATE attachments SET visibility='group' WHERE id=? AND visibility='event'", (file_id,))
                    result = {"ok": True, "id": key}
                elif path == "/api/schedule/notices":
                    result = {"items": schedule.notices(conn, fresh)}
                else:
                    match = re.fullmatch(r"/api/schedule/(manual|tencent)/([^/]+)", path)
                    if not match:
                        raise LookupError("日程不存在")
                    result = schedule.detail(conn, fresh, match[1], unquote(match[2]))
            if garbage:
                finish_attachment_deletions()
            return self.send_json(result)
        except (PermissionError, ValueError, RuntimeError, LookupError) as exc:
            status = 403 if isinstance(exc, PermissionError) else 409 if isinstance(exc, RuntimeError) else 404 if isinstance(exc, LookupError) else 400
            return self.send_json({"error": str(exc)}, status)

    def tencent_meeting_request(self, path, user, write=False):
        suffix = path.removeprefix("/api/tencent-meetings").removeprefix("/")
        try:
            if write:
                body = self.read_json(max_bytes=200000 if suffix == "note" else 12000 if suffix == "pick" else 4096)
                if body is None:
                    return
                if suffix == "browse":
                    return self.send_json(MEETINGS.browse(user, body))
                MEETINGS.change(user, suffix, body, self.write_audit)
                return self.send_json({"ok": True})
            if suffix:
                return self.schedule_request("/api/schedule/tencent/" + suffix, user)
            result = MEETINGS.read(user, suffix)
            if result is None:
                return self.send_json({"error": "会议不存在或已取消共享。"}, 404)
            return self.send_json(result)
        except PermissionError as exc:
            return self.send_json({"error": str(exc)}, 403)
        except RuntimeError as exc:
            return self.send_json({"error": str(exc)}, 409)
        except LoginExpired as exc:
            return self.send_json({"error": str(exc), "code": "tencent_login_required"}, 409)
        except (MeetingError, ValueError) as exc:
            return self.send_json({"error": str(exc)}, 400)

    def compute_platform_launch(self, user, usage=False):
        if user["active"] != 1:
            return self.send_json({"error": "账号已停用"}, 403)
        if not compute_enabled():
            return self.send_json({"error": "算力平台尚未启用"}, 503)
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            fresh = conn.execute("SELECT * FROM users WHERE id=?", (user["id"],)).fetchone()
            if not fresh or fresh["active"] != 1:
                return self.send_json({"error": "账号不可用"}, 403)
            if self.must_change_password(dict(fresh), "/api/compute-platform/launch"):
                return
            now = datetime.now(timezone.utc)
            if not conn.execute(
                "SELECT 1 FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>=?",
                (user["_session_token_hash"], fresh["id"], now.isoformat(timespec="seconds")),
            ).fetchone():
                return self.send_json({"error": "请先登录"}, 401)
            suffix = ""
            if usage:
                scoped = workspaces.fresh_user(conn, user)
                if not scoped or (scoped["role"] != "teacher" and compute_role(scoped) != "admin"):
                    return self.send_json({"error": "无权进入导师报表"}, 403)
                workspace = 0 if compute_role(scoped) == "admin" else scoped["group_id"]
                suffix = f"&usageWorkspace={workspace}"
            code, access_level = self.issue_compute_code(conn, fresh, now)
        return self.send_json({"launch_url": f"{COMPUTE_URL}#/sso?code={code}{suffix}", "access_level": access_level})

    def issue_compute_code(self, conn, user, now):
        created_at = now.isoformat()
        access_level = compute_role(user)
        code = secrets.token_urlsafe(32)
        code_hash = hashlib.sha256(code.encode()).hexdigest()
        expires_at = (now + timedelta(seconds=60)).isoformat()
        conn.execute("DELETE FROM compute_sso_codes WHERE expires_at<?", (created_at,))
        conn.execute(
            "INSERT INTO compute_sso_codes(code_hash,user_id,compute_role,created_at,expires_at) VALUES(?,?,?,?,?)",
            (code_hash, user["id"], access_level, created_at, expires_at),
        )
        self.write_audit(conn, user, "compute_platform_launch", access_level)
        return code, access_level

    def compute_sso_authorized(self):
        return compute_enabled() and hmac.compare_digest(
            self.headers.get("X-MedAI-SSO-Secret", "").encode(), COMPUTE_SSO_SECRET.encode(),
        )

    def compute_sso_verify(self):
        if not self.compute_sso_authorized():
            return self.send_json({"error": "算力免登校验未获授权"}, 403)
        body = self.read_json()
        if body is None:
            return
        code = body.get("code")
        identity = None
        if isinstance(code, str) and re.fullmatch(r"[A-Za-z0-9_-]{43}", code):
            with db() as conn:
                conn.execute("BEGIN IMMEDIATE")
                now = datetime.now(timezone.utc).isoformat()
                code_hash = hashlib.sha256(code.encode()).hexdigest()
                row = conn.execute(
                    "UPDATE compute_sso_codes SET used_at=? WHERE code_hash=? AND used_at IS NULL "
                    "AND expires_at>=? RETURNING user_id,compute_role",
                    (now, code_hash, now),
                ).fetchone()
                if row and row["compute_role"] in ("admin", "member"):
                    user = conn.execute("SELECT * FROM users WHERE id=?", (row["user_id"],)).fetchone()
                    if user and user["active"] == 1 and user["force_password"] == 0:
                        identity = {
                            "sub": f"medai-pulse:user:{user['id']}", "user_id": user["id"],
                            "username": user["username"], "name": user["name"],
                            "compute_role": compute_role(user), "active": True,
                            "session_version": user["compute_session_version"],
                        }
                        if user["role"] == "student" and identity["compute_role"] == "member":
                            identity["workspace_id"] = user["group_id"]
        if identity is None:
            return self.send_json({"error": "算力免登链接无效、已过期或已使用"}, 401)
        return self.send_json(identity)

    def compute_sso_status(self, report_scope=False):
        if not self.compute_sso_authorized():
            return self.send_json({"error": "算力身份校验未获授权"}, 403)
        body = self.read_json()
        if body is None:
            return
        subject = body.get("sub") if isinstance(body, dict) else None
        match = re.fullmatch(r"medai-pulse:user:([1-9][0-9]{0,18})", subject) if isinstance(subject, str) else None
        if not match or int(match[1]) > 2**63 - 1:
            return self.send_json({"error": "无效的算力账号标识"}, 400)
        with db() as conn:
            conn.execute("BEGIN")
            user = conn.execute("SELECT * FROM users WHERE id=?", (int(match[1]),)).fetchone()
            if not user or user["active"] != 1 or user["force_password"] != 0:
                return self.send_json({"error": "算力账号已失效"}, 401)
            if report_scope:
                target = body.get("workspace_id")
                if user["role"] != "teacher" or type(target) is not int or target < 0:
                    return self.send_json({"error": "无权查看该工作区"}, 403)
                try:
                    workspace = workspaces.scope(conn, dict(user), target or None)["group_id"]
                except PermissionError:
                    return self.send_json({"error": "无权查看该工作区"}, 403)
                students = conn.execute(
                    "SELECT id FROM users WHERE group_id=? AND role='student' AND active=1", (workspace,),
                )
                return self.send_json({"sub": subject, "workspace_id": workspace,
                                       "subjects": [f"medai-pulse:user:{row['id']}" for row in students]})
            status = {"sub": subject, "compute_role": compute_role(user),
                      "session_version": user["compute_session_version"]}
            if body.get("research") is True:
                try:
                    status.update(compute_research.snapshot(conn, user))
                except PermissionError:
                    return self.send_json({"error": "无权查看该工作区"}, 403)
        return self.send_json(status)

    def platform_admin_write(self, path, method, user):
        if not self.require_platform_admin(user):
            return
        if method == "PUT" and path.startswith("/api/platform/teachers/"):
            return self.platform_teacher_write(path, user)
        if method == "POST" and path == "/api/platform/sessions/revoke":
            return self.platform_revoke_sessions(user)
        if method == "POST" and path == "/api/platform/backups/create":
            return self.platform_backup_create(user)
        if method == "POST" and path == "/api/platform/backups/download":
            return self.platform_backup_download(user)
        if method == "POST" and path == "/api/platform/release-notes":
            return self.platform_release_note_write(user, method)
        note = re.fullmatch(r"/api/platform/release-notes/([0-9]+)", path)
        if note and method in {"PUT", "DELETE"}:
            note_id = account_key(note[1])
            if note_id is not None:
                return self.platform_release_note_write(user, method, note_id)
        claim = re.fullmatch(r"/api/platform/pending-outputs/([^/]+)(/bind)?", path)
        if claim:
            output_id = unquote(claim[1])
            if RECORD_ID_PATTERN.fullmatch(output_id):
                if method == "POST" and claim[2]:
                    return self.platform_pending_output_write(user, output_id, bind=True)
                if method == "DELETE" and not claim[2]:
                    return self.platform_pending_output_write(user, output_id, bind=False)
        return self.send_json({"error": "接口不存在"}, 404)

    def release_notes_read(self, user):
        body = self.read_json()
        if body is None:
            return
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            fresh = workspaces.fresh_user(conn, user)
            if not fresh or not conn.execute(
                "SELECT 1 FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>=?",
                (user["_session_token_hash"], user["id"], now_iso()),
            ).fetchone():
                return self.send_json({"error": "请先登录"}, 401)
            if self.must_change_password(fresh, "/api/release-notes/read"):
                return
            try:
                ids = release_notes.mark_read(conn, fresh, body, now_iso())
            except ValueError as exc:
                return self.send_json({"error": str(exc)}, 400)
        return self.send_json({"ok": True, "read_ids": ids})

    def platform_release_note_write(self, user, method, note_id=None):
        body = {} if method == "DELETE" else self.read_json()
        if body is None:
            return
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            fresh = self.fresh_platform_admin(conn, user)
            if not fresh:
                return
            current = None
            if note_id is not None:
                current = conn.execute("SELECT * FROM release_notes WHERE id=?", (note_id,)).fetchone()
                if current is None:
                    return self.send_json({"error": "更新公告不存在"}, 404)
            if method == "DELETE":
                release_notes.delete(conn, current)
                item = None
                action = "platform_delete_release_note"
            else:
                try:
                    item = release_notes.save(conn, fresh, body, now_iso(), current)
                except ValueError as exc:
                    return self.send_json({"error": str(exc)}, 400)
                note_id = item["id"]
                action = "platform_create_release_note" if method == "POST" else "platform_update_release_note"
            self.write_audit(conn, fresh, action, str(note_id), group_id=None)
        return self.send_json({"ok": True, "item": item} if item else {"ok": True}, 201 if method == "POST" else 200)

    def platform_revoke_sessions(self, user):
        body = self.read_json()
        if body is None:
            return
        try:
            with db() as conn:
                conn.execute("BEGIN IMMEDIATE")
                fresh = self.fresh_platform_admin(conn, user)
                if not fresh:
                    return
                revoked, target = platform_admin.revoke_sessions_action(conn, fresh, user["_session_id"], body)
                self.write_audit(conn, fresh, "platform_revoke_session", target, group_id=None)
        except PermissionError as exc:
            return self.send_json({"error": str(exc)}, 403)
        except ValueError as exc:
            return self.send_json({"error": str(exc)}, 400)
        except LookupError as exc:
            return self.send_json({"error": str(exc)}, 404)
        return self.send_json({"ok": True, "revoked": revoked})

    def platform_pending_output_write(self, user, output_id, *, bind):
        body = self.read_json() if bind else {}
        if body is None:
            return
        payload = {"ok": True}
        try:
            with db() as conn:
                conn.execute("BEGIN IMMEDIATE")
                fresh = self.fresh_platform_admin(conn, user)
                if not fresh:
                    return
                if bind:
                    result = platform_admin.bind_pending_output(conn, fresh, output_id, body.get("student_id"), now_iso())
                    action = "platform_bind_pending_output"
                    payload.update(output_id=output_id, student_id=result["to_owner_id"])
                else:
                    result = platform_admin.dismiss_pending_output(conn, fresh, output_id)
                    action = "platform_dismiss_pending_output"
                self.write_audit(conn, fresh, action, json.dumps(result, ensure_ascii=False), group_id=result["group_id"])
        except ValueError as exc:
            return self.send_json({"error": str(exc)}, 400)
        except LookupError as exc:
            return self.send_json({"error": str(exc)}, 404)
        return self.send_json(payload)

    def platform_backup_create(self, user):
        if self.read_json() is None:
            return
        with db() as conn:
            conn.execute("BEGIN")
            if not self.fresh_platform_admin(conn, user):
                return
        try:
            backup = platform_admin.create_manual_backup(DB_PATH, ATTACHMENTS_DIR, backup_dir())
        except platform_admin.BackupConflictError as exc:
            return self.send_json({"error": str(exc)}, 409)
        except PermissionError as exc:
            return self.send_json({"error": str(exc)}, 403)
        except (OSError, sqlite3.Error, RuntimeError):
            return self.send_json({"error": "无法创建或校验备份"}, 500)
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            fresh = self.fresh_platform_admin(conn, user)
            if not fresh:
                return
            self.write_audit(conn, fresh, "platform_create_backup", backup["id"], group_id=None)
        return self.send_json({"ok": True, "backup": backup})

    def platform_backup_download(self, user):
        body = self.read_json()
        if body is None:
            return
        backup_id = body.get("id")
        password = body.get("password")
        if not isinstance(password, str) or not password:
            return self.send_json({"error": "请指定备份并输入当前账号密码"}, 400)
        try:
            platform_admin.parse_backup_id(backup_id)
        except ValueError as exc:
            return self.send_json({"error": str(exc)}, 400)
        with db() as conn:
            conn.execute("BEGIN")
            fresh = self.fresh_platform_admin(conn, user)
            if not fresh:
                return
        encoded = fresh["password_hash"]
        actor_id, ip = fresh["id"], self.request_ip()
        failure = None
        with platform_admin.STEPUP_LOCK:
            if not platform_admin.record_stepup_attempt(actor_id, ip):
                failure = (429, "密码验证尝试过多，请稍后再试")
            elif not password_ok(password, encoded):
                platform_admin.record_stepup_failure(actor_id, ip)
                failure = (403, "当前密码不正确")
            else:
                platform_admin.clear_stepup_failures(actor_id, ip)
        if failure:
            status, error = failure
            return self.send_json({"error": error}, status)

        try:
            archive = tempfile.TemporaryFile()
        except OSError:
            return self.send_json({"error": "无法创建备份下载文件"}, 500)
        with archive:
            try:
                content, filename = platform_admin.build_sanitized_backup_zip(backup_dir(), backup_id, output=archive)
            except ValueError as exc:
                return self.send_json({"error": str(exc)}, 400)
            except PermissionError as exc:
                return self.send_json({"error": str(exc)}, 403)
            except (LookupError, FileNotFoundError):
                return self.send_json({"error": "备份不存在或缺少数据库文件"}, 404)
            except (OSError, sqlite3.Error, RuntimeError):
                return self.send_json({"error": "无法生成净化备份"}, 500)
            with db() as conn:
                conn.execute("BEGIN IMMEDIATE")
                fresh = self.fresh_platform_admin(conn, user)
                if not fresh:
                    return
                if fresh["password_hash"] != encoded:
                    return self.send_json({"error": "当前密码已更改，请重新确认"}, 403)
                self.write_audit(conn, fresh, "platform_download_backup", backup_id, group_id=None)
            return self.send_download(content, "application/zip", filename)

    def login(self, *, for_compute=False):
        ip = self.request_ip()
        attempt = begin_login_attempt(ip)
        if attempt is None:
            return self.send_json({"error": "登录尝试过多，请稍后再试"}, 429)
        body = self.read_json(max_bytes=8192 if for_compute else MAX_JSON_BYTES)
        if body is None:
            return
        if for_compute and not all(isinstance(body.get(key), str) for key in ("username", "password")):
            return self.send_json({"error": "请填写周报账号和密码"}, 400)
        username = str(body.get("username", "")).strip()
        password = str(body.get("password", ""))
        with db() as conn:
            row = conn.execute("SELECT * FROM users WHERE username=? AND active=1", (username,)).fetchone()
            if not row or not password_ok(password, row["password_hash"]):
                if for_compute:
                    return self.send_json({"error": "周报账号或密码错误，或账号已停用"}, 401)
                pending = conn.execute("SELECT status,password_hash FROM student_registrations WHERE username=? UNION ALL SELECT status,password_hash FROM teacher_registrations WHERE username=? LIMIT 1", (username,username)).fetchone()
                if pending and password_ok(password, pending["password_hash"]):
                    message = "账号申请正在审核，请耐心等待" if pending["status"] == "pending" else "账号申请未通过，请联系审核人或重新申请"
                    return self.send_json({"error": message}, 403)
                return self.send_json({"error": "账号或密码错误"}, 401)
            encoded = row["password_hash"]
            upgraded = password_hash(password) if password_needs_rehash(encoded) else None
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute("SELECT * FROM users WHERE id=? AND active=1 AND password_hash=?", (row["id"], encoded)).fetchone()
            if not row:
                return self.send_json({"error": "账号或密码错误"}, 401)
            if for_compute and self.must_change_password(dict(row), COMPUTE_LOGIN_PATH):
                return
            if upgraded:
                conn.execute("UPDATE users SET password_hash=? WHERE id=?", (upgraded, row["id"]))
            if for_compute:
                # Do not create, replace or expose a Pulse session to the compute site.
                code, _ = self.issue_compute_code(conn, row, datetime.now(timezone.utc))
            else:
                token, csrf = self.create_login_session(conn, row, ip)
        finish_login_attempt(ip, attempt)
        if for_compute:
            return self.send_json({"code": code})
        secure = "; Secure" if COOKIE_SECURE else ""
        name = "__Host-zhixing_session" if COOKIE_SECURE else "zhixing_session"
        cookie = f"{name}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={SESSION_SECONDS}{secure}"
        return self.send_json({"user": own_user(dict(row)), "csrf": csrf}, cookie=cookie)

    def create_login_session(self, conn, row, ip):
        token, csrf = secrets.token_urlsafe(32), secrets.token_urlsafe(24)
        if COOKIE_SECURE:
            token = "v2." + token
        expires = (datetime.now(timezone.utc) + timedelta(seconds=SESSION_SECONDS)).isoformat(timespec="seconds")
        created_at = now_iso()
        conn.execute("DELETE FROM sessions WHERE expires_at < ?", (created_at,))
        session_id = secrets.token_hex(8)
        while conn.execute("SELECT 1 FROM sessions WHERE session_id=?", (session_id,)).fetchone():
            session_id = secrets.token_hex(8)
        user_agent = platform_admin.sanitize_user_agent(self.headers.get("User-Agent"))
        conn.execute(
            "INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,created_at,session_id,client_ip,user_agent,last_seen_at) "
            "VALUES(?,?,?,?,?,?,?,?,?)",
            (hashlib.sha256(token.encode()).hexdigest(), row["id"], csrf, expires, created_at, session_id, ip, user_agent, created_at),
        )
        self.write_audit(conn, row, "login", "account", group_id=row["group_id"])
        return token, csrf

    def register_teacher(self):
        body = self.read_json()
        if body is None:
            return
        username = str(body.get("username", "")).strip()
        name = str(body.get("name", "")).strip()
        institution = str(body.get("institution", "")).strip()
        group_name = str(body.get("group_name", "")).strip()
        email = str(body.get("email", "")).strip()
        password = str(body.get("password", ""))
        if not valid_username(username):
            return self.send_json({"error": "账号需为 3–32 位字母、数字、点、横线或下划线，且以字母或数字开头"}, 400)
        if not name or not institution or not group_name or "@" not in email or max(len(name),len(institution),len(group_name),len(email)) > 160:
            return self.send_json({"error": "请完整填写账号、姓名、课题组、单位和有效邮箱"}, 400)
        if len(password) < 8 or password.isalpha() or password.isdigit():
            return self.send_json({"error": "密码至少 8 位，且需同时包含字母和数字/符号"}, 400)
        if not allow_registration_attempt("teacher", self.request_ip()):
            return self.send_json({"error": "申请提交过于频繁，请稍后再试"}, 429)
        created_at = now_iso()
        with db() as conn:
            if username_taken(conn, username):
                return self.send_json({"error": "该账号已被使用或正在审核"}, 409)
            conn.execute("DELETE FROM teacher_registrations WHERE username=? AND status='rejected'", (username,))
            if not reserve_username(conn, username, "teacher_registration"):
                return self.send_json({"error": "该账号刚刚被其他申请占用"}, 409)
            try:
                conn.execute("INSERT INTO teacher_registrations(username,name,institution,group_name,email,password_hash,created_at) VALUES(?,?,?,?,?,?,?)", (username,name,institution,group_name,email,password_hash(password),created_at))
            except sqlite3.IntegrityError:
                return self.send_json({"error": "该账号已有待审核申请"}, 409)
        notify_teacher_registration({"username": username, "name": name, "institution": institution, "group_name": group_name, "email": email, "created_at": created_at})
        return self.send_json({"ok": True, "message": "申请已提交，请等待管理员审核"}, 201)

    def register_student(self):
        body = self.read_json()
        if body is None:
            return
        username = str(body.get("username", "")).strip()
        name = str(body.get("name", "")).strip()
        email = str(body.get("email", "")).strip()
        join_code = str(body.get("join_code", "")).strip().upper().replace(" ", "")
        password = str(body.get("password", ""))
        if not valid_username(username):
            return self.send_json({"error": "登录账号请填学号（3–32 位，以字母或数字开头，可含字母、数字、点、横线或下划线）。邮箱请填在联系邮箱栏。"}, 400)
        if not name or len(name) > 60 or (email and "@" not in email):
            return self.send_json({"error": "请填写姓名和有效邮箱"}, 400)
        if len(password) < 8 or password.isalpha() or password.isdigit():
            return self.send_json({"error": "密码至少 8 位，且需同时包含字母和数字/符号"}, 400)
        if not allow_registration_attempt("student", self.request_ip()):
            return self.send_json({"error": "申请提交过于频繁，请稍后再试"}, 429)
        with db() as conn:
            group = conn.execute("SELECT id,name FROM research_groups WHERE join_code=?", (join_code,)).fetchone()
            if not group:
                return self.send_json({"error": "课题组识别码不存在，请向负责人确认"}, 404)
            if username_taken(conn, username):
                return self.send_json({"error": "该账号已被使用或正在审核"}, 409)
            conn.execute("DELETE FROM student_registrations WHERE username=? AND status='rejected'", (username,))
            if not reserve_username(conn, username, "student_registration"):
                return self.send_json({"error": "该账号刚刚被其他申请占用"}, 409)
            conn.execute("INSERT INTO student_registrations(username,name,email,password_hash,group_id,created_at) VALUES(?,?,?,?,?,?)", (username,name,email,password_hash(password),group["id"],now_iso()))
        return self.send_json({"ok": True, "message": f"申请已提交至“{group['name']}”，请等待负责人审核"}, 201)

    def logout(self, user):
        with db() as conn:
            conn.execute("DELETE FROM sessions WHERE token_hash=?", (user["_session_token_hash"],))
            self.write_audit(conn, user, "logout", "account", group_id=user.get("_home_group_id", user["group_id"]))
        name = "__Host-zhixing_session" if COOKIE_SECURE else "zhixing_session"
        secure = "; Secure" if COOKIE_SECURE else ""
        return self.send_json({"ok": True}, cookie=f"{name}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0{secure}")

    def change_password(self, user):
        body = self.read_json()
        if body is None:
            return
        new = str(body.get("new_password", ""))
        if len(new) < 8 or new.isalpha() or new.isdigit():
            return self.send_json({"error": "新密码至少 8 位，且需同时包含字母和数字/符号"}, 400)
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute("SELECT password_hash FROM users WHERE id=? AND active=1", (user["id"],)).fetchone()
            if not row or not password_ok(str(body.get("current_password", "")), row[0]):
                return self.send_json({"error": "当前密码不正确"}, 400)
            revoke_compute_codes(conn, user["id"])
            conn.execute("UPDATE users SET password_hash=?,force_password=0 WHERE id=?", (password_hash(new), user["id"]))
            revoke_sessions(conn, user["id"], keep=user["_session_token_hash"])
            self.write_audit(conn, user, "change_password", "account", group_id=user.get("_home_group_id", user["group_id"]))
        return self.send_json({"ok": True})

    def update_profile(self, user):
        body = self.read_json()
        if body is None:
            return
        values = {key: str(body.get(key, "")).strip() for key in ("name", "title", "institution", "research_area", "email", "phone", "bio", "avatar_url")}
        if not values["name"] or len(values["name"]) > 60:
            return self.send_json({"error": "姓名不能为空且不能超过 60 个字符"}, 400)
        limits = {"title": 80, "institution": 120, "research_area": 160, "email": 160, "phone": 40, "bio": 1000, "avatar_url": 500}
        if any(len(values[key]) > limit for key, limit in limits.items()):
            return self.send_json({"error": "个人资料内容过长，请精简后重试"}, 400)
        if values["email"] and ("@" not in values["email"] or values["email"].startswith("@") or values["email"].endswith("@")):
            return self.send_json({"error": "请输入有效邮箱"}, 400)
        if values["avatar_url"] and not values["avatar_url"].lower().startswith("https://"):
            return self.send_json({"error": "头像链接仅支持安全的 https 地址"}, 400)
        with db() as conn:
            conn.execute("UPDATE users SET name=?,title=?,institution=?,research_area=?,email=?,phone=?,bio=?,avatar_url=? WHERE id=?",
                         (values["name"], values["title"], values["institution"], values["research_area"], values["email"], values["phone"], values["bio"], values["avatar_url"], user["id"]))
            if user["role"] == "student":
                update_linked_member(conn,user["id"],user["group_id"],name=values["name"],email=values["email"],area=values["research_area"],role=values["title"] or "学生")
            updated = dict(conn.execute("SELECT * FROM users WHERE id=?", (user["id"],)).fetchone())
            self.write_audit(conn, updated, "update_profile", "self", group_id=user.get("_home_group_id", user["group_id"]))
        return self.send_json({"user": own_user(updated)})

    def monthly_request(self, user, *, write=False):
        body = self.read_json() if write else {}
        if body is None:
            return
        try:
            with db() as conn:
                conn.execute("BEGIN IMMEDIATE")
                fresh = workspaces.fresh_user(conn, user)
                if not fresh:
                    raise PermissionError("账号已不可用")
                clock = monthly_outputs.now()
                month = (body.get("month") if write else
                         parse_qs(urlparse(self.path).query).get("month", [clock.strftime("%Y-%m")])[0])
                if not isinstance(month, str):
                    raise ValueError("请选择月份")
                monthly_outputs.sync(conn, fresh["group_id"], clock)
                if write:
                    sent = monthly_outputs.write(conn, fresh, month, body, clock)
                    self.write_audit(conn, fresh, "monthly_" + body["action"], month, group_id=fresh["group_id"])
                result = monthly_outputs.page(conn, fresh, month, clock)
                if write and sent is not None:
                    result["sent"] = sent
        except (ValueError, PermissionError) as exc:
            return self.send_json({"error": str(exc)}, 403 if isinstance(exc, PermissionError) else 400)
        return self.send_json(result)

    def assign_submission(self, user):
        body = self.read_json()
        if body is None:
            return
        catalog = conferences.catalog(DB_PATH.parent / "conference-cache.json", cached_only=True)
        try:
            with db() as conn:
                conn.execute("BEGIN IMMEDIATE")
                fresh = workspaces.fresh_user(conn, user)
                if not fresh:
                    raise PermissionError("账号已不可用")
                count = conference_tasks.assign(conn, fresh, body, catalog, datetime.now(timezone.utc))
                self.write_audit(conn, fresh, "assign_submission", body["watch_id"], group_id=fresh["group_id"])
        except (ValueError, LookupError, PermissionError, RuntimeError) as exc:
            status = 403 if isinstance(exc, PermissionError) else 404 if isinstance(exc, LookupError) else 409 if isinstance(exc, RuntimeError) else 400
            return self.send_json({"error": str(exc)}, status)
        return self.send_json({"ok": True, "count": count})

    def workbench_write(self, user):
        body = self.read_json()
        if body is None:
            return
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            fresh = workspaces.fresh_user(conn, user)
            if not fresh:
                return self.send_json({"error": "账号已不可用"}, 403)
            try:
                clock = datetime.now(timezone.utc)
                workbench.mutate(conn, dict(fresh), body, clock, monthly=monthly_outputs.pending(conn, fresh, clock))
            except (ValueError, LookupError, PermissionError, RuntimeError) as exc:
                status = 403 if isinstance(exc, PermissionError) else 404 if isinstance(exc, LookupError) else 409 if isinstance(exc, RuntimeError) else 400
                return self.send_json({"error": str(exc)}, status)
            self.write_audit(conn, fresh, "workbench_" + str(body.get("action")), body["key"], group_id=user["group_id"])
        return self.send_json({"ok": True})

    def state_for(self, user):
        result = {k: [] for k in COLLECTIONS}
        result["compute_platform"] = {
            "enabled": compute_enabled(), "access_level": compute_role(user), "label": "算力平台",
        }
        result["output_member_groups"] = {}
        group_manager = finance.can_manage_group(user)
        teacher = user["role"] == "teacher"
        with db() as conn:
            result.update(release_notes.state(conn, user))
            config = report_schedule.load_config(conn, user["group_id"])
            result["report_schedule"] = report_schedule.window(config=config)
            rows = conn.execute("SELECT * FROM records WHERE group_id=? ORDER BY updated_at DESC", (user["group_id"],)).fetchall()
            members = list(shared_resources.member_entries(conn, user["group_id"],
                           (row for row in rows if row["collection"] == "members")))
            groups_by_user, groups_by_name = shared_resources.member_group_lookups(members)
            member_groups = {str(member.get("group") or "").strip() for _, member, _ in members}
            member_groups.discard("")
            linked_members = {row["id"]: student_id for row, _, student_id in members if student_id is not None}
            result["member_group_options"] = [
                *DEFAULT_MEMBER_GROUPS,
                *sorted(member_groups.difference(DEFAULT_MEMBER_GROUPS)),
            ]
            current_member_group = groups_by_user.get(user["id"], "")
            result["current_member_group"] = current_member_group
            for row in rows:
                item = json.loads(row["data_json"]); collection = row["collection"]
                if collection == "reports" and not teacher and row["owner_id"] != user["id"]:
                    continue
                item.update(id=row["id"], owner_id=row["owner_id"])
                if collection == "members" and row["id"] in linked_members:
                    item["user_id"] = linked_members[row["id"]]
                if collection in {"members", "projects", "announcements"} and group_manager:
                    item["_can_edit"] = True
                if collection == "members" and not group_manager:
                    item.pop("email", None)
                if collection == "literature" and not shared_resources.can_view(conn, item, user):
                    continue
                if collection == "conference_watches":
                    if not conferences.can_view(item, row["owner_id"], user, current_member_group):
                        continue
                    item.setdefault("visibility", "group")
                    item["_can_edit"] = conferences.can_edit(item, row["owner_id"], user)
                if collection == "outputs":
                    item = output_workflow.normalize(item)
                    item.setdefault("created_at", row["created_at"])
                    item.setdefault("updated_at", row["updated_at"])
                    responsible = item["responsible"].strip()
                    if not item["group"].strip():
                        group = groups_by_user.get(row["owner_id"], groups_by_name.get(responsible, ""))
                        if group:
                            result["output_member_groups"][row["id"]] = group
                if collection == "reports":
                    item=report_feedback.normalized(item)
                    item["_member_user_id"] = row["owner_id"]
                    item.setdefault("created_at", row["created_at"])
                    item.setdefault("submitted_at", row["created_at"])
                    for period in ("week", "source_week"):
                        start = item.get(period + "_start")
                        if start:
                            try:
                                item[period + "_end"] = report_tasks.week_end(start)
                            except (TypeError, ValueError, OverflowError):
                                # A legacy import can contain an invalid date.
                                item.pop(period + "_end", None)
                    member_name = str(item.get("member") or "").strip()
                    item["_member_group"] = groups_by_user.get(row["owner_id"], groups_by_name.get(member_name, ""))
                    item.pop("rating", None)
                    item["_can_edit"] = teacher or report_schedule.editable(item, result["report_schedule"])
                if collection == "projects":
                    item["status"] = workbench.project_status(item)
                if collection == "events":
                    if not schedule.visible(row, item, user):
                        continue
                    schedule.describe(conn, row, item, user)
                if collection in {"outputs", "literature", "resource_projects"}:
                    item["_can_edit"] = group_manager or row["owner_id"] == user["id"]
                if collection == "todos":
                    item.pop("_meeting", None)
                    mine, can_manage = workbench.todo_access(row, user)
                    if not (mine or can_manage):
                        continue
                    item["_mine"] = mine
                    item["_can_edit"] = can_manage and not item.get("submission")
                    item["assigned_by_id"] = row["assigned_by_id"]
                    item.pop("priority", None)
                    if row["assigned_by_id"] is None:
                        item.pop("assigned_by", None)
                result[collection].append(item)
            if group_manager:
                result["accounts"] = [public_user(dict(x)) for x in conn.execute("SELECT * FROM users WHERE group_id=? OR id=? ORDER BY role,name", (user["group_id"], user["id"]))]
                result["student_registrations"] = [public_student_registration(dict(x)) for x in conn.execute("SELECT * FROM student_registrations WHERE group_id=? ORDER BY created_at DESC", (user["group_id"],))]
                result["teacher_registrations"] = []
                result["platform_teachers"] = []
                if finance.is_teacher_platform_admin(user):
                    result["teacher_registrations"] = [public_registration(dict(x)) for x in conn.execute("SELECT * FROM teacher_registrations ORDER BY created_at DESC")]
                    result["platform_teachers"] = [public_platform_teacher(dict(x)) for x in conn.execute("SELECT u.*,g.name AS group_name FROM users u LEFT JOIN research_groups g ON g.id=u.group_id WHERE u.role='teacher' ORDER BY g.name,u.name")]
            schedule.link_todos(conn, user, result)
            result["output_workflows"] = output_workflow.WORKFLOWS
            result["output_other_workflow"] = output_workflow.OTHER_WORKFLOW
            result["output_completed_stages"] = sorted(output_workflow.COMPLETED)
            result["workspaces"] = workspaces.available(conn, user)
            group = conn.execute("SELECT id,name,workspace_label,join_code,owner_user_id FROM research_groups WHERE id=?", (user["group_id"],)).fetchone()
            result["research_group"] = dict(group) if group else None
            if result["research_group"] and not group_manager:
                result["research_group"].pop("join_code", None)
                result["research_group"].pop("owner_user_id", None)
            read_ids = {x[0] for x in conn.execute("SELECT announcement_id FROM announcement_reads WHERE user_id=?", (user["id"],))}
            result["unread_announcements"] = [x for x in result["announcements"] if x.get("id") not in read_ids]
            for item in result["literature"]:
                item["readers"] = [dict(x) for x in conn.execute("SELECT u.id AS user_id,u.name,lr.read_at FROM literature_reads lr JOIN users u ON u.id=lr.user_id WHERE lr.literature_id=? ORDER BY lr.read_at", (item["id"],))]
                item["comments"] = [dict(x) for x in conn.execute("SELECT lc.id,u.name,lc.content,lc.created_at FROM literature_comments lc JOIN users u ON u.id=lc.user_id WHERE lc.literature_id=? ORDER BY lc.created_at", (item["id"],))]
                item["favorite_count"] = conn.execute("SELECT COUNT(*) FROM literature_favorites WHERE literature_id=?", (item["id"],)).fetchone()[0]
                item["_favorited"] = bool(conn.execute("SELECT 1 FROM literature_favorites WHERE literature_id=? AND user_id=?", (item["id"],user["id"])).fetchone())
                item["download_count"] = conn.execute("SELECT COUNT(*) FROM literature_downloads WHERE literature_id=?", (item["id"],)).fetchone()[0]
        result["user"] = own_user(user)
        result["dashboard_stats"] = workbench.dashboard(result, datetime.now(timezone.utc))
        return result

    def records_write(self, path, method, user):
        parts = path.strip("/").split("/")
        if len(parts) not in {3, 4}:
            return self.send_json({"error": "路径错误"}, 404)
        collection = parts[2]; record_id = parts[3] if len(parts) == 4 else None
        if collection not in COLLECTIONS:
            return self.send_json({"error": "未知栏目"}, 400)
        if method == "POST" and record_id or method in {"PUT", "DELETE"} and not record_id:
            return self.send_json({"error": "请求方法与记录路径不匹配"}, 405)
        body = {} if method == "DELETE" else self.read_json()
        if body is None:
            return
        body.pop("owner_id", None)
        body.pop("assigned_by_id", None)
        if collection == "events":
            legacy = dict(body, action={"POST": "create", "PUT": "edit", "DELETE": "delete"}[method], id=record_id)
            return self.schedule_request(path, user, write=True, legacy=legacy)
        source_catalog = None
        if collection == "conference_watches" and method in {"POST", "PUT"} and body.get("mode", "auto") == "auto":
            source_catalog = conference_catalog()
        garbage = set()
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            user = workspaces.fresh_user(conn, user)
            if not user:
                return self.send_json({"error": "账号已不可用"}, 403)
            group_manager = finance.can_manage_group(user)
            existing = conn.execute("SELECT * FROM records WHERE id=? AND collection=? AND group_id=?", (record_id, collection, user["group_id"])).fetchone() if record_id else None
            if collection in {"literature", "resource_projects", "conference_watches"} and method in {"PUT", "DELETE"} and not existing:
                return self.send_json({"error": "记录不存在"}, 404)
            if collection == "literature" and existing and not shared_resources.can_view(conn, json.loads(existing["data_json"]), user):
                return self.send_json({"error": "共享资源不存在"}, 404)
            previous_watch = json.loads(existing["data_json"]) if collection == "conference_watches" and existing else None
            if previous_watch is not None and not conferences.can_view(
                previous_watch, existing["owner_id"], user, shared_resources.member_group(conn, user)
            ):
                return self.send_json({"error": "会议关注不存在"}, 404)
            if not self.can_write(user, collection, existing, body, method):
                return self.send_json({"error": "没有权限执行此操作"}, 403)
            previous = json.loads(existing["data_json"]) if existing else None
            todo_assignee = None
            if collection == "todos":
                body.pop("submission", None)
                if previous and previous.get("submission") and method == "PUT" and not (
                    existing["owner_id"] == user["id"] and set(body) == {"completed"} and type(body["completed"]) is bool
                ):
                    return self.send_json({"error": "请在会议倒计时管理投稿待办"}, 403)
                assignee_id = body.pop("assignee_id", None)
                body.pop("assigned_by", None)
                body.pop("owner", None)
                body.pop("priority", None)
                if assignee_id is not None:
                    if not group_manager:
                        return self.send_json({"error": "只有课题组管理人员可以给学生指派待办"}, 403)
                    if method != "POST" or type(assignee_id) is not int or not 0 < assignee_id <= 9223372036854775807:
                        return self.send_json({"error": "请在新建待办时选择有效的学生账号"}, 400)
                    todo_assignee = conn.execute(
                        "SELECT id,name FROM users WHERE id=? AND group_id=? AND active=1 AND role='student'",
                        (assignee_id, user["group_id"]),
                    ).fetchone()
                    if not todo_assignee:
                        return self.send_json({"error": "请选择当前工作空间内已启用的学生账号"}, 400)
            if collection == "members" and "group" in body:
                try:
                    body["group"] = normalize_member_group(body["group"])
                except ValueError as exc:
                    return self.send_json({"error": str(exc)}, 400)
            if collection == "reports":
                if method == "POST" and body.get("member_user_id") not in (None, "", user["id"], str(user["id"])):
                    return self.send_json({"error": "汇报人必须是当前登录账号，不能代他人提交周报"}, 403)
                if user["role"] != "teacher" or method == "POST":
                    config = report_schedule.load_config(conn, user["group_id"])
                    try:
                        if method != "DELETE":
                            monthly_outputs.require_confirmed(conn, user)
                        report_schedule.require_submission(previous, body.get("week_start"),
                                                           allow_revision=method == "PUT", config=config)
                    except PermissionError as exc:
                        return self.send_json({"error": str(exc)}, 403)
                body.pop("week_numbering", None)
                body.pop("rating", None)
                body.pop("submitted_at", None)
                body.pop("created_at", None)
                if previous:
                    for field in ("task_progress", "next_tasks"):
                        if field in body and body[field] == previous.get(field):
                            body.pop(field)
                for field in ("feedback_published_at", "feedback_seen_at", "feedback_history", "feedback_by", "feedback_by_user_id",
                              "student_reply", "student_replied_at", "teacher_seen_reply", "resubmitted_at"):
                    body.pop(field,None)
                if user["role"] != "teacher":
                    for field in ("comment", "status", "deadline", "revision_requested", "revision_required", "revision_due_at", "feedback_status"):
                        body.pop(field, None)
                else:
                    if "comment" in body and (not isinstance(body["comment"],str) or len(body["comment"].strip())>6000):
                        return self.send_json({"error":"导师评语需为不超过 6000 字的文本"},400)
                    if any(key in body and type(body[key]) is not bool for key in ("revision_requested", "revision_required")):
                        return self.send_json({"error":"修改要求格式不正确"},400)
                    if "revision_required" in body:
                        body.setdefault("revision_requested", body.pop("revision_required"))
                    feedback_status = body.pop("feedback_status", None)
                    if feedback_status == "needs_revision" or body.get("status") == "需修改":
                        body.setdefault("revision_requested", True)
                    elif feedback_status in ("reviewed", "pending") or body.get("status") == "已批阅":
                        body.setdefault("revision_requested", False)
                    if "revision_due_at" in body:
                        try:
                            due = report_schedule.revision_deadline(body["revision_due_at"])
                        except ValueError as exc:
                            return self.send_json({"error": str(exc)}, 400)
                        body["revision_due_at"] = body["revision_due_at"] or ""
                        body["deadline"] = due.astimezone(report_schedule.BEIJING).date().isoformat() if due else ""
                    elif "deadline" in body:
                        body["revision_due_at"] = body["deadline"] or ""
            body.pop("schedule_history", None)
            if collection in {"projects", "reports", "todos"}:
                try:
                    for key in (["date"] if collection == "todos" else ["deadline"]):
                        if key in body:
                            body[key] = output_workflow.date_value(body[key], "截止日期")
                    if collection == "projects":
                        if "status" in body and body["status"] not in workbench.PROJECT_STATES:
                            raise ValueError("请选择进行中、已完成或已暂停")
                        body["status"] = workbench.project_status({**(previous or {}), **body})
                except (ValueError, TypeError) as exc:
                    return self.send_json({"error": str(exc)}, 400)
            for key in ("url", "doi"):
                if key in body and not safe_web_url(body[key], allow_relative=True):
                    return self.send_json({"error": f"{key.upper()} 仅允许使用 http、https 或站内链接"}, 400)
            if collection in {"reports", "outputs", "literature", "events"} and "attachments" in body:
                body["attachments"] = self.valid_attachments(conn, body.get("attachments"), user["group_id"], user, collection == "literature")
            if collection == "conference_watches" and method in {"POST", "PUT"}:
                try:
                    scope = conferences.prepare_scope(conn, body, previous_watch, user, DEFAULT_MEMBER_GROUPS)
                    body = {**conferences.prepare(body, source_catalog, previous_watch), **scope}
                except (ValueError, PermissionError) as exc:
                    return self.send_json({"error": str(exc)}, 403 if isinstance(exc, PermissionError) else 400)
                watch_owner = existing["owner_id"] if existing else user["id"]
                if previous_watch and previous_watch.get("visibility", "group") == "group" and scope["visibility"] != "group":
                    watch_owner = user["id"]
                if body["mode"] == "auto":
                    audience = conferences.scope_key(body, watch_owner)
                    for candidate in conn.execute("SELECT id,owner_id,data_json FROM records WHERE collection='conference_watches' AND group_id=?", (user["group_id"],)):
                        if candidate["id"] == record_id:
                            continue
                        watch = json.loads(candidate["data_json"])
                        if watch.get("event_id") == body["event_id"] and conferences.scope_key(watch, candidate["owner_id"]) == audience:
                            return self.send_json({"error": "该可见范围已关注这个会议节点"}, 409)
            if collection in {"literature", "resource_projects"} and method in {"POST", "PUT"}:
                try:
                    if collection == "resource_projects":
                        body = shared_resources.project(conn, body, user["group_id"], record_id)
                    else:
                        body = shared_resources.resource(conn, body, previous, user)
                        shared_resources.bind_files(conn, body, previous, user, record_id)
                except ValueError as exc:
                    return self.send_json({"error": str(exc)}, 400)
            if collection == "resource_projects" and method == "DELETE" and existing and shared_resources.project_in_use(conn, record_id, user["group_id"]):
                return self.send_json({"error": "项目中还有资源，请先将资源移到其他项目或未归类，再删除空项目"}, 409)
            if collection == "outputs" and method in {"POST", "PUT"}:
                try:
                    body = output_workflow.prepare(body, previous, user, now_iso())
                except ValueError as exc:
                    return self.send_json({"error": str(exc)}, 400)
            report_owner = None
            if collection == "reports" and method in {"POST", "PUT"}:
                try:
                    if "task_progress" in body:
                        if not isinstance(body["task_progress"],list):
                            raise ValueError("本周进展需逐行填写")
                        old_item = previous or {}
                        old_images={image["id"] for task in old_item.get("task_progress",[]) for image in task.get("images",[]) if isinstance(image,dict) and "id" in image}
                        for task in body["task_progress"]:
                            if not isinstance(task,dict):
                                raise ValueError("本周进展格式不正确")
                            if "images" not in task:
                                continue
                            raw_images=task["images"]
                            if not isinstance(raw_images,list) or len(raw_images)>10:
                                raise ValueError("每项任务最多上传 10 张图片")
                            images=self.valid_attachments(conn,raw_images,user["group_id"],user)
                            if len(images)!=len(raw_images):
                                raise ValueError("成果图片无效或无权访问，请重新上传")
                            for image in images:
                                attachment=conn.execute("SELECT storage_name,uploader_id FROM attachments WHERE id=? AND group_id=?",(image["id"],user["group_id"])).fetchone()
                                if user["role"]!="teacher" and attachment["uploader_id"]!=user["id"] and image["id"] not in old_images:
                                    raise ValueError("请上传本人任务对应的成果图片")
                                try:
                                    with attachment_path(attachment["storage_name"]).open('rb') as file: header=file.read(16)
                                except OSError:
                                    raise ValueError("成果图片文件缺失，请重新上传") from None
                                is_image=header.startswith(b'\x89PNG\r\n\x1a\n') or header.startswith(b'\xff\xd8\xff') or header.startswith((b'GIF87a',b'GIF89a')) or header.startswith(b'RIFF') and header[8:12]==b'WEBP'
                                if not image["mime_type"].startswith("image/") or not is_image:
                                    raise ValueError("任务成果需上传真实的 PNG、JPG、GIF 或 WebP 图片，不能使用文档代替")
                            task["images"]=images
                    if existing:
                        report_owner = existing["owner_id"]
                    else:
                        report_owner = user["id"]
                        body["member"] = user["name"]
                    body = report_tasks.prepare(conn,body,previous,report_owner,user)
                    body.pop("_member_user_id", None)
                except (ValueError, TypeError, PermissionError, RuntimeError) as exc:
                    return self.send_json({"error": str(exc)}, 403 if isinstance(exc, PermissionError) else 409 if isinstance(exc, RuntimeError) else 400)
            if method == "POST":
                record_id = f"{collection[0]}{int(time.time()*1000):x}{secrets.token_hex(2)}"
                body["id"] = record_id
                owner = user["id"]
                if collection == "reports":
                    owner = report_owner
                if user["role"] == "student": self.sanitize_student(collection, body, user, new=True)
                if collection == "reports":
                    body=report_feedback.apply(body,None,user,now_iso())
                if collection in {"literature", "resource_projects", "conference_watches"}:
                    body.update({"submitted_by": user["name"], "created_at": now_iso(), "updated_at": now_iso()})
                if collection == "announcements":
                    body.update({"author": user["name"], "published_at": now_iso()})
                assigned_by_id = None
                if collection == "todos":
                    body.update({"owner": user["name"], "completed": bool(body.get("completed", False))})
                    if todo_assignee:
                        owner = todo_assignee["id"]
                        assigned_by_id = user["id"]
                        body.update(owner=todo_assignee["name"], assigned_by=user["name"], completed=False)
                conn.execute(
                    "INSERT INTO records(id,collection,owner_id,data_json,created_at,updated_at,group_id,assigned_by_id) "
                    "VALUES(?,?,?,?,?,?,?,?)",
                    (record_id, collection, owner, json.dumps(body, ensure_ascii=False),
                     now_iso(), now_iso(), user["group_id"], assigned_by_id),
                )
            elif method == "PUT" and existing:
                if collection == "conference_watches":
                    try:
                        conference_tasks.on_edit(conn, user["group_id"], record_id, previous, body)
                    except ValueError as exc:
                        return self.send_json({"error": str(exc)}, 400)
                current = {**previous, **body, "id": record_id}
                if collection in {"literature", "resource_projects", "conference_watches"}:
                    current["updated_at"] = now_iso()
                if collection == "reports":
                    if user["role"] == "teacher":
                        current = report_feedback.apply(current, previous, user, now_iso())
                    else:
                        current = report_feedback.normalized(current)
                        current["member"] = user["name"]
                elif collection in {"outputs", "literature"} and not group_manager:
                    current["submitted_by"] = user["name"]
                owner = watch_owner if collection == "conference_watches" else existing["owner_id"]
                conn.execute(
                    "UPDATE records SET data_json=?,updated_at=?,owner_id=? WHERE id=?",
                    (json.dumps(current, ensure_ascii=False), now_iso(), owner, record_id),
                )
                garbage = shared_resources.attachment_ids(previous) - shared_resources.attachment_ids(current)
            elif method == "DELETE" and existing:
                garbage = record_attachment_ids(conn, existing, previous)
                conn.execute("DELETE FROM records WHERE id=?", (record_id,))
            else:
                return self.send_json({"error": "记录不存在"}, 404)
            cleanup = method == "DELETE" or bool(garbage)
            collect_unreferenced_attachments(conn, user["group_id"], garbage)
            self.write_audit(conn, user, method.lower(), f"{collection}:{record_id}", group_id=user["group_id"])
        if cleanup:
            finish_attachment_deletions()
        return self.send_json({"ok": True, "id": record_id})

    def valid_attachments(self, conn, values, group_id, user=None, allow_scoped=False):
        if not isinstance(values, list):
            return []
        result = []
        for value in values[:10]:
            attachment_id = str(value.get("id", "")) if isinstance(value, dict) else str(value)
            row = conn.execute("SELECT * FROM attachments WHERE id=? AND group_id=?", (attachment_id,group_id)).fetchone()
            if row and row["visibility"] == "event":
                row = None
            if row and row["visibility"] != "group" and (not allow_scoped or not user or not shared_resources.can_view(conn, dict(row), user)):
                row = None
            if row:
                result.append({"id": row["id"], "filename": row["filename"], "mime_type": row["mime_type"], "size": row["size"], "url": f"/api/attachments/{row['id']}"})
        return result

    def output_activity_write(self, path, user):
        parts = path.strip("/").split("/")
        if len(parts) != 4 or parts[3] != "activity":
            return self.send_json({"error": "未知成果操作"}, 404)
        body = self.read_json()
        if body is None:
            return
        if not isinstance(body, dict):
            return self.send_json({"error": "过程记录格式不正确"}, 400)
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            user = workspaces.fresh_user(conn, user)
            if not user:
                return self.send_json({"error": "账号已不可用"}, 403)
            row = conn.execute("SELECT * FROM records WHERE collection='outputs' AND id=? AND group_id=?", (parts[2], user["group_id"])).fetchone()
            if not row:
                return self.send_json({"error": "成果不存在"}, 404)
            if not finance.can_manage_group(user) and row["owner_id"] != user["id"]:
                return self.send_json({"error": "仅课题组管理人员或成果创建者可更新过程"}, 403)
            body["attachments"] = self.valid_attachments(conn, body.get("attachments", []), user["group_id"])
            try:
                item = output_workflow.apply_activity(json.loads(row["data_json"]), body, user, now_iso())
            except ValueError as exc:
                return self.send_json({"error": str(exc)}, 400)
            conn.execute("UPDATE records SET data_json=?,updated_at=? WHERE id=?", (json.dumps(item, ensure_ascii=False), now_iso(), parts[2]))
            self.write_audit(conn, user, "output_activity", parts[2], group_id=user["group_id"])
        return self.send_json({"ok": True, "id": parts[2]})

    def can_write(self, user, collection, existing, body, method):
        if collection == "reports":
            if user["role"] == "teacher" or not existing:
                return True
            if existing["owner_id"] != user["id"]:
                return False
            old = json.loads(existing["data_json"])
            return not str(old.get("comment") or "").strip() or report_feedback.normalized(old)["revision_requested"]
        if collection == "todos":
            if not existing:
                return True
            mine, can_manage = workbench.todo_access(existing, user)
            return can_manage or (
                mine and method == "PUT" and set(body) == {"completed"} and type(body["completed"]) is bool
            )
        if collection == "conference_watches":
            return not existing or conferences.can_edit(json.loads(existing["data_json"]), existing["owner_id"], user)
        if finance.can_manage_group(user):
            return True
        if collection in {"events", "outputs", "literature", "resource_projects"}:
            return not existing or (
                existing["owner_id"] == user["id"] and
                (collection != "events" or json.loads(existing["data_json"]).get("status") not in {"已完成", "已取消"})
            )
        return False

    def announcement_write(self, path, user):
        parts = path.strip("/").split("/")
        if len(parts) != 4 or parts[3] != "read":
            return self.send_json({"error": "操作无效"}, 400)
        announcement_id = parts[2]
        with db() as conn:
            row = conn.execute("SELECT id FROM records WHERE id=? AND collection='announcements' AND group_id=?", (announcement_id,user["group_id"])).fetchone()
            if not row:
                return self.send_json({"error": "公告不存在"}, 404)
            conn.execute("INSERT OR REPLACE INTO announcement_reads(announcement_id,user_id,read_at) VALUES(?,?,?)", (announcement_id,user["id"],now_iso()))
            self.write_audit(conn, user, "read_announcement", announcement_id, group_id=user["group_id"])
        return self.send_json({"ok": True})

    def upload_attachment(self, user):
        body = self.read_json()
        if body is None:
            return
        filename = body.get("filename", "")
        if not isinstance(filename, str) or has_control_characters(filename):
            return self.send_json({"error": "文件名包含无效字符"}, 400)
        filename = filename.replace("\\", "/").rsplit("/", 1)[-1].strip()
        extension = Path(filename).suffix.lower()
        if not filename or extension not in ALLOWED_ATTACHMENT_EXTENSIONS:
            return self.send_json({"error": "支持图片、PDF、Office 文档、文本、代码、Notebook 和 ZIP / 7z / RAR 压缩包"}, 400)
        try:
            content = base64.b64decode(str(body.get("data", "")), validate=True)
        except (ValueError, TypeError):
            return self.send_json({"error": "附件内容无效"}, 400)
        if not content or len(content) > MAX_ATTACHMENT_BYTES:
            return self.send_json({"error": "单个附件需小于 25 MB"}, 400)
        attachment_id = f"a{secrets.token_hex(12)}"
        storage_name = attachment_id + extension
        mime_type = str(mimetypes.guess_type(filename)[0] or "application/octet-stream")[:120]
        target = ATTACHMENTS_DIR / storage_name
        created = False
        try:
            with db() as conn:
                conn.execute("BEGIN IMMEDIATE")
                user = workspaces.fresh_user(conn, user)
                if not user:
                    return self.send_json({"error": "账号已不可用"}, 403)
                file_scope = ({"visibility": "event", "shared_group": ""} if body.get("visibility") == "event"
                              else shared_resources.scope(conn, body, user))
                with target.open("xb") as file:
                    created = True
                    file.write(content)
                os.chmod(target, 0o640)
                conn.execute("INSERT INTO attachments(id,group_id,uploader_id,filename,mime_type,storage_name,size,created_at,visibility,shared_group) "
                             "VALUES(?,?,?,?,?,?,?,?,?,?)", (attachment_id, user["group_id"], user["id"], filename, mime_type,
                             storage_name, len(content), now_iso(), file_scope["visibility"], file_scope["shared_group"]))
                self.write_audit(conn, user, "upload_attachment", attachment_id, group_id=user["group_id"])
        except ValueError as exc:
            return self.send_json({"error": str(exc)}, 400)
        except (OSError, sqlite3.Error):
            if created:
                target.unlink(missing_ok=True)
            return self.send_json({"error": "无法保存附件"}, 500)
        return self.send_json({"attachment": {"id": attachment_id, "filename": filename, "mime_type": mime_type, "size": len(content), "url": f"/api/attachments/{attachment_id}"}}, 201)

    def download_attachment(self, path, user):
        attachment_id = path.rsplit("/", 1)[-1]
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            user = workspaces.fresh_user(conn, user)
            if not user:
                return self.send_json({"error": "账号已不可用"}, 403)
            row = conn.execute("SELECT * FROM attachments WHERE id=? AND group_id=?", (attachment_id,user["group_id"])).fetchone()
            if not row or not (schedule.attachment_visible(conn, row, user) if row["visibility"] == "event"
                               else shared_resources.can_view(conn, dict(row), user)):
                return self.send_json({"error": "附件不存在"}, 404)
            try:
                content = attachment_path(row["storage_name"]).read_bytes()
            except OSError:
                return self.send_json({"error": "附件文件缺失"}, 404)
            for literature in conn.execute("SELECT id,data_json FROM records WHERE collection='literature' "
                                           "AND group_id=? AND instr(data_json,?)>0 ORDER BY id", (user["group_id"], attachment_id)):
                item = json.loads(literature["data_json"])
                if attachment_id in shared_resources.attachment_ids(item) and shared_resources.can_view(conn, item, user):
                    conn.execute("INSERT INTO literature_downloads(literature_id,attachment_id,user_id,downloaded_at) VALUES(?,?,?,?)",
                                 (literature["id"], attachment_id, user["id"], now_iso()))
                    break
        return self.send_download(content, row["mime_type"], row["filename"])

    def literature_write(self, path, user):
        parts = path.strip("/").split("/")
        if len(parts) != 4 or parts[3] not in {"read", "comment", "favorite"}:
            return self.send_json({"error": "操作无效"}, 400)
        literature_id, action = parts[2], parts[3]
        body = self.read_json()
        if body is None:
            return
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            user = workspaces.fresh_user(conn, user)
            if not user:
                return self.send_json({"error": "账号已不可用"}, 403)
            row = conn.execute("SELECT id,data_json FROM records WHERE id=? AND collection='literature' AND group_id=?", (literature_id,user["group_id"])).fetchone()
            if row and not shared_resources.can_view(conn, json.loads(row["data_json"]), user):
                row = None
            if not row:
                return self.send_json({"error": "共享资源不存在"}, 404)
            if action == "read":
                conn.execute("INSERT OR REPLACE INTO literature_reads(literature_id,user_id,read_at) VALUES(?,?,?)", (literature_id,user["id"],now_iso()))
            elif action == "favorite":
                exists = conn.execute("SELECT 1 FROM literature_favorites WHERE literature_id=? AND user_id=?", (literature_id,user["id"])).fetchone()
                if exists:
                    conn.execute("DELETE FROM literature_favorites WHERE literature_id=? AND user_id=?", (literature_id,user["id"]))
                else:
                    conn.execute("INSERT INTO literature_favorites(literature_id,user_id,created_at) VALUES(?,?,?)", (literature_id,user["id"],now_iso()))
            else:
                content = str(body.get("content", "")).strip()
                if not content or len(content) > 2000:
                    return self.send_json({"error": "评论需为 1 至 2000 个字符"}, 400)
                conn.execute("INSERT INTO literature_comments(literature_id,user_id,content,created_at) VALUES(?,?,?,?)", (literature_id,user["id"],content,now_iso()))
            self.write_audit(conn, user, f"literature_{action}", literature_id, group_id=user["group_id"])
        return self.send_json({"ok": True})

    def sanitize_student(self, collection, body, user, new=False):
        if collection == "reports":
            body["member"] = user["name"]
            if new:
                body.update({"status": "待批阅", "comment": "", "revision_requested":False,"feedback_history":[],"feedback_published_at": "", "feedback_seen_at": "", "student_reply": "", "student_replied_at": "", "teacher_seen_reply": True})
        elif collection in {"outputs", "literature"}:
            body["submitted_by"] = user["name"]

    def feedback_write(self, path, user):
        parts = path.strip("/").split("/")
        if len(parts) != 4:
            return self.send_json({"error": "路径错误"}, 404)
        record_id, action = parts[2], parts[3]
        body = self.read_json()
        if body is None:
            return
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute("SELECT * FROM records WHERE id=? AND collection='reports' AND group_id=?", (record_id, user["group_id"])).fetchone()
            if not row:
                return self.send_json({"error": "周报不存在"}, 404)
            report = json.loads(row["data_json"])
            if action == "feedback-read" and user["role"] == "student" and row["owner_id"] == user["id"]:
                report["feedback_seen_at"] = now_iso()
            elif action == "reply" and user["role"] == "student" and row["owner_id"] == user["id"]:
                reply = str(body.get("reply", "")).strip()
                if not reply or len(reply) > 2000:
                    return self.send_json({"error": "回复需为 1 至 2000 个字符"}, 400)
                report.update({"student_reply": reply, "student_replied_at": now_iso(), "teacher_seen_reply": False})
            elif action == "reply-read" and user["role"] == "teacher":
                report["teacher_seen_reply"] = True
            elif action == "resubmit" and user["role"] == "student" and row["owner_id"] == user["id"] and report_feedback.normalized(report)["revision_requested"]:
                config = report_schedule.load_config(conn, user["group_id"])
                try:
                    monthly_outputs.require_confirmed(conn, user)
                    report_schedule.require_submission(report, allow_revision=True, config=config)
                except PermissionError as exc:
                    return self.send_json({"error": str(exc)}, 403)
                report=report_feedback.resubmit(report,user,now_iso())
            else:
                return self.send_json({"error": "没有权限执行此操作"}, 403)
            conn.execute("UPDATE records SET data_json=?,updated_at=? WHERE id=?", (json.dumps(report, ensure_ascii=False), now_iso(), record_id))
            self.write_audit(conn, user, action, f"reports:{record_id}", group_id=user["group_id"])
        return self.send_json({"ok": True})

    def accounts_write(self, path, method, user):
        if not finance.can_manage_group(user):
            return self.send_json({"error": "权限不足"}, 403)
        parts = path.strip("/").split("/")
        account_id = account_key(parts[2]) if len(parts) == 3 else None
        if not (method == "POST" and parts == ["api", "accounts"] or method in {"PUT", "DELETE"} and account_id):
            return self.send_json({"error": "操作无效"}, 400)
        body = {} if method == "DELETE" else self.read_json()
        if body is None:
            return
        compute_sync = None
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            fresh = workspaces.fresh_user(conn, user)
            if not fresh or not finance.can_manage_group(fresh):
                return self.send_json({"error": "权限不足"}, 403)
            group_id = fresh["group_id"]
            teacher_admin = finance.is_teacher_platform_admin(fresh)
            target = None
            if account_id:
                target = conn.execute(
                    "SELECT u.*, EXISTS(SELECT 1 FROM research_groups g WHERE g.owner_user_id=u.id) AS owns_workspace "
                    "FROM users u WHERE u.id=? AND (u.group_id=? OR u.id=?)", (account_id, group_id, fresh["id"])
                ).fetchone()
                if not target:
                    return self.send_json({"error": "账号不存在"}, 404)
            role = target["role"] if target else body.get("role", "student")
            teacher = fresh["role"] == "teacher"
            if method == "POST" and not teacher and role == "teacher":
                return self.send_json({"error": "只有教师可以创建教师账号"}, 403)
            requested_roles = body.get("extra_roles", [])
            if not teacher and "extra_roles" in body and (method == "PUT" or requested_roles != []):
                return self.send_json({"error": "仅教师可以配置附加身份"}, 403)
            target_is_admin = target is not None and finance.has_admin_role(target)
            try:
                extra_roles = finance.validate_roles(requested_roles)
            except ValueError as exc:
                return self.send_json({"error": str(exc)}, 400)
            if role == "teacher" and "admin" in extra_roles:
                return self.send_json({"error": "管理员附加身份仅适用于学生账号"}, 400)
            if not teacher_admin and "extra_roles" in body and ("admin" in extra_roles) != target_is_admin:
                return self.send_json({"error": "仅教师平台管理员可授予或收回管理员身份"}, 403)
            if target and not teacher_admin and finance.is_protected_account(target):
                teacher_self = (teacher and account_id == fresh["id"] and not target["is_platform_admin"] and not target_is_admin)
                finance_only = (
                    teacher and role == "student" and target_is_admin and body.keys() == {"extra_roles"}
                    and not target["is_platform_admin"] and not target["owns_workspace"]
                )
                if not (teacher_self or finance_only):
                    return self.send_json({"error": "仅教师平台管理员可以管理该账号"}, 403)
            if method == "POST":
                username = str(body.get("username", "")).strip(); name = str(body.get("name", "")).strip(); password = str(body.get("password", ""))
                if not valid_username(username):
                    return self.send_json({"error": "账号需为 3–32 位字母、数字、点、横线或下划线，且以字母或数字开头"}, 400)
                if not name or len(password) < 8 or role not in ("teacher", "student"):
                    return self.send_json({"error": "请完整填写账号、姓名、角色和至少 8 位密码"}, 400)
                if username_taken(conn, username):
                    return self.send_json({"error": "该账号已被使用或正在审核"}, 409)
                if not reserve_username(conn, username, "account"):
                    return self.send_json({"error": "该账号刚刚被其他申请占用"}, 409)
                try:
                    account_id = conn.execute(
                        "INSERT INTO users(username,name,role,password_hash,force_password,created_at,group_id,extra_roles) "
                        "VALUES(?,?,?,?,1,?,?,?)",
                        (username, name, role, password_hash(password), now_iso(), group_id, json.dumps(extra_roles)),
                    ).lastrowid
                    if role == "student":
                        ensure_member_record(conn, account_id, group_id, name)
                except sqlite3.IntegrityError:
                    conn.rollback()
                    return self.send_json({"error": "账号已存在"}, 409)
                self.write_audit(conn, fresh, "create_account", username, group_id=group_id)
            elif method == "PUT":
                try:
                    password, active = account_access_changes(body, account_id, fresh["id"])
                except ValueError as exc:
                    return self.send_json({"error": str(exc)}, 400)
                revoked_admin = role == "student" and target_is_admin and "extra_roles" in body and "admin" not in extra_roles
                if "extra_roles" in body:
                    conn.execute("UPDATE users SET extra_roles=? WHERE id=?", (json.dumps(extra_roles),account_id))
                    if revoked_admin:
                        revoke_sessions(conn, account_id)
                    target_summary = json.dumps({"account_id": account_id, "extra_roles": extra_roles})
                    self.write_audit(conn, fresh, "update_account_roles", target_summary, group_id=group_id)
                apply_account_access_changes(conn, account_id, password, active)
                if active is False or revoked_admin:
                    updated = conn.execute("SELECT * FROM users WHERE id=?", (account_id,)).fetchone()
                    version = revoke_compute_codes(conn, account_id)
                    compute_sync = (account_id, updated["active"] == 1, compute_role(updated), version)
                self.write_audit(conn, fresh, "update_account", str(account_id), group_id=group_id)
            else:
                if account_id == fresh["id"]:
                    return self.send_json({"error": "不能删除当前账号"}, 400)
                update_linked_member(conn, account_id, target["group_id"], status="离组")
                revoke_sessions(conn, account_id)
                version = revoke_compute_codes(conn, account_id)
                compute_sync = (account_id, False, compute_role(target), version)
                conn.execute("UPDATE research_groups SET owner_user_id=NULL WHERE owner_user_id=?", (account_id,))
                conn.execute("DELETE FROM users WHERE id=?", (account_id,))
                self.write_audit(conn, fresh, "delete_account", str(account_id), group_id=target["group_id"])
        if compute_sync:
            sync_compute_user(*compute_sync)
        return self.send_json({"ok": True})

    def teacher_registration_review(self, path, user):
        denied = "仅教师平台管理员可审批教师注册申请"
        if not finance.is_teacher_platform_admin(user):
            return self.send_json({"error": denied}, 403)
        parts = path.strip("/").split("/")
        registration_id = account_key(parts[2]) if len(parts) == 4 else None
        if not registration_id or parts[3] not in {"approve", "reject"}:
            return self.send_json({"error": "操作无效"}, 400)
        action = parts[3]
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            fresh = self.fresh_platform_admin(conn, user, teacher_only_error=denied)
            if not fresh:
                return
            row = conn.execute("SELECT * FROM teacher_registrations WHERE id=? AND status='pending'", (registration_id,)).fetchone()
            if not row:
                return self.send_json({"error": "申请不存在或已处理"}, 404)
            if action == "approve":
                if conn.execute("SELECT 1 FROM users WHERE username=?", (row["username"],)).fetchone():
                    return self.send_json({"error": "账号已被占用"}, 409)
                group_name = row["group_name"] or f"{row['name']}课题组"
                group_id = conn.execute("INSERT INTO research_groups(name,join_code,created_at) VALUES(?,?,?)", (group_name,new_group_code(conn),now_iso())).lastrowid
                teacher_id = conn.execute("INSERT INTO users(username,name,role,password_hash,force_password,created_at,group_id) VALUES(?,?,?,?,0,?,?)", (row["username"],row["name"],"teacher",row["password_hash"],now_iso(),group_id)).lastrowid
                conn.execute("UPDATE research_groups SET owner_user_id=? WHERE id=?", (teacher_id,group_id))
                status = "approved"
            else:
                status = "rejected"
                conn.execute("DELETE FROM username_registry WHERE username=? AND source='teacher_registration'", (row["username"],))
            conn.execute("UPDATE teacher_registrations SET status=?,reviewed_at=?,reviewed_by=? WHERE id=?", (status,now_iso(),user["id"],registration_id))
            self.write_audit(conn, fresh, f"{action}_teacher_registration", str(registration_id), group_id=None)
        return self.send_json({"ok": True})

    def student_registration_review(self, path, user):
        if not finance.can_manage_group(user):
            return self.send_json({"error": "权限不足"}, 403)
        parts = path.strip("/").split("/")
        registration_id = account_key(parts[2]) if len(parts) == 4 else None
        if not registration_id or parts[3] not in {"approve", "reject"}:
            return self.send_json({"error": "操作无效"}, 400)
        action = parts[3]
        subgroup = ""
        if action == "approve":
            body = self.read_json()
            if body is None:
                return
            if not isinstance(body, dict):
                return self.send_json({"error": "入组审核信息格式不正确"}, 400)
            try:
                subgroup = normalize_member_group(body.get("group", ""))
            except ValueError as exc:
                return self.send_json({"error": str(exc)}, 400)
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            user = workspaces.fresh_user(conn, user)
            if not user or not finance.can_manage_group(user):
                return self.send_json({"error": "权限不足"}, 403)
            row = conn.execute("SELECT * FROM student_registrations WHERE id=? AND group_id=? AND status='pending'", (registration_id,user["group_id"])).fetchone()
            if not row:
                return self.send_json({"error": "申请不存在、已处理或不属于本课题组"}, 404)
            if action == "approve":
                if conn.execute("SELECT 1 FROM users WHERE username=?", (row["username"],)).fetchone():
                    return self.send_json({"error": "账号已被占用，请拒绝该申请并让学生更换账号"}, 409)
                student_id = conn.execute("INSERT INTO users(username,name,role,password_hash,force_password,created_at,group_id,email) VALUES(?,?,?,?,0,?,?,?)", (row["username"],row["name"],"student",row["password_hash"],now_iso(),user["group_id"],row["email"])).lastrowid
                ensure_member_record(
                    conn, student_id, user["group_id"], row["name"], row["email"], subgroup=subgroup
                )
                status = "approved"
            else:
                status = "rejected"
                conn.execute("DELETE FROM username_registry WHERE username=? AND source='student_registration'", (row["username"],))
            conn.execute("UPDATE student_registrations SET status=?,reviewed_at=?,reviewed_by=? WHERE id=?", (status,now_iso(),user["id"],registration_id))
            if action == "approve":
                assign_pending_output_owners(conn, student_id, user["group_id"], user["id"], reviewer_ip=self.request_ip())
            else:
                candidates = conn.execute(
                    "SELECT u.id FROM users u JOIN student_registrations r ON r.username=u.username AND r.group_id=u.group_id "
                    "WHERE u.group_id=? AND u.role='student' AND u.active=1 AND r.status='approved' AND trim(r.name)=?",
                    (user["group_id"], row["name"].strip()),
                ).fetchall()
                for candidate in candidates:
                    assign_pending_output_owners(conn, candidate["id"], user["group_id"], user["id"], reviewer_ip=self.request_ip())
            self.write_audit(conn, user, f"{action}_student_registration", str(registration_id), group_id=user["group_id"])
        return self.send_json({"ok": True})

    def create_workspace(self, user):
        body = self.read_json()
        if body is None:
            return
        if not isinstance(body, dict):
            return self.send_json({"error": "管理空间信息格式不正确"}, 400)
        try:
            with db() as conn:
                conn.execute("BEGIN IMMEDIATE")
                group_id = workspaces.create(conn, user, body, now_iso(), new_group_code)
                self.write_audit(conn, user, "create_workspace", str(group_id), group_id=group_id)
        except (PermissionError, ValueError) as exc:
            return self.send_json({"error": str(exc)}, 403 if isinstance(exc, PermissionError) else 400)
        return self.send_json({"ok": True, "id": group_id}, 201)

    def update_research_group(self, user):
        if user["role"] != "teacher":
            return self.send_json({"error": "仅课题组负责人可以修改课题组设置"}, 403)
        body = self.read_json()
        if body is None:
            return
        name = str(body.get("name", "")).strip()
        if not name or len(name) > 80:
            return self.send_json({"error": "课题组名称需为 1 至 80 个字符"}, 400)
        with db() as conn:
            group = conn.execute("SELECT * FROM research_groups WHERE id=?", (user["group_id"],)).fetchone()
            if not group or group["owner_user_id"] != user["id"]:
                return self.send_json({"error": "只有课题组负责人可以修改名称和识别码"}, 403)
            code = new_group_code(conn) if body.get("regenerate_code") else group["join_code"]
            try:
                label = workspaces.text(body.get("workspace_label", group["workspace_label"]), "空间名称", 40, False)
                if label and any(row["id"] != user["group_id"] and (row["workspace_label"] or row["name"]) == label for row in workspaces.available(conn, user)):
                    raise ValueError("已有同名管理空间，请使用其他名称")
            except ValueError as exc:
                return self.send_json({"error": str(exc)}, 400)
            conn.execute("UPDATE research_groups SET name=?,join_code=?,workspace_label=? WHERE id=?", (name,code,label,user["group_id"]))
            self.write_audit(conn, user, "update_research_group", str(user["group_id"]), group_id=user["group_id"])
        return self.send_json({"ok": True, "research_group": {"id": user["group_id"], "name": name, "workspace_label": label, "join_code": code, "owner_user_id": user["id"]}})

    def update_report_schedule(self, user):
        body = self.read_json()
        if body is None:
            return
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            fresh = workspaces.fresh_user(conn, user)
            if not fresh or not finance.can_manage_group(fresh):
                return self.send_json({"error": "仅课题组管理员可以调整周报提交时间"}, 403)
            group_id = fresh["group_id"]
            try:
                saved = report_schedule.save_config(conn, group_id, body)
            except ValueError as exc:
                return self.send_json({"error": str(exc)}, 400)
            self.write_audit(conn, fresh, "update_report_schedule", str(group_id), group_id=group_id)
        return self.send_json({"ok": True, "report_schedule": report_schedule.window(config=saved)})

    def platform_teacher_write(self, path, user):
        denied = "仅教师平台管理员可以管理教师账号"
        if not finance.is_teacher_platform_admin(user):
            return self.send_json({"error": denied}, 403)
        parts = path.strip("/").split("/")
        teacher_id = account_key(parts[3]) if len(parts) == 4 else None
        if not teacher_id:
            return self.send_json({"error": "操作无效"}, 400)
        body = self.read_json()
        if body is None:
            return
        if not body or set(body) - {"password", "active", "is_platform_admin"}:
            return self.send_json({"error": "仅可更新教师密码、启用状态和平台管理员身份"}, 400)
        platform_admin_flag = body.get("is_platform_admin")
        if "is_platform_admin" in body and type(platform_admin_flag) is not bool:
            return self.send_json({"error": "平台管理员身份需为布尔值"}, 400)
        if teacher_id == user["id"] and platform_admin_flag is False:
            return self.send_json({"error": "不能撤销当前账号的平台管理员身份"}, 400)
        try:
            password, active = account_access_changes(body, teacher_id, user["id"])
        except ValueError as exc:
            return self.send_json({"error": str(exc)}, 400)
        compute_sync = None
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            fresh = self.fresh_platform_admin(conn, user, teacher_only_error=denied)
            if not fresh:
                return
            target = conn.execute("SELECT * FROM users WHERE id=? AND role='teacher'", (teacher_id,)).fetchone()
            if not target:
                return self.send_json({"error": "教师账号不存在"}, 404)
            apply_account_access_changes(conn, teacher_id, password, active)
            revoked_admin = platform_admin_flag is False and finance.is_teacher_platform_admin(target)
            if platform_admin_flag is not None:
                conn.execute("UPDATE users SET is_platform_admin=? WHERE id=?", (int(platform_admin_flag), teacher_id))
                if revoked_admin:
                    revoke_sessions(conn, teacher_id)
            if active is False or revoked_admin:
                updated = conn.execute("SELECT * FROM users WHERE id=?", (teacher_id,)).fetchone()
                version = revoke_compute_codes(conn, teacher_id)
                compute_sync = (teacher_id, updated["active"] == 1, compute_role(updated), version)
            self.write_audit(conn, fresh, "platform_update_teacher", str(teacher_id), group_id=None)
        if compute_sync:
            sync_compute_user(*compute_sync)
        return self.send_json({"ok": True})

    def finance_read(self, user):
        # A teacher/platform administrator does not implicitly gain financial access.
        if not finance.can_access(user):
            return self.send_json({"error": "需要财务管理身份才能访问"}, 403)
        with db() as conn:
            items = [json.loads(row["data_json"]) for row in conn.execute(
                "SELECT data_json FROM finance_records WHERE group_id=? ORDER BY updated_at DESC,id", (user["group_id"],))]
        return self.send_json({"items": items, "statuses": finance.STATUSES})

    def finance_write(self, path, method, user):
        if not finance.can_access(user):
            return self.send_json({"error": "需要财务管理身份才能访问"}, 403)
        parts = path.strip("/").split("/")
        record_id = parts[2] if len(parts) == 3 else None
        if (method == "POST" and len(parts) != 2) or (method in {"PUT", "DELETE"} and not record_id):
            return self.send_json({"error": "报销记录路径错误"}, 404)
        body = self.read_json()
        if body is None:
            return
        if not isinstance(body, dict):
            return self.send_json({"error": "报销记录格式不正确"}, 400)
        try:
            prepared = finance.prepare(body) if method != "DELETE" else None
        except ValueError as exc:
            return self.send_json({"error": str(exc)}, 400)
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            # Re-read access inside the transaction, including concurrent revocations.
            fresh = workspaces.fresh_user(conn, user)
            if not fresh or not finance.can_access(dict(fresh)):
                return self.send_json({"error": "财务管理身份已被取消"}, 403)
            previous = None
            if record_id:
                row = conn.execute("SELECT data_json FROM finance_records WHERE id=? AND group_id=?", (record_id,user["group_id"])).fetchone()
                if not row:
                    return self.send_json({"error": "报销记录不存在"}, 404)
                previous = json.loads(row["data_json"])
                if prepared is not None and "deadline" not in body:
                    prepared["deadline"] = previous.get("deadline", "")
                if type(body.get("version")) is not int or body["version"] != previous["version"]:
                    return self.send_json({"error": "记录已被其他人修改，请刷新列表后重试"}, 409)
            timestamp = now_iso()
            if method == "DELETE":
                conn.execute("DELETE FROM finance_records WHERE id=? AND group_id=?", (record_id,user["group_id"]))
            else:
                record_id = record_id or "f" + secrets.token_hex(12)
                history = list(previous.get("history", [])) if previous else []
                changes = {key: {"before": previous.get(key), "after": value} for key,value in prepared.items() if previous and previous.get(key) != value}
                if not previous or changes:
                    history.append({"at": timestamp, "by": fresh["name"], "user_id": user["id"], "action": "编辑报销记录" if previous else "建立报销记录", "changes": changes})
                item = {**prepared, "id": record_id, "version": previous["version"] + 1 if previous else 1,
                        "created_at": previous["created_at"] if previous else timestamp, "updated_at": timestamp, "history": history,
                        "schedule_history": previous.get("schedule_history", []) if previous else []}
                if previous:
                    conn.execute("UPDATE finance_records SET data_json=?,updated_at=? WHERE id=? AND group_id=?", (json.dumps(item,ensure_ascii=False),timestamp,record_id,user["group_id"]))
                else:
                    conn.execute("INSERT INTO finance_records(id,group_id,data_json,created_at,updated_at) VALUES(?,?,?,?,?)", (record_id,user["group_id"],json.dumps(item,ensure_ascii=False),timestamp,timestamp))
            self.write_audit(conn, user, "finance_" + method.lower(), record_id, group_id=user["group_id"])
        return self.send_json({"ok": True, "id": record_id})

    def import_data(self, user):
        if not finance.can_manage_group(user):
            return self.send_json({"error": "只有课题组管理人员可以批量导入"}, 403)
        body = self.read_json()
        if body is None:
            return
        if not isinstance(body.get("data"), dict) or type(body.get("replace", False)) is not bool:
            return self.send_json({"error": "导入数据需为对象"}, 400)
        replace = body.get("replace", False)
        try:
            with db() as conn:
                conn.execute("BEGIN IMMEDIATE")
                fresh = workspaces.fresh_user(conn, user)
                if not fresh or not finance.can_manage_group(fresh):
                    return self.send_json({"error": "只有课题组管理人员可以批量导入"}, 403)
                self.restore_records(conn, body["data"], replace, fresh)
                self.write_audit(conn, fresh, "import", "records", group_id=fresh["group_id"])
        except (ValueError, RecursionError) as exc:
            return self.send_json({"error": str(exc)}, 400)
        if replace:
            finish_attachment_deletions()
        return self.send_json({"ok": True})

    def can_restore_record(self, conn, row, user):
        collection = row["collection"]
        if collection == "conference_watches":
            item = json.loads(row["data_json"])
            if not conferences.can_view(item, row["owner_id"], user, shared_resources.member_group(conn, user)):
                return False
        return self.can_write(user, collection, row, {}, "DELETE")

    def restore_records(self, conn, payload, replace, user):
        group_id = user["group_id"]
        student = user["role"] == "student"
        requested = COLLECTIONS.intersection(payload)
        if student:
            requested.discard("reports")
        collections = sorted(requested, key=lambda key: (
            {"members": 0, "resource_projects": 1, "literature": 3}.get(key, 2), key))
        accounts = {row["id"]: row for row in conn.execute(
            "SELECT id,name,role,active,extra_roles FROM users WHERE group_id=? OR id=?", (group_id, user["id"]))}
        planned, ids, project_ids = {}, set(), {}
        for collection in collections:
            items = payload[collection]
            if not isinstance(items, list) or any(not isinstance(item, dict) for item in items):
                raise ValueError(f"{collection} 导入数据需为对象列表")
            planned[collection] = []
            originals = set()
            for source in items:
                original = source.get("id")
                original = str(original) if type(original) in (str, int) else ""
                if original and original in originals:
                    raise ValueError(f"{collection} 导入数据包含重复记录编号")
                originals.add(original)
                rid = original if RECORD_ID_PATTERN.fullmatch(original) else ""
                collision = conn.execute("SELECT * FROM records WHERE id=?", (original,)).fetchone() if original else None
                previous = None
                local = collision and collision["collection"] == collection and collision["group_id"] == group_id
                source_row = collision if local and self.can_restore_record(conn, collision, user) else None
                if local and replace:
                    if not source_row:
                        continue
                    if not rid:
                        raise ValueError(f"{collection} 的现有记录编号不符合导入格式")
                    previous = source_row
                if not rid or rid in ids or (collision and previous is None):
                    while True:
                        rid = collection[0] + secrets.token_hex(12)
                        if rid not in ids and not conn.execute("SELECT 1 FROM records WHERE id=?", (rid,)).fetchone():
                            break
                ids.add(rid)
                if collection == "resource_projects" and original:
                    project_ids[original] = rid
                planned[collection].append((rid, source, previous, source_row))

        garbage = set()
        unused_projects = []
        if replace:
            for collection in collections:
                for row in conn.execute("SELECT * FROM records WHERE collection=? AND group_id=?", (collection, group_id)).fetchall():
                    if row["id"] in ids or not self.can_restore_record(conn, row, user):
                        continue
                    if collection == "resource_projects":
                        unused_projects.append(row)
                    else:
                        garbage.update(record_attachment_ids(conn, row, json.loads(row["data_json"])))
                        conn.execute("DELETE FROM records WHERE id=?", (row["id"],))

        resources = []
        for collection, entries in planned.items():
            for rid, source, existing, source_row in entries:
                item = {key: value for key, value in source.items() if not key.startswith("_")}
                item["id"] = rid
                previous = json.loads(existing["data_json"]) if existing else None
                validate_backup_links(item)
                if student and collection == "todos":
                    if source_row:
                        item.update(owner_id=source_row["owner_id"], assigned_by_id=source_row["assigned_by_id"])
                    else:
                        assignee = accounts.get(account_key(item.get("owner_id")))
                        if (account_key(item.get("assigned_by_id")) != user["id"]
                                or not assignee or assignee["role"] != "student" or not assignee["active"]):
                            item.update(owner_id=user["id"], assigned_by_id=None)
                owner_hint = source.get("_member_user_id", "")
                owner, assigner = restore_record_ownership(item, collection, source_row, accounts, user["id"], owner_hint)
                if collection == "conference_watches":
                    item.update(conferences.prepare_scope(conn, item, previous, user, DEFAULT_MEMBER_GROUPS))
                    if student and item["visibility"] != "group":
                        owner = user["id"]
                elif collection == "literature":
                    for key in ("readers", "comments", "favorite_count", "download_count"):
                        item.pop(key, None)
                    project_id = item.get("resource_project_id") or item.get("project_id")
                    if project_id:
                        project_id = project_ids.get(str(project_id), str(project_id))
                        if not conn.execute("SELECT 1 FROM records WHERE id=? AND collection='resource_projects' AND group_id=?",
                                            (project_id, group_id)).fetchone():
                            raise ValueError("所选资源项目不存在或不属于本课题组")
                        item["resource_project_id"] = project_id
                        if "project_id" in item:
                            item["project_id"] = project_id
                    item.update(shared_resources.scope(conn, {**(previous or {}), **item}, user))
                    resources.append((rid, item))
                elif collection == "events":
                    title = item.get("title")
                    if not isinstance(title, str) or not title.strip():
                        raise ValueError("日程标题需为非空文本")
                if "attachments" in item:
                    if collection == "events":
                        item["attachments"] = schedule.attachments(conn, user, item["attachments"], previous or {})
                    else:
                        item["attachments"] = self.valid_attachments(conn, item["attachments"], group_id, user, collection == "literature")
                if existing:
                    garbage.update(shared_resources.attachment_ids(previous) - shared_resources.attachment_ids(item))
                    conn.execute("UPDATE records SET owner_id=?,assigned_by_id=?,data_json=?,updated_at=? WHERE id=?",
                                 (owner, assigner, json.dumps(item, ensure_ascii=False), now_iso(), rid))
                else:
                    timestamp = now_iso()
                    created = item.get("created_at")
                    conn.execute("INSERT INTO records(id,collection,owner_id,assigned_by_id,data_json,created_at,updated_at,group_id) "
                                 "VALUES(?,?,?,?,?,?,?,?)", (rid, collection, owner, assigner, json.dumps(item, ensure_ascii=False),
                                 created if isinstance(created, str) and created else timestamp, timestamp, group_id))
        for rid, item in resources:
            shared_resources.bind_files(conn, item, None, user, rid)
        for row in unused_projects:
            if not shared_resources.project_in_use(conn, row["id"], group_id):
                garbage.update(record_attachment_ids(conn, row, json.loads(row["data_json"])))
                conn.execute("DELETE FROM records WHERE id=?", (row["id"],))
        collect_unreferenced_attachments(conn, group_id, garbage)

    def serve_static(self, path):
        try:
            if path in {"/", "/local-preview", "/local-preview/"}:
                target = ROOT / "index.html"
                if target.resolve() != target:
                    return self.send_error(403)
            else:
                parts = unquote(path, errors="strict").removeprefix("/").split("/")
                if len(parts) < 2 or parts[0] not in {"ui", "assets"}:
                    return self.send_error(404)
                if not public_path_parts(parts):
                    return self.send_error(403)
                base = ROOT / parts[0]
                target = (base / Path(*parts[1:])).resolve()
                if base not in target.parents or not public_path_parts(target.relative_to(base).parts):
                    return self.send_error(403)
                database_file = target.parent == DB_PATH.parent and target.name in {
                    DB_PATH.name + suffix for suffix in ("", "-wal", "-shm", "-journal")}
                if database_file or ATTACHMENTS_DIR in target.parents:
                    return self.send_error(403)
            if not target.is_file():
                return self.send_error(404)
            content = target.read_bytes()
        except (OSError, ValueError, RuntimeError):
            return self.send_error(404)
        mime = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        self.send_response(200); self.send_header("Content-Type", mime + ("; charset=utf-8" if mime.startswith(("text/","application/javascript")) else "")); self.send_header("Content-Length", str(len(content))); self.send_header("Cache-Control", "no-cache"); self.send_security_headers(); self.end_headers(); self.wfile.write(content)


def public_path_parts(parts):
    for part in parts:
        name = part.casefold()
        if (not part or part.startswith(".") or part.endswith((".", " ")) or "\\" in part or ":" in part
                or has_control_characters(part) or name in {"attachments", "legacy.html"}
                or name.endswith((".py", ".pyc", ".pyo", ".db", ".db-wal", ".db-shm", ".db-journal", ".sqlite", ".sqlite3"))):
            return False
    return True


def restore_record_ownership(item, collection, existing, accounts, importing_user_id, legacy_report_owner):
    def match_name(name, eligible):
        matches = [account["id"] for account in accounts.values() if eligible(account) and account["name"] == name]
        return matches[0] if len(matches) == 1 else None

    if "owner_id" in item:
        supplied = item.pop("owner_id")
    elif collection == "reports":
        supplied = item.get("member_user_id", legacy_report_owner)
    else:
        supplied = ""
    owner = account_key(supplied)
    if owner not in accounts:
        if supplied is None:
            owner = None
        elif existing and (existing["owner_id"] is None or existing["owner_id"] in accounts):
            owner = existing["owner_id"]
        else:
            owner = match_name(item.get("member"), lambda account: account["role"] == "student") if collection == "reports" else None
            owner = owner or importing_user_id

    assigned_by_id = item.pop("assigned_by_id", "")
    assigner = None
    if collection == "todos":
        if assigned_by_id == "":
            assigner = match_name(item.get("assigned_by"), finance.can_manage_group)
            if assigner is None and existing and "assigned_by" not in item:
                assigner = existing["assigned_by_id"]
        else:
            assigner = account_key(assigned_by_id)
        if assigner not in accounts or not (
            finance.can_manage_group(accounts[assigner]) or (existing and existing["assigned_by_id"] == assigner)
        ):
            assigner = None
            item.pop("assigned_by", None)
        else:
            item["assigned_by"] = accounts[assigner]["name"]
        if owner in accounts:
            item["owner"] = accounts[owner]["name"]
    if collection == "reports" and "member_user_id" in item:
        item["member_user_id"] = owner
    return owner, assigner


def public_user(user):
    if not user: return None
    return {**{k: user[k] for k in ("id", "username", "name", "role", "force_password", "active", "created_at", "group_id", "is_platform_admin", "title", "institution", "research_area", "bio", "avatar_url") if k in user}, "roles": finance.roles_for(user)}


def own_user(user):
    result = public_user(user)
    if result is None: return None
    result.update({k: user[k] for k in ("email", "phone") if k in user})
    return result


def public_registration(item):
    return {k: item[k] for k in ("id", "username", "name", "institution", "group_name", "email", "status", "created_at", "reviewed_at") if k in item}


def public_student_registration(item):
    return {k: item[k] for k in ("id", "username", "name", "email", "group_id", "status", "created_at", "reviewed_at") if k in item}


def public_platform_teacher(item):
    return {k: item[k] for k in ("id", "username", "name", "active", "force_password", "created_at", "group_id", "group_name", "is_platform_admin") if k in item}


if __name__ == "__main__":
    init_db()
    MEETINGS.start()
    threading.Thread(target=refresh_submission_deadlines, name="conference-deadlines", daemon=True).start()
    print(f"MedAI课题组平台已启动：http://{HOST}:{PORT}/")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
