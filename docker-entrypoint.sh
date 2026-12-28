#!/bin/sh
set -eu

# Railway mounts a persistent volume at /data. The image starts as root only to
# make that mount writable for the unprivileged node user, then drops privileges.
: "${DATA_DIR:=/data}"
: "${STORAGE_DIR:=/data/storage}"

mkdir -p "$DATA_DIR" "$STORAGE_DIR/apk" "$STORAGE_DIR/receipts" "$STORAGE_DIR/api-setup-proofs"

if [ "$(id -u)" = "0" ]; then
  chown -R node:node "$DATA_DIR" "$STORAGE_DIR"
  exec su-exec node "$@"
fi

exec "$@"
