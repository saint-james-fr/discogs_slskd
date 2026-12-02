# syntax=docker/dockerfile:1
# Daemon + SPA image. Build context is the repo root (`docker build -f deploy/Dockerfile .`).
#
# The image is linux/amd64 only: the server is x86_64. On an arm64 Mac the build stages run
# natively ($BUILDPLATFORM) and cross-compile the daemon with gcc-x86-64-linux-gnu; the
# final stage is the target platform. `deploy/server-deploy.sh` passes
# `--platform linux/amd64` and is the supported way to build it. A plain `docker build`
# on arm64 fails the platform guard on purpose instead of producing an arm64 image with
# an amd64 binary inside.

# The web bundle. Yarn's lockfile decides the versions; the shell is one file.
FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS web
WORKDIR /web
COPY web/package.json web/yarn.lock ./
RUN yarn install --frozen-lockfile --network-timeout 600000
COPY web/ ./
RUN yarn build

# The daemon. Only the daemon package is built; the desktop crate is a workspace member cargo reads but never
# compiles, so none of Tauri's system libraries are needed here.
FROM --platform=$BUILDPLATFORM rust:1.95-bookworm AS build
ARG TARGETPLATFORM
RUN test "$TARGETPLATFORM" = "linux/amd64" || (echo "deploy/Dockerfile builds linux/amd64 only (got $TARGETPLATFORM)" >&2; exit 1)
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        gcc-x86-64-linux-gnu \
        libc6-dev-amd64-cross \
    && rm -rf /var/lib/apt/lists/*
RUN rustup target add x86_64-unknown-linux-gnu
ENV CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER=x86_64-linux-gnu-gcc \
    CC_x86_64_unknown_linux_gnu=x86_64-linux-gnu-gcc \
    AR_x86_64_unknown_linux_gnu=x86_64-linux-gnu-ar
WORKDIR /src
COPY Cargo.toml Cargo.lock rust-toolchain.toml ./
COPY crates ./crates
COPY src-tauri ./src-tauri
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target \
    cargo build --release --locked --target x86_64-unknown-linux-gnu -p dss-daemon \
    && cp target/x86_64-unknown-linux-gnu/release/darksoulseekd /usr/local/bin/darksoulseekd

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates tzdata ffmpeg \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 1000 darksoulseek \
    && useradd --uid 1000 --gid 1000 --home-dir /data --shell /usr/sbin/nologin darksoulseek \
    && mkdir -p /data /app/web \
    && chown 1000:1000 /data \
    && chmod 700 /data
COPY --from=build /usr/local/bin/darksoulseekd /usr/local/bin/darksoulseekd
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
