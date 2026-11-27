#!/usr/bin/env bash
# Creates ./secrets with random values where none exist yet, the webhook
# secret included (paste it into GitHub's webhook form). GitHub's own values
# (private key or token, client secret) and the Discord URLs are left as
# empty files to fill in by hand.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
mkdir -p secrets
rand() { head -c 48 /dev/urandom | base64 | tr -d '/+=\n' | head -c 48; }
[ -s secrets/postgres_password ] || rand > secrets/postgres_password
[ -s secrets/database_url ] || printf 'postgres://hub:%s@postgres:5432/hub' "$(cat secrets/postgres_password)" > secrets/database_url
[ -s secrets/session_secret ] || rand > secrets/session_secret
[ -s secrets/calendar_token ] || rand > secrets/calendar_token
[ -s secrets/github_webhook_secret ] || rand > secrets/github_webhook_secret
for f in github_app_private_key.pem github_token github_client_secret notify_webhook_urls; do
  [ -e "secrets/$f" ] || : > "secrets/$f"
done
chmod 644 secrets/*   # the hub container runs as uid 65532 (distroless nonroot); keep the folder itself private
echo "secrets/ ready. Fill in: github_app_private_key.pem (or github_token without an App), github_client_secret, notify_webhook_urls"
