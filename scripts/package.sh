#!/bin/sh
# Builds the portal image and assembles a self-contained deployment tarball:
#   build/household-portal-<version>.tar.gz
# Copy that single file to the server, extract it, and run ./install.sh.
set -eu

cd "$(dirname "$0")/.."

version=$(node -p "require('./package.json').version")
if sha=$(git rev-parse --short HEAD 2>/dev/null); then
  version="$version-$sha"
fi
bundle="household-portal-$version"
stage="build/$bundle"

rm -rf "$stage"
mkdir -p "$stage"

docker build -t "household-portal:$version" -t household-portal:latest .
docker pull caddy:2-alpine
docker save "household-portal:$version" household-portal:latest caddy:2-alpine \
  | gzip -9 > "$stage/household-portal-images-$version.tar.gz"

cp compose.yaml Caddyfile .env.example "$stage/"
cp deploy/install.sh deploy/restore.sh "$stage/"
cp deploy/README.md "$stage/README.md"
chmod 0755 "$stage/install.sh" "$stage/restore.sh"

tar -C build -czf "build/$bundle.tar.gz" "$bundle"
( cd build && sha256sum "$bundle.tar.gz" > "$bundle.tar.gz.sha256" )
rm -rf "$stage"

echo "Created build/$bundle.tar.gz"
