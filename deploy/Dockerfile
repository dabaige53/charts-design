# syntax=docker/dockerfile:1
FROM lukemathwalker/cargo-chef:0.1.73-rust-1.91.1-bookworm@sha256:ac22e8377f914b774d0d3a27cb60ab93b9115d39ef3f72e01f2dfbb55433b3eb AS chef
WORKDIR /build/runtime-core
ENV CARGO_BUILD_JOBS=2

FROM chef AS recipe
COPY runtime-core/ ./
RUN cargo chef prepare --recipe-path /build/recipe.json

FROM chef AS native
COPY --from=recipe /build/recipe.json /build/recipe.json
COPY runtime-core/rust-toolchain.toml ./
# Export the compiled dependencies as a BuildKit layer reusable across source edits.
RUN cargo chef cook --release --locked --no-default-features --bin charts-design-core --recipe-path /build/recipe.json
COPY runtime-core/ ./
COPY docs/migrations/redesign-dashboard-project-prompt.md /build/docs/migrations/
RUN cargo build --release --locked --no-default-features --bin charts-design-core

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
COPY --from=native /build/runtime-core/target/release/charts-design-core /usr/local/bin/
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
