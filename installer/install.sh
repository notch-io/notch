#!/usr/bin/env sh
set -eu

REPO="notch-io/notch"
INSTALL_DIR="${NOTCH_INSTALL_DIR:-$HOME/.local/bin}"
VERSION="${NOTCH_VERSION:-${1:-latest}}"

OS="$(uname -s)"
ARCH="$(uname -m)"

case "$OS" in
  Linux) OS_PART="linux" ;;
  Darwin) OS_PART="darwin" ;;
  *)
    echo "Unsupported OS: $OS" >&2
    exit 1
    ;;
esac

case "$ARCH" in
  x86_64 | amd64) ARCH_PART="x64" ;;
  arm64 | aarch64) ARCH_PART="arm64" ;;
  *)
    echo "Unsupported architecture: $ARCH" >&2
    exit 1
    ;;
esac

ASSET="notch-${OS_PART}-${ARCH_PART}"

if [ "$VERSION" = "latest" ]; then
  URL="https://github.com/${REPO}/releases/latest/download/${ASSET}"
else
  case "$VERSION" in
    v*) TAG="$VERSION" ;;
    *) TAG="v${VERSION}" ;;
  esac
  URL="https://github.com/${REPO}/releases/download/${TAG}/${ASSET}"
fi

mkdir -p "$INSTALL_DIR"
TMP_FILE="$(mktemp "${INSTALL_DIR}/notch.tmp.XXXXXX")"
trap 'rm -f "$TMP_FILE"' EXIT

echo "Downloading ${ASSET} from ${URL}..."
if command -v curl >/dev/null 2>&1; then
  curl -fsSL "$URL" -o "$TMP_FILE"
elif command -v wget >/dev/null 2>&1; then
  wget -qO "$TMP_FILE" "$URL"
else
  echo "Error: curl or wget is required to download notch." >&2
  exit 1
fi

chmod +x "$TMP_FILE"
mv -f "$TMP_FILE" "${INSTALL_DIR}/notch"

echo "Installed notch to ${INSTALL_DIR}/notch"

case ":${PATH}:" in
  *":${INSTALL_DIR}:"*) ;;
  *)
    echo ""
    echo "Add ${INSTALL_DIR} to your PATH:"
    echo "  export PATH=\"${INSTALL_DIR}:\$PATH\""
    ;;
esac
