#!/usr/bin/env bash
# AUTO PIPS AI BOT — one-command VPS installer for Ubuntu 22.04/24.04 and Debian 12.
# Run as root. Safe to re-run; existing secrets and data are preserved.
set -euo pipefail
IFS=$'\n\t'

APP_NAME="autopips"
APP_DIR="/opt/autopips"
DATA_ROOT="/var/lib/autopips"
DATA_DIR="${DATA_ROOT}/data"
STORAGE_DIR="${DATA_ROOT}/storage"
ENV_FILE="${APP_DIR}/.env"
CRED_FILE="/root/autopips-credentials.txt"
UNIT_FILE="/etc/systemd/system/autopips.service"
CADDYFILE="/etc/caddy/Caddyfile"
CADDY_BACKUP="/etc/caddy/Caddyfile.pre-autopips"
REPO_URL="https://github.com/ashyamctommy-eng/Autopips-AI-BOT-APK.git"
BRANCH="main"
SERVICE_USER="autopips"
NODE_PORT="3000"
ACME_EMAIL=""
ADMIN_EMAIL=""
WALLET_TRC20=""
WALLET_ERC20=""
BANK_INSTRUCTIONS=""
SUPPORT_EMAIL=""
PAYSTACK_SECRET=""
PAYSTACK_LINK=""
PAYSTACK_CURRENCY=""
PAYSTACK_PLAN_PRICES=""
ADMIN_PASSWORD=""
SSH_PORT="22"
WITH_NTFY=0
SKIP_SMOKE=0
TEST_MODE=0
ASSUME_YES=0
INTERACTIVE=1
SOURCE_DIR=""
DOMAIN=""
DOMAIN_SET=0
FIRST_INSTALL=0
NTFY_TOPIC="autopips-alerts"
NTFY_TOKEN=""
NTFY_PORT="2586"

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
AUTO PIPS AI BOT — one-command VPS installer

Usage:
  sudo bash scripts/vps-install.sh [options]

Options:
  --domain DOMAIN          Public hostname for HTTPS. Use "none" for
                           <public-ip>.sslip.io.
  --acme-email EMAIL       Let's Encrypt account email (optional).
  --admin-email EMAIL      Administrator login email.
  --wallet-trc20 ADDRESS   USDT TRC20 wallet shown to subscribers.
  --wallet-erc20 ADDRESS   USDT ERC20 wallet shown to subscribers.
  --bank-instructions TEXT Optional legacy bank fallback. Empty hides the panel.
  --support-email EMAIL    Support address shown in the portal.
  --paystack-secret KEY    Paystack secret key (sk_test_... or sk_live_...).
  --paystack-link URL      Paystack payment link (default: the Auto Pips link).
  --paystack-currency CODE Paystack currency (default: USD).
  --paystack-plan-prices JSON  Amounts in minor units, e.g. '{"basic":4900,"pro":11900,"lifetime":29900}'.
  --ssh-port PORT          SSH port to allow through ufw (default: 22).
  --with-ntfy              Install private ntfy on 127.0.0.1:2586 with a
                           private topic and access token.
  --skip-smoke             Skip the destructive live smoke suite.
  --source-dir PATH        Install from a local checkout instead of cloning GitHub.
  --test-mode              Write files and install packages, but skip systemd,
                           Caddy service, ufw, external HTTPS and smoke checks.
  --yes, -y                Non-interactive; use defaults for anything omitted.
  --help, -h               Show this help.

Examples:
  sudo bash scripts/vps-install.sh --domain portal.example.com --acme-email you@example.com
  sudo bash scripts/vps-install.sh --domain none --acme-email you@example.com --yes
  sudo bash scripts/vps-install.sh --domain portal.example.com --acme-email you@example.com --with-ntfy --yes
EOF
}

