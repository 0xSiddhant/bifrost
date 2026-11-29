#!/usr/bin/env bash
# Checks scripts/deploy-standalone.sh against real Docker: a registry of its
# own on loopback stands in for GHCR, and the standalone image is the release.
# It runs every path the script promises: a first deploy, a redeploy that
# prunes the old image, a bad image rolled back (also to a hand-run container
# on another port), a run cut short by a signal, a run killed outright, a
# failed pull, bad input, and a same-named image that is not a container.
#
#   scripts/deploy-standalone-smoke.sh [image]     (default: bifrost-standalone:ci)
#
# Its containers, images and ports are its own (deploy-smoke-<pid>-*), so it
# never touches a real deployment. Needs Docker, curl and the registry:2 image.
set -euo pipefail

GOOD="${1:-bifrost-standalone:ci}"
DEPLOY="$(cd "$(dirname "$0")" && pwd)/deploy-standalone.sh"
RUN="deploy-smoke-$$"
REGISTRY_PORT="${SMOKE_REGISTRY_PORT:-15000}"
SITE_PORT="${SMOKE_PORT:-18093}"
HAND_PORT="${SMOKE_HAND_PORT:-18092}"
REPO="localhost:${REGISTRY_PORT}/${RUN}"
SITE="${RUN}-site"
HAND_IMAGE="${RUN}-hand:latest"

export BIFROST_IMAGE="$REPO" BIFROST_CONTAINER="$SITE" BIFROST_HOST_PORT="$SITE_PORT"

fail() {
  echo "deploy smoke: FAIL — $*" >&2
  docker ps -a --filter "name=${RUN}" >&2 || true
  exit 1
}
cleanup() {
  docker ps -aq --filter "name=${RUN}" | xargs -r docker rm -f >/dev/null 2>&1 || true
  docker image ls --format '{{.Repository}}:{{.Tag}}' |
    grep -E "^(${REPO}|${RUN}-)" | xargs -r docker image rm -f >/dev/null 2>&1 || true
}
trap cleanup EXIT

code() { curl -s -o /dev/null -w '%{http_code}' --max-time 3 "http://127.0.0.1:$1/" || true; }
image_of() { docker container inspect -f '{{.Config.Image}}' "$1" 2>/dev/null || true; }
has_image() { docker image inspect "$1" >/dev/null 2>&1; }
has_container() { docker container inspect "$1" >/dev/null 2>&1; }

# Runs the deploy script; sets $status and $output (stdout and stderr) without
# letting a non-zero exit stop this script.
deploy() {
  set +e
  output="$(bash "$DEPLOY" "$@" 2>&1)"
  status=$?
  set -e
}
expect_status() {
  [ "$status" = "$1" ] || fail "$2: exited $status, expected $1. Output:
$output"
}

# A variant of the good image: same files, its own ID (so a prune is visible),
# optionally with another entrypoint.
variant() {
  local tag="$1" container
  shift
  container="$(docker create "$GOOD")"
  docker commit --change "LABEL smoke.variant=${tag}" "$@" "$container" "${REPO}:${tag}" >/dev/null
  docker rm "$container" >/dev/null
}

echo "deploy smoke: a registry on 127.0.0.1:${REGISTRY_PORT}, the release image ${GOOD}"
docker run -d --name "${RUN}-registry" -p "127.0.0.1:${REGISTRY_PORT}:5000" registry:2 >/dev/null
for _ in $(seq 1 30); do
  [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${REGISTRY_PORT}/v2/")" = 200 ] && break
  sleep 1
done

variant 1.0.0
variant 1.1.0
variant bad --change 'ENTRYPOINT ["false"]' --change 'CMD ["exits"]'
variant hang --change 'ENTRYPOINT ["sleep"]' --change 'CMD ["3600"]'
for tag in 1.0.0 1.1.0 bad hang; do
  docker push --quiet "${REPO}:${tag}" >/dev/null
  docker image rm "${REPO}:${tag}" >/dev/null # so each deploy really pulls
done

# --- input is checked before anything is touched
deploy 'x;touch /tmp/pwned'
expect_status 1 "a tag with shell characters"
BIFROST_HOST_PORT=0 deploy 1.0.0
expect_status 1 "port 0"
BIFROST_HOST_PORT=70000 deploy 1.0.0
expect_status 1 "port 70000"
has_container "$SITE" && fail "bad input started a container"

