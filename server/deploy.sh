#!/bin/sh
# Copies the server to the machine named in .env (DEPLOY_TO=user@host:/folder) and restarts it.
# The data and the .env over there are left alone.
set -eu
cd "$(dirname "$0")"
[ -f .env ] && . ./.env
: "${DEPLOY_TO:?Set DEPLOY_TO=user@host:/folder in .env}"
host=${DEPLOY_TO%%:*} folder=${DEPLOY_TO#*:}
tar cf - Dockerfile .dockerignore .env.example compose.yaml package.json README.md src |
  ssh "$host" "mkdir -p '$folder/data' && cd '$folder' && tar xf - --no-same-owner &&
    chown 1000:1000 data && chmod 700 data && docker compose up -d --build --wait"
