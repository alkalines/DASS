#!/bin/bash

# Preserve the backend's one-off provisioning commands.
if (( $# > 0 )); then
    exec /usr/local/bin/dass-backend "$@"
fi

# Production only: TLS always terminates at the Rust backend. The web UI
# talks to it over container-loopback HTTPS using the server certificate,
# and the browser signaling endpoint is derived by dass-web from the
# normal web URL below (https://host:port -> wss://host:port/v1/ws).
# Each default can be overridden explicitly in .env.
advertised="${DASS_ADVERTISED_IP:-127.0.0.1}"
advertised_host="$advertised"
if [[ $advertised == *:* && $advertised != \[* ]]; then
    advertised_host="[$advertised]"
fi
backend_url="${DASS_BACKEND_URL:-https://127.0.0.1:8080}"
# A legacy full DASS_SIGNALING_URL override is still accepted as the value;
# dass-web normalizes either form.
web_url="${DASS_WEB_URL:-${DASS_SIGNALING_URL:-https://${advertised_host}:8080}}"
backend_tls_ca_file="${DASS_BACKEND_TLS_CA_FILE:-${DASS_TLS_CERT_FILE:-/run/dass/cert.pem}}"
backend_tls_server_name="${DASS_BACKEND_TLS_SERVER_NAME:-$advertised}"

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
    DASS_BACKEND_URL="$backend_url" \
    DASS_BACKEND_TLS_CA_FILE="$backend_tls_ca_file" \
    DASS_BACKEND_TLS_SERVER_NAME="$backend_tls_server_name" \
    DASS_WEB_URL="$web_url" \
    /usr/local/bin/dass-web &
web_pid=$!

# Only the backend determines the container lifetime, even if the UI exits.
wait "$backend_pid"
status=$?
backend_pid=
stop_children
exit "$status"
