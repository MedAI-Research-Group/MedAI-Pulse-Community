#!/usr/bin/env bash
set -Eeuo pipefail

[[ ${EUID} -eq 0 ]] || { echo "请使用 sudo 运行此脚本"; exit 1; }
BACKUP=${1:-}
[[ -n ${BACKUP} && -f ${BACKUP}/zhixing.db && -f ${BACKUP}/attachments.tar.gz ]] || {
  echo "用法：sudo $0 /var/backups/zhixing/备份时间目录"; exit 1;
}
read -r -p "恢复会覆盖当前数据库和附件。输入 RESTORE 继续: " CONFIRM
[[ ${CONFIRM} == RESTORE ]] || { echo "已取消"; exit 1; }

DATA_DIR=/var/lib/zhixing
BACKUP_ROOT=/var/backups/zhixing
[[ -d ${DATA_DIR} ]] || { echo "未找到 ${DATA_DIR}，请先安装" >&2; exit 1; }
install -d -o root -g root -m 0700 "${BACKUP_ROOT}"
exec 9>"${BACKUP_ROOT}/maintenance.lock"
flock -n 9 || { echo "知行平台正在执行其他更新或恢复任务" >&2; exit 1; }

STAGE=$(mktemp -d "${DATA_DIR}/.restore-XXXXXX")
KEEP_STAGE=0
trap 'if (( ! KEEP_STAGE )); then rm -rf -- "${STAGE}"; fi' EXIT
mkdir -- "${STAGE}/incoming" "${STAGE}/previous" "${STAGE}/failed"
INCOMING="${STAGE}/incoming"

cp -- "${BACKUP}/zhixing.db" "${INCOMING}/zhixing.db"
if ! python3 - "${INCOMING}/zhixing.db" <<'PY'
from pathlib import Path
import sqlite3
import sys

path = Path(sys.argv[1]).resolve()
if not path.stat().st_size:
    raise SystemExit("Backup database is empty")
with sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True) as connection:
    checks = connection.execute("PRAGMA integrity_check").fetchall()
if checks != [("ok",)]:
    raise SystemExit(f"SQLite integrity_check failed: {checks}")
PY
then
  echo "备份数据库完整性检查失败" >&2
  exit 1
fi
if ! tar -tzf "${BACKUP}/attachments.tar.gz" >/dev/null ||
   ! tar -xzf "${BACKUP}/attachments.tar.gz" -C "${INCOMING}" --no-same-owner --no-same-permissions -- attachments ||
   [[ ! -d ${INCOMING}/attachments || -L ${INCOMING}/attachments ]]; then
  echo "备份附件归档无效或无法解包" >&2
  exit 1
fi
if ! unsupported=$(find "${INCOMING}/attachments" ! -type d ! -type f -print -quit) || [[ -n ${unsupported} ]]; then
  echo "附件归档只允许普通文件和目录" >&2
  exit 1
fi
chown -R zhixing:zhixing "${INCOMING}/zhixing.db" "${INCOMING}/attachments"
chmod 0640 "${INCOMING}/zhixing.db"
chmod 0750 "${INCOMING}/attachments"

PORT=$(sed -n 's/^ZHIXING_PORT=//p' /etc/zhixing/zhixing.env | tail -n 1)
PORT=${PORT:-8765}
ROLLBACK=$(mktemp -d "${BACKUP_ROOT}/pre-restore-$(date +%Y%m%d-%H%M%S)-XXXXXX")
DATA_PATHS=(zhixing.db-wal zhixing.db-shm zhixing.db attachments)
PUBLISHING=0

check_health() {
  curl --fail --silent --show-error --connect-timeout 2 --max-time 5 \
    --retry 5 --retry-connrefused --retry-delay 1 "http://127.0.0.1:${PORT}/api/health" >/dev/null
}

rollback() {
  if (( PUBLISHING )); then
    if ! systemctl stop zhixing; then
      echo "无法停止恢复后的服务，恢复前数据保存在 ${ROLLBACK} 和 ${STAGE}/previous" >&2
      return 1
    fi
    for name in "${DATA_PATHS[@]}"; do
      if [[ -e ${DATA_DIR}/${name} || -L ${DATA_DIR}/${name} ]] &&
         ! mv -T -- "${DATA_DIR}/${name}" "${STAGE}/failed/${name}"; then
        echo "无法移走 ${DATA_DIR}/${name}，恢复前数据保存在 ${ROLLBACK} 和 ${STAGE}/previous" >&2
        return 1
      fi
    done
  fi
  for name in "${DATA_PATHS[@]}"; do
    if [[ -e ${STAGE}/previous/${name} || -L ${STAGE}/previous/${name} ]] &&
       ! mv -T -- "${STAGE}/previous/${name}" "${DATA_DIR}/${name}"; then
      echo "无法回滚 ${DATA_DIR}/${name}，请检查 ${STAGE}/previous 和 ${ROLLBACK}" >&2
      return 1
    fi
  done
  KEEP_STAGE=0
  if ! systemctl start zhixing || ! check_health; then
    echo "已还原恢复前的数据，但服务恢复失败，请检查 systemctl status zhixing" >&2
    return 1
  fi
  echo "已还原恢复前的数据并重新启动服务" >&2
}

if ! systemctl stop zhixing; then
  echo "无法停止知行平台，恢复已取消" >&2
  exit 1
fi
KEEP_STAGE=1
# Set the old database, sidecars and attachments aside on the same filesystem.
for name in "${DATA_PATHS[@]}"; do
  if [[ -e ${DATA_DIR}/${name} || -L ${DATA_DIR}/${name} ]] &&
     ! mv -T -- "${DATA_DIR}/${name}" "${STAGE}/previous/${name}"; then
    echo "无法移走 ${DATA_DIR}/${name}，正在回滚" >&2
    rollback || true
    exit 1
  fi
done
if ! cp -a -- "${STAGE}/previous/." "${ROLLBACK}/"; then
  echo "无法备份恢复前的数据，正在回滚" >&2
  rollback || true
  exit 1
fi

PUBLISHING=1
if ! mv -T -- "${INCOMING}/zhixing.db" "${DATA_DIR}/zhixing.db" ||
   ! mv -T -- "${INCOMING}/attachments" "${DATA_DIR}/attachments"; then
  echo "无法替换数据库或附件，正在回滚" >&2
elif ! systemctl start zhixing; then
  echo "恢复后启动失败，正在回滚" >&2
elif ! check_health; then
  echo "恢复后健康检查失败，正在回滚" >&2
else
  KEEP_STAGE=0
  echo "恢复完成，恢复前数据保存在 ${ROLLBACK}"
  exit 0
fi

rollback || true
exit 1
