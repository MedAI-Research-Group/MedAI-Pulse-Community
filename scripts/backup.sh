#!/usr/bin/env bash
set -Eeuo pipefail

[[ ${EUID} -eq 0 ]] || { echo "请使用 sudo 运行此脚本"; exit 1; }
DEST=${1:-/var/backups/zhixing}
STAMP=$(date +%Y%m%d-%H%M%S)
OUT="${DEST}/${STAMP}"
install -d -m 0700 "${OUT}"

python3 - /var/lib/zhixing/zhixing.db "${OUT}/zhixing.db" <<'PY'
import sqlite3, sys
source, target = sys.argv[1:]
with sqlite3.connect(source) as src, sqlite3.connect(target) as dst:
    src.backup(dst)
PY

tar -czf "${OUT}/attachments.tar.gz" -C /var/lib/zhixing attachments
cp /etc/zhixing/zhixing.env "${OUT}/zhixing.env"
chmod -R go-rwx "${OUT}"
echo "备份完成：${OUT}"

