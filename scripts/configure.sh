#!/usr/bin/env bash
set -Eeuo pipefail

[[ ${EUID} -eq 0 ]] || { echo "请使用 sudo 运行此脚本"; exit 1; }
ENV_FILE=/etc/zhixing/zhixing.env
[[ -f ${ENV_FILE} ]] || { echo "未找到 ${ENV_FILE}，请先安装"; exit 1; }

if [[ ${1:-} == --secure-cookie ]]; then
  sed -i 's/^ZHIXING_COOKIE_SECURE=.*/ZHIXING_COOKIE_SECURE=1/' "${ENV_FILE}"
  systemctl restart zhixing
  echo "已启用 Secure Cookie"
  exit 0
fi

read -r -p "监听端口（默认8765）: " PORT
PORT=${PORT:-8765}
[[ ${PORT} =~ ^[0-9]+$ && ${PORT} -ge 1024 && ${PORT} -le 65535 ]] || { echo "端口无效"; exit 1; }
sed -i "s/^ZHIXING_PORT=.*/ZHIXING_PORT=${PORT}/" "${ENV_FILE}"
if [[ -f /etc/nginx/sites-available/zhixing ]]; then
  sed -i -E "s#proxy_pass http://127\.0\.0\.1:[0-9]+;#proxy_pass http://127.0.0.1:${PORT};#" /etc/nginx/sites-available/zhixing
  nginx -t
  systemctl reload nginx
fi
systemctl restart zhixing
sleep 1
curl --fail --silent --show-error "http://127.0.0.1:${PORT}/api/health"
echo "配置已生效。"
