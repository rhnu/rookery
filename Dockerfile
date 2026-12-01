FROM node:24-bookworm-slim AS frontend

WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --include=dev
COPY web/ ./
RUN npm run build

FROM rust:1.100-trixie AS build

WORKDIR /app
COPY Cargo.toml Cargo.lock build.rs ./
COPY src/ src/
COPY --from=frontend /app/web/dist/ web/dist/
RUN cargo build --locked --release --bin rookery

FROM debian:trixie-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 0750 -o 10001 -g 10001 /data
COPY --from=build /app/target/release/rookery /usr/local/bin/rookery

ENV ROOKERY_BIND=0.0.0.0:8080 \
    ROOKERY_DB=/data/rookery.sqlite3
EXPOSE 8080
USER 10001:10001
ENTRYPOINT ["/usr/local/bin/rookery"]
