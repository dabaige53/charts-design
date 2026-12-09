#!/bin/sh
set -eu

script_directory=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repository=$(CDPATH= cd -- "$script_directory/../../.." && pwd)
cd "$repository/runtime-core"
exec cargo run --locked --manifest-path "$repository/runtime-core/Cargo.toml" \
    --example migrate_query_data -- "$@"
