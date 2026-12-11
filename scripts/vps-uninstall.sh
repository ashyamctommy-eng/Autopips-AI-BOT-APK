#!/usr/bin/env bash
# AUTO PIPS AI BOT — remove the VPS installation.
# Keeps /var/lib/autopips (database + APK storage + receipts) unless --purge-data is used.
set -euo pipefail
IFS=$'\n\t'

APP_NAME="autopips"
SERVICE_USER="autopips"
APP_DIR="/opt/autopips"
DATA_ROOT="/var/lib/autopips"
UNIT_FILE="/etc/systemd/system/autopips.service"
CRED_FILE="/root/autopips-credentials.txt"
CADDYFILE="/etc/caddy/Caddyfile"
CADDY_BACKUP="/etc/caddy/Caddyfile.pre-autopips"
PURGE_DATA=0
WITH_NTFY=0
ASSUME_YES=0

RED=''; GREEN=''; YELLOW=''; BLUE=''; NC=''
if [ -t 1 ]; then
  RED=$'\033[0;31m'; GREEN=$'\033[0;32m'; YELLOW=$'\033[1;33m'; BLUE=$'\033[0;34m'; NC=$'\033[0m'
fi
log()  { printf '%s[autopips]%s %s\n' "$BLUE" "$NC" "$*"; }
ok()   { printf '%s[ok]%s %s\n' "$GREEN" "$NC" "$*"; }
warn() { printf '%s[warn]%s %s\n' "$YELLOW" "$NC" "$*" >&2; }
die()  { printf '%s[error]%s %s\n' "$RED" "$NC" "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
AUTO PIPS AI BOT — VPS uninstaller

Usage:
  sudo bash scripts/vps-uninstall.sh [options]

Options:
  --purge-data     Also delete /var/lib/autopips (database, APKs, receipts).
  --with-ntfy      Remove ntfy configuration and the ntfy package.
  --yes, -y        Do not ask for confirmation.
  --help, -h       Show this help.

Without --purge-data, subscriber data and APK storage are preserved.
EOF
}

parse_args() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --purge-data) PURGE_DATA=1; shift ;;
      --with-ntfy)  WITH_NTFY=1; shift ;;
      --yes|-y)     ASSUME_YES=1; shift ;;
      --help|-h)    usage; exit 0 ;;
      *) die "Unknown option: $1" ;;
    esac
  done
}

is_root() {
  [ "$(id -u)" -eq 0 ] || die "Run this uninstaller as root."
}

confirm() {
  [ "$ASSUME_YES" -eq 1 ] && return 0
  local answer
  printf '%s [y/N]: ' "$1"
  read -r answer || true
  [[ "$answer" =~ ^[Yy]$ ]]
}

remove_service() {
  if systemctl list-unit-files | grep -q '^autopips\.service'; then
    log "Stopping and disabling autopips"
    systemctl disable --now "$APP_NAME" >/dev/null 2>&1 || true
  fi
  rm -f "$UNIT_FILE"
  systemctl daemon-reload >/dev/null 2>&1 || true
  ok "AUTO PIPS service removed"
}

remove_caddy_site() {
  if [ -f "$CADDY_BACKUP" ]; then
    cp -a "$CADDY_BACKUP" "$CADDYFILE"
    rm -f "$CADDY_BACKUP"
    ok "Previous Caddyfile restored"
  elif [ -f "$CADDYFILE" ]; then
    cat > "$CADDYFILE" <<'EOF'
# Caddy is installed but no AUTO PIPS site is configured.
EOF
    ok "Caddyfile cleared"
  fi
  systemctl reload caddy >/dev/null 2>&1 || systemctl restart caddy >/dev/null 2>&1 || true
}

remove_ntfy() {
  [ "$WITH_NTFY" -eq 1 ] || return 0
  log "Removing ntfy"
  systemctl disable --now ntfy >/dev/null 2>&1 || true
  rm -rf /etc/ntfy /var/lib/ntfy /var/cache/ntfy
  rm -f /etc/apt/sources.list.d/ntfy.list /etc/apt/keyrings/ntfy.gpg /usr/share/keyrings/archive.heckel.io.gpg
  DEBIAN_FRONTEND=noninteractive apt-get -y remove ntfy >/dev/null 2>&1 || true
  ok "ntfy removed"
}

main() {
  parse_args "$@"
  is_root

  if [ "$PURGE_DATA" -eq 1 ] && ! confirm "Delete ${DATA_ROOT} and all subscriber data, APKs, and receipts?"; then
    die "Cancelled."
  fi

  remove_service
  remove_caddy_site
  remove_ntfy

  log "Removing application files"
  rm -rf "$APP_DIR"
  rm -f "$CRED_FILE"
  ok "Application files removed"

  if [ "$PURGE_DATA" -eq 1 ]; then
    rm -rf "$DATA_ROOT"
    userdel "$SERVICE_USER" >/dev/null 2>&1 || true
    ok "Data directory removed"
  elif [ -d "$DATA_ROOT" ]; then
    warn "Subscriber data preserved at ${DATA_ROOT}"
    warn "Remove it later with: sudo rm -rf ${DATA_ROOT}"
  fi

  warn "ufw rules were left in place (22/tcp, 80/tcp, 443/tcp may be shared)."
  warn "Node.js and Caddy were left installed for other services."
  ok "AUTO PIPS uninstall complete"
}

main "$@"
