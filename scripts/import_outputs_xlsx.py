"""Import the research outcome workbook through the local teacher API.

Standard library only. Preview is the default; --apply backs up SQLite first.
Research data and credentials must never be checked into Git.
"""
import argparse
from collections import Counter
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
import hashlib
import http.cookiejar
import json
import math
import os
from pathlib import Path
import posixpath
import shutil
import sqlite3
import sys
import urllib.request
from urllib.parse import urlsplit
import uuid
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "app"))
import output_workflow

NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
SHEETS = {"论文（期刊）": "论文", "论文（会议）": "论文", "专利": "专利", "软著": "软著"}
STAGES = {
    "论文": {"准备投稿": "待投稿", "已投稿": "已投稿", "审稿中": "审稿中",
           "Camera-Ready已提交": "录用", "已拒稿": "拒稿", "已录用": "录用", "已发表": "发表"},
    "专利": {"待提交": "材料撰写", "已提交": "提交申请", "已受理": "受理",
           "实质审查中": "审查/补正", "已授权": "授权"},
    "软著": {"待提交": "材料准备", "已提交": "提交登记", "已受理": "受理", "已登记": "登记完成"},
}


def text(value):
    return str(value).strip() if value is not None else ""


def compact(value):
    return " ".join(text(value).split())


def excel_date(raw, epoch, cell):
    try:
        try:
            serial = float(raw)
        except ValueError:
            return raw  # Date columns can also contain text such as 待定.
        first_day = 0 if epoch.year == 1904 else 1
        if not math.isfinite(serial) or not first_day <= serial < (date.max - epoch).days + 1:
            raise ValueError
        days = int(serial)
        if epoch.year == 1899:
            if days == 60:
                raise ValueError  # Excel's fictitious February 29, 1900.
            if days < 60:
                days += 1
        return (epoch + timedelta(days=days)).isoformat()
    except (ValueError, OverflowError):
        raise ValueError(f"{cell}: Excel 日期序号超出有效范围 ({raw})") from None


def read_rows(path):
    """Read cached values, preserving source fields; only named date columns convert serials."""
    result = []
    with zipfile.ZipFile(path) as book:
        workbook = ET.fromstring(book.read("xl/workbook.xml"))
        props = workbook.find("m:workbookPr", NS)
        epoch = date(1904, 1, 1) if props is not None and props.get("date1904") in {"1", "true"} else date(1899, 12, 30)
        rels = ET.fromstring(book.read("xl/_rels/workbook.xml.rels"))
        targets = {r.get("Id"): posixpath.normpath("xl/" + r.get("Target")) if not r.get("Target").startswith("/") else r.get("Target").lstrip("/") for r in rels}
        strings = []
        if "xl/sharedStrings.xml" in book.namelist():
            strings = ["".join(el.itertext()) for el in ET.fromstring(book.read("xl/sharedStrings.xml")).findall("m:si", NS)]
        for sheet in workbook.findall("m:sheets/m:sheet", NS):
            name, headers = sheet.get("name"), {}
            for row in ET.fromstring(book.read(targets[sheet.get(f"{{{REL}}}id")])).findall("m:sheetData/m:row", NS):
                values = {}
                for cell in row.findall("m:c", NS):
                    column = "".join(c for c in cell.get("r") if c.isalpha())
                    value = cell.find("m:v", NS)
                    if cell.get("t") == "inlineStr":
                        inline = cell.find("m:is", NS)
                        raw = "".join(inline.itertext()) if inline is not None else ""
                    else:
                        raw = value.text if value is not None else ""
                        if cell.get("t") == "s" and raw:
                            raw = strings[int(raw)]
                    if cell.find("m:f", NS) is not None and not raw:
                        raise ValueError(f"{name}!{cell.get('r')}: 公式没有缓存值，请先在 Excel 中计算并保存")
                    if cell.get("t") == "e":
                        raise ValueError(f"{name}!{cell.get('r')}: Excel 错误 {raw}")
                    if text(raw):
                        values[column] = raw
                number = int(row.get("r"))
                if number == 1:
                    headers = values
                    continue
                if not values:
                    continue
                if name not in SHEETS:
                    raise ValueError(f"未支持的非空工作表：{name}，未执行导入")
                fields = {}
                for column, raw in values.items():
                    label = headers.get(column, f"未命名列 {column}")
                    if any(word in label for word in ("时间", "日期")):
                        raw = excel_date(raw, epoch, f"{name}!{column}{number}")
                    fields[label] = raw
                result.append({"sheet": name, "row": number, "fields": fields})
    return result


def identity(item):
    return tuple(compact(item.get(key)).casefold() for key in ("type", "title", "venue", "responsible"))


