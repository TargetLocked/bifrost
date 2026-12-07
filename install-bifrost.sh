#!/usr/bin/env bash
#
# install-bifrost.sh — install this fork's bifrost-http from its GitHub
# releases and, optionally, run it as a systemd system service.
#
#   curl -fsSL https://raw.githubusercontent.com/TargetLocked/bifrost/build/install-bifrost.sh \
#     | sudo bash -s -- --service
#
# FHS layout:
#   /usr/local/bin/bifrost-http           binary (locally installed, not distro-managed)
#   /etc/bifrost/bifrost.env              configuration
#   /var/lib/bifrost/                     variable state (app-dir)
#   /etc/systemd/system/bifrost.service   unit file (local admin override tree)
#
# Release assets, as .github/workflows/fork-build.yml publishes them:
#   <releases>/download/<tag>/bifrost-http-linux-<arch>          static binary
#   <releases>/download/<tag>/bifrost-http-linux-<arch>.sha256   "<sha256>  <asset>"
#
set -euo pipefail

REPO="${BIFROST_REPO:-TargetLocked/bifrost}"
RELEASES_URL="${BIFROST_RELEASES_URL:-https://github.com/${REPO}/releases}"
VERSION="${BIFROST_VERSION:-latest}"

BIN_DIR="/usr/local/bin"
CONF_DIR="/etc/bifrost"
STATE_DIR="/var/lib/bifrost"
UNIT_PATH="/etc/systemd/system/bifrost.service"
SERVICE_USER="bifrost"
BINARY="bifrost-http"

# Same tag shape the upstream npx launcher accepts: v1.2.3 or v1.2.3-suffix.
TAG_PATTERN='^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$'

DO_SERVICE=0
DO_UNINSTALL=0
DO_PURGE=0

# Must be a global: the EXIT trap fires after install_binary() has returned,
# so a function-local would be out of scope by then (and unbound under set -u).
WORK_DIR=""

cleanup() {
  [ -n "$WORK_DIR" ] && [ -d "$WORK_DIR" ] && rm -rf "$WORK_DIR"
  return 0
}
trap cleanup EXIT

die() { printf '\033[31m✗\033[0m %s\n' "$*" >&2; exit 1; }
info() { printf '\033[36m›\033[0m %s\n' "$*"; }
ok() { printf '\033[32m✓\033[0m %s\n' "$*"; }

usage() {
  cat <<'EOF'
Usage: install-bifrost.sh [OPTIONS]

Installs bifrost-http from the fork's GitHub releases to /usr/local/bin.
Running it again upgrades the binary and restarts the service if it runs.

Options:
  --version TAG   install release TAG (e.g. v2.8.0-fork) instead of the latest
  --service       also create a bifrost system user, config and state
                  directories, and a systemd unit; then enable and start it
  --uninstall     stop and remove the service and the binary (keeps state)
  --purge         with --uninstall, also remove /etc/bifrost and /var/lib/bifrost
  -h, --help      show this help

Environment:
  BIFROST_VERSION        same as --version
  BIFROST_REPO           GitHub owner/repo to install from (default TargetLocked/bifrost)
  BIFROST_RELEASES_URL   override the releases base URL (default https://github.com/<repo>/releases)
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --version)   [ $# -ge 2 ] || die "--version needs a value"; VERSION="$2"; shift ;;
    --version=*) VERSION="${1#--version=}" ;;
    --service)   DO_SERVICE=1 ;;
    --uninstall) DO_UNINSTALL=1 ;;
    --purge)     DO_PURGE=1 ;;
    -h|--help)   usage; exit 0 ;;
    *)           usage >&2; die "unknown argument: $1" ;;
  esac
  shift
done

if [ "$DO_PURGE" -eq 1 ] && [ "$DO_UNINSTALL" -eq 0 ]; then
  die "--purge only works together with --uninstall"
fi
if [ "$DO_UNINSTALL" -eq 1 ] && [ "$DO_SERVICE" -eq 1 ]; then
  die "--service and --uninstall cannot be combined"
