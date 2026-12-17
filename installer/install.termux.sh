#!/usr/bin/env sh
set -eu

REPO_URL="https://github.com/notch-io/notch.git"
CLONE_DIR="${NOTCH_SRC_DIR:-$PWD/notch}"
BIN_DIR="${PREFIX:-$HOME/.local}/bin"
VERSION="${NOTCH_VERSION:-}"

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

if ! command -v git >/dev/null 2>&1; then
  if command -v pkg >/dev/null 2>&1; then
    pkg install -y git
  else
    echo "Error: git is required." >&2
    exit 1
  fi
fi

if ! command -v bun >/dev/null 2>&1; then
  echo "Bun not found. Installing Bun..."
  if command -v pkg >/dev/null 2>&1 && pkg show bun >/dev/null 2>&1; then
    pkg install -y bun
  elif command -v curl >/dev/null 2>&1; then
    curl -fsSL https://bun.sh/install | bash
    export PATH="$HOME/.bun/bin:$PATH"
  else
    echo "Error: bun is not installed and neither pkg nor curl is available." >&2
    exit 1
  fi
fi

if [ -d "$CLONE_DIR" ]; then
  echo "Error: target directory already exists: $CLONE_DIR" >&2
  exit 1
fi

if [ -z "$VERSION" ] || [ "$VERSION" = "latest" ]; then
  TAG="$(git ls-remote --tags --refs --sort=-v:refname "$REPO_URL" | head -n 1 | sed 's|.*refs/tags/||')"
else
  case "$VERSION" in
    v*) TAG="$VERSION" ;;
    *) TAG="v${VERSION}" ;;
  esac
fi

if [ -z "$TAG" ]; then
  echo "Error: could not find any release tags on $REPO_URL" >&2
  exit 1
fi

echo "Cloning notch ($TAG) into $CLONE_DIR..."
git clone --depth 1 --branch "$TAG" "$REPO_URL" "$CLONE_DIR"

cd "$CLONE_DIR"
echo "Installing workspace dependencies..."
bun install --frozen-lockfile

echo "Compiling notch binary..."
mkdir -p "$BIN_DIR"
bun build packages/cli/src/index.ts --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --outfile "$BIN_DIR/notch"
chmod +x "$BIN_DIR/notch"

echo "Installed notch ($TAG) to $BIN_DIR/notch"
echo "Run 'notch help' to get started."
