#!/usr/bin/env bash
set -Eeuo pipefail

[[ ${EUID} -eq 0 ]] || { echo "请使用 sudo 运行此脚本"; exit 1; }
[[ -f app/server.py ]] || { echo "请在新版仓库根目录运行"; exit 1; }
APP_DIR=/opt/zhixing/app
BACKUP_ROOT=/var/backups/zhixing
[[ -d ${APP_DIR} ]] || { echo "未找到 ${APP_DIR}，请先安装" >&2; exit 1; }

install -d -o root -g root -m 0700 "${BACKUP_ROOT}"
exec 9>"${BACKUP_ROOT}/maintenance.lock"
flock -n 9 || { echo "知行平台正在执行其他更新或恢复任务" >&2; exit 1; }

PORT=$(sed -n 's/^ZHIXING_PORT=//p' /etc/zhixing/zhixing.env | tail -n 1)
PORT=${PORT:-8765}
STAGE=$(mktemp -d /opt/zhixing/.update-XXXXXX)
KEEP_STAGE=0
trap 'if (( ! KEEP_STAGE )); then rm -rf -- "${STAGE}"; fi' EXIT
install -d -m 0755 "${STAGE}/app"
if ! cp -a -- app/*.py app/index.html app/ui app/assets "${STAGE}/app/" ||
   ! chown -R root:root "${STAGE}/app"; then
  echo "无法准备新版程序文件" >&2
  exit 1
fi

ROLLBACK=$(mktemp -d "${BACKUP_ROOT}/update-$(date +%Y%m%d-%H%M%S)-XXXXXX")
if ! cp -a -- "${APP_DIR}/." "${ROLLBACK}/app" ||
   ! bash "$(dirname "$0")/backup.sh" "${ROLLBACK}/data"; then
  echo "更新前备份失败，请检查 ${ROLLBACK}" >&2
  exit 1
fi

swap_app() {
  # Linux can atomically exchange two directories on the same filesystem.
  python3 - "$1" "$2" <<'PY'
import ctypes
import os
import sys

renameat2 = ctypes.CDLL(None, use_errno=True).renameat2
renameat2.argtypes = (ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint)
renameat2.restype = ctypes.c_int
at_fdcwd, rename_exchange = -100, 2
current, staged = sys.argv[1:]
if renameat2(at_fdcwd, os.fsencode(current), at_fdcwd, os.fsencode(staged), rename_exchange) != 0:
    error = ctypes.get_errno()
    raise OSError(error, os.strerror(error), current, None, staged)
PY
}

check_health() {
  curl --fail --silent --show-error --connect-timeout 2 --max-time 5 \
    --retry 5 --retry-connrefused --retry-delay 1 "http://127.0.0.1:${PORT}/api/health" >/dev/null
}

KEEP_STAGE=1
if ! swap_app "${APP_DIR}" "${STAGE}/app"; then
  KEEP_STAGE=0
  echo "无法切换新版程序，请检查 ${ROLLBACK}" >&2
  exit 1
fi

if ! systemctl restart zhixing; then
  echo "新版程序重启失败，正在回滚" >&2
elif ! check_health; then
  echo "新版程序健康检查失败，正在回滚" >&2
else
  KEEP_STAGE=0
  echo "更新成功，回滚资料保存在 ${ROLLBACK}"
  exit 0
fi

if ! swap_app "${APP_DIR}" "${STAGE}/app"; then
  echo "程序回滚失败，旧版程序保存在 ${STAGE}/app，备份保存在 ${ROLLBACK}" >&2
  exit 1
fi
KEEP_STAGE=0
if ! systemctl restart zhixing || ! check_health; then
  echo "已恢复旧版程序文件，但服务恢复失败，请检查 systemctl status zhixing" >&2
else
  echo "已恢复旧版程序，备份保存在 ${ROLLBACK}" >&2
fi
exit 1
