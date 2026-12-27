"""Additional account identities and reimbursement ledger rules."""
from collections.abc import Mapping
from datetime import date
from decimal import Decimal, InvalidOperation
import json
import re
import sqlite3

EXTRA_ROLES = {"finance", "admin"}
STATUSES = ["材料准备", "已提交", "审核中", "待到账", "已到账", "退回补充", "已取消"]
TEXT_FIELDS = {"title": 300, "applicants": 300, "payee": 100, "handler": 100,
               "category": 60, "project": 200, "voucher": 100, "materials": 2000, "note": 3000}
LABELS = {"title": "报销内容", "applicants": "报销人员", "payee": "到账人员", "handler": "经办人",
          "category": "费用类别", "project": "项目 / 经费来源", "voucher": "报销单号",
          "materials": "材料情况", "note": "备注"}


def _field(user, key, default=None):
    if isinstance(user, sqlite3.Row):
        return user[key] if key in user.keys() else default
    if isinstance(user, Mapping):
        return user.get(key, default)
    return default


def extra_roles(user):
    try:
        roles = json.loads(_field(user, "extra_roles", "[]"))
    except (TypeError, ValueError):
        return []
    return sorted(role for role in EXTRA_ROLES if isinstance(roles, list) and role in roles)


def roles_for(user):
    return [user["role"], *extra_roles(user)]


def has_admin_role(user):
    return "admin" in extra_roles(user)


def is_student_admin(user):
    return _field(user, "role") == "student" and has_admin_role(user)


def is_teacher_platform_admin(user):
    return _field(user, "role") == "teacher" and _field(user, "is_platform_admin") == 1


def is_platform_admin(user):
    return is_teacher_platform_admin(user) or is_student_admin(user)


def can_manage_group(user):
    return _field(user, "role") == "teacher" or is_student_admin(user)


def is_protected_account(user):
    return (
        _field(user, "role") == "teacher"
        or bool(_field(user, "is_platform_admin"))
        or bool(_field(user, "owns_workspace"))
        or has_admin_role(user)
    )


def can_access(user):
    return "finance" in extra_roles(user)


def validate_roles(value):
    if not isinstance(value, list) or any(not isinstance(role, str) or role not in EXTRA_ROLES for role in value):
        raise ValueError("附加身份只能选择财务管理或管理员")
    return sorted(set(value))


def money(value, label):
    if value in (None, ""):
        return None
    if isinstance(value, bool) or not re.fullmatch(r"(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?", str(value)):
        raise ValueError(f"{label}需为正数，最多两位小数")
    try:
        amount = Decimal(str(value))
    except InvalidOperation:
        raise ValueError(f"{label}格式不正确") from None
    if amount <= 0:
        raise ValueError(f"{label}需大于零")
    return int(amount * 100)


def prepare(body):
    if not isinstance(body, dict):
        raise ValueError("报销记录格式不正确")
    result = {}
    for key, limit in TEXT_FIELDS.items():
        value = body.get(key, "")
        if not isinstance(value, str) or len(value.strip()) > limit:
            raise ValueError(f"{LABELS[key]}需为不超过 {limit} 字的文本")
        result[key] = value.strip()
    if not result["title"] or not result["handler"]:
        raise ValueError("请填写报销内容和经办人")
    status = body.get("status", "材料准备")
    if status not in STATUSES:
        raise ValueError("请选择有效的办理状态")
    result["status"] = status
    for key, label in (("initiated_at", "发起日期"), ("submitted_at", "提交日期"), ("received_at", "到账日期"), ("deadline", "材料办理截止日期")):
        value = body.get(key, "")
        if not isinstance(value, str):
            raise ValueError(f"{label}格式不正确")
        if value:
            try:
                if date.fromisoformat(value).isoformat() != value:
                    raise ValueError
            except ValueError:
                raise ValueError(f"{label}需为 YYYY-MM-DD") from None
        result[key] = value
    if not result["initiated_at"]:
        raise ValueError("请填写发起日期")
    result["amount_cents"] = money(body.get("amount"), "申请金额")
    result["received_cents"] = money(body.get("received_amount"), "实际到账金额")
    if status in {"已提交", "审核中", "待到账", "已到账"}:
        if not result["submitted_at"] or result["amount_cents"] is None:
            raise ValueError("提交报销后请填写提交日期和申请金额")
    if status == "已到账":
        if not result["received_at"] or result["received_cents"] is None or not result["payee"]:
            raise ValueError("已到账记录需填写到账人员、到账日期和实际到账金额")
    elif result["received_at"] or result["received_cents"] is not None:
        raise ValueError("填写实际到账信息时，请将状态设为已到账")
    if result["submitted_at"] and result["submitted_at"] < result["initiated_at"]:
        raise ValueError("提交日期不能早于发起日期")
    if result["received_at"] and result["received_at"] < result["submitted_at"]:
        raise ValueError("到账日期不能早于提交日期")
    return result
