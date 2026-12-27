#!/usr/bin/env bash
set -Eeuo pipefail

[[ ${EUID} -eq 0 ]] || { echo "请使用 sudo 运行此脚本"; exit 1; }
[[ -f app/server.py && -f deploy/zhixing.service ]] || { echo "请在仓库根目录运行"; exit 1; }

read -r -p "访问方式 [local/domain，默认 domain]: " ACCESS_MODE
ACCESS_MODE=${ACCESS_MODE:-domain}
[[ ${ACCESS_MODE} == local || ${ACCESS_MODE} == domain ]] || { echo "仅支持 local 或 domain"; exit 1; }

DOMAIN=""
SECURE_COOKIE=1
if [[ ${ACCESS_MODE} == domain ]]; then
  read -r -p "请输入已解析到本机的域名: " DOMAIN
  [[ ${DOMAIN} =~ ^[A-Za-z0-9][A-Za-z0-9.-]*[.][A-Za-z]{2,63}$ && ${DOMAIN} != *..* ]] || { echo "域名格式不正确"; exit 1; }
else
  SECURE_COOKIE=0
fi

IFS= read -r -s -p "初始教师密码（至少12位）: " TEACHER_PASSWORD; echo
IFS= read -r -s -p "初始学生密码（至少12位）: " STUDENT_PASSWORD; echo
[[ ${#TEACHER_PASSWORD} -ge 12 && ${#STUDENT_PASSWORD} -ge 12 ]] || { echo "密码长度不足12位"; exit 1; }

[[ ${TEACHER_PASSWORD} != "${STUDENT_PASSWORD}" ]] || { echo "初始密码必须不同"; exit 1; }
[[ ! -e /etc/zhixing/zhixing.env ]] || { echo "配置已存在，请使用更新脚本"; exit 1; }

apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y python3 nginx curl
if [[ ${ACCESS_MODE} == domain ]]; then
  DEBIAN_FRONTEND=noninteractive apt-get install -y certbot
fi
id zhixing &>/dev/null || useradd --system --user-group --home /opt/zhixing --shell /usr/sbin/nologin zhixing
install -d -o root -g root -m 0755 /opt/zhixing/app /etc/zhixing
install -d -o zhixing -g zhixing -m 0750 /var/lib/zhixing
install -d -o zhixing -g zhixing -m 0750 /var/lib/zhixing/attachments
cp -a -- app/*.py app/index.html app/ui app/assets /opt/zhixing/app/
chown -R root:root /opt/zhixing/app
find /opt/zhixing/app -type d -exec chmod 0755 {} +
find /opt/zhixing/app -type f -exec chmod 0644 {} +

umask 022
cp deploy/zhixing.service /etc/systemd/system/zhixing.service
if [[ ${ACCESS_MODE} == domain ]]; then
  # The challenge site cannot forward credentials before a certificate exists.
  install -d -m 0755 /var/www/zhixing-acme
  cat > /etc/nginx/sites-available/zhixing <<EOF
server {
    listen 80;
    server_name ${DOMAIN};
    location ^~ /.well-known/acme-challenge/ { root /var/www/zhixing-acme; }
    location / { return 503; }
}
EOF
  ln -sfn /etc/nginx/sites-available/zhixing /etc/nginx/sites-enabled/zhixing
  nginx -t
  systemctl enable --now nginx
  systemctl reload nginx
  certbot certonly --webroot -w /var/www/zhixing-acme --cert-name "${DOMAIN}" -d "${DOMAIN}"
  install -d -m 0755 /etc/letsencrypt/renewal-hooks/deploy
  printf '%s\n' '#!/bin/sh' 'nginx -t && systemctl reload nginx' > /etc/letsencrypt/renewal-hooks/deploy/zhixing
  chmod 0755 /etc/letsencrypt/renewal-hooks/deploy/zhixing
  sed "s/YOUR_DOMAIN/${DOMAIN}/g" deploy/nginx-domain.conf > /etc/nginx/sites-available/zhixing
else
  cp deploy/nginx-ip.conf /etc/nginx/sites-available/zhixing
fi
ln -sfn /etc/nginx/sites-available/zhixing /etc/nginx/sites-enabled/zhixing
rm -f /etc/nginx/sites-enabled/default
nginx -t
# Quote systemd EnvironmentFile values without evaluating password text.
quote_password() {
  local value=$1
  value=${value//\\/\\\\}
  value=${value//\"/\\\"}
  printf '"%s"' "$value"
}

umask 077
cat > /etc/zhixing/zhixing.env <<EOF
ZHIXING_HOST=127.0.0.1
ZHIXING_PORT=8765
ZHIXING_DB_PATH=/var/lib/zhixing/zhixing.db
ZHIXING_ATTACHMENTS_PATH=/var/lib/zhixing/attachments
ZHIXING_COOKIE_SECURE=${SECURE_COOKIE}
ZHIXING_TRUST_PROXY=1
ZHIXING_TEACHER_PASSWORD=$(quote_password "$TEACHER_PASSWORD")
ZHIXING_STUDENT_PASSWORD=$(quote_password "$STUDENT_PASSWORD")
EOF
chown root:zhixing /etc/zhixing/zhixing.env
chmod 0640 /etc/zhixing/zhixing.env

umask 022
systemctl daemon-reload
systemctl enable --now zhixing nginx
systemctl reload nginx
curl --fail --silent --show-error http://127.0.0.1:8765/api/health

if [[ ${ACCESS_MODE} == domain ]]; then
  echo "安装完成，请通过 https://${DOMAIN}/ 访问。"
else
  echo "仅限本机访问 http://127.0.0.1:8080/，对外服务前请配置 HTTPS 和安全 Cookie。"
fi
