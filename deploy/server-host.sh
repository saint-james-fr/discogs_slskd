#!/usr/bin/env bash
# One-time exposure for a server deployment: LAN nginx vhost, mDNS, Tailscale Service.
#
# The host's .env is the only place the LAN address, names and port live:
#   DSS_LAN_IP, DSS_SERVER_NAME, DSS_PORT, DSS_TAILNET_SERVICE, DSS_TAILNET_HOST
#
# The templates are rendered here and installed on the host; nothing machine-specific is
# in the repository.
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ -f .deploy.env ]]; then
    set -a
    # shellcheck source=/dev/null
    . ./.deploy.env
    set +a
fi

HOST="${DSS_HOST:?set DSS_HOST in .deploy.env or the environment}"
REMOTE_DIR="${DSS_REMOTE_DIR:-soulseekd}"

say() { printf '  %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

env_value() {
    ssh -o BatchMode=yes "$HOST" "cd ~/$REMOTE_DIR && sed -n 's/^$1=//p' .env | head -1"
}

ssh -o BatchMode=yes "$HOST" true || die "cannot ssh to $HOST"
ssh -o BatchMode=yes "$HOST" "test -f ~/$REMOTE_DIR/.env" ||
    die "no ~/$REMOTE_DIR/.env on $HOST — copy deploy/server/.env.example and fill it"

LAN_IP="$(env_value DSS_LAN_IP)"
SERVER_NAME="$(env_value DSS_SERVER_NAME)"
SERVICE="$(env_value DSS_TAILNET_SERVICE)"
TAILNET_HOST="$(env_value DSS_TAILNET_HOST)"
PORT="$(env_value DSS_PORT)"
PORT="${PORT:-8088}"
DATA_DIR="$(env_value DSS_DATA_DIR)"

[[ -n "$LAN_IP" && -n "$SERVER_NAME" ]] || die "DSS_LAN_IP / DSS_SERVER_NAME are empty in ~/$REMOTE_DIR/.env"
[[ -n "$SERVICE" && -n "$TAILNET_HOST" ]] || die "DSS_TAILNET_SERVICE / DSS_TAILNET_HOST are empty in ~/$REMOTE_DIR/.env"
[[ -n "$DATA_DIR" ]] || die "DSS_DATA_DIR is empty in ~/$REMOTE_DIR/.env"

ssh -o BatchMode=yes "$HOST" "curl -fsS -m 2 http://127.0.0.1:$PORT/healthz >/dev/null" ||
    die "the daemon is not answering on 127.0.0.1:$PORT on $HOST"

if ssh -o BatchMode=yes "$HOST" "sudo test -f '$DATA_DIR/password' && sudo grep -q '\"default\": true' '$DATA_DIR/password'"; then
    say "first run: sign in as admin/admin; the app forces a new username and password before it loads"
fi

say "rendering and installing the LAN vhost"
ssh -o BatchMode=yes "$HOST" "cd ~/$REMOTE_DIR && sed \
    -e 's|__LAN_IP__|$LAN_IP|g' \
    -e 's|__SERVER_NAME__|$SERVER_NAME|g' \
    -e 's|__APP_PORT__|$PORT|g' \
    nginx.conf.template | sudo tee /etc/nginx/sites-enabled/soulseekd.conf >/dev/null"
ssh -o BatchMode=yes "$HOST" 'sudo nginx -t && sudo systemctl reload nginx'

say "rendering and installing the mDNS publisher"
ssh -o BatchMode=yes "$HOST" "cd ~/$REMOTE_DIR && sed \
    -e 's|__LAN_IP__|$LAN_IP|g' \
    -e 's|__SERVER_NAME__|$SERVER_NAME|g' \
    soulseekd-mdns.service.template | sudo tee /etc/systemd/system/soulseekd-mdns.service >/dev/null"
ssh -o BatchMode=yes "$HOST" 'sudo systemctl daemon-reload && sudo systemctl enable --now soulseekd-mdns.service'

say "advertising $SERVICE"
ssh -o BatchMode=yes "$HOST" "sudo tailscale serve --service=$SERVICE --https=443 http://127.0.0.1:$PORT"
ssh -o BatchMode=yes "$HOST" "sudo tailscale serve status | grep -A1 -F '$TAILNET_HOST' || true"

say "verify from another machine:"
printf '  LAN      http://%s/\n' "$SERVER_NAME"
printf '  tailnet  https://%s/\n' "$TAILNET_HOST"
printf '  mDNS     %s\n' "$(getent hosts "$SERVER_NAME" 2>/dev/null || echo 'not resolved from here')"
printf '  LAN curl %s\n' "$(curl -sSI --max-time 5 "http://$SERVER_NAME/" 2>/dev/null | head -1 || echo 'not reachable from here')"
printf '  tailnet  %s\n' "$(curl -sSI --max-time 20 "https://$TAILNET_HOST/" 2>/dev/null | head -1 || echo 'no answer yet — a new Service can take ~35 s for its cert')"
