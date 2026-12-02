#!/bin/bash
# Run on the deployment host, alongside the existing Compose deployment.
set -euo pipefail
umask 077

readonly image_repo=ghcr.io/deepumbrella/annie-backend
readonly rollback_repo=annie-backend-rollback
readonly project=annie-website
readonly deploy_dir="${ANNIE_BACKEND_DEPLOY_DIR:-/root/annie-deploy}"
readonly loopback_origin="${ANNIE_BACKEND_LOOPBACK_ORIGIN:-http://127.0.0.1:3001}"
readonly public_origin="${ANNIE_BACKEND_PUBLIC_ORIGIN:-https://api.linany.com}"
readonly frontend_origin="${ANNIE_BACKEND_FRONTEND_ORIGIN:-https://www.linany.com}"
readonly apex_origin="${ANNIE_BACKEND_APEX_ORIGIN:-https://linany.com}"
readonly state_dir="$deploy_dir/.backend-deploy"
readonly state_file="$state_dir/state"
readonly -a compose=(docker compose --project-name "$project"
    --project-directory "$deploy_dir" --env-file "$deploy_dir/.env"
    -f "$deploy_dir/docker-compose.yml" -f "$deploy_dir/docker-compose.backend-image.yml")

die() {
    printf '%s\n' "$*" >&2
    exit 1
}

is_rollback_image() {
    [[ "$1" == "$rollback_repo:"* && "${1#*:}" =~ ^[0-9a-f]{64}$ ]]
}

local_image_id() {
    local image_id
    image_id=$(docker image inspect --format '{{.Id}}' "$1") || return 1
    [[ "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
    printf '%s\n' "$image_id"
}

backend_image_id() {
    local allowed_state=${1:-running} info running owner service image extra
    info=$(docker container inspect --format \
        '{{.State.Running}} {{index .Config.Labels "com.docker.compose.project"}} {{index .Config.Labels "com.docker.compose.service"}} {{.Image}}' \
        annie-backend) || return 1
    read -r running owner service image extra <<< "$info"
    [[ ( "$running" == true || ( "$running" == false && "$allowed_state" == any ) ) &&
        "$owner" == "$project" && "$service" == backend &&
        "$image" =~ ^sha256:[0-9a-f]{64}$ && -z "$extra" ]] || return 1
    printf '%s\n' "$image"
}

check_api() {
    local url=$1 origin=${2:-} response status mime
    response=$(curl --disable --fail --silent --show-error --max-time 12 \
        --header 'Cache-Control: no-cache' --header "Origin: $origin" \
        --dump-header "$scratch/response-headers" \
        --output /dev/null --write-out '%{http_code} %{content_type}' -- "$url") || return 1
    read -r status mime <<< "$response"
    [[ "$status" == 200 && "${mime%%;*}" == application/json ]] || return 1
    if [[ -n "$origin" ]]; then
        awk -v origin="$origin" '
            { sub(/\r$/, "") }
            tolower($1) == "access-control-allow-origin:" && NF == 2 && $2 == origin { matched = 1 }
            END { exit !matched }
        ' "$scratch/response-headers" || return 1
    fi
}

verify_backend() {
    local nonce="$$-$RANDOM-$RANDOM"
    check_api "$loopback_origin/api/v1/health?release=$nonce" &&
        check_api "$loopback_origin/api/v1/blog/posts?release=$nonce" &&
        check_api "$public_origin/api/v1/health?release=$nonce" "$frontend_origin" &&
        check_api "$public_origin/api/v1/health?release=$nonce" "$apex_origin" &&
        check_api "$public_origin/api/v1/blog/posts?release=$nonce" "$frontend_origin" || return 1
    printf 'Verified backend health, database-backed blog and public CORS.\n'
}

verify_migrations() {
    local image=$1
    # Prisma diagnostics stay on the host and are removed with the scratch directory.
    if ! BACKEND_IMAGE="$image" timeout --kill-after=5s 60s "${compose[@]}" \
        run --rm --no-deps --pull never -T backend \
        ./node_modules/.bin/prisma migrate status </dev/null >"$scratch/prisma-status" 2>&1; then
        printf 'Prisma migration status did not pass for %s. Check database connectivity and migration history.\n' "$image" >&2
        return 1
    fi
    printf 'Prisma migration history verified for %s.\n' "$image"
}

write_state() {
    local state_tmp
    state_tmp=$(mktemp "$state_dir/state.XXXXXX") || return 1
    if ! printf '%s %s %s\n' "$1" "$2" "${3:-none}" > "$state_tmp" ||
       ! mv -f -- "$state_tmp" "$state_file"; then
        rm -f -- "$state_tmp"
        return 1
    fi
}

apply_image() {
    local image=$1 expected_id=$2 actual_id
    BACKEND_IMAGE="$image" "${compose[@]}" \
        up -d --no-deps --no-build --pull never --wait --wait-timeout 120 backend || return 1
    actual_id=$(backend_image_id) || return 1
    [[ "$actual_id" == "$expected_id" ]] || return 1
    verify_backend
}

restore_pending() {
    local image=$1 older=$2 expected_id actual_id
    expected_id="sha256:${image#*:}"
    actual_id=$(local_image_id "$image") || return 1
    [[ "$actual_id" == "$expected_id" ]] || return 1

    printf 'Restoring backend image %s.\n' "$expected_id" >&2
    if [[ "$(backend_image_id)" != "$expected_id" ]] || ! verify_backend; then
        verify_migrations "$image" && apply_image "$image" "$expected_id" || return 1
    fi
    write_state ready "$older"
}

on_exit() {
    local result=$? journal
    trap '' HUP INT TERM
    if [[ "$before" != none && -f "$state_file" ]] &&
        IFS= read -r journal < "$state_file" &&
        [[ "$journal" == "pending $before $previous" ]]; then
        if ! restore_pending "$before" "$previous"; then
            printf 'Backend rollback did not pass verification. Resolve the pending release before retrying.\n' >&2
            result=1
        fi
    fi
    rm -rf -- "$scratch"
    exit "$result"
}

if [[ $# != 1 ]]; then
    die "Usage: $0 $image_repo@sha256:<digest> | --rollback"
fi
request=$1
if [[ "$request" != --rollback && ! "$request" =~ ^ghcr\.io/deepumbrella/annie-backend@sha256:[0-9a-f]{64}$ ]]; then
    die 'Expected the backend GHCR image by SHA-256 digest or --rollback.'
fi

[[ -r "$deploy_dir/.env" && -r "$deploy_dir/docker-compose.yml" &&
    -r "$deploy_dir/docker-compose.backend-image.yml" ]] ||
    die "The existing Compose files and backend image override are required in $deploy_dir."
command -v flock >/dev/null || die 'flock is required on the deployment host.'
docker compose version >/dev/null
mkdir -p -- "$state_dir"
exec 9>"$state_dir/lock"
flock -n 9 || die 'Another backend deployment is running.'

scratch=$(mktemp -d "$state_dir/check.XXXXXX")
before=none
previous=none
trap on_exit EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ -f "$state_file" ]]; then
    read -r state saved older extra < "$state_file"
    [[ -z "$extra" ]] && { [[ "$older" == none ]] || is_rollback_image "$older"; } ||
        die 'Invalid backend deployment state.'
    case "$state" in
        pending)
            is_rollback_image "$saved" || die 'Invalid pending backend deployment state.'
            restore_pending "$saved" "$older" || die 'Could not recover the interrupted backend deployment.'
            printf 'Recovered the interrupted deployment. Run the requested release again to continue.\n'
            exit 1
            ;;
        ready)
            [[ "$older" == none ]] && { [[ "$saved" == none ]] || is_rollback_image "$saved"; } ||
                die 'Invalid rollback image.'
            previous=$saved
            ;;
        *)
            die 'Invalid backend deployment state.'
            ;;
    esac
