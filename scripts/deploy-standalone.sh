#!/usr/bin/env bash
# Deploy the published standalone site on the machine that serves it: pull the
# image from GitHub Container Registry, replace the running container with the
# same locked-down `docker run` the site has always used, wait until nginx
# answers, and put the previous container back if it never does.
#
# It needs Docker and nothing else, not even a checkout of this repo, so it can
# be piped to a server:
#
#   bash scripts/deploy-standalone.sh             # the newest release (latest)
#   bash scripts/deploy-standalone.sh 2.3.0       # one release
#   ssh me@server 'bash -s -- 2.3.0' < scripts/deploy-standalone.sh
#
# .github/workflows/publish-image.yml runs it over ssh after every release
# (docs/standalone.md, "Deploy a published image"). Settings, as environment
# variables:
#
#   BIFROST_HOST_PORT   the loopback port the host's nginx proxies to (8003)
#   BIFROST_CONTAINER   the container's name (bifrost-standalone)
#   BIFROST_IMAGE       the image, without a tag (ghcr.io/0xsiddhant/bifrost-standalone)
#
# A private package needs `docker login ghcr.io` on this machine once, with a
# token that has read:packages.
#
# Exit status: 0 deployed; 1 not deployed (a failed pull leaves the running
# container alone; a container that did not come up is replaced by the previous
# one); 2 not deployed and the previous one did not come back either.
set -euo pipefail

NAME="${BIFROST_CONTAINER:-bifrost-standalone}"
PORT="${BIFROST_HOST_PORT:-8003}"
IMAGE="${BIFROST_IMAGE:-ghcr.io/0xsiddhant/bifrost-standalone}"

fail() {
  echo "deploy: $*" >&2
  exit "${2:-1}"
}

# The container the site runs as: read-only, no capabilities, and published on
# loopback only, so nothing but the host's nginx can reach it.
start() {
  docker run -d --name "$NAME" --restart unless-stopped \
    --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
    -p "127.0.0.1:${PORT}:8080" "$1" >/dev/null
}

# The image's own healthcheck reports only after its 30 s interval, so ask
# nginx directly (busybox wget ships in the image, as its healthcheck uses it).
ready() {
  local i
  for i in $(seq 1 30); do
    [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" = true ] || return 1
    docker exec "$NAME" wget -q -O /dev/null http://127.0.0.1:8080/ 2>/dev/null && return 0
    sleep 1
  done
  return 1
}

# Everything is in one function, called on the last line: when this file is
# piped to `bash -s`, bash reads the whole function before running any of it,
# so nothing a command below does to stdin can swallow the rest of the script.
main() {
  local tag="${1:-latest}" ref old="${NAME}-previous" had_previous=false

  [[ "$tag" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]] || fail "not a valid image tag: $tag"
  [[ "$PORT" =~ ^[0-9]{1,5}$ ]] || fail "BIFROST_HOST_PORT is not a port: $PORT"
  command -v docker >/dev/null || fail "docker is not installed on this machine"
  ref="${IMAGE}:${tag}"

  echo "deploy: pulling $ref"
  docker pull "$ref" || fail "could not pull $ref (a private package needs \`docker login ghcr.io\`); the running container is untouched"

  # The running container is stopped and renamed, not deleted: if the new one
  # does not come up, that very container (its image, its port) starts again,
  # whatever it was run with, such as a hand-run one on another port.
  docker rm -f "$old" >/dev/null 2>&1 || true
  if docker inspect "$NAME" >/dev/null 2>&1; then
    had_previous=true
    docker stop "$NAME" >/dev/null
    docker rename "$NAME" "$old"
  fi

  echo "deploy: starting $ref on 127.0.0.1:${PORT}"
  if start "$ref" && ready; then
    docker rm -f "$old" >/dev/null 2>&1 || true
    echo "deploy: up. $(docker ps --filter "name=^${NAME}\$" --format '{{.Names}} {{.Image}} {{.Ports}}')"
    return 0
  fi

  echo "deploy: $ref did not come up. Its log:" >&2
  docker logs --tail 30 "$NAME" >&2 || true
  docker rm -f "$NAME" >/dev/null 2>&1 || true

  $had_previous || fail "there was no previous deployment to put back; the site is down" 2
  echo "deploy: starting the previous container again" >&2
  docker rename "$old" "$NAME"
  if docker start "$NAME" >/dev/null && ready; then
    fail "rolled back to the previous deployment; $ref was not deployed"
  fi
  fail "the previous container did not come back either; the site is down" 2
}

main "$@"
