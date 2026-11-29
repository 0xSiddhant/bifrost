#!/usr/bin/env bash
# Deploy the published standalone site on the machine that serves it: pull the
# image from GitHub Container Registry, replace the running container with the
# same locked-down `docker run` the site has always used, wait until nginx
# answers, and put the previous container back if it never does.
#
# It needs Docker and nothing else, not even a checkout of this repo. Run it on
# the server after a release (.github/workflows/publish-image.yml pushes the
# image; nothing deploys it for you):
#
#   bash scripts/deploy-standalone.sh             # the newest release (latest)
#   bash scripts/deploy-standalone.sh 2.3.0       # one release
#
# See docs/standalone.md, "Deploy a published image". Settings, as environment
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
# one); 2 not deployed and the previous one did not come back either; 129, 130
# or 143 cut short by a hang-up, Ctrl-C or kill, with the previous container
# started again. scripts/deploy-standalone-smoke.sh checks every one of these.
set -euo pipefail

NAME="${BIFROST_CONTAINER:-bifrost-standalone}"
PORT="${BIFROST_HOST_PORT:-8003}"
IMAGE="${BIFROST_IMAGE:-ghcr.io/0xsiddhant/bifrost-standalone}"
OLD="${NAME}-previous"

# How far this run has got, for the exit trap: "" nothing to undo; "stopped"
# the old container is stopped under its own name; "renamed" it is stopped as
# $OLD while the new one starts.
STAGE=""

fail() {
  echo "deploy: $1" >&2
  exit "${2:-1}"
}

# A container of that name. `docker container inspect`, never a bare `docker
# inspect`, which also finds an image: `bifrost-standalone:latest`, the tag a
# hand-run or `./bifrost docker up standalone` build uses, would pass for one.
exists() {
  docker container inspect "$1" >/dev/null 2>&1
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
  for _ in $(seq 1 30); do
    [ "$(docker container inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" = true ] || return 1
    docker exec "$NAME" wget -q -O /dev/null http://127.0.0.1:8080/ 2>/dev/null && return 0
    sleep 1
  done
  return 1
}

# Puts the stopped previous container back under $NAME and waits for it.
restore_previous() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  docker rename "$OLD" "$NAME" && docker start "$NAME" >/dev/null && ready
}

# Cut short (Ctrl-C, a dropped ssh session, a docker command that failed):
# undo what this run stopped, so the site is never left down by it. Signals and
# a closed terminal are ignored from here on, so the clean-up itself finishes.
on_exit() {
  local status=$?
  trap '' PIPE INT TERM HUP
  case "$STAGE" in
    stopped)
      echo "deploy: cut short; starting the old container again" >&2 || true
      docker start "$NAME" >/dev/null 2>&1 || true
      ;;
    renamed)
      echo "deploy: cut short; putting the previous container back" >&2 || true
      restore_previous >/dev/null 2>&1 ||
        echo "deploy: the previous container did not come back; the site is down" >&2 || true
      ;;
  esac
  exit "$status"
}

# The image the previous deployment ran, once nothing runs it: only when every
# tag it has is one of $IMAGE's, or it has none left (a newer pull of the same
# tag took it). An image built on this machine by hand is never removed.
prune_image() {
  local id="$1" tags tag
  tags="$(docker image inspect -f '{{range .RepoTags}}{{println .}}{{end}}' "$id" 2>/dev/null)" || return 0
  while IFS= read -r tag; do
    [ -z "$tag" ] || [[ "$tag" == "${IMAGE}:"* ]] || return 0
  done <<<"$tags"
  if [ -n "${tags//[[:space:]]/}" ]; then
    # By its tags: removing the last one deletes the image. One tag per line,
    # and a tag holds no spaces, so word splitting is what is wanted here.
    # shellcheck disable=SC2086
    docker image rm $tags >/dev/null 2>&1 || true
  else
    docker image rm "$id" >/dev/null 2>&1 || true
  fi
}

# Everything is in one function, called on the last line: when this file is
# piped to `bash -s`, bash reads the whole function before running any of it,
# so nothing a command below does to stdin can swallow the rest of the script.
main() {
  local tag="${1:-latest}" ref new_id previous_id=""

  [[ "$tag" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]] || fail "not a valid image tag: $tag"
  if ! [[ "$PORT" =~ ^[0-9]{1,5}$ ]] || ((10#$PORT < 1 || 10#$PORT > 65535)); then
    fail "BIFROST_HOST_PORT must be a port, 1-65535: $PORT"
  fi
  PORT=$((10#$PORT))
  command -v docker >/dev/null || fail "docker is not installed on this machine"
  ref="${IMAGE}:${tag}"

  trap on_exit EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM

  # A run killed outright (no trap runs on SIGKILL or a power cut) can have left
  # the last deployment stopped as $OLD. If the container under $NAME answers,
  # that run had finished and $OLD is spare; if not, $OLD is the one that worked.
  if exists "$OLD"; then
    if exists "$NAME" && ready; then
      docker rm -f "$OLD" >/dev/null
    else
      echo "deploy: an earlier run was cut short; putting its previous container back first" >&2
      restore_previous || echo "deploy: that container does not answer either; deploying anyway" >&2
    fi
  fi

  echo "deploy: pulling $ref"
  docker pull "$ref" || fail "could not pull $ref (a private package needs \`docker login ghcr.io\`); the running container is untouched"
  new_id="$(docker image inspect -f '{{.Id}}' "$ref")"

  # The running container is stopped and renamed, not deleted: if the new one
  # does not come up, that very container (its image, its port) starts again,
  # whatever it was run with, such as a hand-run one on another port.
  if exists "$NAME"; then
    previous_id="$(docker container inspect -f '{{.Image}}' "$NAME")"
    STAGE=stopped
    docker stop "$NAME" >/dev/null
    docker rename "$NAME" "$OLD"
    STAGE=renamed
  fi

  echo "deploy: starting $ref on 127.0.0.1:${PORT}"
  if start "$ref" && ready; then
    STAGE=""
    docker rm -f "$OLD" >/dev/null 2>&1 || true
    [ -z "$previous_id" ] || [ "$previous_id" = "$new_id" ] || prune_image "$previous_id"
    echo "deploy: up. $(docker ps --filter "name=^${NAME}\$" --format '{{.Names}} {{.Image}} {{.Ports}}')"
    return 0
  fi

  echo "deploy: $ref did not come up. Its log:" >&2
  docker logs --tail 30 "$NAME" >&2 || true
  if [ "$STAGE" != renamed ]; then
    docker rm -f "$NAME" >/dev/null 2>&1 || true
    fail "there was no previous deployment to put back; the site is down" 2
  fi
  STAGE=""
  echo "deploy: starting the previous container again" >&2
  restore_previous && fail "rolled back to the previous deployment; $ref was not deployed"
  fail "the previous container did not come back either; the site is down" 2
}

main "$@"
