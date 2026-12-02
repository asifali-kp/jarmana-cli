#!/usr/bin/env bash
# Jarmana installer for macOS and Linux.
#
#   ./install.sh                      install from this folder (or the jarmana-*.tgz next to this script)
#   ./install.sh path/to/jarmana.tgz  install from a package file
#   JARMANA_SOURCE=<tgz|folder|git url> bash install.sh
#
# Installs Node.js 20+ if needed, installs the `jarmana` command, then installs
# Claude Code and Antigravity CLI (`agy`). Jarmana does not run without both.
set -euo pipefail

say()  { printf '\033[1;35m▸\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m✗ %s\033[0m\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || pwd)"
OS="$(uname -s)"
case "$OS" in Darwin|Linux) ;; *) die "Unsupported system: $OS (use install.ps1 on Windows)";; esac

# Add a line to the user's shell start-up files (once).
add_to_rc() {
  local line="$1" rc
  for rc in "$HOME/.zshrc" "$HOME/.bashrc" "$HOME/.profile"; do
    [ -f "$rc" ] || [ "$rc" = "$HOME/.profile" ] || continue
    grep -qsF "$line" "$rc" || printf '\n%s\n' "$line" >> "$rc"
  done
}

# ── 1. Node.js 20+ ────────────────────────────────────────────────────────────
node_ok() { have node && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 20 ]; }
if ! node_ok; then
  say "Installing Node.js (Jarmana needs Node 20 or newer)…"
  if [ "$OS" = Darwin ] && have brew; then
    brew install node
  else
    export NVM_DIR="$HOME/.nvm"
    if [ ! -s "$NVM_DIR/nvm.sh" ]; then
      if have curl; then curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
      elif have wget; then wget -qO- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
      else die "Need curl or wget to install Node.js. Install one, or install Node 20+ yourself, then re-run."; fi
    fi
    # shellcheck disable=SC1091
    . "$NVM_DIR/nvm.sh"
    nvm install --lts
    nvm alias default 'lts/*'
  fi
  node_ok || die "Node.js 20+ is still not available. Install it from https://nodejs.org and re-run."
fi
say "Node.js $(node -v)"

# ── 2. Where npm puts global commands (must be writable without sudo) ────────
PREFIX="$(npm prefix -g)"
if [ ! -w "$PREFIX/lib" ] && [ ! -w "$PREFIX" ] && [ "$(id -u)" -ne 0 ]; then
  say "npm's global folder ($PREFIX) needs sudo. Using ~/.npm-global instead."
  mkdir -p "$HOME/.npm-global"
  npm config set prefix "$HOME/.npm-global"
  PREFIX="$HOME/.npm-global"
  add_to_rc 'export PATH="$HOME/.npm-global/bin:$PATH"'
fi
export PATH="$PREFIX/bin:$HOME/.local/bin:$PATH"

# ── 3. The Jarmana package ────────────────────────────────────────────────────
SRC="${1:-${JARMANA_SOURCE:-}}"
if [ -z "$SRC" ]; then
  SRC="$(ls -t "$HERE"/jarmana-*.tgz "$HERE"/dist/jarmana-*.tgz 2>/dev/null | head -n1 || true)"
  [ -z "$SRC" ] && [ -f "$HERE/package.json" ] && SRC="$HERE"
fi
[ -n "$SRC" ] || die "No Jarmana package found. Run this from the Jarmana folder, or: ./install.sh path/to/jarmana-x.y.z.tgz"

TMP=""
if [ -d "$SRC" ]; then
  # Pack the folder, so the install is a copy (a folder install would only link to it).
  TMP="$(mktemp -d)"
  say "Packing $SRC…"
  (cd "$SRC" && npm pack --silent --pack-destination "$TMP" >/dev/null)
  SRC="$(ls "$TMP"/jarmana-*.tgz | head -n1)"
fi

say "Installing jarmana from $SRC…"
JARMANA_SKIP_SETUP=1 npm install -g "$SRC"
[ -n "$TMP" ] && rm -rf "$TMP"

JARMANA="$PREFIX/bin/jarmana"
[ -x "$JARMANA" ] || JARMANA="$(command -v jarmana || true)"
[ -n "$JARMANA" ] || die "jarmana was installed but can't be found. Open a new terminal and run: jarmana setup"

# ── 4. Claude Code + Antigravity CLI (required) ───────────────────────────────
add_to_rc 'export PATH="$HOME/.local/bin:$PATH"'
"$JARMANA" setup

say "Done. Open a new terminal, go to a project folder and type: jarmana"
