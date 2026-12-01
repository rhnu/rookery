FROM rust:1.100-trixie AS build

WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY src/ src/
COPY web/ web/
RUN cargo build --locked --release --bin rookery

FROM debian:trixie-slim

RUN install -d -m 0750 -o 10001 -g 10001 /data
COPY --from=build /app/target/release/rookery /usr/local/bin/rookery

ENV ROOKERY_BIND=0.0.0.0:8080 \
    ROOKERY_DB=/data/rookery.sqlite3 \
    ROOKERY_COOKIE_SECURE=true
EXPOSE 8080
USER 10001:10001
ENTRYPOINT ["/usr/local/bin/rookery"]