fi

need_root() {
  [ "$(id -u)" -eq 0 ] || die "this needs root — re-run with sudo"
}

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "required command not found: $1"
}

valid_tag() {
  printf '%s' "$1" | grep -Eq "$TAG_PATTERN"
}

# ---------------------------------------------------------------- platform ---

# The fork only builds static Linux binaries for amd64 and arm64.
detect_platform() {
  local os arch
  os="$(uname -s)"
  arch="$(uname -m)"

  [ "$os" = "Linux" ] || die "unsupported OS: $os (the fork publishes Linux binaries only)"

  case "$arch" in
    x86_64|amd64)  ARCH="amd64" ;;
    aarch64|arm64) ARCH="arm64" ;;
    *)             die "unsupported architecture: $arch (the fork publishes amd64 and arm64)" ;;
  esac
  ASSET="${BINARY}-linux-${ARCH}"
}

# ----------------------------------------------------------------- version ---

# Resolves "latest" through the releases/latest redirect: no API token and no
# API rate limit. The resolved tag goes into a URL, so it is validated first.
resolve_version() {
  local tag
  if [ "$VERSION" = "latest" ]; then
    tag="$(curl -fsSLI --max-time 30 -o /dev/null -w '%{url_effective}' "${RELEASES_URL}/latest")" \
      || die "could not reach ${RELEASES_URL}/latest"
    tag="${tag%/}"
    tag="${tag##*/}"
    valid_tag "$tag" || die "could not resolve the latest release from ${RELEASES_URL} (got '${tag}')"
  else
    tag="$VERSION"
    valid_tag "$tag" || die "invalid version '${tag}': use 'latest' or a tag like v2.8.0-fork"
  fi
  printf '%s' "$tag"
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | cut -d' ' -f1
  else
    die "required command not found: sha256sum (or shasum)"
  fi
}

# ----------------------------------------------------------------- install ---

install_binary() {
  need_root
  need_cmd curl
  detect_platform

  local version url expected actual
  version="$(resolve_version)"
  url="${RELEASES_URL}/download/${version}/${ASSET}"

  info "release ${version} (linux/${ARCH})"

  WORK_DIR="$(mktemp -d)"

  if ! curl -fsSL --max-time 30 -o "${WORK_DIR}/${ASSET}.sha256" "${url}.sha256"; then
    die "release ${version} not found, or it has no ${ASSET}.sha256 — refusing to install an unverified binary"
  fi
  expected="$(cut -d' ' -f1 <"${WORK_DIR}/${ASSET}.sha256" | tr 'A-F' 'a-f')"
  printf '%s' "$expected" | grep -Eq '^[0-9a-f]{64}$' \
    || die "could not parse ${ASSET}.sha256"

  info "downloading ${url}"
  curl -fL --progress-bar --max-time 600 -o "${WORK_DIR}/${ASSET}" "$url" \
    || die "download failed (does release ${version} exist?)"

  actual="$(sha256_of "${WORK_DIR}/${ASSET}")"
  if [ "$actual" != "$expected" ]; then
    die "checksum mismatch for ${ASSET}: expected ${expected}, got ${actual}"
  fi
  ok "checksum verified"

  # install(1) writes a new file and renames it into place, so a running
  # service keeps its old binary until it is restarted.
  install -d -m 0755 "$BIN_DIR"
  install -m 0755 "${WORK_DIR}/${ASSET}" "${BIN_DIR}/${BINARY}"
  ok "installed ${BIN_DIR}/${BINARY} (${version})"
}

# ------------------------------------------------------------------ service ---

service_active() {
  command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ] \
    && systemctl is-active --quiet bifrost.service
}

