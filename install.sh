#!/bin/sh
# Install Kinbot:  curl -fsSL https://raw.githubusercontent.com/nitoba/kinbot/main/install.sh | sh
#
# Downloads a release from GitHub, checks it against the release's SHA256SUMS, and installs it in
# $THREEBOT_HOME/runtime/versions/<version>, with `current` pointing at it, like T3 Code's installer.
# Then run `threebot up` to set it up and start it in the background.
#
# Settings (environment variables):
#   THREEBOT_VERSION           exact version to install (default: newest release)
#   THREEBOT_HOME              data and installs (default: ~/.threebot)
#   THREEBOT_INSTALL_BIN_DIR   where the `threebot` command goes (default: ~/.local/bin)
#   THREEBOT_RELEASE_BASE_URL  download mirror; files are read from <base>/v<version>/
#   KINBOT_RUNTIME             bun (default) or node: what runs Kinbot. Or pass it to the script:
#                              curl -fsSL <this file's url> | sh -s -- --runtime node
set -eu

REPO="nitoba/kinbot"
HOME_DIR="${THREEBOT_HOME:-$HOME/.threebot}"
BIN_DIR="${THREEBOT_INSTALL_BIN_DIR:-$HOME/.local/bin}"
BASE_URL="${THREEBOT_RELEASE_BASE_URL:-https://github.com/$REPO/releases/download}"

say() { printf '%s\n' "$*"; }
die() { printf 'kinbot install: %s\n' "$*" >&2; exit 1; } # fork

fetch() { # fetch <url> <file>
  if command -v curl >/dev/null 2>&1; then curl -fsSL --retry 3 -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then wget -q -O "$2" "$1"
  else die "needs curl or wget"; fi
}
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1
  else die "needs sha256sum or shasum"; fi
}

# fork: the runtime that runs Kinbot: --runtime, then KINBOT_RUNTIME, then the one an earlier install chose on purpose
# (THREEBOT_HOME/runtime-choice, so running this again keeps it), else bun (docs/design/BUN.md, slices 5 and 7).
trim() { printf '%s' "$1" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//'; }
RUNTIME=""; RUNTIME_SOURCE=""
if [ -n "$(trim "${KINBOT_RUNTIME:-}")" ]; then RUNTIME="$KINBOT_RUNTIME"; RUNTIME_SOURCE="KINBOT_RUNTIME"; fi
while [ $# -gt 0 ]; do
  case "$1" in
    --runtime=*) RUNTIME="${1#--runtime=}"; RUNTIME_SOURCE="--runtime"; shift ;;
    --runtime) [ $# -ge 2 ] || die "--runtime needs a value: node or bun"; RUNTIME="$2"; RUNTIME_SOURCE="--runtime"; shift 2 ;;
    *) die "Unknown argument \"$1\"" ;;
  esac
done
if [ -n "$RUNTIME_SOURCE" ]; then
  RUNTIME_NAME="$(trim "$RUNTIME" | tr 'A-Z' 'a-z')"
  case "$RUNTIME_NAME" in node|bun) ;; *) die "Unknown runtime \"$RUNTIME\" in $RUNTIME_SOURCE. Use node or bun." ;; esac
elif [ -f "$HOME_DIR/runtime-choice" ] && [ "$(tr -d '[:space:]' < "$HOME_DIR/runtime-choice" | tr 'A-Z' 'a-z')" = node ]; then RUNTIME_NAME=node
else RUNTIME_NAME=bun; fi

# fork: Kinbot runs on Bun, which also installs its dependencies. With Node as the runtime (--runtime node) Node has to
# be there too; with Bun, Node isn't needed at all, and Bun has to be one Kinbot was measured on.
[ "$RUNTIME_NAME" != bun ] || command -v bun >/dev/null 2>&1 || die "Bun 1.4.4 or newer is required to run Kinbot: https://bun.sh"
[ "$RUNTIME_NAME" != bun ] || bun -e 'const [a,b,c]=process.versions.bun.split(".").map(Number); process.exit(a>1||(a===1&&(b>4||(b===4&&c>=4)))?0:1)' \
  || die "Bun 1.4.4 or newer is required to run Kinbot; this is $(bun --version)"
[ "$RUNTIME_NAME" = bun ] || command -v node >/dev/null 2>&1 || die "Node.js 22.18 or newer is required: https://nodejs.org"
command -v bun >/dev/null 2>&1 || die "Bun is required to install the server dependencies: https://bun.sh"
[ "$RUNTIME_NAME" = bun ] || node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=18)?0:1)' \
  || die "Node.js 22.18 or newer is required; this is $(node --version)"
command -v tar >/dev/null 2>&1 || die "needs tar"