fi

target=$request
if [[ "$request" == --rollback ]]; then
    [[ "$previous" != none ]] || die 'There is no previous backend release to restore.'
    target=$previous
    expected_id=$(local_image_id "$target") || die 'The previous backend image is missing locally.'
    [[ "$expected_id" == "sha256:${target#*:}" ]] || die 'The previous backend image tag has changed.'
else
    BACKEND_IMAGE="$target" "${compose[@]}" pull --policy always backend ||
        die 'The backend image could not be pulled.'
    expected_id=$(local_image_id "$target") || die 'The requested digest is missing locally after pull.'
fi
verify_migrations "$target" || die 'Backend release stopped before replacing the container.'

if [[ "$request" == --rollback ]]; then
    if ! current_id=$(backend_image_id any); then
        existing=$(docker container ls --all --filter 'name=^/annie-backend$' --format '{{.Names}}') ||
            die 'Could not determine whether a backend container exists.'
        [[ -z "$existing" ]] || die "The existing backend container is not managed by Compose project $project."
        apply_image "$target" "$expected_id" || die 'Could not restore the previous backend image.'
        write_state ready none || die 'Could not record the restored backend image.'
        printf 'Restored backend image %s.\n' "$expected_id"
        exit 0
    fi
else
    current_id=$(backend_image_id) || die "A running backend in Compose project $project is required."
    verify_backend || die 'The current backend failed verification. Deployment stopped before replacement.'
fi
if [[ "$expected_id" == "$current_id" ]]; then
    if [[ "$request" == --rollback ]]; then
        apply_image "$target" "$expected_id" || die 'The requested backend failed verification.'
    fi
    printf 'Backend image %s is running.\n' "$current_id"
    exit 0
fi

before="$rollback_repo:${current_id#sha256:}"
docker image tag "$current_id" "$before" || die 'Could not retain the current backend image.'
if [[ "$request" != --rollback ]]; then
    verify_migrations "$before" || die 'The current backend image could not be verified for rollback.'
fi
write_state pending "$before" "$previous" || die 'Could not record the previous backend image.'

printf 'Deploying backend %s.\n' "$target"
apply_image "$target" "$expected_id" || die 'The replacement backend failed verification.'
write_state ready "$before" || die 'Could not record a successful backend deployment.'
printf 'Backend deployment complete. Previous image %s is available for rollback.\n' "$current_id"
