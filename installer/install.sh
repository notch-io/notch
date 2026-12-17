#!/usr/bin/env sh
set -eu

REPO="notch-io/notch"
INSTALL_DIR="${NOTCH_INSTALL_DIR:-$HOME/.local/bin}"
VERSION="${NOTCH_VERSION:-latest}"

while [ $# -gt 0 ]; do
  case "$1" in
    --version)
      if [ $# -lt 2 ] || [ -z "$2" ]; then
        echo "Error: --version requires a tag (e.g. --version v1.0.0)" >&2
        exit 1
      fi
      VERSION="$2"
      shift 2
      ;;
    --version=*)
      VERSION="${1#--version=}"
      shift
      ;;
    *)
      VERSION="$1"
      shift
      ;;
  esac
done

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
  BASE_URL="https://github.com/${REPO}/releases/latest/download"
else
  case "$VERSION" in
    v*) TAG="$VERSION" ;;
    *) TAG="v${VERSION}" ;;
  esac
  BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"
fi
URL="${BASE_URL}/${ASSET}"
SUMS_URL="${BASE_URL}/SHA256SUMS.txt"

mkdir -p "$INSTALL_DIR"
TMP_FILE="$(mktemp "${INSTALL_DIR}/notch.tmp.XXXXXX")"
TMP_SUMS="$(mktemp "${INSTALL_DIR}/notch.sums.XXXXXX")"
trap 'rm -f "$TMP_FILE" "$TMP_SUMS"' EXIT

echo "Downloading ${ASSET} from ${URL}..."
if command -v curl >/dev/null 2>&1; then
  curl -fsSL "$URL" -o "$TMP_FILE"
  curl -fsSL "$SUMS_URL" -o "$TMP_SUMS"
elif command -v wget >/dev/null 2>&1; then
  wget -qO "$TMP_FILE" "$URL"
  wget -qO "$TMP_SUMS" "$SUMS_URL"
else
  echo "Error: curl or wget is required to download notch." >&2
  exit 1
fi

EXPECTED_SHA="$(awk -v asset="$ASSET" '$2 == asset { print $1; exit }' "$TMP_SUMS")"
if [ -z "$EXPECTED_SHA" ]; then
  echo "Error: checksum for ${ASSET} not found in SHA256SUMS.txt" >&2
  exit 1
fi
if command -v sha256sum >/dev/null 2>&1; then
  ACTUAL_SHA="$(sha256sum "$TMP_FILE" | awk '{ print $1 }')"
elif command -v shasum >/dev/null 2>&1; then
  ACTUAL_SHA="$(shasum -a 256 "$TMP_FILE" | awk '{ print $1 }')"
else
  echo "Error: sha256sum or shasum is required to verify download integrity." >&2
  exit 1
fi
if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  echo "Error: SHA-256 mismatch for ${ASSET} (expected ${EXPECTED_SHA}, got ${ACTUAL_SHA})" >&2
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
