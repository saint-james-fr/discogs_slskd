#!/usr/bin/env bash
# The container smoke: the exact artifact people deploy, exercised the way they will.
#
# Builds the image (unless IMAGE names one), sets a password through `docker run`, serves it, logs in, opens the
# notice stream, restarts the container and checks the password survived. That last step is the one that catches a
# secret store that only lives in the process.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
image="${IMAGE:-darksoulseek:smoke}"
port="${PORT:-18080}"
volume="darksoulseek-smoke-data"
container="darksoulseek-smoke"
password="smoke-password-not-a-real-one"
# `passwd` without `--username` creates the `admin` account; `/login` wants both fields.
account="admin"
cookie="$(mktemp)"
events="$(mktemp)"
trap 'rm -f "$cookie" "$events"' EXIT

cleanup() {
    docker rm -f "$container" >/dev/null 2>&1 || true
    docker volume rm "$volume" >/dev/null 2>&1 || true
}
trap cleanup EXIT

say() { printf '  %s\n' "$*"; }

if [[ -z "${IMAGE:-}" ]]; then
    say "building $image (linux/amd64; runs under emulation on an arm64 host)"
    docker build -q --platform linux/amd64 -f "$here/deploy/Dockerfile" -t "$image" "$here" >/dev/null
fi

cleanup
docker volume create "$volume" >/dev/null

say "setting the password through the image's own CLI"
printf '%s\n' "$password" | docker run --rm -i --user 1000:1000 -v "$volume:/data" "$image" \
    passwd --data-dir /data >/dev/null

say "starting the daemon"
docker run -d --name "$container" --user 1000:1000 \
    -p "127.0.0.1:$port:6767" -v "$volume:/data" "$image" >/dev/null

say "waiting for health"
for _ in $(seq 1 60); do
    if docker exec "$container" darksoulseekd health --data-dir /data >/dev/null 2>&1; then
        break
    fi
    sleep 1
done
docker exec "$container" darksoulseekd health --data-dir /data >/dev/null

say "the SPA is served"
curl -fsS "http://127.0.0.1:$port/" | grep -qi '<!doctype html'

say "a command is refused without a session"
[[ "$(curl -s -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:$port/api/get_settings")" == "401" ]]

say "the login is refused with the wrong password"
[[ "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' \
    -d "{\"username\":\"$account\",\"password\":\"wrong\"}" "http://127.0.0.1:$port/login")" == "401" ]]

say "the login works"
[[ "$(curl -s -c "$cookie" -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' \
    -d "{\"username\":\"$account\",\"password\":\"$password\"}" "http://127.0.0.1:$port/login")" == "204" ]]
[[ "$(curl -s -b "$cookie" -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:$port/api/get_settings")" == "200" ]]

say "the notice stream opens with invalidate_all"
curl -sN -b "$cookie" --max-time 2 "http://127.0.0.1:$port/events" >"$events" || true
grep -q 'invalidate_all' "$events"

say "restarting the container"
docker restart "$container" >/dev/null
for _ in $(seq 1 60); do
    if docker exec "$container" darksoulseekd health --data-dir /data >/dev/null 2>&1; then
        break
    fi
    sleep 1
done

say "the session died with the process, the password did not"
[[ "$(curl -s -b "$cookie" -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:$port/api/get_settings")" == "401" ]]
[[ "$(curl -s -c "$cookie" -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' \
    -d "{\"username\":\"$account\",\"password\":\"$password\"}" "http://127.0.0.1:$port/login")" == "204" ]]
[[ "$(curl -s -b "$cookie" -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:$port/api/get_statistics")" == "200" ]]

say "ok: login, SSE and restart survival on $image"
