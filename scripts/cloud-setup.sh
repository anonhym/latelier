#!/bin/bash
# Setup script for Claude Code cloud sessions.
#
# The cloud environment's "Setup script" setting does not hold a copy of this
# file. It runs the one in the checkout:
#
#   [ -f latelier/scripts/cloud-setup.sh ] && bash latelier/scripts/cloud-setup.sh; exit 0
#
# Contract (docs/en/cloud-environments): runs as root on Ubuntu 24.04, after the
# repository is cloned and before Claude Code launches, once per environment
# cache (~7 days or on edit). Must exit 0 or the session fails to start, and
# finish inside ~5 minutes.
#
# The repo's .claude/settings.json enables only official-marketplace plugins.
# The two third-party plugins below (ponytail, mattpocock-skills) are the
# maintainer's personal choice, not project config, so this script installs
# and enables them at user scope in the cloud container instead.

set -x

# gh: not pre-installed, but /commit-commands, /triage and the issue-tracker
# skills shell out to it. xvfb + Chromium runtime libs: Playwright drives a
# real Electron window in `npm run test:e2e`.
apt-get update -y || true
apt-get install -y --no-install-recommends \
  gh xvfb libnss3 libatk1.0-0t64 libatk-bridge2.0-0t64 libcups2t64 \
  libgbm1 libasound2t64 libgtk-3-0t64 libxss1 || true

# A session keyring: the two secrets-vault e2e specs need one on Linux.
apt-get install -y --no-install-recommends \
  gnome-keyring libsecret-1-0 dbus-daemon dbus-bin || true

# Node 24, to match CI and `engines`. The image ships it in /opt/node24, but
# sessions put /opt/node22/bin first on PATH and keep nothing this script
# exports, so relink the three binaries there. nvm covers an image without it.
if [[ -x /opt/node24/bin/node ]]; then
  export PATH="/opt/node24/bin:$PATH"
  if [[ -d /opt/node22/bin ]]; then
    for bin in node npm npx; do ln -sfn "/opt/node24/bin/$bin" "/opt/node22/bin/$bin"; done
  fi
else
  for d in "$NVM_DIR" /usr/local/nvm /usr/local/share/nvm /root/.nvm /opt/nvm; do
    if [[ -s "$d/nvm.sh" ]]; then export NVM_DIR="$d"; . "$d/nvm.sh"; break; fi
  done
  if command -v nvm >/dev/null 2>&1; then
    nvm install 24 || true
    nvm alias default 24 || true
    nvm use 24 || true
  fi
fi

# Rust, for the Agent Bridge (bridge/, X27): scripts/build-bridge.mjs runs
# cargo inside every `npm run build`, and CI-style runs (CI set) refuse to
# build without it. rustup-init is pinned to one release and verified against
# its published checksum, then the toolchain is the exact release
# bridge/rust-toolchain.toml names (keep RUST_TOOLCHAIN in step with it; this
# script is pasted into the environment settings, so it cannot read the file).
# --no-modify-path: the shell profile is not ours to edit, so the three
# binaries are linked onto /usr/local/bin below instead, the same trick as
# gitnexus, for the same reason (the session's PATH is not this script's).
RUSTUP_VERSION=1.29.3
RUSTUP_SHA256=b1c8cb14e30889e7e2999e6b69e62d9e9b9ffc0f4df8180564d306d9680e6c55
RUST_TOOLCHAIN=1.100.0
if ! command -v cargo >/dev/null 2>&1; then
  rustup_dir=$(mktemp -d)
  if curl -fsSL --proto '=https' --tlsv1.2 --retry 3 --max-time 300 \
       -o "$rustup_dir/rustup-init" \
       "https://static.rust-lang.org/rustup/archive/${RUSTUP_VERSION}/x86_64-unknown-linux-gnu/rustup-init" \
     && echo "${RUSTUP_SHA256}  $rustup_dir/rustup-init" | sha256sum -c -; then
    chmod +x "$rustup_dir/rustup-init"
    "$rustup_dir/rustup-init" -y --no-modify-path --profile minimal \
      --default-toolchain "$RUST_TOOLCHAIN" -c clippy \
      || echo "WARNING: rustup-init failed — the Agent Bridge will not build"
  else
    echo "WARNING: could not download a verified rustup-init — the Agent Bridge will not build"
  fi
  rm -rf "$rustup_dir"
fi
for bin in cargo rustc rustup cargo-clippy clippy-driver; do
  [[ -x "$HOME/.cargo/bin/$bin" ]] && ln -sf "$HOME/.cargo/bin/$bin" "/usr/local/bin/$bin"
done

# GitNexus, globally: .mcp.json runs `gitnexus mcp`, and a global install is
# what the CLI's own resolver prefers (npx on npm 11 hits the arborist crash).
# The index itself is gitignored, so scripts/gitnexus-autoindex.mjs
# builds it in the background on the first cloud session.
npm i -g gitnexus@1.6.12 --ignore-scripts || true

# ...and then onto a PATH the session actually has. `nvm use 24` above moved
# the global prefix under /opt/nvm/versions/node/<ver>/lib/node_modules, but
# nvm rewrites PATH only for THIS script's shell. The session's shell keeps
# /opt/node22/bin and never sees that bin dir, so `gitnexus` came back
# `command not found` and .mcp.json's `command: "gitnexus"` had nothing to
# spawn — the install succeeded and was invisible anyway. /usr/local/bin is on
# PATH in both shells. Running under either Node is fine: gitnexus declares
# `engines: node >=22` and the VM's non-nvm Node is 22.22.2.
gn="$(npm root -g 2>/dev/null)/gitnexus/dist/cli/index.js"
if [[ -f "$gn" ]]; then
  chmod +x "$gn"
  ln -sfn "$gn" /usr/local/bin/gitnexus
