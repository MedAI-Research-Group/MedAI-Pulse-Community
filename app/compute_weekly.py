"""Read the signed-in student's weekly summary without forwarding browser data."""
import re

import compute_http


LABELS = {"成功", "失败", "中断", "取消", "排队中", "等待中", "启动中", "运行中", "待确认"}
LIMIT = 64 * 1024


def fetch(base, secret, user, week, after=0):
    payload = {
        "sub": f"medai-pulse:user:{user['id']}", "workspace_id": user["group_id"],
        "session_version": user["compute_session_version"], "week_start": week,
    }
    if after:
        payload["after"] = after
    try:
        data = compute_http.post(base, secret, "weekly-summary", payload, LIMIT)
        hours, runs = data["card_hours"], data["runs"]
        if (type(hours) not in (int, float) or not 0 <= hours < 1e9
                or not isinstance(runs, list) or len(runs) > 500):
            return None
        unique = {}
        for row in runs:
            key, status = row["id"], row["status"]
            if not re.fullmatch(r"[1-9][0-9]{0,19}", key) or int(key) <= after or status not in LABELS:
                return None
            unique[key] = {"id": key, "status": status}
        result = {"card_hours": hours, "runs": list(unique.values())}
        if "next_after" in data:
            cursor = data["next_after"]
            if not unique or cursor != max(unique, key=int) or int(cursor) >= 2**63:
                return None
            result["next_after"] = cursor
        return result
    except (OSError, ValueError, TypeError, KeyError, RecursionError):
        return None
