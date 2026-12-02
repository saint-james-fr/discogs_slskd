#!/usr/bin/env bash
# One-time backup wiring: script + systemd units on the server.
#
# Needs /etc/soulseekd-backup/env first (0700 dir, 0600 file, root) with the scoped IAM
# user's keys and the host data path. This script stages everything and enables the timer
# only when that file exists; rerun it after you create the file.
#
#   sudo install -d -m 700 /etc/soulseekd-backup
#   sudo install -m 600 ~/soulseekd/soulseekd-backup.env.example /etc/soulseekd-backup/env
#   sudoedit /etc/soulseekd-backup/env
#   just deploy-server-backup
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

ssh -o BatchMode=yes "$HOST" true || die "cannot ssh to $HOST"

say "installing the backup script and units"
ssh -o BatchMode=yes "$HOST" "sudo install -m 755 ~/$REMOTE_DIR/soulseekd-backup.sh /usr/local/bin/soulseekd-backup"
ssh -o BatchMode=yes "$HOST" "sudo install -m 644 ~/$REMOTE_DIR/soulseekd-backup.service /etc/systemd/system/soulseekd-backup.service"
ssh -o BatchMode=yes "$HOST" "sudo install -m 644 ~/$REMOTE_DIR/soulseekd-backup.timer /etc/systemd/system/soulseekd-backup.timer"
ssh -o BatchMode=yes "$HOST" 'sudo systemctl daemon-reload'

if ! ssh -o BatchMode=yes "$HOST" 'sudo test -f /etc/soulseekd-backup/env'; then
    say "no /etc/soulseekd-backup/env yet — timer NOT enabled"
    cat <<'EOF'

  Create it first (root, 0600), then rerun `just deploy-server-backup`:

    sudo install -d -m 700 /etc/soulseekd-backup
    sudo install -m 600 ~/soulseekd/soulseekd-backup.env.example /etc/soulseekd-backup/env
    sudoedit /etc/soulseekd-backup/env

  Required keys (from an IAM user scoped to the bucket prefix):
    AWS_ACCESS_KEY_ID=...
    AWS_SECRET_ACCESS_KEY=...
    AWS_DEFAULT_REGION=...
    BACKUP_BUCKET=...
    DSS_DATA_DIR=...
    MIN_BACKUP_BYTES=100000

EOF
    exit 0
fi

say "enabling the six-hourly timer"
ssh -o BatchMode=yes "$HOST" 'sudo systemctl enable --now soulseekd-backup.timer'

say "running one backup now"
ssh -o BatchMode=yes "$HOST" 'sudo systemctl start soulseekd-backup.service && sudo systemctl status soulseekd-backup.service --no-pager'

say "timers:"
ssh -o BatchMode=yes "$HOST" 'systemctl list-timers --all soulseekd-backup.timer --no-pager || true'