parse_args() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --domain)        [ "$#" -ge 2 ] || die "--domain needs a value"; DOMAIN="$2"; DOMAIN_SET=1; shift 2 ;;
      --domain=*)      DOMAIN="${1#*=}"; DOMAIN_SET=1; shift ;;
      --acme-email)    [ "$#" -ge 2 ] || die "--acme-email needs a value"; ACME_EMAIL="$2"; shift 2 ;;
      --acme-email=*)  ACME_EMAIL="${1#*=}"; shift ;;
      --admin-email)   [ "$#" -ge 2 ] || die "--admin-email needs a value"; ADMIN_EMAIL="$2"; shift 2 ;;
      --admin-email=*) ADMIN_EMAIL="${1#*=}"; shift ;;
      --wallet-trc20)  [ "$#" -ge 2 ] || die "--wallet-trc20 needs a value"; WALLET_TRC20="$2"; shift 2 ;;
      --wallet-trc20=*) WALLET_TRC20="${1#*=}"; shift ;;
      --wallet-erc20)  [ "$#" -ge 2 ] || die "--wallet-erc20 needs a value"; WALLET_ERC20="$2"; shift 2 ;;
      --wallet-erc20=*) WALLET_ERC20="${1#*=}"; shift ;;
      --bank-instructions) [ "$#" -ge 2 ] || die "--bank-instructions needs a value"; BANK_INSTRUCTIONS="$2"; shift 2 ;;
      --bank-instructions=*) BANK_INSTRUCTIONS="${1#*=}"; shift ;;
      --support-email) [ "$#" -ge 2 ] || die "--support-email needs a value"; SUPPORT_EMAIL="$2"; shift 2 ;;
      --support-email=*) SUPPORT_EMAIL="${1#*=}"; shift ;;
      --paystack-secret) [ "$#" -ge 2 ] || die "--paystack-secret needs a value"; PAYSTACK_SECRET="$2"; shift 2 ;;
      --paystack-secret=*) PAYSTACK_SECRET="${1#*=}"; shift ;;
      --paystack-link) [ "$#" -ge 2 ] || die "--paystack-link needs a value"; PAYSTACK_LINK="$2"; shift 2 ;;
      --paystack-link=*) PAYSTACK_LINK="${1#*=}"; shift ;;
      --paystack-currency) [ "$#" -ge 2 ] || die "--paystack-currency needs a value"; PAYSTACK_CURRENCY="$2"; shift 2 ;;
      --paystack-currency=*) PAYSTACK_CURRENCY="${1#*=}"; shift ;;
      --paystack-plan-prices) [ "$#" -ge 2 ] || die "--paystack-plan-prices needs a value"; PAYSTACK_PLAN_PRICES="$2"; shift 2 ;;
      --paystack-plan-prices=*) PAYSTACK_PLAN_PRICES="${1#*=}"; shift ;;
      --ssh-port)      [ "$#" -ge 2 ] || die "--ssh-port needs a value"; SSH_PORT="$2"; shift 2 ;;
      --ssh-port=*)    SSH_PORT="${1#*=}"; shift ;;
      --source-dir)    [ "$#" -ge 2 ] || die "--source-dir needs a value"; SOURCE_DIR="$2"; shift 2 ;;
      --source-dir=*)  SOURCE_DIR="${1#*=}"; shift ;;
      --with-ntfy)     WITH_NTFY=1; shift ;;
      --skip-smoke)    SKIP_SMOKE=1; shift ;;
      --test-mode)     TEST_MODE=1; shift ;;
      --yes|-y)        ASSUME_YES=1; shift ;;
      --help|-h)       usage; exit 0 ;;
      *) die "Unknown option: $1 (use --help)" ;;
    esac
  done
}

is_root() {
  [ "$(id -u)" -eq 0 ] || die "Run this installer as root (sudo bash scripts/vps-install.sh ...)."
}

check_os() {
  [ -r /etc/os-release ] || die "Cannot read /etc/os-release."
  # shellcheck disable=SC1091
  . /etc/os-release
  case "${ID:-}:${VERSION_ID:-}" in
    ubuntu:22.04|ubuntu:24.04|debian:12)
      ok "Supported OS: ${PRETTY_NAME:-$ID $VERSION_ID}"
      ;;
    *)
      die "Unsupported OS: ${PRETTY_NAME:-unknown}. Supported: Ubuntu 22.04/24.04 and Debian 12."
      ;;
  esac
}

