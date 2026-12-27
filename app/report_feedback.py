"""Teacher feedback determines review status; timestamps are server-owned."""
from copy import deepcopy


def normalized(item):
    result=deepcopy(item)
    result["comment"]=str(result.get("comment") or "").strip()
    revision = result.get("revision_requested", result.get("revision_required",
                          result.get("feedback_status") == "needs_revision" or result.get("status") == "需修改"))
    set_revision(result, bool(revision))
    result["status"]="已批阅" if result["comment"] else "待批阅"
    if not result["comment"]:
        result["feedback_published_at"]=""
        result["feedback_seen_at"]=""
    history=result.get("feedback_history")
    result["feedback_history"]=deepcopy(history) if isinstance(history,list) else []
    if not result["feedback_history"] and result["comment"] and result.get("feedback_published_at"):
        result["feedback_history"].append({"action":"reviewed","at":result["feedback_published_at"],"by":result.get("feedback_by", ""),"comment":result["comment"]})
    return result


def set_revision(item, requested):
    item.update(revision_requested=requested, revision_required=requested,
                feedback_status="needs_revision" if requested else "reviewed" if item["comment"] else "pending",
                revision_due_at=item.get("revision_due_at", item.get("deadline")) or "")


def apply(item, previous, user, timestamp):
    old=normalized(previous or {})
    result=deepcopy(item)
    result["comment"]=str(result.get("comment") or "").strip()
    result["status"]="已批阅" if result["comment"] else "待批阅"
    requested = bool(result.get("revision_requested", old["revision_requested"]))
    if old["comment"] and not result["comment"]:
        requested = False
    set_revision(result, requested)
    result["feedback_history"]=old["feedback_history"]
    changed=result["comment"]!=old["comment"]
    if result["comment"]:
        result["feedback_published_at"]=timestamp if changed or not old.get("feedback_published_at") else old["feedback_published_at"]
        result["feedback_by"]=user["name"] if changed or not old.get("feedback_by") else old["feedback_by"]
        result["feedback_by_user_id"]=user["id"] if changed or not old.get("feedback_by_user_id") else old["feedback_by_user_id"]
        result["feedback_seen_at"]="" if changed else old.get("feedback_seen_at", "")
    else:
        result.update(feedback_published_at="",feedback_seen_at="",feedback_by="",feedback_by_user_id=None)
    if changed:
        result["feedback_history"].append({"action":"reviewed" if result["comment"] else "cleared","at":timestamp,
            "by":user["name"],"user_id":user["id"],"comment":result["comment"]})
    return result


def resubmit(item,user,timestamp):
    result=normalized(item)
    result["feedback_history"].append({"action":"resubmitted","at":timestamp,"by":user["name"],"user_id":user["id"],"comment":"已提交修改，等待导师重新批阅"})
    result.update(status="待批阅",comment="",deadline="",revision_due_at="",resubmitted_at=timestamp,feedback_published_at="",feedback_seen_at="",feedback_by="",feedback_by_user_id=None)
    set_revision(result, False)
    return result
