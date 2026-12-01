# syntax=docker/dockerfile:1
FROM rust:1.91.1-bookworm AS native
WORKDIR /build/runtime-core
ENV CARGO_BUILD_JOBS=2
COPY runtime-core/ ./
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/build/runtime-core/target \
    cargo build --release --locked --no-default-features --bin charts-design-core && cp target/release/charts-design-core /usr/local/bin/

FROM oven/bun:1.3.8 AS preview
WORKDIR /build/runtime-ui
COPY runtime-ui/package.json runtime-ui/bun.lock ./
RUN bun install --frozen-lockfile --ignore-scripts
COPY runtime-ui/ ./
RUN bun scripts/build.mjs --publication

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libstdc++6 \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --uid 10001 --home-dir /data charts \
 && install -d -o charts -g charts -m 0700 /data
COPY --from=native /usr/local/bin/charts-design-core /usr/local/bin/
COPY --from=preview /build/runtime-ui/dist/preview.js /build/runtime-ui/dist/app.css /app/preview/
COPY deploy/workspace.example.json /etc/charts-design/workspace.json
ENV CHARTS_UI_DIST=/app/preview CHARTS_PORT=8000
ARG CHARTS_IMAGE_COMMIT
ENV CHARTS_IMAGE_COMMIT=${CHARTS_IMAGE_COMMIT}
USER charts
VOLUME ["/data"]
EXPOSE 8000
ENTRYPOINT ["/usr/local/bin/charts-design-core"]
HEALTHCHECK --interval=30s --timeout=5s CMD ["/usr/local/bin/charts-design-core", "healthcheck"]
CMD ["publication-server", "--config", "/etc/charts-design/workspace.json"]
