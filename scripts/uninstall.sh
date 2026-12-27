#!/usr/bin/env bash
set -Eeuo pipefail

[[ ${EUID} -eq 0 ]] || { echo "请使用 sudo 运行此脚本"; exit 1; }
echo "此脚本默认保留 /var/lib/zhixing 数据。"
read -r -p "输入 UNINSTALL 删除程序和服务: " CONFIRM
[[ ${CONFIRM} == UNINSTALL ]] || { echo "已取消"; exit 1; }
systemctl disable --now zhixing 2>/dev/null || true
STAMP=$(date +%Y%m%d-%H%M%S)
ARCHIVE="/var/backups/zhixing/uninstall-${STAMP}"
install -d -m 0700 "${ARCHIVE}"
[[ -f /etc/systemd/system/zhixing.service ]] && mv /etc/systemd/system/zhixing.service "${ARCHIVE}/"
[[ -L /etc/nginx/sites-enabled/zhixing ]] && unlink /etc/nginx/sites-enabled/zhixing
[[ -f /etc/nginx/sites-available/zhixing ]] && mv /etc/nginx/sites-available/zhixing "${ARCHIVE}/nginx.conf"
[[ -d /opt/zhixing/app ]] && mv /opt/zhixing/app "${ARCHIVE}/app"
systemctl daemon-reload
systemctl reload nginx 2>/dev/null || true
echo "程序已卸载；数据库、附件和环境配置仍被保留。程序文件归档在 ${ARCHIVE}。"