else
  echo "WARNING: gitnexus not found at $gn — CLI and .mcp.json will not resolve"
fi

# Warm node_modules into the environment snapshot (the Electron download is
# the slow part). The clone's location is not
# documented, so find it rather than assume.
pkg=$(find /home /workspace /root /srv -maxdepth 4 -name package.json \
        -not -path '*/node_modules/*' 2>/dev/null | head -1)
if [[ -n "$pkg" ]]; then
  (
    cd "$(dirname "$pkg")" || exit
    npm ci --ignore-scripts || exit
    # `npm ci` does not fetch the Electron binary; mongod is warmed as CI does.
    npx --no-install install-electron --no
    node node_modules/mongodb-memory-server/postinstall.js
    [[ -d bridge ]] && cd bridge && rustup toolchain install
  ) || echo "WARNING: could not prepare the checkout — run npm ci by hand"
fi

# `latelier-e2e [args]`: `npm run test:e2e` with what Linux needs around it, run
# from any checkout or worktree. A fresh XDG_DATA_HOME each run, because a
# keyring left by an earlier run stays locked with that run's password.
cat > /usr/local/bin/latelier-e2e <<'EOS'
#!/bin/bash
set -euo pipefail
npx --no-install install-electron --no
export XDG_CURRENT_DESKTOP=GNOME CI=1 XDG_DATA_HOME="$(mktemp -d)"
exec dbus-run-session -- bash -c '
  set -euo pipefail
  openssl rand -hex 16 | tr -d "\n" | gnome-keyring-daemon --unlock --components=secrets >/dev/null
  sleep 2
  exec xvfb-run -a --server-args="-screen 0 1280x1024x24" npm run test:e2e -- "$@"
' bash "$@"
EOS
chmod +x /usr/local/bin/latelier-e2e

# Plugin marketplaces, pre-seeded.
#
# `extraKnownMarketplaces` does NOT take effect in a cloud session.
# Registering a third-party marketplace needs a one-time trust approval, and a
# headless session has nobody to collect it from, so it is skipped silently —
# `known_marketplaces.json` ends up holding only claude-plugins-official, and
# `ponytail@ponytail` / `mattpocock-skills@mattpocock` resolve to nothing. No
# error is printed; the plugins are just absent.
#
# Claude Code reads the registry when it launches, so a SessionStart hook is
# already too late — this setup script is the only lever that lands before it.
# Cloning + registering by hand is what the trust prompt would have done.
#
# Idempotent: re-running fast-forwards each clone and rewrites only its own
# registry entries, leaving claude-plugins-official untouched.
CLAUDE_HOME="${HOME:-/root}/.claude"
MARKETPLACE_DIR="$CLAUDE_HOME/plugins/marketplaces"
mkdir -p "$MARKETPLACE_DIR"

for spec in "ponytail=https://github.com/DietrichGebert/ponytail" \
            "mattpocock=https://github.com/mattpocock/skills"; do
  name="${spec%%=*}"
  url="${spec#*=}"
  dest="$MARKETPLACE_DIR/$name"
  if [[ -d "$dest/.git" ]]; then
    git -C "$dest" fetch --depth 1 origin HEAD && \
      git -C "$dest" reset --hard FETCH_HEAD || true
  else
    git clone --depth 1 "$url" "$dest" || true
  fi
  # A marketplace without this manifest will not load; say so rather than
  # leaving behind the same silent no-op this block exists to fix.
  [[ -f "$dest/.claude-plugin/marketplace.json" ]] || \
    echo "WARNING: $name cloned without .claude-plugin/marketplace.json — plugin will not load"
done

node -e '
const fs = require("node:fs");
const path = require("node:path");
const claudeHome = process.argv[1];
const registry = path.join(claudeHome, "plugins", "known_marketplaces.json");
const repos = { ponytail: "DietrichGebert/ponytail", mattpocock: "mattpocock/skills" };
let known = {};
try { known = JSON.parse(fs.readFileSync(registry, "utf8")); } catch {}
for (const [name, repo] of Object.entries(repos)) {
  known[name] = {
    source: { source: "github", repo },
    installLocation: path.join(claudeHome, "plugins", "marketplaces", name),
    lastUpdated: new Date().toISOString(),
  };
}
fs.mkdirSync(path.dirname(registry), { recursive: true });
fs.writeFileSync(registry, JSON.stringify(known, null, 2));
console.log("registered marketplaces:", Object.keys(known).join(", "));
' "$CLAUDE_HOME" || true

# Plugins, actually installed.
#
# Registering a marketplace is not installing anything from it, and nothing in
# a cloud session ever runs the install, so `installed_plugins.json` stays
# `{"plugins": {}}` and every skill from both marketplaces is absent — the
# same silent no-op, one step further along, that the registry block above
# exists to fix. Each plugin is then enabled at user scope explicitly: the
# repo's settings no longer enable them.
#
# Non-interactive now that the registry is seeded: the trust approval is a
# property of ADDING a marketplace, not of installing from a known one.
# `timeout` because this runs before the session starts and a hang here fails
# the whole launch.
#
# Idempotent: re-installing an already-installed plugin is a no-op.
if command -v claude >/dev/null 2>&1; then
  for plugin in ponytail@ponytail mattpocock-skills@mattpocock; do
    timeout 120 claude plugin install "$plugin" --scope user || \
      echo "WARNING: could not install $plugin — its skills will be missing"
    # Fails harmlessly when install already left it enabled.
    claude plugin enable "$plugin" --scope user || true
  done
  claude plugin list || true
else
  echo "WARNING: claude CLI not on PATH — plugins not installed"
fi

exit 0