setup_service() {
  need_cmd systemctl
  [ -d /run/systemd/system ] || die "systemd is not the active init system"

  if ! id -u "$SERVICE_USER" >/dev/null 2>&1; then
    local nologin=/usr/sbin/nologin
    [ -x "$nologin" ] || nologin=/sbin/nologin
    useradd --system --no-create-home --shell "$nologin" \
            --home-dir "$STATE_DIR" "$SERVICE_USER"
    ok "created system user ${SERVICE_USER}"
  fi

  install -d -m 0755 "$CONF_DIR"
  install -d -m 0750 -o "$SERVICE_USER" -g "$SERVICE_USER" "$STATE_DIR"

  if [ ! -f "${CONF_DIR}/bifrost.env" ]; then
    cat >"${CONF_DIR}/bifrost.env" <<'EOF'
# Arguments passed to bifrost-http. Word-split by systemd, so keep it simple.
# Known flags: -host -port -log-level -log-style
# -app-dir is set by the unit and should not be repeated here.
BIFROST_ARGS=-host 127.0.0.1 -port 8080 -log-level info
EOF
    chmod 0640 "${CONF_DIR}/bifrost.env"
    chown root:"$SERVICE_USER" "${CONF_DIR}/bifrost.env"
    ok "wrote ${CONF_DIR}/bifrost.env"
  else
    info "kept existing ${CONF_DIR}/bifrost.env"
  fi

  cat >"$UNIT_PATH" <<EOF
[Unit]
Description=Bifrost AI Gateway (${REPO})
Documentation=https://github.com/${REPO}
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${SERVICE_USER}
Group=${SERVICE_USER}
EnvironmentFile=-${CONF_DIR}/bifrost.env
ExecStart=${BIN_DIR}/${BINARY} -app-dir ${STATE_DIR} \$BIFROST_ARGS
Restart=on-failure
RestartSec=5s

StateDirectory=bifrost
StateDirectoryMode=0750
WorkingDirectory=${STATE_DIR}

# Hardening. Loosen these if the gateway needs wider access.
NoNewPrivileges=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectSystem=strict
ProtectHome=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
CapabilityBoundingSet=
AmbientCapabilities=
SystemCallFilter=@system-service
SystemCallErrorNumber=EPERM

[Install]
WantedBy=multi-user.target
EOF
  chmod 0644 "$UNIT_PATH"
  ok "wrote ${UNIT_PATH}"

  systemctl daemon-reload
  systemctl enable bifrost.service >/dev/null
  # restart, not start: on an upgrade the service is already running the old binary.
  systemctl restart bifrost.service
  ok "bifrost.service enabled and (re)started"

  printf '\n'
  info "status:  systemctl status bifrost"
  info "logs:    journalctl -u bifrost -f"
  info "config:  ${CONF_DIR}/bifrost.env  (systemctl restart bifrost after edits)"
}

uninstall() {
  need_root

  if command -v systemctl >/dev/null 2>&1 && [ -f "$UNIT_PATH" ]; then
    systemctl disable --now bifrost.service 2>/dev/null || true
    rm -f "$UNIT_PATH"
    systemctl daemon-reload
    systemctl reset-failed bifrost.service 2>/dev/null || true
    ok "removed bifrost.service"
  fi

  rm -f "${BIN_DIR}/${BINARY}"
  ok "removed ${BIN_DIR}/${BINARY}"

  if [ "$DO_PURGE" -eq 1 ]; then
    rm -rf "$CONF_DIR" "$STATE_DIR"
    if id -u "$SERVICE_USER" >/dev/null 2>&1; then
      userdel "$SERVICE_USER" 2>/dev/null || true
    fi
    ok "purged config, state and the ${SERVICE_USER} user"
  else
    info "kept ${CONF_DIR} and ${STATE_DIR} — pass --purge to remove them"
  fi
}

# --------------------------------------------------------------------- main ---

if [ "$DO_UNINSTALL" -eq 1 ]; then
  uninstall
  exit 0
fi

install_binary

if [ "$DO_SERVICE" -eq 1 ]; then
  setup_service
elif service_active; then
  systemctl restart bifrost.service
  ok "restarted bifrost.service on the new binary"
else
  info "run '${BINARY} -app-dir <dir>' to start, or re-run with --service"
fi
