# All Rust compilation, formatting and tests run in this stage, never on the host.
FROM rust:1.90.0-bookworm AS tooling
RUN rustup component add rustfmt clippy
RUN apt-get update && apt-get install -y --no-install-recommends cmake && apt-get clean
ENV CARGO_HOME=/opt/cargo
WORKDIR /workspace
RUN mkdir -p /opt/cargo /workspace/target && chmod 1777 /opt/cargo /workspace/target

FROM tooling AS builder
ARG DASS_RELEASE_VERSION=0.1.0-dev
ENV DASS_RELEASE_VERSION=${DASS_RELEASE_VERSION}
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
COPY tests/plugin/fixtures/scaffold-capabilities.json ./tests/plugin/fixtures/scaffold-capabilities.json
ARG DASS_SKIP_CHECKS=false
RUN case "$DASS_SKIP_CHECKS" in true|false) ;; *) echo 'DASS_SKIP_CHECKS must be true or false' >&2; exit 1 ;; esac
RUN if [ "$DASS_SKIP_CHECKS" = false ]; then cargo fmt --all -- --check; fi
RUN if [ "$DASS_SKIP_CHECKS" = false ]; then cargo clippy --workspace --all-targets --locked -- -D warnings; fi
RUN if [ "$DASS_SKIP_CHECKS" = false ]; then cargo test --workspace --locked; fi
RUN cargo build --locked --release -p dass-backend

# Web interface (apps/web): TanStack Start/Nitro on Bun, compiled to one
# dass-web binary. Presentation + admin proxy only; Rust stays the sole
# auth/signaling/media authority. See docs/web-interface-spike.md.
FROM oven/bun:1.4.5 AS web-builder
ARG TARGETARCH
WORKDIR /app
COPY apps/web/package.json apps/web/bun.lock ./
RUN bun install --frozen-lockfile --ignore-scripts
COPY apps/web ./
RUN case "$TARGETARCH" in \
      amd64) target=bun-linux-x64 ;; \
      arm64) target=bun-linux-arm64 ;; \
      *) echo "Unsupported dass-web architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac && bun scripts/compile.mjs "--target=$target"

# Optional Wings image. Keep runtime last so existing unqualified builds are unchanged.
# Like runtime, this image ships both executables: the Wings entrypoint runs
# dass-web on container loopback beside the backend in its default server mode
# and Rust relays web UI requests to it on the primary allocation port.
FROM debian:bookworm-slim AS pterodactyl
RUN apt-get update && apt-get install -y --no-install-recommends bash ca-certificates tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --home-dir /home/container --shell /bin/bash container
COPY --from=builder /workspace/target/release/dass-backend /usr/local/bin/dass-backend
COPY --from=web-builder /app/dist/dass-web /usr/local/bin/dass-web
COPY docker/pterodactyl/entrypoint.sh /entrypoint.sh
RUN chmod 755 /entrypoint.sh
ENV USER=container HOME=/home/container TZ=UTC \
    DASS_DATABASE_FILE=/home/container/data/dass.sqlite3 \
    DASS_ADMIN_DATA_FILE=/home/container/data/policy.json \
    STARTUP=/usr/local/bin/dass-backend
USER container
WORKDIR /home/container
EXPOSE 8080/tcp 50000/udp 50001/udp
STOPSIGNAL SIGINT
ENTRYPOINT ["/bin/bash", "/entrypoint.sh"]

FROM debian:bookworm-slim AS runtime
RUN groupadd --gid 10001 dass && useradd --uid 10001 --gid dass --no-create-home dass
RUN mkdir -p /var/lib/dass && chown 10001:10001 /var/lib/dass && chmod 700 /var/lib/dass
COPY --from=builder /workspace/target/release/dass-backend /usr/local/bin/dass-backend
COPY --from=web-builder /app/dist/dass-web /usr/local/bin/dass-web
COPY --chmod=755 docker/backend/entrypoint.sh /usr/local/bin/dass-entrypoint
USER 10001:10001
# 8080 is the only published HTTP port: Rust serves its API/signaling there
# and relays web UI requests internally to dass-web on container loopback.
EXPOSE 8080/tcp 50000/udp 50001/udp
STOPSIGNAL SIGTERM
ENTRYPOINT ["/usr/local/bin/dass-entrypoint"]
