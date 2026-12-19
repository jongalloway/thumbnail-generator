#!/usr/bin/env bash
set -euo pipefail

CACHE_DIR="${XDG_CACHE_HOME:-"$HOME/.cache"}/thumbnail-generator"
RENDERER="$CACHE_DIR/thumbnail-render.mjs"
mkdir -p "$CACHE_DIR"
curl --fail --silent --show-error --location \
  https://jongalloway.github.io/thumbnail-generator/thumbnail-render.mjs \
  --output "$RENDERER"
exec node "$RENDERER" "$@"
