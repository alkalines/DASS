#!/bin/bash
set -euo pipefail

# Wings supplies the runtime UID and the writable server mount. Never chown it.
cd /home/container
umask 077
export HOME=/home/container
export TZ="${TZ:-UTC}"
export DASS_DATABASE_FILE="${DASS_DATABASE_FILE:-/home/container/data/dass.sqlite3}"
export DASS_ADMIN_DATA_FILE="${DASS_ADMIN_DATA_FILE:-/home/container/data/policy.json}"
export DASS_LISTEN_ADDR="${DASS_LISTEN_ADDR:-0.0.0.0:${SERVER_PORT:-8080}}"
mkdir -p -- "$(dirname -- "$DASS_DATABASE_FILE")"

# Only translate egg placeholders to shell variable references. Do not eval their
# contents: values such as password hashes must remain data, not shell source.
startup="${STARTUP:-/usr/local/bin/dass-backend}"
placeholder_pattern='\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}'
while [[ "$startup" =~ $placeholder_pattern ]]; do
    placeholder="${BASH_REMATCH[0]}"
    variable_name="${BASH_REMATCH[1]}"
    if [[ ! -v "$variable_name" ]]; then
        printf 'DASS startup variable is not set: %s\n' "$variable_name" >&2
        exit 1
    fi
    startup="${startup//"$placeholder"/\$\{$variable_name\}}"
done
if [[ "$startup" == *'{{'* || "$startup" == *'}}'* ]]; then
    printf 'Invalid DASS startup placeholder.\n' >&2
    exit 1
fi

# STARTUP is trusted egg configuration: use one executable with optional quoted
# arguments, not a pipeline/compound command. Never echo it (it may hold secrets).
printf 'Starting DASS.\n'

# Default server mode only: the startup command is exactly the backend binary
# with no arguments (the image default, as configured on the egg). Then run the
# web UI beside the backend, mirroring docker/backend/entrypoint.sh: dass-web
# binds container loopback and Rust relays unmatched page requests to it on the
# primary allocation, so the UI needs no extra port. Any other startup command
# (including one-off provisioning such as `set-admin ...`) keeps the exec
# contract: one process, direct signals and exit status, no web UI.
if [[ "$startup" != "/usr/local/bin/dass-backend" ]]; then
    exec /bin/bash -u -c "exec $startup"
fi

# Binary paths are overridable only so the entrypoint tests can stub them;
# eggs leave the defaults.
backend_binary="${DASS_BACKEND_BINARY:-/usr/local/bin/dass-backend}"
web_binary="${DASS_WEB_BINARY:-/usr/local/bin/dass-web}"
listen_port="${DASS_LISTEN_ADDR##*:}"
advertised="${DASS_ADVERTISED_IP:-${DASS_RTC_ADVERTISED_IP:-127.0.0.1}}"
advertised_host="$advertised"
if [[ $advertised == *:* && $advertised != \[* ]]; then
    advertised_host="[$advertised]"
fi
backend_url="${DASS_BACKEND_URL:-https://127.0.0.1:${listen_port}}"
web_url="${DASS_WEB_URL:-${DASS_SIGNALING_URL:-https://${advertised_host}:${listen_port}}}"
backend_tls_ca_file="${DASS_BACKEND_TLS_CA_FILE:-${DASS_TLS_CERT_FILE:-${HOME}/tls/fullchain.pem}}"
backend_tls_server_name="${DASS_BACKEND_TLS_SERVER_NAME:-$advertised}"
export DASS_WEB_UPSTREAM_ADDR="${DASS_WEB_UPSTREAM_ADDR:-127.0.0.1:3000}"
# The backend derives page origins at a fixed port when this is unset; on a
# Wings allocation that is not 8080 the browser UI would be rejected, so
# derive the exact origins from the advertised address and listen port.
# An explicit operator value always wins.
if [[ -z "${DASS_WEB_ORIGINS:-}" ]]; then
    export DASS_WEB_ORIGINS="https://${advertised_host}:${listen_port},http://127.0.0.1:${listen_port},http://localhost:${listen_port}"
fi

# Startup summary for the Wings console (public endpoints only, no secrets):
# makes the derived wiring visible next to the backend tracing lines and the
# [dass-web] per-request access lines, like `docker compose logs` on the
# standard image.
printf 'DASS server mode: backend on %s, web UI relay upstream %s, public web origin https://%s:%s.\n' \
    "$DASS_LISTEN_ADDR" "$DASS_WEB_UPSTREAM_ADDR" "$advertised_host" "$listen_port"

backend_pid=
web_pid=

stop_children() {
    trap '' TERM INT
    if [[ -n $backend_pid ]]; then
        kill -TERM "$backend_pid" 2>/dev/null || true
    fi
    if [[ -n $web_pid ]]; then
        kill -TERM "$web_pid" 2>/dev/null || true
    fi
    wait 2>/dev/null || true
}

trap 'stop_children; exit 0' TERM INT

"$backend_binary" &
backend_pid=$!

# Pass only presentation settings to the web process, not the Rust bootstrap
# environment. dass-web listens on container loopback only: the Rust listener
# on the primary allocation relays UI requests to it (DASS_WEB_UPSTREAM_ADDR).
# Both children's stdout/stderr stay inherited, so backend tracing lines and
# [dass-web] per-request lines reach the Wings console like `docker compose
# logs` on the standard image.
/usr/bin/env -i HOST=127.0.0.1 PORT=3000 \
    DASS_BACKEND_URL="$backend_url" \
    DASS_BACKEND_TLS_CA_FILE="$backend_tls_ca_file" \
    DASS_BACKEND_TLS_SERVER_NAME="$backend_tls_server_name" \
    DASS_WEB_URL="$web_url" \
    "$web_binary" &
web_pid=$!

# Only the backend determines the server lifetime, even if the UI exits
# (page requests then fail closed with 502 while signaling keeps serving).
status=0
wait "$backend_pid" || status=$?
backend_pid=
stop_children
exit "$status"