def make_output(row, filename, digest, user, now):
    fields, sheet = row["fields"], row["sheet"]
    kind = SHEETS[sheet]
    title = compact(fields.get({"论文": "论文名称", "专利": "专利名称", "软著": "软著名称"}[kind]))
    if not title:
        raise ValueError(f"{sheet} 第 {row['row']} 行缺少成果名称")
    status = text(fields.get("当前投稿状态（动态更新）", fields.get("当前状态（动态更新）", "")))
    stage = STAGES[kind].get(status, status)
    if stage not in output_workflow.workflow(kind)["stages"]:
        raise ValueError(f"{sheet} 第 {row['row']} 行状态未识别：{status!r}")
    responsible = compact(fields.get("姓名（一作）", fields.get("姓名")))
    if not responsible:
        raise ValueError(f"{sheet} 第 {row['row']} 行缺少负责人")
    venue = compact(fields.get("投稿期刊", fields.get("投稿会议", "")))
    authors = text(fields.get("专利申请人员", fields.get("软著申请人员", responsible)))
    # Source line breaks wrap names (including the middle of a Chinese name).
    if kind != "论文":
        authors = authors.replace("\n", "").replace("\r", "").rstrip("，, ")
    description = f"来源：{filename} / {sheet} / 第 {row['row']} 行\n" + "\n".join(f"{label}：{value}" for label, value in fields.items())
    if kind == "论文":
        description += "\n原表仅提供第一作者，完整作者顺序待补充。"
    actions = {"待投稿": "完善投稿材料并投稿", "已投稿": "跟踪投稿进度", "审稿中": "跟踪审稿结果",
               "录用": "跟踪会议出版与发表", "拒稿": "确认转投计划", "材料撰写": "确认申请材料并提交申请",
               "受理": "跟踪受理后的审查进度", "审查/补正": "跟踪审查意见及答复要求"}
    next_action = ""
    transfer = text(fields.get("转投计划"))
    if transfer:
        next_action = f"转投计划：{transfer}"
    result_date = text(fields.get("审稿结果时间"))
    if result_date and text(fields.get("审稿结果")) == "待公布":
        next_action = f"等待审稿结果（原表审稿结果时间：{result_date}）"
    if not next_action:
        next_action = actions.get(stage, "")
    body = {"type": kind, "title": title, "responsible": responsible, "authors": authors,
            "participants": authors if kind != "论文" else responsible, "venue": venue,
            "stage": stage, "next_action": next_action, "description": description, "details": {}}
    dates = [text(value)[:4] for label, value in fields.items() if ("时间" in label or "日期" in label) and len(text(value)) >= 10 and text(value)[4] == "-"]
    if dates:
        body["year"] = int(min(dates))
    if kind == "专利":
        body["details"]["agent"] = text(fields.get("申请机构"))
    item = output_workflow.prepare(body, None, user, now)
    # Do not invent an outcome year where the source has no dates (e.g. patents).
    if not dates:
        item["year"] = ""
    item["id"] = "ox" + uuid.uuid4().hex
    item["history"][0]["content"] = f"从 Excel 建立成果档案；原始状态：{status}"
    item["history"].append(output_workflow.event(user, now, "note", description))
    item["import_source"] = {"filename": filename, "sha256": digest, **row, "original_status": status}
    return item


def plan_import(rows, filename, digest, user, now, existing):
    keys = {identity(item) for item in existing}
    items, skipped = [], []
    for row in rows:
        item = make_output(row, filename, digest, user, now)
        key = identity(item)
        if key in keys:
            skipped.append({"sheet": row["sheet"], "row": row["row"], "title": item["title"]})
        else:
            keys.add(key)
            items.append(item)
    return items, skipped


class Client:
    def __init__(self, url, workspace_id):
        self.url = url.rstrip("/")
        self.workspace_id = str(workspace_id)
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        self.csrf = ""

    def call(self, path, body=None):
        data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
        request = urllib.request.Request(self.url + "/api" + path, data=data,
            headers={"Content-Type": "application/json", "X-CSRF-Token": self.csrf, "X-Workspace-ID": self.workspace_id})
        with self.opener.open(request, timeout=30) as response:
            return json.load(response)


WORKSPACE_FIELDS = ("id", "name", "workspace_label", "join_code", "owner_user_id")


def workspace_identity(group):
    return tuple(group[key] for key in WORKSPACE_FIELDS)