VERSION="${THREEBOT_VERSION:-}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM
if [ -z "$VERSION" ]; then
  fetch "https://api.github.com/repos/$REPO/releases/latest" "$TMP/latest.json" || die "couldn't find the latest release"
  VERSION="$(sed -n 's/.*"tag_name": *"v\{0,1\}\([^"]*\)".*/\1/p' "$TMP/latest.json" | head -n 1)"
  [ -n "$VERSION" ] || die "couldn't read the latest release"
fi
VERSION="${VERSION#v}"
ARCHIVE="threebot-$VERSION.tar.gz"

say "Downloading Kinbot $VERSION"
fetch "$BASE_URL/v$VERSION/$ARCHIVE" "$TMP/$ARCHIVE" || die "download failed: $BASE_URL/v$VERSION/$ARCHIVE"
fetch "$BASE_URL/v$VERSION/SHA256SUMS" "$TMP/SHA256SUMS" || die "download failed: SHA256SUMS"
EXPECTED="$(awk -v f="$ARCHIVE" '$2==f || $2=="*"f {print $1}' "$TMP/SHA256SUMS")"
[ -n "$EXPECTED" ] || die "SHA256SUMS has no entry for $ARCHIVE"
ACTUAL="$(sha256 "$TMP/$ARCHIVE")"
[ "$EXPECTED" = "$ACTUAL" ] || die "checksum mismatch for $ARCHIVE (expected $EXPECTED, got $ACTUAL)"

VERSIONS="$HOME_DIR/runtime/versions"
TARGET="$VERSIONS/$VERSION"
mkdir -p "$VERSIONS"
if [ ! -f "$TARGET/.install-complete" ]; then
  STAGING="$(mktemp -d "$VERSIONS/.staging-XXXXXX")"
  tar -xzf "$TMP/$ARCHIVE" -C "$STAGING" --strip-components=1
  say "Installing server dependencies"
  (cd "$STAGING/server" && bun install --frozen-lockfile --production --silent) || { rm -rf "$STAGING"; die "bun install failed"; }
  date > "$STAGING/.install-complete"
  rm -rf "$TARGET"
  mv "$STAGING" "$TARGET"
fi

# `current` is the version the service runs; the one it replaces stays as `previous`.
RUNTIME="$HOME_DIR/runtime"
if [ -L "$RUNTIME/current" ] && [ "$(readlink "$RUNTIME/current")" != "$TARGET" ]; then
  ln -sfn "$(readlink "$RUNTIME/current")" "$RUNTIME/previous"
fi
ln -sfn "$TARGET" "$RUNTIME/current"

mkdir -p "$BIN_DIR"
# fork: a runtime asked for on purpose is written down where the service reads it, so the move to Bun never undoes it
# (Bun is only written over an earlier choice or when --runtime says it).
if [ -n "$RUNTIME_SOURCE" ] && { [ "$RUNTIME_NAME" = node ] || [ "$RUNTIME_SOURCE" = "--runtime" ] || [ -f "$HOME_DIR/runtime-choice" ]; }; then
  printf '%s\n' "$RUNTIME_NAME" > "$HOME_DIR/runtime-choice"
fi
# fork: an install that ran on Node before gets Bun now: say so, and how to stay.
if [ "$RUNTIME_NAME" = bun ] && [ -f "$BIN_DIR/kinbot" ] && ! grep -qF 'KINBOT_RUNTIME:-bun}' "$BIN_DIR/kinbot"; then
  MOVED_TO_BUN=1
fi
# fork: the runtime's own PATH entry, never the versioned folder it resolves to (what `stableRuntime` finds).
if [ "$RUNTIME_NAME" = bun ]; then BUN="$(command -v bun)"; else NODE="$(command -v node)"; fi
# fork: `kinbot` is the command; `threebot` stays as an alias so older scripts keep working.
for CMD in kinbot threebot; do
if [ "$RUNTIME_NAME" = bun ]; then
# fork: Bun gets --no-env-file (it would read the .env files of whatever folder the command runs in; Node never did)
# and KINBOT_RUNTIME, so `kinbot up`, `kinbot service install` and `kinbot bridge install` pick Bun too, unless the
# shell sets it.
cat > "$BIN_DIR/$CMD" <<EOF
#!/bin/sh
# Written by the Kinbot installer: runs the installed version.
THREEBOT_HOME="\${THREEBOT_HOME:-$HOME_DIR}" KINBOT_RUNTIME="\${KINBOT_RUNTIME:-bun}" exec "$BUN" --no-env-file "$RUNTIME/current/server/cli.mjs" "\$@"
EOF
else
cat > "$BIN_DIR/$CMD" <<EOF
#!/bin/sh
# Written by the Kinbot installer: runs the installed version.
THREEBOT_HOME="\${THREEBOT_HOME:-$HOME_DIR}" exec "$NODE" "$RUNTIME/current/server/cli.mjs" "\$@"
EOF
fi
chmod 755 "$BIN_DIR/$CMD"
done

say ""
say "Kinbot $VERSION is installed."
[ -z "${MOVED_TO_BUN:-}" ] || say "It ran on Node.js before and runs on Bun now. To stay on Node.js: install.sh --runtime node."
case ":$PATH:" in *":$BIN_DIR:"*) ;; *) say "Add $BIN_DIR to your PATH, or run $BIN_DIR/kinbot directly." ;; esac
say "Next: run \`kinbot up\` to connect it to T3 Code and start it in the background."
