"""Bounded service-to-service JSON requests. Never forward browser credentials."""
from contextlib import closing
from http.client import HTTPConnection, HTTPSConnection, HTTPException
import json
from urllib.parse import urlparse


def post(base, secret, endpoint, payload, limit):
    try:
        url = urlparse(base.rstrip("/"))
        if url.scheme not in ("http", "https") or not url.hostname:
            raise ConnectionError
        client = HTTPSConnection if url.scheme == "https" else HTTPConnection
        with closing(client(url.hostname, url.port, timeout=2)) as conn:
            conn.request("POST", f"{url.path}/base/sso/{endpoint}", json.dumps(payload),
                         {"Content-Type": "application/json", "X-MedAI-SSO-Secret": secret})
            with conn.getresponse() as response:
                if response.status == 403:
                    raise PermissionError
                if response.status != 200:
                    raise ConnectionError
                raw = response.read(limit + 1)
        if len(raw) > limit:
            raise ConnectionError
        body = json.loads(raw)
        if body["code"] != 0:
            raise ConnectionError
        return body["data"]
    except PermissionError:
        raise
    except (OSError, HTTPException, TypeError, ValueError, KeyError, RecursionError) as exc:
        raise ConnectionError from exc