read_env() {
  local key="$1"
  [ -f "$ENV_FILE" ] || return 0
  grep -m1 "^${key}=" "$ENV_FILE" 2>/dev/null | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' || true
}

gen_secret() {
  openssl rand -hex 48
}

gen_password() {
  openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | cut -c1-24
}

run_apt() {
  DEBIAN_FRONTEND=noninteractive apt-get -y \
    -o Dpkg::Options::=--force-confdef \
    -o Dpkg::Options::=--force-confold "$@"
}

install_base_packages() {
  log "Installing base packages"
  run_apt update
  run_apt install --no-install-recommends \
    ca-certificates curl gnupg git openssl tar ufw unattended-upgrades \
    debian-keyring debian-archive-keyring apt-transport-https
  ok "Base packages installed"
}

install_node() {
  if command -v node >/dev/null 2>&1 && node -p "process.versions.node.split('.')[0]" 2>/dev/null | grep -qx '24'; then
    ok "Node.js 24 already installed: $(node --version)"
    return
  fi
  log "Installing Node.js 24 from NodeSource"
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  run_apt install nodejs
  node -p "process.versions.node.split('.')[0]" | grep -qx '24' \
    || die "Node.js 24 installation failed (found $(node --version 2>/dev/null || echo none))."
  ok "Node.js $(node --version) installed"
}

install_caddy() {
  if command -v caddy >/dev/null 2>&1; then
    ok "Caddy already installed: $(caddy version | head -1)"
    return
  fi
  log "Installing Caddy from the official repository"
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
    | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
    > /etc/apt/sources.list.d/caddy-stable.list
  run_apt update
  run_apt install caddy
  ok "Caddy $(caddy version | head -1) installed"
}

create_user_and_dirs() {
  if ! id "$SERVICE_USER" >/dev/null 2>&1; then
    log "Creating system user ${SERVICE_USER}"
    useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin "$SERVICE_USER"
  fi
  install -d -o root -g root -m 0755 "$APP_DIR"
  install -d -o "$SERVICE_USER" -g "$SERVICE_USER" -m 0750 "$DATA_ROOT"
  install -d -o "$SERVICE_USER" -g "$SERVICE_USER" -m 0750 "$DATA_DIR" "$STORAGE_DIR"
  install -d -o "$SERVICE_USER" -g "$SERVICE_USER" -m 0750 "$STORAGE_DIR/apk" "$STORAGE_DIR/receipts"
  ok "Service user and data directories ready"
}

install_app() {
  log "Installing application into ${APP_DIR}"
  if [ -n "$SOURCE_DIR" ]; then
    [ -d "$SOURCE_DIR" ] || die "Source directory not found: $SOURCE_DIR"
    [ -f "$SOURCE_DIR/package.json" ] || die "No package.json in source directory: $SOURCE_DIR"
    if [ "$(readlink -f "$SOURCE_DIR")" != "$(readlink -f "$APP_DIR")" ]; then
      tar -C "$SOURCE_DIR" \
        --exclude='.git' --exclude='node_modules' --exclude='data' --exclude='storage' \
        --exclude='.env' --exclude='.preview' --exclude='deliverables' --exclude='*.log' \
        -cf - . | tar -C "$APP_DIR" -xf -
    fi
  elif [ -d "$APP_DIR/.git" ]; then
    log "Updating application from ${REPO_URL} (${BRANCH})"
    git -C "$APP_DIR" fetch --depth 1 origin "$BRANCH"
    git -C "$APP_DIR" reset --hard "origin/${BRANCH}"
  elif [ -z "$(ls -A "$APP_DIR" 2>/dev/null || true)" ]; then
    log "Cloning application from ${REPO_URL}"
    git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
  else
    die "${APP_DIR} is not empty and is not a git checkout. Use --source-dir or move it aside."
  fi

  chown -R root:root "$APP_DIR"
  chmod 0755 "$APP_DIR"
  if [ -f "$APP_DIR/package-lock.json" ]; then
    (cd "$APP_DIR" && npm ci --omit=dev --no-audit --no-fund)
  else
    (cd "$APP_DIR" && npm install --omit=dev --no-audit --no-fund)
  fi
  ok "Application dependencies installed"
}

