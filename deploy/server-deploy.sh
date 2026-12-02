#!/usr/bin/env bash
# Build the daemon image on this machine (linux/amd64) and deploy it to a server.
#
#   just deploy-server                     # HEAD -> soulseekd:local-<sha>
#   just deploy-server --ref develop       # a branch, tag or SHA (committed tree only)
#   just deploy-server --image <ref>       # pull on the server, no build
#   just deploy-server --dry-run
#   just deploy-server --no-wait
#
# The target comes from DSS_HOST (a .deploy.env next to the repo is read when present).
# The server never builds: the image is streamed with `docker save | gzip | ssh docker load`,
# then compose is brought up. Exposure (nginx, mDNS, Tailscale) is deploy/server-host.sh.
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
REF="HEAD"
IMAGE=""
TAG=""
DRY_RUN=0
WAIT=1

say() { printf '  %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
usage() {
    sed -n '2,/^set -euo pipefail$/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'
    exit 0
}

env_value() {
    ssh -o BatchMode=yes "$HOST" "cd ~/$REMOTE_DIR && sed -n 's/^$1=//p' .env | head -1"
}

while (($#)); do
    case "$1" in
    --ref)
        [[ $# -ge 2 ]] || die "--ref needs a value"
        REF="$2"
        shift 2
        ;;
    --image)
        [[ $# -ge 2 ]] || die "--image needs a value"
        IMAGE="$2"
        shift 2
        ;;
    --tag)
        [[ $# -ge 2 ]] || die "--tag needs a value"
        TAG="$2"
        shift 2
        ;;
    --dry-run)
        DRY_RUN=1
        shift
        ;;
    --no-wait)
        WAIT=0
        shift
        ;;
    -h | --help) usage ;;
    *) die "unknown flag '$1' (try --help)" ;;
    esac
done

[[ -n "$IMAGE" && "$REF" != "HEAD" ]] && die "--ref and --image are mutually exclusive"

sha="$(git rev-parse --verify --quiet "$REF^{commit}")" || die "no such ref: $REF"
short="${sha:0:12}"
if [[ -n "$IMAGE" ]]; then
    tag="$IMAGE"
else
    tag="${TAG:-soulseekd:local-$short}"
fi

if ((DRY_RUN)); then
    say "host     $HOST (~/$REMOTE_DIR)"
    say "commit   $sha ($REF)"
    say "image    $tag"
    if [[ -n "$IMAGE" ]]; then
        say "action   pull on $HOST, docker compose up -d"
    else
        say "action   build on this machine, stream to $HOST, docker compose up -d"
    fi
    exit 0
fi

ssh -o BatchMode=yes "$HOST" true || die "cannot ssh to $HOST"
ssh -o BatchMode=yes "$HOST" "test -f ~/$REMOTE_DIR/.env" ||
    die "no ~/$REMOTE_DIR/.env on $HOST — copy deploy/server/.env.example and fill it"
mount="$(env_value DSS_STORAGE_MOUNT)"
if [[ -n "$mount" ]]; then
    ssh -o BatchMode=yes "$HOST" "findmnt -n '$mount' >/dev/null" ||
        die "$mount is not mounted on $HOST"
fi
data_dir="$(env_value DSS_DATA_DIR)"
[[ -n "$data_dir" ]] || die "DSS_DATA_DIR is empty in ~/$REMOTE_DIR/.env"
port="$(env_value DSS_PORT)"
port="${port:-8088}"
server_name="$(env_value DSS_SERVER_NAME)"
tailnet_host="$(env_value DSS_TAILNET_HOST)"
ssh -o BatchMode=yes "$HOST" "sudo docker version >/dev/null" ||
    die "docker is not usable on $HOST"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
say "archiving $REF ($sha)"
git archive "$sha" | tar -x -C "$tmp"

if [[ -n "$IMAGE" ]]; then
    say "pulling $tag on $HOST"
    ssh -o BatchMode=yes "$HOST" "sudo docker pull '$tag'"
else
    say "building $tag for linux/amd64 on this machine"
    docker buildx build --platform linux/amd64 --load \
        -f "$tmp/deploy/Dockerfile" \
        -t "$tag" \
        -t soulseekd:local \
        "$tmp"

    say "streaming $tag to $HOST"
    docker save "$tag" | gzip -1 | ssh -o BatchMode=yes "$HOST" 'gunzip | sudo docker load' >/dev/null
fi

arch="$(ssh -o BatchMode=yes "$HOST" "sudo docker image inspect --format '{{.Architecture}}' '$tag'")"
[[ "$arch" == "amd64" ]] || die "$tag on $HOST is $arch, expected amd64"
say "image on $HOST: $tag ($arch)"

say "syncing compose and host files"
tar -C "$tmp/deploy/server" -cf - . | ssh -o BatchMode=yes "$HOST" \
    "install -d -m 755 ~/$REMOTE_DIR && tar -C ~/$REMOTE_DIR -xf -"

say "pointing compose at $tag"
ssh -o BatchMode=yes "$HOST" "cd ~/$REMOTE_DIR && { grep -v '^SOULSEEK_IMAGE=' .env || true; printf 'SOULSEEK_IMAGE=%s\n' '$tag'; } > .env.new && chmod 600 .env.new && mv .env.new .env"

say "bringing the stack up"
ssh -o BatchMode=yes "$HOST" "cd ~/$REMOTE_DIR && sudo docker compose up -d --remove-orphans"

# A fresh store gets admin/admin from --bootstrap-admin and the app forces the real credentials on the first
# sign-in. Give it a few seconds to write the file; if it still is not there, point at the logs.
for _ in $(seq 1 10); do
    ssh -o BatchMode=yes "$HOST" "sudo test -f '$data_dir/password'" && break
    sleep 1
done
if ! ssh -o BatchMode=yes "$HOST" "sudo test -f '$data_dir/password'"; then
    say "no account file yet — on a fresh store --bootstrap-admin writes admin/admin at first start"
    say "check: ssh $HOST 'cd ~/$REMOTE_DIR && sudo docker compose logs --tail=40 soulseekd'"
    exit 0
fi

if ((WAIT)); then
    say "waiting for /healthz"
    ok=0
    for _ in $(seq 1 90); do
        if ssh -o BatchMode=yes "$HOST" "curl -fsS -m 3 http://127.0.0.1:$port/healthz >/dev/null 2>&1"; then
            ok=1
            break
        fi
        sleep 2
    done
    if ((!ok)); then
        ssh -o BatchMode=yes "$HOST" "cd ~/$REMOTE_DIR && sudo docker compose ps; sudo docker compose logs --tail=40 soulseekd" || true
        die "the daemon did not answer on 127.0.0.1:$port"
    fi
fi

say "deployed:"
ssh -o BatchMode=yes "$HOST" "cd ~/$REMOTE_DIR && sudo docker compose ps"
printf '\n  loopback  http://127.0.0.1:%s/ (on %s)\n' "$port" "$HOST"
if [[ -n "$server_name" ]]; then
    printf '  LAN       http://%s/ (after just deploy-server-host)\n' "$server_name"
fi
if [[ -n "$tailnet_host" ]]; then
    printf '  tailnet   https://%s/ (after just deploy-server-host)\n' "$tailnet_host"
fi
printf '\n'
