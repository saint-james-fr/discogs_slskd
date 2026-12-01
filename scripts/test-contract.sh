#!/usr/bin/env bash
# The slskd contract suite against the pinned slskd in Docker, logged out (no Soulseek account): the same cases
# the fast suite runs against FakeSlskd. Nightly (.github/workflows/slskd-contract.yml) and in `just verify-release`,
# not in `just check`.
#
# GUARDED. It pulls and runs a Docker image, so it is not something a stray recipe should start. Set
# DSS_ALLOW_NETWORK_TESTS=1 to run it deliberately; without that it refuses, which is the point — there was a window
# where the user had asked for no network tests at all and a gate could otherwise have started one.
set -euo pipefail

if [[ "${DSS_ALLOW_NETWORK_TESTS:-}" != "1" ]]; then
  echo "refused: this suite runs Docker and talks to an slskd." >&2
  echo "         set DSS_ALLOW_NETWORK_TESTS=1 to run it on purpose." >&2
  exit 3
fi

# One pin for the sidecar and the contract suite.
version=$(sed -n 's/^version="\(.*\)"$/\1/p' "$(dirname "$0")/fetch-slskd.sh")
image="slskd/slskd:${version}"
name="dss-slskd-contract-$$"
port="${DSS_SLSKD_CONTRACT_PORT:-5631}"
key="contract-$(openssl rand -hex 16)"

docker pull --quiet "$image" >/dev/null
# The API inside the container listens on every interface; Docker publishes it on loopback only.
docker run --detach --rm --name "$name" \
  --publish "127.0.0.1:${port}:5030" \
  --env SLSKD_NO_HTTPS=true \
  --env SLSKD_API_KEY="$key" \
  --env SLSKD_NO_VERSION_CHECK=true \
  --env SLSKD_REMOTE_FILE_MANAGEMENT=false \
  "$image" >/dev/null
trap 'docker rm --force "$name" >/dev/null 2>&1 || true' EXIT

url="http://127.0.0.1:${port}"
for _ in $(seq 1 120); do
  if curl --silent --fail --output /dev/null --header "X-API-Key: ${key}" "${url}/api/v0/server"; then
    break
  fi
  sleep 0.5
done
curl --silent --fail --output /dev/null --header "X-API-Key: ${key}" "${url}/api/v0/server" || {
  echo "slskd ${version} did not answer on ${url}" >&2
  docker logs "$name" 2>&1 | tail -20 >&2
  exit 1
}

DSS_SLSKD_CONTRACT_URL="$url" DSS_SLSKD_CONTRACT_KEY="$key" \
  cargo nextest run -p dss-core --test slskd_contract --run-ignored all --no-tests=fail
