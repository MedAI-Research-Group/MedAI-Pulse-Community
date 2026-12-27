"""Only opaque links persist. Resolve each use through live Compute authorization."""
from datetime import datetime
import re
from uuid import UUID, uuid4

import compute_http
import finance
import workspaces


MAX_LINKS = 200
PAGE_SIZE = 50


def ensure_schema(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS output_experiments (
        id TEXT PRIMARY KEY, output_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
        group_id INTEGER NOT NULL, owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        run TEXT NOT NULL, UNIQUE(output_id,group_id,owner_id,run))""")


def summary(row):
    run = str(UUID(str(row["run"])))
    stamp = row["finishedAt"]
    if (run != row["run"] or not re.fullmatch("[0-9a-f]{64}", row["experimentId"])
            or row["status"] not in ("success", "failed", "cancelled", "interrupted")
            or type(row["cursor"]) is not int or row["cursor"] <= 0
            or not re.fullmatch(r"[0-9T.:+Z-]{19,40}", stamp)
            or not datetime.fromisoformat(stamp.replace("Z", "+00:00")).tzinfo):
        raise ValueError
    return {key: row[key] for key in ("run", "experimentId", "finishedAt", "status", "cursor")}


def fetch(url, secret, payload):
    rows = compute_http.post(url, secret, "output-experiments", payload, 32768)
    if not isinstance(rows, list) or len(rows) > PAGE_SIZE:
        raise ConnectionError
    try:
        return {item["run"]: item for item in map(summary, rows)}
    except (TypeError, ValueError, KeyError, RecursionError) as exc:
        raise ConnectionError from exc


def scope(conn, user, output, edit):
    viewer = workspaces.fresh_user(conn, user)
    group = user["group_id"]
    record = conn.execute("SELECT owner_id FROM records WHERE collection='outputs' AND id=? AND group_id=?",
                          (output, group)).fetchone()
    if not record or not viewer or viewer["force_password"]:
        raise PermissionError
    owner = record["owner_id"]
    if edit and owner != viewer["id"] and not finance.can_manage_group(viewer):
        raise PermissionError
    account = conn.execute("SELECT * FROM users WHERE id=? AND active=1 AND force_password=0", (owner,)).fetchone()
    if not account:
        raise PermissionError
    workspaces.scope(conn, dict(account), group)
    links = dict(conn.execute("SELECT id,run FROM output_experiments WHERE output_id=? AND group_id=? AND owner_id=?",
                              (output, group, owner)))
    return (output, group, owner), links, {
        "workspace": str(group), "viewer": f"medai-pulse:user:{viewer['id']}", "owner": f"medai-pulse:user:{owner}",
        "viewerVersion": viewer["compute_session_version"], "ownerVersion": account["compute_session_version"],
    }


def handle(db, audit, user, output, body, url, secret):
    action = body.get("action")
    if action not in ("choices", "link", "list", "open", "download", "unlink"):
        raise ValueError
    edit = action in ("choices", "link", "unlink")
    with db() as conn:
        if action == "unlink":
            conn.execute("BEGIN IMMEDIATE")
        initial = scope(conn, user, output, edit)
        link = body.get("id")
        if action in ("open", "download", "unlink") and (not isinstance(link, str) or link not in initial[1]):
            raise PermissionError
        if action == "unlink":
            conn.execute("DELETE FROM output_experiments WHERE id=?", (link,))
            audit(conn, user, "output_experiment_unlink", output, group_id=user["group_id"])
            return {"ok": True}
    key, links, identity = initial
    query = dict(identity)
    if action == "choices":
        before = body.get("before", 0)
        if type(before) is not int or not 0 <= before < 2**63:
            raise ValueError
        query["before"] = before
    elif action == "link":
        runs = body.get("runs")
        if not isinstance(runs, list) or not 1 <= len(runs) <= MAX_LINKS or any(str(UUID(str(r))) != r for r in runs):
            raise ValueError
        query["runs"] = list(dict.fromkeys(runs))
        if len(set(links.values()).union(runs)) > MAX_LINKS:
            raise ValueError
    elif action in ("open", "download"):
        query["runs"] = [links[link]]
    else:
        if not links:
            return {"items": []}
        query["runs"] = list(links.values())

    unavailable = False
    try:
        if action in ("list", "link"):
            # Validate every batch before opening the write transaction.
            rows = {}
            requested = query["runs"]
            for start in range(0, len(requested), PAGE_SIZE):
                batch = requested[start:start + PAGE_SIZE]
                result = fetch(url, secret, dict(identity, runs=batch))
                if not result.keys() <= set(batch):
                    raise ConnectionError
                rows.update(result)
        else:
            rows = fetch(url, secret, query)
    except (ConnectionError, PermissionError) as exc:
        if action != "list":
            raise
        unavailable = isinstance(exc, ConnectionError)
        rows = {}
    with db() as conn:
        if action == "link":
            conn.execute("BEGIN IMMEDIATE")
        if scope(conn, user, output, edit) != initial:
            raise PermissionError
        if action == "choices":
            return {"items": list(rows.values())}
        if action == "link":
            if not all(run in rows for run in runs):
                raise PermissionError
            conn.executemany("INSERT OR IGNORE INTO output_experiments VALUES (?,?,?,?,?)",
                             [(uuid4().hex, *key, run) for run in query["runs"]])
            audit(conn, user, "output_experiment_link", output, group_id=key[1])
            return {"ok": True}
        for row in rows.values():
            row.pop("cursor")
        if action in ("open", "download"):
            if links[link] not in rows:
                raise PermissionError
            return rows[links[link]]
        items = [dict(rows.get(run, {}), id=link) for link, run in links.items()
                 if run in rows or key[2] == user["id"] or finance.can_manage_group(user)]
        return {"items": items, "unavailable": True} if unavailable else {"items": items}
