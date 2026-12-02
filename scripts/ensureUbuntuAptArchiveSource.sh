#!/usr/bin/env bash
set -euo pipefail

SOURCES_DIR="${ENSURE_UBUNTU_APT_SOURCES_DIR:-/etc/apt/sources.list.d}"
OS_RELEASE_FILE="${ENSURE_UBUNTU_APT_OS_RELEASE:-/etc/os-release}"
ARCHIVE_SOURCE_FILE="$SOURCES_DIR/ubuntu-archive-fallback.sources"
KEYRING_FILE=/usr/share/keyrings/ubuntu-archive-keyring.gpg

has_ubuntu_archive() {
  local policy
  policy=$(apt-cache policy)
  [[ "$policy" == *"o=Ubuntu,"* ]]
}

list_sources() {
  echo "apt source files in $SOURCES_DIR:"
  ls -l "$SOURCES_DIR"
  for source_file in "$SOURCES_DIR"/*; do
    [ -f "$source_file" ] || continue
    echo "--- $source_file"
    cat "$source_file"
  done
}

sudo apt-get update

if has_ubuntu_archive; then
  echo "The Ubuntu archive is already an apt source. No change is made."
  list_sources
  exit 0
fi

echo "::warning::No Ubuntu archive is configured as an apt source on this runner. Adding the official Ubuntu archive source for this release."

release_codename=$(sed -n 's/^VERSION_CODENAME=//p' "$OS_RELEASE_FILE" | tr -d '"')
if [ -z "$release_codename" ]; then
  echo "::error::VERSION_CODENAME is empty in $OS_RELEASE_FILE; cannot choose an Ubuntu archive source." >&2
  exit 1
fi

architecture=$(dpkg --print-architecture)
case "$architecture" in
  amd64 | i386)
    archive_uri=http://archive.ubuntu.com/ubuntu/
    security_uri=http://security.ubuntu.com/ubuntu/
    ;;
  *)
    archive_uri=http://ports.ubuntu.com/ubuntu-ports/
    security_uri=http://ports.ubuntu.com/ubuntu-ports/
    ;;
esac

sudo tee "$ARCHIVE_SOURCE_FILE" > /dev/null <<EOF
Types: deb
URIs: $archive_uri
Suites: $release_codename $release_codename-updates $release_codename-backports
Components: main restricted universe multiverse
Signed-By: $KEYRING_FILE

Types: deb
URIs: $security_uri
Suites: $release_codename-security
Components: main restricted universe multiverse
Signed-By: $KEYRING_FILE
EOF

sudo apt-get update

if has_ubuntu_archive; then
  echo "The Ubuntu archive is available as an apt source after adding $ARCHIVE_SOURCE_FILE."
  list_sources
  exit 0
fi

echo "::error::The Ubuntu archive is still not available to apt after adding $ARCHIVE_SOURCE_FILE." >&2
list_sources >&2
exit 1
