# syntax=docker/dockerfile:1
# The daemon and its SPA, in one image. Built with compose in the same folder (`deploy/compose.yml`).

# The web bundle. Yarn's lockfile decides the versions; the shell is one file.
FROM node:24-bookworm-slim AS web
WORKDIR /web
COPY web/package.json web/yarn.lock ./
RUN yarn install --frozen-lockfile --network-timeout 600000
COPY web/ ./
RUN yarn build

# The daemon. Only the daemon package is built; the desktop crate is a workspace member cargo reads but never
# compiles, so none of Tauri's system libraries are needed here.
FROM rust:1.95-bookworm AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock rust-toolchain.toml ./
COPY crates ./crates
COPY src-tauri ./src-tauri
RUN cargo build --release --locked -p dss-daemon

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 1000 darksoulseek \
    && useradd --uid 1000 --gid 1000 --home-dir /data --shell /usr/sbin/nologin darksoulseek \
    && mkdir -p /data /app/web \
    && chown 1000:1000 /data \
    && chmod 700 /data
COPY --from=build /src/target/release/darksoulseekd /usr/local/bin/darksoulseekd
COPY --from=web /web/dist /app/web

# `/data` holds app.db, secrets, the password hash and daemon.json. Keep it on local disk: the store is SQLite in
# WAL mode.
VOLUME ["/data"]
USER 1000:1000
EXPOSE 6767
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD ["darksoulseekd", "health", "--data-dir", "/data"]
# `--insecure` because the container must listen on the compose network; the published port is loopback-only. A LAN
# deployment puts a TLS proxy in front and drops the flag by binding 127.0.0.1 instead.
ENTRYPOINT ["darksoulseekd"]
CMD ["serve", "--data-dir", "/data", "--bind", "0.0.0.0:6767", "--assets", "/app/web", "--insecure"]
