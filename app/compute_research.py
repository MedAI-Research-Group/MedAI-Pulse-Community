"""Workspace and primary research direction for authenticated Compute launches."""
import hashlib
import json
import re

import workspaces


def snapshot(conn, user):
    workspace = workspaces.scope(conn, dict(user))["group_id"]
    result = {"workspace_id": workspace}
    area = user["research_area"]
    if user["role"] == "student" and user["member_record_id"]:
        # A stale pointer after a transfer cannot authorize a profile fallback.
        record = conn.execute(
            "SELECT data_json FROM records WHERE collection='members' AND id=? AND group_id=?",
            (user["member_record_id"], workspace),
        ).fetchone()
        if not record:
            return result
        item = json.loads(record["data_json"])
        if "user_id" in item and (type(item["user_id"]) is not int or item["user_id"] != user["id"]):
            return result
        area = item.get("area")
    if isinstance(area, str):
        for part in re.split(r"[,，、;；\r\n]+", area):
            direction = part.strip()
            if direction:
                if len(direction) <= 128 and direction.isprintable():
                    result.update(direction=direction, direction_id=hashlib.sha256(
                        f"{workspace}\0{direction}".encode()
                    ).hexdigest())
                break
    return result