def verify_backup_database(db, state):
    db.row_factory = sqlite3.Row
    user, group = state["user"], state["research_group"]
    workspace = db.execute(f"SELECT {','.join(WORKSPACE_FIELDS)} FROM research_groups WHERE id=?", (group["id"],)).fetchone()
    account = db.execute("SELECT username,role,group_id FROM users WHERE id=? AND active=1", (user["id"],)).fetchone()
    if (not workspace or workspace_identity(workspace) != workspace_identity(group) or not account
            or (account["username"], account["role"]) != (user["username"], "teacher")
            or (account["group_id"] != group["id"] and group["owner_user_id"] != user["id"])):
        raise ValueError("本地备份数据库与当前服务的管理空间身份不匹配")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbook", type=Path)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--workspace-id", required=True, type=int, help="ID of the target workspace")
    parser.add_argument("--expected-group", help="Optional exact match for the workspace's research group name")
    parser.add_argument("--base-url", default=os.environ.get("MEDAI_IMPORT_BASE_URL") or os.environ.get("ZHIXING_BASE_URL"))
    parser.add_argument("--db-path", type=Path, default=os.environ.get("MEDAI_IMPORT_DB_PATH") or os.environ.get("ZHIXING_DB_PATH"))
    args = parser.parse_args(argv)
    if not 1 <= args.workspace_id <= 9223372036854775807:
        parser.error("--workspace-id must be a positive SQLite ID")
    try:
        url = urlsplit(args.base_url or "")
    except ValueError:
        parser.error("--base-url is not a valid HTTP(S) URL")
    if url.scheme not in {"http", "https"} or not url.hostname or url.username or url.password or url.query or url.fragment:
        parser.error("set --base-url or MEDAI_IMPORT_BASE_URL to the server's HTTP(S) base URL")
    if args.apply and not args.db_path:
        parser.error("--apply requires --db-path or ZHIXING_DB_PATH")
    source = args.workbook.resolve(strict=True)
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    rows = read_rows(source)
    client = Client(args.base_url, args.workspace_id)
    password = os.environ.get("MEDAI_IMPORT_PASSWORD")
    if not password:
        import getpass
        password = getpass.getpass("Teacher password: ")
    login = client.call("/login", {"username": os.environ.get("MEDAI_IMPORT_USERNAME", "teacher"), "password": password})
    if login["user"].get("force_password"):
        raise ValueError("请先在平台修改该教师账号的临时密码")
    client.csrf = login["csrf"]
    state = client.call("/state")
    group = state["research_group"]
    if (state["user"]["role"] != "teacher" or state["user"]["id"] != login["user"]["id"] or group["id"] != args.workspace_id
            or (args.expected_group is not None and group["name"] != args.expected_group)):
        raise ValueError("教师身份或目标课题组不匹配，未执行导入")
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    items, skipped = plan_import(rows, source.name, digest, state["user"], now, state["outputs"])
    report = {"applied": False, "workspace_id": group["id"], "group": group["name"], "source_rows": len(rows),
              "new_by_type": dict(Counter(item["type"] for item in items)),
              "new_by_sheet": dict(Counter(item["import_source"]["sheet"] for item in items)),
              "skipped": skipped, "previous_outputs": len(state["outputs"])}
    if args.apply and items:
        # Read-only SQLite online backup works while the application remains running.
        db_path = args.db_path.expanduser().resolve(strict=True)
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:8]
        backup_dir = db_path.parent / "backups" / ("before-xlsx-import-" + stamp)
        with closing(sqlite3.connect(db_path.as_uri() + "?mode=ro", uri=True)) as db:
            verify_backup_database(db, state)
            backup_dir.mkdir(parents=True, exist_ok=False)
            with closing(sqlite3.connect(backup_dir / db_path.name)) as backup:
                db.backup(backup)
                verify_backup_database(backup, state)
                if backup.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                    raise ValueError("备份完整性检查失败")
        shutil.copy2(source, backup_dir / source.name)
        if hashlib.sha256((backup_dir / source.name).read_bytes()).hexdigest() != digest:
            raise ValueError("读取期间源文件发生变化，未执行导入")
        (backup_dir / "state-before.json").write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
        latest = client.call("/state")
        if workspace_identity(latest["research_group"]) != workspace_identity(group) or latest["outputs"] != state["outputs"]:
            raise ValueError("准备期间管理空间或成果数据已变化，请重新预览")
        client.call("/import", {"data": {"outputs": items}, "replace": False})
        after = client.call("/state")
        indexed = {item["id"]: item for item in after["outputs"]}
        for item in state["outputs"]:
            if indexed.get(item["id"]) != item:
                raise RuntimeError("导入后原有记录校验失败，请检查备份")
        for item in items:
            if indexed.get(item["id"]) != {**item, "owner_id": state["user"]["id"], "_can_edit": True}:
                raise RuntimeError("导入后记录内容校验失败，请检查备份")
        if len(after["outputs"]) != len(state["outputs"]) + len(items):
            raise RuntimeError("导入后总数校验失败")
        report.update(applied=True, backup=str(backup_dir), total_outputs=len(after["outputs"]))
        (backup_dir / "import-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    main()
