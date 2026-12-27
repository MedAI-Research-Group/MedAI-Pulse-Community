"""Workbook import: date semantics, preserved provenance and repeat-safe appends."""
from copy import deepcopy
from contextlib import redirect_stdout
from datetime import date
import importlib.util
import io
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import test_backend_security as support

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("import_outputs_xlsx", ROOT / "scripts/import_outputs_xlsx.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
USER = {"id": 1, "name": "测试教师"}
NOW = "2026-11-04T06:00:00+00:00"


def paper(**changes):
    fields = {"姓名（一作）": "测试作者", "论文名称": "Example\nPaper", "投稿会议": "Example Conference",
              "当前投稿状态（动态更新）": "审稿中", "审稿结果时间": "2027-01-13", "审稿结果": "待公布",
              "工作开始时间": "2026-08-20"}
    fields.update(changes)
    return {"sheet": "论文（会议）", "row": 2, "fields": fields}


class ImportTests(unittest.TestCase):
    def test_dates_are_not_deadlines_and_source_is_preserved(self):
        row = paper()
        item = module.make_output(row, "source.xlsx", "hash", USER, NOW)
        self.assertEqual(item["deadline"], "")
        self.assertEqual(item["stage"], "审稿中")
        self.assertEqual(item["year"], 2026)
        self.assertIn("2027-01-13", item["next_action"])
        self.assertEqual(item["import_source"]["fields"], row["fields"])
        self.assertIn("姓名（一作）：测试作者", item["description"])
        self.assertIn("审稿结果时间：2027-01-13", item["history"][-1]["content"])
        self.assertEqual(item["group"], "")

    def test_pending_patent_is_not_marked_submitted_or_given_invented_year(self):
        row = {"sheet": "专利", "row": 2, "fields": {"姓名": "甲", "专利名称": "测试方法",
               "专利申请人员": "甲，乙\n丙，", "申请机构": "测试代理机构", "当前状态（动态更新）": "待提交"}}
        item = module.make_output(row, "source.xlsx", "hash", USER, NOW)
        self.assertEqual(item["stage"], "材料撰写")
        self.assertEqual(item["year"], "")
        self.assertEqual(item["authors"], "甲，乙丙")
        self.assertEqual(item["details"]["agent"], "测试代理机构")
        self.assertNotIn("application_date", item["details"])
        self.assertIn("乙\n丙", item["description"])

    def test_camera_ready_is_accepted_not_published(self):
        item = module.make_output(paper(**{"当前投稿状态（动态更新）": "Camera-Ready已提交", "审稿结果": "录用"}), "source.xlsx", "hash", USER, NOW)
        self.assertEqual(item["stage"], "录用")
        self.assertIn("Camera-Ready已提交", item["description"])

    def test_repeat_import_and_same_title_different_venue(self):
        row = paper()
        first, skipped = module.plan_import([row, row], "source.xlsx", "hash", USER, NOW, [])
        self.assertEqual((len(first), len(skipped)), (1, 1))
        original = deepcopy(first)
        second, skipped = module.plan_import([row], "renamed.xlsx", "newhash", USER, NOW, first)
        self.assertEqual((len(second), len(skipped)), (0, 1))
        self.assertEqual(first, original)
        other, skipped = module.plan_import([paper(**{"投稿会议": "Another Venue"})], "source.xlsx", "hash", USER, NOW, first)
        self.assertEqual(len(other), 1)
        self.assertNotEqual(other[0]["id"], first[0]["id"])

    def test_unknown_status_stops_import(self):
        with self.assertRaisesRegex(ValueError, "状态未识别"):
            module.make_output(paper(**{"当前投稿状态（动态更新）": "未知"}), "source.xlsx", "hash", USER, NOW)

    def test_xlsx_dates_blank_rows_and_unicode(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "source.xlsx"
            with zipfile.ZipFile(path, "w") as book:
                book.writestr("xl/workbook.xml", '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr date1904="1"/><sheets><sheet name="论文（会议）" sheetId="1" r:id="rId1"/></sheets></workbook>')
                book.writestr("xl/_rels/workbook.xml.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="/xl/worksheets/sheet1.xml"/></Relationships>')
                book.writestr("xl/sharedStrings.xml", '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><r><t>测试</t></r><r><t>论文</t></r></si></sst>')
                book.writestr("xl/worksheets/sheet1.xml", '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>论文名称</t></is></c><c r="B1" t="inlineStr"><is><t>工作开始时间</t></is></c></row><row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2"><v>1</v></c></row><row r="200"><c r="A200" s="1"/></row></sheetData></worksheet>')
            rows = module.read_rows(path)
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]["fields"], {"论文名称": "测试论文", "工作开始时间": "1904-01-02"})

    def test_excel_serial_range_and_1900_leap_year_boundary(self):
        epoch = date(1899, 12, 30)
        self.assertEqual(module.excel_date("1", epoch, "会议!B2"), "1900-01-01")
        self.assertEqual(module.excel_date("59.9", epoch, "会议!B2"), "1900-02-28")
        self.assertEqual(module.excel_date("61", epoch, "会议!B2"), "1900-03-01")
        self.assertEqual(module.excel_date("待定", epoch, "会议!B2"), "待定")
        for raw in ("60", "-1", "NaN", "1E+309", "2958466", 10**400):
            with self.subTest(raw=raw), self.assertRaisesRegex(ValueError, r"会议!B2: Excel 日期序号"):
                module.excel_date(raw, epoch, "会议!B2")


class WorkspaceImportTests(support.DatabaseCase):
    def test_scoped_apply_requires_explicit_workspace_and_checks_database_identity(self):
        server = support.server
        server.init_db()
        server_http = support.start_server(self)
        with server.db() as conn:
            conn.execute("UPDATE users SET force_password=0")
        client = support.Client(server_http.server_port)
        teacher = client.login("teacher", support.TEACHER_PASSWORD)
        workspace = client.ok("/api/workspaces", {"label": "Outcome import workspace"})["id"]
        headers = {"X-Workspace-ID": str(workspace)}
        group = client.ok("/api/state", headers=headers)["research_group"]
        home = client.ok("/api/state")["research_group"]
        self.assertEqual(group["name"], home["name"])
        self.assertNotEqual(group["id"], home["id"])

        source = self.path.parent / "outcomes.xlsx"
        source.write_bytes(b"workbook fixture")
        env = {"MEDAI_IMPORT_PASSWORD": support.TEACHER_PASSWORD,
               "MEDAI_IMPORT_USERNAME": "teacher", "MEDAI_IMPORT_BASE_URL": f"http://127.0.0.1:{server_http.server_port}",
               "MEDAI_IMPORT_DB_PATH": str(self.path)}
        self.enterContext(patch.dict(os.environ, env))
        self.enterContext(patch.object(module, "read_rows", return_value=[paper()]))
        with self.assertRaises(SystemExit) as err, patch("sys.stderr", new_callable=io.StringIO):
            module.main([str(source)])
        self.assertEqual(err.exception.code, 2)

        with sqlite3.connect(":memory:") as mismatched:
            mismatched.execute("CREATE TABLE users(id INTEGER,username TEXT,role TEXT,group_id INTEGER,active INTEGER)")
            mismatched.execute("CREATE TABLE research_groups(id INTEGER,name TEXT,workspace_label TEXT,join_code TEXT,owner_user_id INTEGER)")
            mismatched.execute("INSERT INTO users VALUES(?, 'teacher', 'teacher', ?, 1)", (teacher["id"], home["id"]))
            mismatched.execute("INSERT INTO research_groups VALUES(?,?,?,?,?)",
                               (group["id"], group["name"], group["workspace_label"], "WRONG", teacher["id"]))
            with self.assertRaisesRegex(ValueError, "管理空间身份不匹配"):
                module.verify_backup_database(mismatched, {"research_group": group, "user": teacher})
        mismatched.close()

        args = [str(source), "--workspace-id", str(workspace), "--apply"]
        with redirect_stdout(io.StringIO()) as stream:
            module.main(args)
        result = json.loads(stream.getvalue())
        self.assertTrue(result["applied"])
        self.assertEqual(result["workspace_id"], workspace)
        self.assertTrue((Path(result["backup"]) / self.path.name).is_file())
        self.assertEqual(len(client.ok("/api/state")["outputs"]), 2)
        self.assertEqual(len(client.ok("/api/state", headers=headers)["outputs"]), 1)
        with redirect_stdout(io.StringIO()) as stream:
            module.main(args)
        repeated = json.loads(stream.getvalue())
        self.assertFalse(repeated["applied"])
        self.assertEqual(len(repeated["skipped"]), 1)


if __name__ == "__main__":
    unittest.main()
