"""Small, read-only adapter for the official Tencent Meeting CLI (v1.1.4).

Each authorization gets a fresh private Linux profile. The CLI handles OAuth,
token refresh and encryption. Neither CLI output nor tokens go to server logs.
"""
import hashlib
import http.client
import json
import os
import re
import shutil
import subprocess
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlsplit


CHINA = timezone(timedelta(hours=8))


class MeetingError(Exception):
    """Safe to display. Never include raw provider errors or command output."""


class MeetingOffline(MeetingError):
    def __init__(self):
        super().__init__("平台服务器暂时连不上腾讯会议，请在服务器网络恢复后重试。已有会议和同步设置已保留。")


class LoginExpired(MeetingError):
    def __init__(self, message="腾讯会议登录已失效，请使用原账号重新授权。"):
        super().__init__(message)


def authorization_url(value):
    try:
        url = urlsplit(value)
        codes = parse_qs(url.query, strict_parsing=True)
    except ValueError:
        return ""
    if (url.scheme == "https" and url.netloc == "meeting.tencent.com"
            and url.path == "/marketplace/tencentmeeting-cli-auth.html"
            and not url.fragment and list(codes) == ["code"] and len(codes["code"]) == 1
            and len(value) < 2048 and not re.search(r"[\s\\]", value)):
        return value
    return ""


def local_time(value):
    """tmeet outputs RFC 3339. Accept Unix seconds/milliseconds as well."""
    raw = str(value)
    if raw.isdecimal():
        timestamp = int(raw)
        return datetime.fromtimestamp(timestamp / 1000 if timestamp >= 10**11 else timestamp, CHINA)
    parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    return parsed.astimezone(CHINA) if parsed.tzinfo else parsed.replace(tzinfo=CHINA)