resolve_domain() {
  if [ -z "$DOMAIN" ] && [ "$DOMAIN_SET" -eq 0 ] && [ "$INTERACTIVE" -eq 1 ]; then
    printf 'Domain for HTTPS (leave empty to use <public-ip>.sslip.io): '
    read -r DOMAIN || true
  fi
  if [ -z "$DOMAIN" ] || [ "$DOMAIN" = "none" ]; then
    local public_ip
    public_ip="$(curl -4fsS --max-time 12 https://api.ipify.org 2>/dev/null || curl -4fsS --max-time 12 https://ifconfig.me 2>/dev/null || true)"
    [ -n "$public_ip" ] || die "Could not determine the public IPv4 address. Pass --domain or --domain none after fixing outbound HTTPS."
    [[ "$public_ip" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "Public IP lookup returned an invalid value: $public_ip"
    DOMAIN="${public_ip//./-}.sslip.io"
    warn "No domain supplied; using ${DOMAIN} (sslip.io) with a real Let's Encrypt certificate."
  fi
  DOMAIN="${DOMAIN#http://}"
  DOMAIN="${DOMAIN#https://}"
  DOMAIN="${DOMAIN%%/*}"
  [[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || die "Invalid domain: $DOMAIN"
  if [ "$TEST_MODE" -eq 0 ] && [[ "$DOMAIN" != *.sslip.io ]]; then
    local resolved
    resolved="$(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk 'NR==1 {print $1}' || true)"
    if [ -z "$resolved" ]; then
      warn "DNS for ${DOMAIN} does not resolve yet. Caddy will keep retrying; point the A record to this server."
    else
      ok "DNS resolves ${DOMAIN} -> ${resolved}"
    fi
  fi
}

resolve_inputs() {
  if [ -z "$ADMIN_EMAIL" ]; then
    ADMIN_EMAIL="$(read_env ADMIN_EMAIL)"
  fi
  if [ -z "$ADMIN_EMAIL" ] && [ "$INTERACTIVE" -eq 1 ]; then
    printf 'Administrator email [admin@autopips.local]: '
    read -r ADMIN_EMAIL || true
  fi
  ADMIN_EMAIL="${ADMIN_EMAIL:-admin@autopips.local}"

  if [ -z "$ACME_EMAIL" ] && [ "$INTERACTIVE" -eq 1 ]; then
    printf 'ACME / Let'\''s Encrypt email (optional, Enter to skip): '
    read -r ACME_EMAIL || true
  fi

  if [ -z "$WALLET_TRC20" ]; then
    WALLET_TRC20="$(read_env WALLET_USDT_TRC20)"
  fi
  if [ -z "$WALLET_TRC20" ] && [ "$INTERACTIVE" -eq 1 ]; then
    printf 'USDT TRC20 wallet (optional, Enter to configure later): '
    read -r WALLET_TRC20 || true
  fi
  WALLET_TRC20="${WALLET_TRC20:-SET_WALLET_USDT_TRC20_IN_ENV}"

  if [ -z "$WALLET_ERC20" ]; then
    WALLET_ERC20="$(read_env WALLET_USDT_ERC20)"
  fi
  if [ -z "$WALLET_ERC20" ] && [ "$INTERACTIVE" -eq 1 ]; then
    printf 'USDT ERC20 wallet (optional, Enter to configure later): '
    read -r WALLET_ERC20 || true
  fi
  WALLET_ERC20="${WALLET_ERC20:-SET_WALLET_USDT_ERC20_IN_ENV}"

  if [ -z "$BANK_INSTRUCTIONS" ]; then
    BANK_INSTRUCTIONS="$(read_env BANK_INSTRUCTIONS)"
  fi
  if [ -z "$SUPPORT_EMAIL" ]; then
    SUPPORT_EMAIL="$(read_env SUPPORT_EMAIL)"
  fi
  SUPPORT_EMAIL="${SUPPORT_EMAIL:-$ADMIN_EMAIL}"

  if [ -z "$PAYSTACK_SECRET" ]; then
    PAYSTACK_SECRET="$(read_env PAYSTACK_SECRET_KEY)"
  fi
  if [ -z "$PAYSTACK_LINK" ]; then
    PAYSTACK_LINK="$(read_env PAYSTACK_PAYMENT_LINK)"
  fi
  PAYSTACK_LINK="${PAYSTACK_LINK:-https://paystack.com/buy/autopips-scalper-v25-yepbam}"
  if [ -z "$PAYSTACK_CURRENCY" ]; then
    PAYSTACK_CURRENCY="$(read_env PAYSTACK_CURRENCY)"
  fi
  PAYSTACK_CURRENCY="${PAYSTACK_CURRENCY:-USD}"
  if [ -z "$PAYSTACK_PLAN_PRICES" ]; then
    PAYSTACK_PLAN_PRICES="$(read_env PAYSTACK_PLAN_PRICES)"
  fi
  PAYSTACK_PLAN_PRICES="${PAYSTACK_PLAN_PRICES:-{\"basic\":4900,\"pro\":11900,\"lifetime\":29900}}"

  if [ -n "$SOURCE_DIR" ]; then
    [ -d "$SOURCE_DIR" ] || die "Source directory not found: $SOURCE_DIR"
    SOURCE_DIR="$(readlink -f "$SOURCE_DIR")"
  fi
}

write_env() {
  local app_secret admin_password
  app_secret="$(read_env APP_SECRET)"
  admin_password="$(read_env ADMIN_PASSWORD)"

  if [ -z "$app_secret" ]; then
    app_secret="$(gen_secret)"
  fi
  if [ -z "$admin_password" ] && [ -f "$CRED_FILE" ]; then
    admin_password="$(awk -F': ' '/^Admin password:/ {print $2; exit}' "$CRED_FILE" 2>/dev/null || true)"
  fi
  if [ -z "$admin_password" ]; then
    admin_password="Apips-$(gen_password)"
  fi
  umask 077
  cat > "$ENV_FILE" <<EOF
NODE_ENV=production
PORT=${NODE_PORT}
HOST=127.0.0.1
DATA_DIR=${DATA_DIR}
STORAGE_DIR=${STORAGE_DIR}
TRUST_PROXY=1
APP_SECRET=${app_secret}
ADMIN_EMAIL=${ADMIN_EMAIL}
ADMIN_PASSWORD=${admin_password}
SUPPORT_EMAIL=${SUPPORT_EMAIL}
PAYSTACK_SECRET_KEY=${PAYSTACK_SECRET}
PAYSTACK_PAYMENT_LINK=${PAYSTACK_LINK}
PAYSTACK_CURRENCY=${PAYSTACK_CURRENCY}
PAYSTACK_PLAN_PRICES='${PAYSTACK_PLAN_PRICES}'
WALLET_USDT_TRC20=${WALLET_TRC20}
WALLET_USDT_ERC20=${WALLET_ERC20}
BANK_INSTRUCTIONS="${BANK_INSTRUCTIONS}"
SESSION_DAYS=7
EOF
  ADMIN_PASSWORD="$admin_password"
  chown root:root "$ENV_FILE"
  chmod 0600 "$ENV_FILE"
  umask 022
  ok "Environment file written to ${ENV_FILE} (mode 600)"
}

write_credentials() {
  local tmp
  tmp="$(mktemp)"
  {
    echo "AUTO PIPS AI BOT — VPS CREDENTIALS"
    echo "Generated: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "Portal: https://${DOMAIN}/"
    echo "Admin:  https://${DOMAIN}/admin"
    echo "Admin email: ${ADMIN_EMAIL}"
    echo "Admin password: ${ADMIN_PASSWORD}"
    echo "Data directory: ${DATA_ROOT}"
    echo "App directory: ${APP_DIR}"
    echo "Environment: ${ENV_FILE} (mode 600)"
    echo
    echo "Keep this file private. It is readable by root only."
    if [ -n "$NTFY_TOKEN" ]; then
      echo
      echo "ntfy (local only): http://127.0.0.1:${NTFY_PORT}"
      echo "ntfy topic: ${NTFY_TOPIC}"
      echo "ntfy access token: ${NTFY_TOKEN}"
      echo "Tunnel: ssh -L ${NTFY_PORT}:127.0.0.1:${NTFY_PORT} root@<server>"
    fi
  } > "$tmp"
  chmod 0600 "$tmp"
  mv -f "$tmp" "$CRED_FILE"
}

write_systemd_unit() {
  cat > "$UNIT_FILE" <<EOF
[Unit]
Description=AUTO PIPS AI BOT portal
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${SERVICE_USER}
Group=${SERVICE_USER}
WorkingDirectory=${APP_DIR}
EnvironmentFile=${ENV_FILE}
ExecStart=/usr/bin/node server.js
Restart=on-failure
RestartSec=5
SyslogIdentifier=autopips
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
ProtectControlGroups=true
RestrictSUIDSGID=true
ReadWritePaths=${DATA_ROOT}
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF
  chmod 0644 "$UNIT_FILE"
  ok "systemd unit written to ${UNIT_FILE}"
}

write_caddyfile() {
  if [ -f "$CADDYFILE" ] && [ ! -f "$CADDY_BACKUP" ]; then
    cp -a "$CADDYFILE" "$CADDY_BACKUP"
  fi
  if [ -n "$ACME_EMAIL" ]; then
    cat > "$CADDYFILE" <<EOF
{
    email ${ACME_EMAIL}
}

${DOMAIN} {
    encode zstd gzip
    reverse_proxy 127.0.0.1:${NODE_PORT}
}
EOF
  else
    cat > "$CADDYFILE" <<EOF
${DOMAIN} {
    encode zstd gzip
    reverse_proxy 127.0.0.1:${NODE_PORT}
}
EOF
  fi
  chmod 0644 "$CADDYFILE"
  caddy fmt --overwrite "$CADDYFILE"
  caddy validate --config "$CADDYFILE"
  ok "Caddyfile written for ${DOMAIN}"
}

configure_firewall() {
  log "Configuring ufw"
  ufw allow "${SSH_PORT}/tcp" >/dev/null
  ufw allow 80/tcp >/dev/null
  ufw allow 443/tcp >/dev/null
  ufw --force enable >/dev/null
  ok "ufw enabled (${SSH_PORT}/tcp, 80/tcp, 443/tcp)"
}

configure_unattended_upgrades() {
  log "Enabling unattended security upgrades"
  cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF
  systemctl enable --now unattended-upgrades >/dev/null 2>&1 || true
  ok "Automatic security upgrades enabled"
}

wait_health() {
  local tries="${1:-60}" i
  for ((i = 1; i <= tries; i++)); do
    if curl -fsS --max-time 3 "http://127.0.0.1:${NODE_PORT}/api/health" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  return 1
}

wait_https() {
  local tries="${1:-90}" i
  for ((i = 1; i <= tries; i++)); do
    if curl -fsS --max-time 5 "https://${DOMAIN}/api/health" >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done
  return 1
}

start_services() {
  systemctl daemon-reload
  systemctl enable --now "$APP_NAME" >/dev/null
  if ! wait_health 60; then
    systemctl status "$APP_NAME" --no-pager || true
    journalctl -u "$APP_NAME" -n 80 --no-pager || true
    die "The portal did not become healthy on 127.0.0.1:${NODE_PORT}."
  fi
  ok "AUTO PIPS service is healthy"

  systemctl enable caddy >/dev/null 2>&1 || true
  systemctl restart caddy
  if ! wait_https 90; then
    journalctl -u caddy -n 100 --no-pager || true
    die "HTTPS health check failed for https://${DOMAIN}/api/health. Check DNS and ports 80/443."
  fi
  ok "HTTPS is live at https://${DOMAIN}/"
}

install_ntfy() {
  [ "$WITH_NTFY" -eq 1 ] || return 0
  log "Installing private ntfy"
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://archive.ntfy.sh/apt/keyring.gpg -o /etc/apt/keyrings/ntfy.gpg
  printf 'deb [arch=%s signed-by=/etc/apt/keyrings/ntfy.gpg] https://archive.ntfy.sh/apt stable main\n' \
    "$(dpkg --print-architecture)" > /etc/apt/sources.list.d/ntfy.list
  run_apt update
  run_apt install ntfy

  if ! id ntfy >/dev/null 2>&1; then
    useradd --system --home-dir /var/lib/ntfy --shell /usr/sbin/nologin \
      --comment "ntfy notification service" ntfy
  fi
  install -d -o ntfy -g ntfy -m 0750 /var/lib/ntfy /var/cache/ntfy

  if [ -f "$CRED_FILE" ]; then
    NTFY_TOKEN="$(awk -F': ' '/^ntfy access token:/ {print $2; exit}' "$CRED_FILE" 2>/dev/null || true)"
  fi
  local ntfy_password bcrypt_hash
  ntfy_password="$(gen_password)"
  bcrypt_hash="$(cd "$APP_DIR" && node -e "console.log(require('bcryptjs').hashSync(process.argv[1], 10))" "$ntfy_password")"
  if ! [[ "$NTFY_TOKEN" =~ ^tk_[A-Za-z0-9]{29}$ ]]; then
    NTFY_TOKEN="tk_$(openssl rand -hex 16 | cut -c1-29)"
  fi

  cat > /etc/ntfy/server.yml <<EOF
base-url: "http://127.0.0.1:${NTFY_PORT}"
listen-http: "127.0.0.1:${NTFY_PORT}"
behind-proxy: false
cache-file: "/var/cache/ntfy/cache.db"
auth-file: "/var/lib/ntfy/user.db"
auth-default-access: "deny-all"
auth-users:
  - "autopips:${bcrypt_hash}:user"
auth-access:
  - "autopips:${NTFY_TOPIC}:rw"
auth-tokens:
  - "autopips:${NTFY_TOKEN}:autopips-portal"
EOF
  chown root:ntfy /etc/ntfy/server.yml
  chmod 0640 /etc/ntfy/server.yml

  if [ "$TEST_MODE" -eq 1 ]; then
    ok "ntfy configuration written (service not started in test mode)"
    return
  fi

  systemctl enable --now ntfy >/dev/null
  if ! curl -fsS --max-time 5 \
    -H "Authorization: Bearer ${NTFY_TOKEN}" \
    -d "AUTO PIPS installer notification test" \
    "http://127.0.0.1:${NTFY_PORT}/${NTFY_TOPIC}" >/dev/null; then
    journalctl -u ntfy -n 80 --no-pager || true
    die "ntfy did not accept a test notification."
  fi
  ok "ntfy installed privately on 127.0.0.1:${NTFY_PORT}"
}

run_smoke_suite() {
  if [ "$SKIP_SMOKE" -eq 1 ] || [ "$TEST_MODE" -eq 1 ]; then
    warn "Skipping the live smoke suite."
    return 0
  fi

  local user_count=0
  if [ -f "${DATA_DIR}/portal.db" ]; then
    user_count="$(node -e "
      const { DatabaseSync } = require('node:sqlite');
      try {
        const db = new DatabaseSync(process.argv[1]);
        const row = db.prepare(\"SELECT COUNT(*) AS n FROM users WHERE role = 'user'\").get();
        console.log(row.n);
        db.close();
      } catch { console.log(0); }
    " "${DATA_DIR}/portal.db")"
  fi
  if [ "${user_count}" != "0" ]; then
    warn "Skipping destructive smoke suite: ${user_count} subscriber(s) already exist."
    warn "Run the suite manually against a test copy, or re-run with --skip-smoke."
    return 0
  fi

  log "Running the core smoke suite against the live instance (temporary snapshot)"
  local backup="${DATA_ROOT}.smoke-backup"
  rm -rf "$backup"
  systemctl stop "$APP_NAME"
  cp -a "$DATA_ROOT" "$backup"
  systemctl start "$APP_NAME"
  wait_health 60 || die "Service did not restart for the smoke suite."

  local smoke_user smoke_pass
  smoke_user="install-check-$(date +%s)@example.com"
  smoke_pass="Temp-$(gen_password)"
  if SMOKE_BASE_URL="http://127.0.0.1:${NODE_PORT}" \
     SMOKE_DATA_DIR="$DATA_DIR" \
     SMOKE_ADMIN_EMAIL="$ADMIN_EMAIL" \
     SMOKE_ADMIN_PASSWORD="$ADMIN_PASSWORD" \
     SMOKE_USER_EMAIL="$smoke_user" \
     SMOKE_USER_PASSWORD="$smoke_pass" \
     SMOKE_SKIP_PAYSTACK=1 \
     node "$APP_DIR/scripts/smoke-test.js"; then
    ok "Core smoke suite passed"
  else
    systemctl stop "$APP_NAME" || true
    rm -rf "$DATA_ROOT"
    mv "$backup" "$DATA_ROOT"
    chown -R "${SERVICE_USER}:${SERVICE_USER}" "$DATA_ROOT"
    systemctl start "$APP_NAME" || true
    die "Smoke suite failed. The pre-test data snapshot was restored."
  fi

  systemctl stop "$APP_NAME"
  rm -rf "$DATA_ROOT"
  mv "$backup" "$DATA_ROOT"
  chown -R "${SERVICE_USER}:${SERVICE_USER}" "$DATA_ROOT"
  systemctl start "$APP_NAME"
  wait_health 60 || die "Service did not restart after restoring the pre-test snapshot."
  ok "Live-test data restored; subscribers and production APK are untouched"
}

print_summary() {
  if [ "$FIRST_INSTALL" -eq 1 ]; then
    printf '\n%s============================================================%s\n' "$GREEN" "$NC"
    printf '%s AUTO PIPS AI BOT — INSTALL COMPLETE%s\n' "$GREEN" "$NC"
    printf '%s============================================================%s\n' "$GREEN" "$NC"
    cat "$CRED_FILE"
    printf '%s============================================================%s\n' "$GREEN" "$NC"
    printf 'Credentials saved to %s (mode 600).\n\n' "$CRED_FILE"
  else
    ok "Re-run complete. Credentials are in ${CRED_FILE}."
  fi
  if [[ "$WALLET_TRC20" == SET_* || "$WALLET_ERC20" == SET_* ]]; then
    warn "Wallet placeholders are still configured. Edit ${ENV_FILE}, then: systemctl restart ${APP_NAME}"
  fi
  if [ -z "$PAYSTACK_SECRET" ]; then
    warn "Paystack is disabled because PAYSTACK_SECRET_KEY is empty. Set it in ${ENV_FILE} to enable automatic card payments."
  fi
  warn "Upload the real signed APK from Admin → APK manager. The seed v2.5.0 build is a placeholder."
  warn "Railway trial credit is temporary; this VPS installer does not cost a license fee, but the VPS and domain do."
}

main() {
  parse_args "$@"
  is_root
  if [ "$ASSUME_YES" -eq 1 ] || [ ! -t 0 ]; then
    INTERACTIVE=0
  fi
  if [ "$TEST_MODE" -eq 1 ]; then
    SKIP_SMOKE=1
  fi

  # Detect a local checkout beside this script; otherwise the script clones GitHub.
  local script_dir local_root
  script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  local_root="$(cd "${script_dir}/.." && pwd)"
  if [ -z "$SOURCE_DIR" ] && [ -f "${local_root}/package.json" ]; then
    SOURCE_DIR="$local_root"
  fi

  check_os
  [ -f "${APP_DIR}/.env" ] || FIRST_INSTALL=1

  resolve_domain
  resolve_inputs
  install_base_packages
  install_node
  install_caddy
  create_user_and_dirs
  install_app
  write_env
  write_systemd_unit
  write_caddyfile
  install_ntfy
  write_credentials

  if [ "$TEST_MODE" -eq 1 ]; then
    ok "Test mode complete: package, user, app, .env, systemd unit and Caddyfile verified."
    ok "Skipped by design: ufw, systemd start, Caddy reload, HTTPS and live smoke suite."
    return 0
  fi

  configure_firewall
  configure_unattended_upgrades
  start_services
  run_smoke_suite
  wait_health 30 || die "Service health check failed after setup."
  print_summary
}

main "$@"
