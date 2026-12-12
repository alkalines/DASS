#!/bin/bash

# Preserve the backend's one-off provisioning commands.
if (( $# > 0 )); then
    exec /usr/local/bin/dass-backend "$@"
fi

if [[ ${DASS_INSECURE_LOCAL_DEV:-} == true ]]; then
    backend_url=http://127.0.0.1:8080
    signaling_url=ws://127.0.0.1:8080/v1/ws
else
    backend_url=https://127.0.0.1:8080
    signaling_url=
fi

backend_pid=
web_pid=

stop_children() {
    trap '' TERM INT
    if [[ -n $backend_pid ]]; then
        kill -TERM "$backend_pid" 2>/dev/null
    fi
    if [[ -n $web_pid ]]; then
        kill -TERM "$web_pid" 2>/dev/null
    fi
    wait
}

trap 'stop_children; exit 0' TERM INT

/usr/local/bin/dass-backend &
backend_pid=$!

# Pass only presentation settings to the web process, not the Rust bootstrap environment.
# dass-web listens on container loopback only: the Rust listener on the
# normal server port relays UI requests to it (DASS_WEB_UPSTREAM_ADDR), so
# no separate web port is published. Its stdout/stderr stay inherited, so
# startup and per-request logs appear in `docker logs`.
/usr/bin/env -i HOST=127.0.0.1 PORT=3000 \
    DASS_BACKEND_URL="${DASS_BACKEND_URL:-${DASS_WEB_DEFAULT_BACKEND_URL:-$backend_url}}" \
    DASS_BACKEND_TLS_CA_FILE="${DASS_BACKEND_TLS_CA_FILE:-${DASS_WEB_DEFAULT_TLS_CA_FILE:-}}" \
    DASS_BACKEND_TLS_SERVER_NAME="${DASS_BACKEND_TLS_SERVER_NAME:-${DASS_WEB_DEFAULT_TLS_SERVER_NAME:-}}" \
    DASS_SIGNALING_URL="${DASS_SIGNALING_URL:-${DASS_PUBLIC_SIGNALING_URL:-${DASS_WEB_DEFAULT_SIGNALING_URL:-$signaling_url}}}" \
    /usr/local/bin/dass-web &
web_pid=$!

# Only the backend determines the container lifetime, even if the UI exits.
wait "$backend_pid"
status=$?
backend_pid=
stop_children
exit "$status"
