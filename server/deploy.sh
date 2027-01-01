#!/bin/sh
# Copies the server to the machine named in .env (DEPLOY_TO=user@host:/folder) and restarts it.
# The data and the .env over there are left alone. With WEB=1 it also builds and sends the web version.
set -eu
cd "$(dirname "$0")"
[ -f .env ] && . ./.env
: "${DEPLOY_TO:?Set DEPLOY_TO=user@host:/folder in .env}"
if [ "${WEB:-}" = 1 ]; then (cd ../app && npm run build:web); fi
host=${DEPLOY_TO%%:*} folder=${DEPLOY_TO#*:}
tar cf - Dockerfile .dockerignore .env.example compose.yaml package.json README.md src |
  ssh "$host" "mkdir -p '$folder/data' && cd '$folder' && tar xf - --no-same-owner &&
    chown 1000:1000 data && chmod 700 data && docker compose up -d --build --wait"

# Files of earlier versions stay for a month, for browser tabs that are still open.
if [ "${WEB:-}" = 1 ]; then
  tar cf - -C ../app/dist-web . |
    ssh "$host" "cd '$folder/web' && tar xmf - --no-same-owner && chmod -R a+rX . && find assets -type f -mtime +30 -delete"
fi
