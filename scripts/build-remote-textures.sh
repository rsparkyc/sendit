#!/usr/bin/env bash
# Download the public-domain sources of the streamed texture tiers (SHA-256 checked) and build the
# tiers plus manifest.json with scripts/make-remote-textures.py.
#
# Usage: scripts/build-remote-textures.sh [download-dir] [out-dir]
#   download-dir  default .texture-sources (gitignored; reused when the files are already there)
#   out-dir       default public/textures (gitignored). Vite copies it into dist/textures, and
#                 src/app/texture-tiers.ts bakes its manifest into the bundle; without it the app
#                 simply uses the bundled tiers only.
# Needs python3 (or $PYTHON) with numpy and Pillow, and cwebp. The deploy workflow runs this before scripts/deploy.sh.
# Sources and licenses: src/assets/planets/CREDITS.md.
set -euo pipefail
cd "$(dirname "$0")/.."
SRC="${1:-.texture-sources}"
OUT="${2:-public/textures}"
mkdir -p "$SRC"

# sha256  file  url
SOURCES=(
  "7d3a8c58de56782a68156c67dd171074e210a7feec9283987622e569fa338f6a world.topo.bathy.200404.3x21600x10800.jpg https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/bmng-topography-bathymetry/april/world.topo.bathy.200404.3x21600x10800.jpg"
  "230aac448ae68c358be433dd518888cccb3a85ccf66f7b44326441c324ad6725 BlackMarble_2016_3km.jpg https://assets.science.nasa.gov/content/dam/science/esd/eo/images/imagerecords/144000/144898/BlackMarble_2016_3km.jpg"
  "daddaad84d7a33bbbc86cdda3f591099f57cee8607b7bcf3b67eb7e4f7a1c793 cloud_combined_2048.jpg https://assets.science.nasa.gov/content/dam/science/esd/eo/content-feature/bluemarble/images/cloud_combined_2048.jpg"
  "4af8b0cd4d50c30851359d98e7e72040240dd8d03256b58b345b5b76e9edb4ef lroc_color_poles_8k.tif https://svs.gsfc.nasa.gov/vis/a000000/a004700/a004720/lroc_color_poles_8k.tif"
)

sha() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

for entry in "${SOURCES[@]}"; do
  read -r want file url <<<"$entry"
  path="$SRC/$file"
  if [[ ! -f "$path" || "$(sha "$path")" != "$want" ]]; then
    echo "downloading $file"
    curl -sSfL --retry 3 -o "$path.part" "$url"
    mv "$path.part" "$path"
  fi
  got="$(sha "$path")"
  if [[ "$got" != "$want" ]]; then
    echo "::error::$file: SHA-256 $got, expected $want (source changed upstream?)" >&2
    exit 1
  fi
done

rm -rf "$OUT"
"${PYTHON:-python3}" -I scripts/make-remote-textures.py "$SRC" "$OUT"