class TMeet:
    def __init__(self, binary, directory):
        self.binary = Path(binary) if binary else None
        self.directory = Path(directory)
        self._network_lock = threading.Lock()
        self._probe = None
        self._checked_until = 0
        self._online = False

    def _probe_auth(self, done):
        # No credentials or HTTP payload. Only test DNS and TLS for the official OAuth host.
        connection = http.client.HTTPSConnection("work.medialab.qq.com", timeout=4)
        try:
            connection.connect()
            self._online = True
        except OSError:
            self._online = False
        finally:
            connection.close()
            self._checked_until = time.monotonic() + (15 if self._online else 3)
            done.set()

    def _require_network(self):
        # CLI 1.1.4 discards local login on failed refresh. Don't launch it during an outage.
        # DNS resolution can outlast the socket timeout. Share one bounded wait across callers.
        with self._network_lock:
            if self._probe is None or (self._probe.is_set() and time.monotonic() >= self._checked_until):
                self._probe = threading.Event()
                threading.Thread(target=self._probe_auth, args=(self._probe,), daemon=True).start()
            done = self._probe
        if not done.wait(5) or not self._online:
            raise MeetingOffline()

    @property
    def available(self):
        # The Windows CLI uses the user's shared registry instead of profile directories.
        return bool(os.name == "posix" and self.binary and self.binary.is_absolute()
                    and self.binary.is_file() and os.access(self.binary, os.X_OK))

    def path(self, profile):
        if not re.fullmatch("[a-f0-9]{32}", profile):
            raise MeetingError("腾讯会议连接无效，请重新授权。")
        return self.directory / profile

    def forget(self, profile):
        home = self.path(profile)
        if home.exists():
            shutil.rmtree(home)

    def profiles(self):
        if self.directory.is_dir():
            for home in self.directory.iterdir():
                if re.fullmatch("[a-f0-9]{32}", home.name) and home.is_dir() and not home.is_symlink():
                    yield home.name

    def _options(self, profile):
        if not self.available:
            raise MeetingError("服务器未启用腾讯会议连接。")
        home = self.path(profile)
        if not home.is_dir():
            raise LoginExpired()
        # Do not pass the web server's environment (SMTP, SSO, etc.) to tmeet.
        env = {"HOME": str(home), "TZ": "Asia/Shanghai", "PATH": "/usr/bin:/bin",
               "TMEET_CLI_CONFIG_DIR": str(home / "config"), "TMEET_CLI_DATA_DIR": str(home / "data")}
        return dict(cwd=home, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace")

    def needs_login(self, profile):
        """Only an explicit signed-out status is conclusive. Access tokens can refresh."""
        try:
            status = subprocess.run([self.binary, "auth", "status"], timeout=10, **self._options(profile))
        except LoginExpired:
            return True
        except (OSError, subprocess.TimeoutExpired, MeetingError):
            return False
        return status.returncode == 0 and status.stdout.strip().lower().startswith("not logged in.")

    def authorize(self, profile, on_link, on_process):
        self._require_network()
        home = self.path(profile)
        home.mkdir(parents=True, mode=0o700)
        # The CLI's optional file logger is unnecessary for personal meetings.
        (home / "config").mkdir(mode=0o700)
        (home / "config" / "logs").touch(mode=0o600)
        options = self._options(profile)
        options["stderr"] = subprocess.DEVNULL
        link = ""
        issued = 0
        with subprocess.Popen([self.binary, "auth", "login", "--no-browser"], **options) as process:
            timer = threading.Timer(330, process.kill)
            timer.daemon = True
            timer.start()
            try:
                on_process(process)
                for line in process.stdout:
                    if line.startswith("authorize url: "):
                        link = authorization_url(line.removeprefix("authorize url: ").strip())
                        if not link:
                            raise MeetingError("未取得有效的腾讯会议官方授权地址。")
                        issued = time.monotonic()
                        on_link(link)
                if process.wait():
                    if not link:
                        raise MeetingError("服务器未能取得腾讯会议授权链接，请稍后重试。")
                    if time.monotonic() - issued >= 300:
                        raise MeetingError("腾讯会议授权链接已超过 5 分钟，请重新获取链接。")
                    raise MeetingError("未收到腾讯会议授权确认，请检查网络后重试。")
            finally:
                timer.cancel()
                if process.poll() is None:
                    process.kill()
        status = subprocess.run([self.binary, "auth", "status"], timeout=10, **self._options(profile))
        identity = re.search(r"^\s*OpenId:\s*(\S+)", status.stdout, re.M)
        nickname = re.search(r"^\s*UserName:[ \t]*(.+)$", status.stdout, re.M)
        if status.returncode or not identity:
            raise MeetingError("无法确认腾讯会议账号，请重新连接。")
        return hashlib.sha256(identity[1].encode()).hexdigest(), nickname[1].strip()[:80] if nickname else ""

    def _read(self, profile, *args):
        self._require_network()
        try:
            result = subprocess.run([self.binary, *args, "--format", "json"],
                                    timeout=40, **self._options(profile))
        except (OSError, subprocess.TimeoutExpired):
            raise MeetingError("腾讯会议暂时无法连接，稍后会自动重试。") from None
        if result.returncode:
            error = result.stderr.lower()
            if "user config is empty" in error or self.needs_login(profile):
                raise LoginExpired()
            if any(word in error for word in ("额度", "次数上限", "quota", "daily limit")):
                raise MeetingError("腾讯会议调用额度不足，请在腾讯会议中查看 AI 功能用量。")
            raise MeetingError("腾讯会议暂未返回数据，请检查查看权限和 AI 功能用量。")
        try:
            payload = json.loads(result.stdout)
            if isinstance(payload, dict) and isinstance(payload.get("data"), dict):
                return payload["data"]
        except (ValueError, RecursionError):
            pass
        raise MeetingError("腾讯会议返回的数据格式异常，请稍后重试。")

    def history(self, profile, start, end, cursor):
        args = ["meeting", "list-ended", "--start", start.isoformat(), "--end", end.isoformat(),
                "--page-size", "30"]
        if cursor:
            args.append("--page-token=" + cursor)
        return self._page(self._read(profile, *args))

    def upcoming(self, profile, cursor):
        args = ["meeting", "list", "--show-all-sub", "1", "--page-size", "20"]
        if cursor:
            args.append("--page-token=" + cursor)
        return self._page(self._read(profile, *args))

    def details(self, profile, meeting_id, sub_id):
        args = ["meeting", "get", "--meeting-id=" + meeting_id]
        if sub_id:
            args.append("--sub-meeting-id=" + sub_id)
        data = self._read(profile, *args)
        for row in data.get("meeting_info_list") or []:
            if isinstance(row, dict) and str(row.get("meeting_id")) == meeting_id:
                return row
        return {}

    @staticmethod
    def _page(data):
        meetings = data.get("meeting_info_list")
        if meetings is None and (data.get("total_count") == 0 or data.get("current_size") == 0 or data.get("meeting_number") == 0):
            meetings = []
        token = data.get("next_page_token") or ""
        if (not isinstance(meetings, list) or not isinstance(token, str) or len(token) > 4096
                or ((data.get("has_more") in (True, 1, "1", "true") or data.get("remaining") not in (None, 0, "0")) and not token)):
            raise MeetingError("腾讯会议记录列表不完整，请稍后重试。")
        return meetings, token

    def minutes(self, profile, file_id):
        data = self._read(profile, "record", "content", "--action", "minutes", "--record-file-id=" + file_id)
        result = data.get("meeting_minute")
        text = result.get("minute") if isinstance(result, dict) else None
        if not isinstance(text, str) or not text.strip():
            return ""
        if len(text) > 500_000:
            raise MeetingError("纪要过长，请在腾讯会议中查看。")
        return text.strip()

    def yuanbao_minutes(self, profile, minute_id):
        data = self._read(profile, "minutes", "get", "--minute-id=" + minute_id,
                          "--overview=true", "--summary-points=true", "--todos=false")
        notes = data.get("minutes")
        if not isinstance(notes, list) or (data.get("minute_id") and data["minute_id"] != minute_id):
            return ""
        for note in notes:
            if not isinstance(note, dict) or note.get("minute_id") != minute_id:
                continue
            overview, points = (value.strip() if isinstance(value, str) else ""
                                for value in (note.get("overview"), note.get("summary_points")))
            text = overview or points
            if overview and points and overview != points:
                text = f"## 概览\n{overview}\n\n## 总结要点\n{points}"
            if len(text) > 500_000:
                raise MeetingError("纪要过长，请在腾讯会议中查看。")
            if text:
                return text
        return ""
