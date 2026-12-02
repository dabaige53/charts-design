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
RUN cargo chef cook --release --locked --bin charts-design-core --recipe-path /build/recipe.json
COPY runtime-core/ ./
RUN cargo build --release --locked --bin charts-design-core

FROM oven/bun:1.3.8 AS ui
WORKDIR /build/runtime-ui
COPY runtime-ui/package.json runtime-ui/bun.lock ./
RUN bun install --frozen-lockfile --ignore-scripts
COPY runtime-ui/ ./
RUN bun run build && bun run package:runtime

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libssl3 libstdc++6 tar fonts-dejavu-core fonts-noto-cjk \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --uid 10001 --home-dir /data charts \
 && install -d -o charts -g charts -m 0700 /data/projects /data/runtime
WORKDIR /app
COPY --from=native /build/runtime-core/target/release/charts-design-core /usr/local/bin/
COPY --from=ui /build/runtime-ui/dist/ runtime-ui/dist/
COPY skills/ skills/
COPY package.json README.md ./
ARG CHARTS_IMAGE_COMMIT
ENV CHARTS_IMAGE_COMMIT=${CHARTS_IMAGE_COMMIT} \
    CHARTS_PACKAGE_ROOT=/app CHARTS_WORKSPACE=/data/projects CHARTS_RUNTIME_ROOT=/data/runtime \
    CHARTS_HOST=0.0.0.0 CHARTS_PORT=8000
USER charts
VOLUME ["/data"]
EXPOSE 8000
ENTRYPOINT ["/usr/local/bin/charts-design-core"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["/usr/local/bin/charts-design-core", "healthcheck"]
CMD ["server"]