# --- an image named like the container is not a container (bare `docker inspect` would say it is)
docker tag "$GOOD" "${SITE}:latest"
deploy 1.0.0
expect_status 0 "first deploy, with an image named ${SITE}"
[ "$(code "$SITE_PORT")" = 200 ] || fail "1.0.0 does not answer on ${SITE_PORT}"
docker image rm "${SITE}:latest" >/dev/null

# --- a redeploy replaces the container and prunes the image it no longer runs
deploy 1.1.0
expect_status 0 "redeploy"
[ "$(image_of "$SITE")" = "${REPO}:1.1.0" ] || fail "the site does not run 1.1.0"
has_image "${REPO}:1.0.0" && fail "the 1.0.0 image was not pruned"
has_container "${SITE}-previous" && fail "the previous container was left behind"

# --- a bad image is rolled back, and the message carries no stray exit code
deploy bad
expect_status 1 "a bad image"
[ "$(code "$SITE_PORT")" = 200 ] || fail "the site is down after rolling back"
[ "$(image_of "$SITE")" = "${REPO}:1.1.0" ] || fail "the rollback did not restore 1.1.0"
grep -qx "deploy: rolled back to the previous deployment; ${REPO}:bad was not deployed" <<<"$output" ||
  fail "unexpected rollback message:
$output"

# --- a pull that fails leaves the running container alone
before="$(docker container inspect -f '{{.Id}}' "$SITE")"
deploy 9.9.9
expect_status 1 "a tag that does not exist"
[ "$(docker container inspect -f '{{.Id}}' "$SITE")" = "$before" ] || fail "a failed pull replaced the container"

# --- cut short by a signal while the new container starts: the previous one comes back
bash "$DEPLOY" hang >/dev/null 2>&1 &
pid=$!
for _ in $(seq 1 60); do has_container "${SITE}-previous" && break; sleep 0.5; done
has_container "${SITE}-previous" || fail "the hanging deploy never reached the swap"
sleep 1
kill -TERM "$pid"
set +e
wait "$pid"
status=$?
set -e
[ "$status" = 143 ] || fail "a deploy cut short by SIGTERM exited ${status}, expected 143"
[ "$(code "$SITE_PORT")" = 200 ] || fail "the site is down after a deploy was cut short"
[ "$(image_of "$SITE")" = "${REPO}:1.1.0" ] || fail "cutting a deploy short did not restore 1.1.0"
has_container "${SITE}-previous" && fail "a cut-short deploy left ${SITE}-previous behind"

# --- a run killed outright left the good container stopped as -previous and a
#     broken one under the name: the next run puts the good one back first
docker stop "$SITE" >/dev/null
docker rename "$SITE" "${SITE}-previous"
docker pull --quiet "${REPO}:bad" >/dev/null
docker run -d --name "$SITE" "${REPO}:bad" >/dev/null || true
deploy bad
expect_status 1 "a bad image after a killed run"
grep -q "an earlier run was cut short" <<<"$output" || fail "the killed run was not recovered:
$output"
[ "$(code "$SITE_PORT")" = 200 ] || fail "the good container from the killed run was lost"
[ "$(image_of "$SITE")" = "${REPO}:1.1.0" ] || fail "recovery did not put 1.1.0 back"

# --- the first deploy over a hand-run container on another port: a bad image
#     puts that container back where it was; a good one replaces it and keeps
#     the hand-built image
docker rm -f "$SITE" >/dev/null
docker tag "$GOOD" "$HAND_IMAGE"
docker run -d --name "$SITE" --restart unless-stopped --read-only --tmpfs /tmp --cap-drop ALL \
  --security-opt no-new-privileges:true -p "127.0.0.1:${HAND_PORT}:8080" "$HAND_IMAGE" >/dev/null
for _ in $(seq 1 30); do [ "$(code "$HAND_PORT")" = 200 ] && break; sleep 0.5; done
deploy bad
expect_status 1 "a bad image over a hand-run container"
[ "$(code "$HAND_PORT")" = 200 ] || fail "the hand-run container did not come back on ${HAND_PORT}"
deploy 1.1.0
expect_status 0 "a good image over a hand-run container"
[ "$(code "$SITE_PORT")" = 200 ] || fail "1.1.0 does not answer on ${SITE_PORT}"
has_image "$HAND_IMAGE" || fail "the hand-built image was pruned"

echo "deploy smoke: ok — input, image-named-like-the-container, redeploy + prune, rollback, failed pull, SIGTERM, killed run, hand-run container"
