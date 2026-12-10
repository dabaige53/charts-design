#!/bin/sh
set -eu

if [ "$#" -lt 2 ]; then
    echo "Usage: $0 preview|apply|available|redesign PROJECT [--output FILE]" >&2
    exit 2
fi

mode=$1
project=$2
shift 2
script_directory=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repository=$(CDPATH= cd -- "$script_directory/../.." && pwd)

case "$mode" in
    preview)   set -- migrate-dashboard-packages --project-root "$project" "$@" ;;
    apply)     set -- migrate-dashboard-packages --project-root "$project" --apply "$@" ;;
    available) set -- migrate-dashboard-packages --project-root "$project" --apply --available-only "$@" ;;
    redesign)  set -- redesign-dashboard-project --project-root "$project" "$@" ;;
    *) echo "Unknown mode: $mode" >&2; exit 2 ;;
esac

exec node "$repository/bin/dashboard-runtime.js" "$@"
