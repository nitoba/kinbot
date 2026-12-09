#!/bin/sh
# Install Kinbot:  curl -fsSL https://raw.githubusercontent.com/nitoba/kinbot/main/install.sh | sh
#
# One command, nothing else to do in a terminal. It checks what is missing and installs only that:
#   1. Bun 1.4.4 or newer (the official installer, into ~/.bun, no sudo);
#   2. the T3 Code `t3` command (t3.codes/install.sh, stable channel), only when it is needed;
#   3. T3 Code as a background service, unless one already answers on 127.0.0.1:3773 (the desktop app counts) or the
#      desktop app is installed but closed (then it asks to open T3 Code instead: two T3 Codes would fight);
#   4. Kinbot itself, from a GitHub release checked against the release's SHA256SUMS, in
#      $KINBOT_HOME/runtime/versions/<version> with `current` pointing at it, like T3 Code's installer;
#   5. `kinbot up` (token, background service) and `loginctl enable-linger` where it is allowed;
#   6. the name https://kinbot.localhost for Kinbot (`kinbot address setup`), after asking "[S/n]" (Enter is yes; no terminal means
#      no): it asks the administrator password once, to trust a certificate and start a small proxy, or reuses a portless proxy
#      that already runs. Anything that fails is undone and leaves Kinbot at http://127.0.0.1:3780, which keeps working;
#   7. the browser, at Kinbot's welcome page.
# Running it again changes nothing that is already right, and never touches a T3 Code that is already running.
#
# Settings (environment variables):
#   KINBOT_VERSION           exact version to install (default: newest release)
#   KINBOT_HOME              data and installs (default: ~/.kinbot)
#   KINBOT_INSTALL_BIN_DIR   where the `kinbot` command goes (default: ~/.local/bin)
#   KINBOT_RELEASE_BASE_URL  download mirror; files are read from <base>/v<version>/
#   KINBOT_RUNTIME             bun (default) or node: what runs Kinbot. Or pass it to the script:
#                              curl -fsSL <this file's url> | sh -s -- --runtime node
#   KINBOT_ADDRESS             off (or --no-address): don't set up https://kinbot.localhost; stay at http://127.0.0.1:3780.
#                              on: set it up without asking (needs a terminal for the password). Unset: ask, when there is a terminal.
#   KINBOT_T3_URL              where T3 Code answers (default: T3_URL in KINBOT_HOME/.env, else http://127.0.0.1:3773)
#   KINBOT_T3_WAIT             seconds to wait for a closed T3 Code desktop app to be opened (default: 30)
#   KINBOT_BUN_INSTALL_URL     Bun's installer (default: https://bun.sh/install)
#   KINBOT_T3_INSTALL_URL      T3 Code's installer (default: https://t3.codes/install.sh)
#   The same settings under their old names (THREEBOT_VERSION, THREEBOT_HOME, THREEBOT_INSTALL_BIN_DIR, THREEBOT_RELEASE_BASE_URL) still
#   work, and say they are going away.
#   T3CODE_HOME, T3CODE_INSTALL_BIN_DIR   passed on to T3 Code's installer; BUN_INSTALL to Bun's
set -eu

REPO="nitoba/kinbot"
# fork: the settings still work under their Threebot names (THREEBOT_VERSION, THREEBOT_INSTALL_BIN_DIR, THREEBOT_RELEASE_BASE_URL,
# THREEBOT_HOME): the new name wins, and the old one is said to be going away.
OLD_NAMES=""
for NAME in VERSION INSTALL_BIN_DIR RELEASE_BASE_URL; do
  eval "OLD=\${THREEBOT_$NAME:-}"; eval "NEW=\${KINBOT_$NAME:-}"
  if [ -n "$OLD" ] && [ -z "$NEW" ]; then eval "KINBOT_$NAME=\$OLD"; OLD_NAMES="$OLD_NAMES THREEBOT_$NAME"; fi
done
# The data folder: KINBOT_HOME, else THREEBOT_HOME unless it only names the old default, else ~/.kinbot.
if [ -z "${KINBOT_HOME:-}" ] && [ -n "${THREEBOT_HOME:-}" ] && [ "$THREEBOT_HOME" != "$HOME/.threebot" ]; then
  KINBOT_HOME="$THREEBOT_HOME"; OLD_NAMES="$OLD_NAMES THREEBOT_HOME"
fi
HOME_DIR="${KINBOT_HOME:-$HOME/.kinbot}"
BIN_DIR="${KINBOT_INSTALL_BIN_DIR:-$HOME/.local/bin}"
BASE_URL="${KINBOT_RELEASE_BASE_URL:-https://github.com/$REPO/releases/download}"
BUN_HOME="${BUN_INSTALL:-$HOME/.bun}" # fork: where Bun's own installer puts it, and the fixed path the launcher uses
BUN_INSTALL_URL="${KINBOT_BUN_INSTALL_URL:-https://bun.sh/install}" # fork
T3_INSTALL_URL="${KINBOT_T3_INSTALL_URL:-https://t3.codes/install.sh}" # fork
T3_HOME="${T3CODE_HOME:-$HOME/.t3}" # fork
T3_BIN_DIR="${T3CODE_INSTALL_BIN_DIR:-$HOME/.local/bin}" # fork

say() { printf '%s\n' "$*"; }
die() { printf 'kinbot install: %s\n' "$*" >&2; exit 1; } # fork
for NAME in $OLD_NAMES; do say "Aviso: $NAME ainda funciona, mas vai sair: use KINBOT_${NAME#THREEBOT_}."; done

# fork: an install from before the rename keeps its data in ~/.threebot. It moves to ~/.kinbot with one rename (never a copy),
# and ~/.threebot stays as a link to it: T3 Code's projects still name the bots by that path. The same step runs again, on its own,
# in `kinbot` (server/fork-home-migration.mts), so a run cut here is finished there. Both folders with data: nothing is touched.
dir_is_empty() { for f in "$1"/* "$1"/.[!.]* "$1"/..?*; do if [ -e "$f" ] || [ -L "$f" ]; then return 1; fi; done; return 0; }
if [ "$HOME_DIR" = "$HOME/.kinbot" ]; then
  if [ -d "$HOME/.threebot" ] && [ ! -L "$HOME/.threebot" ]; then
    if [ ! -e "$HOME/.kinbot" ] || { [ -d "$HOME/.kinbot" ] && dir_is_empty "$HOME/.kinbot"; }; then
      [ ! -d "$HOME/.kinbot" ] || rmdir "$HOME/.kinbot"
      # The mark goes in first, so it is inside the new folder: it is what tells a cut move (which gets its link) from a fresh install.
      : > "$HOME/.threebot/.moving-from-threebot" || die "não consegui escrever em ~/.threebot, então ele fica onde está."
      mv "$HOME/.threebot" "$HOME/.kinbot" || die "não consegui renomear ~/.threebot para ~/.kinbot. Nada foi copiado nem apagado."
      ln -s .kinbot "$HOME/.threebot" || die "renomeei ~/.threebot para ~/.kinbot, mas não consegui criar o link ~/.threebot. Rode: ln -s .kinbot ~/.threebot"
      say "Mudei a pasta de dados de ~/.threebot para ~/.kinbot (e deixei ~/.threebot como atalho)."
    else
      die "existem dados em ~/.threebot e em ~/.kinbot. Não vou escolher por você nem juntar as duas. Para ficar com ~/.kinbot: mv ~/.threebot ~/.threebot.old. Para ficar com ~/.threebot: mv ~/.kinbot ~/.kinbot.old e rode com KINBOT_HOME=\$HOME/.threebot."
    fi
  elif [ ! -e "$HOME/.kinbot" ] && [ -L "$HOME/.threebot" ]; then
    : > "$HOME/.threebot/.moving-from-threebot" || die "não consegui escrever em ~/.threebot, então ele fica onde está."
    mv "$HOME/.threebot" "$HOME/.kinbot" && ln -s .kinbot "$HOME/.threebot" || die "não consegui mudar ~/.threebot para ~/.kinbot"
  fi
fi

fetch() { # fetch <url> <file>
  if command -v curl >/dev/null 2>&1; then curl -fsSL --retry 3 -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then wget -q -O "$2" "$1"
  else die "preciso do curl ou do wget"; fi
}
# fork: the answer of a short request, empty when nothing answers; `probe` only asks whether something does.
get() { # get <url>
  if command -v curl >/dev/null 2>&1; then curl -fsS --max-time 3 "$1" 2>/dev/null
  elif command -v wget >/dev/null 2>&1; then wget -q -T 3 -O - "$1" 2>/dev/null
  else return 1; fi
}
probe() { get "$1" >/dev/null; } # fork
# fork: a setting from KINBOT_HOME/.env (what `kinbot up` saves there), the way the app reads it: quotes and a comment dropped.
env_value() { # env_value <NAME>
  sed -n "s/^[[:space:]]*$1=[\"']\{0,1\}\([^\"'#[:space:]]*\).*/\1/p" "$HOME_DIR/.env" 2>/dev/null | head -n 1 || true
}
T3_URL="${KINBOT_T3_URL:-$(env_value T3_URL)}"; T3_URL="${T3_URL:-http://127.0.0.1:3773}" # fork
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1
  else die "preciso do sha256sum ou do shasum"; fi
}

# fork: Node 22.18 or newer; what the launcher may run.
node_ok() { [ -x "$1" ] && "$1" -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=18)?0:1)' >/dev/null 2>&1; }
# fork: a path that only means something in one shell or follows a version manager (fnm's per-shell folder is wiped at
# reboot; nvm's current, Volta, asdf, mise and nodenv shims point wherever the project or version says; vite-plus's `bin/bun`
# links to its `vp`, which picks a Bun by folder and HOME and runs it from a folder named after that version). Never persisted.
shim_path() {
  case "$1" in
    */fnm_multishells/*|*/.nvm/current/*|*/.volta/bin/*|*/.asdf/shims/*|*/mise/shims/*|*/.nodenv/shims/*) return 0 ;;
  esac
  vite_plus_path "$1"
}
# fork (#84): a file in vite-plus's home (~/.vite-plus, VITE_PLUS_HOME, or an XDG share/vite-plus), by its layout: its `bin`, the
# runtimes it downloads, its versions. A project folder that is merely named vite-plus doesn't count; a home moved anywhere
# else still does, by vite-plus's own `vp` next to the file. Same rule as isVitePlusPath in server/fork-runtime.mts.
vite_plus_path() {
  vite_plus_layout "$1" && return 0
  case "$1" in */*) ;; *) return 1 ;; esac
  vp_dir="${1%/*}"
  [ -e "$vp_dir/vp" ] || return 1
  # A `vp` beside it means vite-plus's home only in that home's layout: `bun add -g vite-plus` and `npm i -g vite-plus` also put
  # a `vp` next to a real Bun or Node. Its home holds the runtimes it downloads beside `bin`, and its `bun` and `node` link to `vp`.
  if [ -d "${vp_dir%/*}/package_manager" ] || [ -d "${vp_dir%/*}/js_runtime" ]; then return 0; fi
  [ -L "$1" ] || return 1
  vp_target="$(readlink -f "$1" 2>/dev/null || readlink "$1" 2>/dev/null || true)"
  [ -n "$vp_target" ] && vite_plus_layout "$vp_target"
}
# fork (#84): vite-plus's own `vp`, or a file inside its home's layout.
vite_plus_layout() {
  case "${1##*/}" in vp) return 0 ;; esac
  for entry in bin package_manager js_runtime current '[0-9]*'; do
    case "$1" in */.vite-plus/$entry/*|*/share/vite-plus/$entry/*) return 0 ;; esac
    if [ -n "${VITE_PLUS_HOME:-}" ]; then
      case "$1" in "${VITE_PLUS_HOME%/}"/$entry/*) return 0 ;; esac
    fi
  done
  return 1
}
# fork: the Node a launcher gets. One an earlier launcher names stays when it is stable, still there and new enough.
# Otherwise the `node` on PATH, unless that is a per-shell path: then the real binary behind it.
stable_node() {
  kept="$(sed -n 's/^.*exec "\([^"]*\)" "[^"]*cli\.mjs".*$/\1/p' "$BIN_DIR/kinbot" 2>/dev/null | head -n 1 || true)"
  case "$kept" in
    */node) if ! shim_path "$kept" && node_ok "$kept"; then printf '%s' "$kept"; return 0; fi ;;
  esac
  found="$(command -v node)"
  if shim_path "$found"; then
    real="$(readlink -f "$found" 2>/dev/null || true)"
    if [ -z "$real" ] || shim_path "$real"; then
      # fork (#84): vite-plus's `node` is never run: it downloads a Node for every new HOME and answers with a versioned folder
      # that goes away when it switches. A stable `node` further down PATH is used instead, as stableRuntime does.
      if vite_plus_path "$found" || vite_plus_path "$real"; then
        real="$(path_node)"
        [ -n "$real" ] || die "O node do seu PATH é do vite-plus, que troca de versão sozinho. Instale o Node.js 22.18 ou mais novo (https://nodejs.org) ou use --runtime bun."
      else real="$("$found" -p process.execPath)"; fi
    fi
    found="$real"
  fi
  printf '%s' "$found"
}
# fork (#84): the first `node` on PATH that is neither a shim nor vite-plus's, and new enough; nothing when there is none.
path_node() {
  pn_rest="$PATH"
  while [ -n "$pn_rest" ]; do
    pn_dir="${pn_rest%%:*}"
    case "$pn_rest" in *:*) pn_rest="${pn_rest#*:}" ;; *) pn_rest="" ;; esac
    if [ -n "$pn_dir" ] && [ -x "$pn_dir/node" ] && ! shim_path "$pn_dir/node" && node_ok "$pn_dir/node"; then
      printf '%s' "$pn_dir/node"; return 0
    fi
  done
  return 0
}

# fork: everything below runs from `main`, called on the last line, so a download cut short runs nothing at all.
main() {

# fork: the runtime that runs Kinbot: --runtime, then KINBOT_RUNTIME, then the one an earlier install chose on purpose
# (KINBOT_HOME/runtime-choice, so running this again keeps it), else bun (docs/design/BUN.md, slices 5 and 7).
trim() { printf '%s' "$1" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//'; }
RUNTIME=""; RUNTIME_SOURCE=""
if [ -n "$(trim "${KINBOT_RUNTIME:-}")" ]; then RUNTIME="$KINBOT_RUNTIME"; RUNTIME_SOURCE="KINBOT_RUNTIME"; fi
while [ $# -gt 0 ]; do
  case "$1" in
    --runtime=*) RUNTIME="${1#--runtime=}"; RUNTIME_SOURCE="--runtime"; shift ;;
    --runtime) [ $# -ge 2 ] || die "--runtime precisa de um valor: node ou bun"; RUNTIME="$2"; RUNTIME_SOURCE="--runtime"; shift 2 ;;
    --no-address) KINBOT_ADDRESS=off; shift ;; # fork
    *) die "Argumento desconhecido \"$1\"" ;;
  esac
done
if [ -n "$RUNTIME_SOURCE" ]; then
  RUNTIME_NAME="$(trim "$RUNTIME" | tr 'A-Z' 'a-z')"
  case "$RUNTIME_NAME" in node|bun) ;; *) die "Runtime desconhecido \"$RUNTIME\" em $RUNTIME_SOURCE. Use node ou bun." ;; esac
elif [ -f "$HOME_DIR/runtime-choice" ] && [ "$(tr -d '[:space:]' < "$HOME_DIR/runtime-choice" | tr 'A-Z' 'a-z')" = node ]; then RUNTIME_NAME=node
else RUNTIME_NAME=bun; fi

# fork: the system this runs on, asked once (Darwin is macOS).
OS="$(uname -s)"

command -v tar >/dev/null 2>&1 || die "preciso do tar"
[ "$RUNTIME_NAME" = bun ] || command -v node >/dev/null 2>&1 || die "Precisa do Node.js 22.18 ou mais novo: https://nodejs.org"
# fork (#84): vite-plus's `node` isn't run to ask its version (stable_node looks past it, or says why it can't).
[ "$RUNTIME_NAME" = bun ] || vite_plus_path "$(command -v node)" || node_ok "$(command -v node)" \
  || die "Precisa do Node.js 22.18 ou mais novo; aqui tem o $(node --version)"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM

# ---- 1. Bun ----
# fork: Kinbot runs on Bun, which also installs its dependencies, whatever the runtime. It has to be one Kinbot was
# measured on (1.4.4+; a prerelease of 1.4.4 counts as older). One that is missing or too old is replaced by Bun's own
# installer, into ~/.bun with no sudo, and that fixed path is what the launcher runs.
bun_ok() { [ -x "$1" ] && "$1" -e 'const [a,b,c]=process.versions.bun.split(".").map(Number); process.exit(a>1||(a===1&&(b>4||(b===4&&c>=4)))?0:1)' >/dev/null 2>&1; }
# fork (#84): a version manager's `bun` is never run nor written: its Bun moves when the manager switches (vite-plus also downloads
# one for every new HOME). Bun's own install in ~/.bun is used instead, installed when it is missing or too old.
find_bun() {
  for candidate in "$(command -v bun 2>/dev/null || true)" "$BUN_HOME/bin/bun"; do
    if [ -z "$candidate" ] || shim_path "$candidate"; then continue; fi
    if bun_ok "$candidate"; then printf '%s' "$candidate"; return 0; fi
  done
  return 1
}
# The tail of what a helper installer printed, so a failure says why.
explain() { sed 's/^/  /' "$1" | tail -n 6 >&2; }
# fork: what to do when Bun's installer fails: macOS ships unzip, so the way out there is Homebrew's Bun.
bun_failed() {
  if [ "$OS" = Darwin ]; then die "o instalador do Bun falhou. Instale o Bun pelo Homebrew (brew install oven-sh/bun/bun) e rode este comando de novo."; fi
  die "o instalador do Bun falhou. Se faltar o programa unzip, instale-o (sudo dnf install unzip, ou sudo apt install unzip) e rode este comando de novo."
}
say "Conferindo o Bun..."
BUN="$(find_bun || true)"
if [ -z "$BUN" ] && shim_path "$(command -v bun 2>/dev/null || true)"; then
  say "O bun do seu PATH é de um gerenciador de versões; o Kinbot usa o Bun oficial, em $BUN_HOME."
fi
if [ -z "$BUN" ]; then
  say "Instalando o Bun (leva cerca de um minuto)..."
  fetch "$BUN_INSTALL_URL" "$TMP/bun-install.sh" || die "não consegui baixar o instalador do Bun: $BUN_INSTALL_URL"
  command -v bash >/dev/null 2>&1 || die "o instalador do Bun precisa do bash"
  bash "$TMP/bun-install.sh" </dev/null >"$TMP/bun-install.log" 2>&1 \
    || { explain "$TMP/bun-install.log"; bun_failed; }
  BUN="$(find_bun || true)"
  [ -n "$BUN" ] || die "o Bun foi instalado, mas não é a versão 1.4.4 ou mais nova. Rode \`bun upgrade\` e tente de novo."
fi
say "Bun $("$BUN" --version) pronto."

# ---- 2 and 3. T3 Code ----
# fork: a T3 Code that answers (the desktop app, or a service already running) is used as it is. The `t3` command is only
# needed to start T3 Code as a service, or to ask a running one for the token `kinbot up` saves.
find_t3() {
  for candidate in "$(command -v t3 2>/dev/null || true)" "$T3_BIN_DIR/t3" "${T3CODE_HOME:-$HOME/.t3}/bin/t3"; do
    if [ -n "$candidate" ] && [ -x "$candidate" ]; then printf '%s' "$candidate"; return 0; fi
  done
  candidate="$(server_t3)"
  [ -n "$candidate" ] && [ -x "$candidate" ] && printf '%s' "$candidate"
}
# fork: the `t3` of the T3 Code that answers, in the version folder it runs from. A T3 Code started over SSH by T3 Code
# on another machine has only that one: no `t3` on PATH. Installing T3's stable `t3` next to it would write a second
# version into T3's home and ask a token from a CLI older than the server.
server_t3() {
  server_version="$(get "$T3_URL/.well-known/t3/environment" | sed -n 's/.*"serverVersion" *: *"\([0-9][0-9A-Za-z.+_-]*\)".*/\1/p' | head -n 1 || true)"
  [ -z "$server_version" ] || printf '%s' "$T3_HOME/runtime/versions/$server_version/t3"
}
# fork: the token `kinbot up` saved: in the file T3_TOKEN_FILE names (environment, then KINBOT_HOME/.env, as the app
# reads it), else KINBOT_HOME/t3-token; or T3_TOKEN itself, in the environment or in .env.
have_token() {
  token_file="${T3_TOKEN_FILE:-$(env_value T3_TOKEN_FILE)}"
  [ -n "${T3_TOKEN:-}" ] || [ -s "${token_file:-$HOME_DIR/t3-token}" ] || { [ -f "$HOME_DIR/.env" ] && grep -Eq '^[[:space:]]*T3_TOKEN=.+' "$HOME_DIR/.env"; }
}
# fork: signs that T3 Code's desktop app is on this machine (it may just be closed): its data folder, a token saved for
# it, or the `t3` command it writes, which runs its AppImage.
t3_seen() {
  [ -d "$T3_HOME/userdata" ] || have_token || grep -qs -e 'desktop app' -e 'AppImage' "$T3_HOME/bin/t3"
}
say "Conferindo o T3 Code..."
T3_RUNNING=""
if probe "$T3_URL/.well-known/t3/environment"; then T3_RUNNING=1; fi
T3_CLOSED=""
# fork: nothing answers but T3 Code is there (the desktop app, closed): a service now would be a second T3 Code fighting
# the first one. Ask for the app to be opened, wait a little, and only go on without it when the token is already saved.
if [ -z "$T3_RUNNING" ] && t3_seen; then
  say "O T3 Code está instalado, mas fechado. Abra o T3 Code; vou esperar um pouco..."
  T3_WAIT=0
  while [ "$T3_WAIT" -lt "${KINBOT_T3_WAIT:-30}" ] && [ -z "$T3_RUNNING" ]; do
    sleep 1
    T3_WAIT=$((T3_WAIT + 1))
    if probe "$T3_URL/.well-known/t3/environment"; then T3_RUNNING=1; fi
  done
  if [ -z "$T3_RUNNING" ]; then
    have_token || die "o T3 Code está instalado, mas fechado. Abra o T3 Code e rode este comando de novo."
    T3_CLOSED=1
    say "O T3 Code continua fechado. Sigo sem ele: o Kinbot conecta quando você abrir o T3 Code."
  fi
fi
T3="$(find_t3 || true)"
if [ -n "$T3_RUNNING" ]; then
  say "O T3 Code já está rodando em $T3_URL. Vou usar ele, sem mexer."
fi
# fork: T3 Code's installer has no `t3` command for Intel Macs ("there is no t3 CLI for Intel Macs"), so there the desktop
# app is the only way. A shell running under Rosetta on an Apple Silicon Mac says x86_64 too: its installer is run as arm64.
rosetta() { [ "$OS" = Darwin ] && [ "$(uname -m)" = x86_64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; }
run_t3_installer() { # run_t3_installer <file>
  if rosetta; then T3CODE_CHANNEL=stable arch -arm64 sh "$1"; else T3CODE_CHANNEL=stable sh "$1"; fi
}
if [ -z "$T3" ] && [ -z "$T3_CLOSED" ] && [ -z "$T3_RUNNING" ] && [ "$OS" = Darwin ] && [ "$(uname -m)" = x86_64 ] && ! rosetta; then
  die "este é um Mac com processador Intel, e o T3 Code só tem o comando t3 para Apple Silicon. Instale o app do T3 Code (brew install --cask t3-code, ou https://t3.codes/download), abra, e rode este comando de novo."
fi
if [ -z "$T3" ] && [ -z "$T3_CLOSED" ] && { [ -z "$T3_RUNNING" ] || ! have_token; }; then
  say "Instalando o T3 Code (pode levar alguns minutos)..."
  fetch "$T3_INSTALL_URL" "$TMP/t3-install.sh" || die "não consegui baixar o instalador do T3 Code: $T3_INSTALL_URL"
  run_t3_installer "$TMP/t3-install.sh" </dev/null >"$TMP/t3-install.log" 2>&1 \
    || { explain "$TMP/t3-install.log"; die "o instalador do T3 Code falhou."; }
  T3="$(find_t3 || true)"
  [ -n "$T3" ] || die "o T3 Code foi instalado, mas não achei o comando t3 em $T3_BIN_DIR."
fi
# fork: where to look when T3 Code's service does not come up: systemd's unit on Linux, T3's own command on macOS.
t3_status_hint() { if [ "$OS" = Darwin ]; then printf '%s service status' "$T3"; else printf 'systemctl --user status t3code'; fi; }
# fork: services (T3 Code's and Kinbot's) keep running after the session ends, where the system allows it (Linux, systemd).
enable_linger() {
  [ "$OS" = Linux ] || return 0
  command -v loginctl >/dev/null 2>&1 || return 0
  who="$(id -un)"
  if loginctl show-user "$who" -p Linger 2>/dev/null | grep -q '^Linger=yes'; then return 0; fi
  if loginctl --no-ask-password enable-linger "$who" </dev/null >/dev/null 2>&1; then say "Mantendo o Kinbot ligado mesmo depois que você sair da sessão."
  else say "Dica: para o Kinbot continuar ligado depois que você sair, rode: loginctl enable-linger $who"; fi
}
enable_linger
if [ -z "$T3_RUNNING" ] && [ -z "$T3_CLOSED" ]; then
  say "Ligando o T3 Code como serviço..."
  "$T3" service install </dev/null >"$TMP/t3-service.log" 2>&1 || { explain "$TMP/t3-service.log"; die "não consegui ligar o T3 Code como serviço."; }
  T3_WAIT=0
  until probe "$T3_URL/.well-known/t3/environment"; do
    T3_WAIT=$((T3_WAIT + 1))
    [ "$T3_WAIT" -lt 90 ] || { explain "$TMP/t3-service.log"; die "o T3 Code não respondeu em $T3_URL. Veja: $(t3_status_hint)"; }
    sleep 1
  done
  say "T3 Code no ar."
fi

# ---- 4. Kinbot ----
VERSION="${KINBOT_VERSION:-}"
BUILD_FROM_SOURCE=""
if [ -z "$VERSION" ]; then
  # Prefer a published release. GitHub returns an empty list when tags exist but
  # no release assets have been published yet.
  if fetch "https://api.github.com/repos/$REPO/releases/latest" "$TMP/latest.json" 2>/dev/null; then
    VERSION="$(sed -n 's/^[[:space:]]*"tag_name":[[:space:]]*"\([^"]*\)".*/\1/p' "$TMP/latest.json" | head -n 1)"
  fi
  if [ -z "$VERSION" ]; then
    if fetch "https://api.github.com/repos/$REPO/releases?per_page=1" "$TMP/releases.json" 2>/dev/null; then
      VERSION="$(sed -n 's/^[[:space:]]*"tag_name":[[:space:]]*"\([^"]*\)".*/\1/p' "$TMP/releases.json" | head -n 1)"
    fi
  fi
  if [ -z "$VERSION" ]; then
    # No published release yet: build the current main branch locally. This keeps
    # the one-line installer usable before the first GitHub release is published.
    fetch "https://raw.githubusercontent.com/$REPO/main/package.json" "$TMP/package.json" \
      || die "não consegui descobrir a versão do Kinbot nem baixar package.json"
    VERSION="$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "$TMP/package.json" | head -n 1)"
    [ -n "$VERSION" ] || die "não consegui ler a versão do package.json do Kinbot"
    BUILD_FROM_SOURCE=1
  fi
fi
VERSION="${VERSION#v}"
ARCHIVE="kinbot-$VERSION.tar.gz"
# fork: releases up to 0.2.0 call it threebot-<version>.tar.gz; a pinned older version is found by that name.
LEGACY_ARCHIVE="threebot-$VERSION.tar.gz"

VERSIONS="$HOME_DIR/runtime/versions"
TARGET="$VERSIONS/$VERSION"
# fork: a version that is already installed is not downloaded again.
if [ -f "$TARGET/.install-complete" ]; then
  say "O Kinbot $VERSION já está baixado."
else
  say "Baixando o Kinbot $VERSION..."
  if [ -n "$BUILD_FROM_SOURCE" ]; then
    say "Preparando o Kinbot $VERSION a partir do código-fonte..."
    fetch "https://codeload.github.com/$REPO/tar.gz/refs/heads/main" "$TMP/source.tar.gz" \
      || die "não consegui baixar o código-fonte do Kinbot"
    mkdir -p "$TMP/source"
    tar -xzf "$TMP/source.tar.gz" -C "$TMP/source" --strip-components=1
    (cd "$TMP/source" && "$BUN" run setup) >"$TMP/source-build.log" 2>&1 \
      || { explain "$TMP/source-build.log"; die "não consegui preparar as dependências do Kinbot"; }
    mkdir -p "$TMP/release"
    (cd "$TMP/source" && "$BUN" scripts/pack-release.mts --out "$TMP/release" --version "$VERSION") \
      >"$TMP/source-pack.log" 2>&1 \
      || { explain "$TMP/source-pack.log"; die "não consegui empacotar o Kinbot"; }
  fi
  if [ -n "$BUILD_FROM_SOURCE" ]; then
    cp "$TMP/release/$ARCHIVE" "$TMP/$ARCHIVE"
    cp "$TMP/release/SHA256SUMS" "$TMP/SHA256SUMS"
  else
    if ! fetch "$BASE_URL/v$VERSION/$ARCHIVE" "$TMP/$ARCHIVE" 2>/dev/null; then
      fetch "$BASE_URL/v$VERSION/$LEGACY_ARCHIVE" "$TMP/$LEGACY_ARCHIVE" || die "o download falhou: $BASE_URL/v$VERSION/$ARCHIVE"
      ARCHIVE="$LEGACY_ARCHIVE"
    fi
    fetch "$BASE_URL/v$VERSION/SHA256SUMS" "$TMP/SHA256SUMS" || die "o download falhou: SHA256SUMS"
  fi
  EXPECTED="$(awk -v f="$ARCHIVE" '$2==f || $2=="*"f {print $1}' "$TMP/SHA256SUMS")"
  [ -n "$EXPECTED" ] || die "o SHA256SUMS não tem $ARCHIVE"
  ACTUAL="$(sha256 "$TMP/$ARCHIVE")"
  [ "$EXPECTED" = "$ACTUAL" ] || die "a soma de verificação de $ARCHIVE não bate (esperada $EXPECTED, veio $ACTUAL)"
  mkdir -p "$VERSIONS"
  STAGING="$(mktemp -d "$VERSIONS/.staging-XXXXXX")"
  tar -xzf "$TMP/$ARCHIVE" -C "$STAGING" --strip-components=1
  say "Preparando o Kinbot..."
  (cd "$STAGING/server" && "$BUN" install --frozen-lockfile --production --silent) || { rm -rf "$STAGING"; die "o bun install falhou"; }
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
if [ "$RUNTIME_NAME" = bun ] && [ -f "$BIN_DIR/kinbot" ] && ! grep -qF -e '--no-env-file' "$BIN_DIR/kinbot"; then
  MOVED_TO_BUN=1
fi
# fork: the runtime's own PATH entry, never the versioned folder it resolves to (what `stableRuntime` finds).
if [ "$RUNTIME_NAME" = bun ]; then BUN_RUN="$BUN"; else NODE="$(stable_node)"; fi
# fork: `kinbot` is the command; `threebot` stays as an alias so older scripts keep working, and says it is going away.
for CMD in kinbot threebot; do
NOTE=""
[ "$CMD" != threebot ] || NOTE='echo "threebot: o comando agora se chama kinbot; este nome vai sair. Rodando kinbot..." >&2'
if [ "$RUNTIME_NAME" = bun ]; then
# fork: Bun gets --no-env-file (it would read the .env files of whatever folder the command runs in; Node never did).
# No KINBOT_RUNTIME: Bun is the default anyway, and setting it would beat a Node chosen in .env or runtime-choice.
cat > "$BIN_DIR/$CMD" <<EOF
#!/bin/sh
# Written by the Kinbot installer: runs the installed version.
KINBOT_HOME="\${KINBOT_HOME:-$HOME_DIR}" exec "$BUN_RUN" --no-env-file "$RUNTIME/current/server/cli.mjs" "\$@"
EOF
else
cat > "$BIN_DIR/$CMD" <<EOF
#!/bin/sh
# Written by the Kinbot installer: runs the installed version.
KINBOT_HOME="\${KINBOT_HOME:-$HOME_DIR}" exec "$NODE" "$RUNTIME/current/server/cli.mjs" "\$@"
EOF
fi
if [ -n "$NOTE" ]; then # the alias says it is going away, before it runs the same program
  { sed -n '1,2p' "$BIN_DIR/$CMD"; printf '%s\n' "$NOTE"; sed -n '3,$p' "$BIN_DIR/$CMD"; } > "$BIN_DIR/$CMD.tmp" && mv "$BIN_DIR/$CMD.tmp" "$BIN_DIR/$CMD"
fi
chmod 755 "$BIN_DIR/$CMD"
done

# ---- 4b. Memory search (issue #112) ----
# fork: the bots search their memory through ai-memory, a release pinned in the app with its SHA-256. `kinbot memory install`
# downloads and checks it into KINBOT_HOME/runtime; without it the bots keep reading their memory files, so a failure
# here never stops the install (the app tries again when it starts, and Health says if it still isn't there).
if [ "${KINBOT_MEMORY:-}" != off ] && [ "${KINBOT_MEMORY_INSTALL:-}" != off ]; then
  say "Baixando a busca de memória dos bots..."
  KINBOT_HOME="$HOME_DIR" "$BIN_DIR/kinbot" memory install </dev/null || say "Não consegui baixar a busca de memória agora. Os bots continuam lendo os arquivos de memória; para tentar de novo: kinbot memory install"
fi

# ---- 5. `kinbot up` ----
# fork: the port the app listens on: PORT in KINBOT_HOME/.env, else 3780. A gateway that already runs this version is
# left alone; one on an older version is restarted onto the new one (what an update does).
PORT="$(env_value PORT)"
case "$PORT" in ""|*[!0-9]*) PORT=3780 ;; esac
APP_URL="http://127.0.0.1:$PORT"
running_version() { get "$APP_URL/api/health" | sed -n 's/.*"version" *: *"\([^"]*\)".*/\1/p' | head -n 1 || true; }
RUNNING="$(running_version || true)"
# fork: a runtime asked for on purpose (--runtime, KINBOT_RUNTIME) that the running gateway is not on moves the service
# too, even on the same version: otherwise only the `kinbot` command changes.
running_runtime() { get "$APP_URL/api/health" | sed -n 's/.*"runtime" *: *"\([^"]*\)".*/\1/p' | head -n 1 || true; }
SWITCH=""
if [ -n "$RUNNING" ] && [ "$RUNNING" = "$VERSION" ] && [ -n "$RUNTIME_SOURCE" ] && [ "$(running_runtime)" != "$RUNTIME_NAME" ]; then SWITCH=1; fi
# `kinbot up` finds `t3` and Bun the way the service will: through PATH.
TOOLS_PATH="$(dirname "$BUN")"
[ -z "$T3" ] || TOOLS_PATH="$(dirname "$T3"):$TOOLS_PATH"
if [ "$RUNNING" = "$VERSION" ] && [ -z "$SWITCH" ]; then
  say "O Kinbot $VERSION já está rodando."
else
  say "Ligando o Kinbot..."
  PATH="$TOOLS_PATH:$PATH" "$BIN_DIR/kinbot" up </dev/null || die "o \`kinbot up\` falhou. Veja o registro em $HOME_DIR/logs/gateway.log"
  if [ -n "$RUNNING" ]; then
    if [ -n "$SWITCH" ]; then say "Passando o Kinbot $VERSION para o $RUNTIME_NAME..."; else say "Trocando o Kinbot $RUNNING pelo $VERSION..."; fi
    PATH="$TOOLS_PATH:$PATH" "$BIN_DIR/kinbot" service restart </dev/null || die "não consegui reiniciar o Kinbot. Veja o registro em $HOME_DIR/logs/gateway.log"
    WAIT=0
    # fork: on a runtime switch the version was already the same before the restart: the gateway that answers must also be on the new runtime.
    until [ "$(running_version || true)" = "$VERSION" ] && { [ -z "$SWITCH" ] || [ "$(running_runtime || true)" = "$RUNTIME_NAME" ]; }; do
      WAIT=$((WAIT + 1))
      if [ "$WAIT" -ge 90 ] && [ -n "$SWITCH" ]; then die "o Kinbot $VERSION não voltou no $RUNTIME_NAME: quem responde ainda é o $(running_runtime || true). Registro em $HOME_DIR/logs/gateway.log"; fi
      [ "$WAIT" -lt 90 ] || die "o Kinbot $VERSION não respondeu. Para voltar: kinbot rollback. Registro em $HOME_DIR/logs/gateway.log"
      sleep 1
    done
  fi
fi

# ---- 6. The name ----
# fork: https://kinbot.localhost, through a portless proxy (issue #88). It asks first: nothing is written and no password is asked
# unless the person says yes. Enter means yes, "n" keeps http://127.0.0.1:3780. Without a terminal there is nobody to ask, so it is
# skipped, unless KINBOT_ADDRESS=on (then the password prompt may fail, and that falls back too). `kinbot address setup` does the
# work (it is tested there); this only frames it. Exit 3: not set up (what was started is undone). Exit 4: set up, but it could
# not check that the name answers. Whatever goes wrong, Kinbot stays at its own address, which never stopped working.
# The question is read from the terminal itself (KINBOT_TTY in a test), because the script may be the pipe's input (`curl | sh`).
want_address() {
  case "$(printf '%s' "${KINBOT_ADDRESS:-ask}" | tr 'A-Z' 'a-z')" in
    off|0|no|false) return 1 ;;
    on|1|yes|true) return 0 ;;
  esac
  # A person has to be there to answer: the terminal itself (stdin, or /dev/tty when the script comes through a pipe). Not stdout:
  # `./install.sh | tee log` still asks.
  TTY_IN="${KINBOT_TTY:-}"
  if [ -z "$TTY_IN" ]; then
    if [ -t 0 ]; then TTY_IN=/dev/stdin
    elif ( : < /dev/tty ) 2>/dev/null; then TTY_IN=/dev/tty # the script came through a pipe: the terminal is still there
    else return 1; fi
  fi
  ( : < "$TTY_IN" ) 2>/dev/null || return 1
  printf '\nAbrir o Kinbot em https://kinbot.localhost? Ele vai pedir a senha do seu computador uma vez. [S/n] ' >&2
  ANSWER=""
  read -r ANSWER < "$TTY_IN" || ANSWER=""
  case "$(printf '%s' "$ANSWER" | tr 'A-Z' 'a-z')" in ""|s|sim|y|yes) return 0 ;; *) return 1 ;; esac
}
NAME_URL=""
NAME_NOTE=""
if want_address && get "$APP_URL/api/health" >/dev/null; then
  say ""
  say "Dando ao Kinbot um endereço com nome (https://kinbot.localhost)..."
  if PATH="$TOOLS_PATH:$PATH" "$BIN_DIR/kinbot" address setup; then
    NAME_URL="$(PATH="$TOOLS_PATH:$PATH" "$BIN_DIR/kinbot" address status --json </dev/null 2>/dev/null | sed -n 's/.*"url": *"\([^"]*\)".*/\1/p' | head -n 1 || true)"
  else
    if [ "$?" = 4 ]; then
      NAME_NOTE="O endereço https://kinbot.localhost foi configurado, mas não consegui conferir se ele responde (falta o curl). Abra e veja; se não abrir, rode: kinbot doctor"
    else
      say "Não consegui configurar o endereço com nome, e tudo bem: o Kinbot continua em $APP_URL, como antes."
      say "O que foi mexido nesta tentativa foi desfeito. Para tentar de novo mais tarde, num terminal: kinbot address setup"
    fi
  fi
elif [ "$(printf '%s' "${KINBOT_ADDRESS:-ask}" | tr 'A-Z' 'a-z')" = ask ] && [ -n "${ANSWER+x}" ]; then
  say "Certo: o Kinbot fica em $APP_URL. Para ter o endereço com nome depois, num terminal: kinbot address setup"
fi

# ---- 7. Browser ----
say ""
if [ -n "$NAME_URL" ]; then
  say "Pronto! O Kinbot $VERSION está em $NAME_URL"
  say "O endereço antigo, $APP_URL, continua funcionando."
  APP_URL="$NAME_URL"
else
  say "Pronto! O Kinbot $VERSION está em $APP_URL"
  [ -z "$NAME_NOTE" ] || say "$NAME_NOTE"
fi
[ -z "${MOVED_TO_BUN:-}" ] || say "Ele rodava no Node.js e agora roda no Bun. Para continuar no Node.js: install.sh --runtime node."
# fork: on a Mac the zsh login shell does not have ~/.local/bin: the line to add is printed ready (the file is not edited).
path_hint() {
  if [ "$OS" != Darwin ]; then say "Para usar o comando kinbot no terminal, ponha $BIN_DIR no seu PATH (ou rode $BIN_DIR/kinbot)."; return 0; fi
  shown="$BIN_DIR"
  case "$BIN_DIR" in "$HOME"/*) shown="\$HOME/${BIN_DIR#"$HOME"/}" ;; esac
  # shellcheck disable=SC2088 # the tilde is the text the person pastes, never a path this script opens
  rc="~/.zprofile"
  # shellcheck disable=SC2088
  case "${SHELL:-}" in */bash) rc="~/.bash_profile" ;; esac
  say "Para usar o comando kinbot no terminal, rode a linha abaixo e abra um novo Terminal (ou rode $BIN_DIR/kinbot):"
  say "  echo 'export PATH=\"$shown:\$PATH\"' >> $rc"
}
case ":$PATH:" in *":$BIN_DIR:"*) ;; *) path_hint ;; esac
# fork: macOS has no linger: a LaunchAgent runs while the user is logged in (and `claude` keeps its login in the Keychain).
[ "$OS" != Darwin ] || say "No Mac, o Kinbot roda enquanto você estiver logado. Para uso contínuo, deixe a sessão aberta e o Mac sem dormir (Ajustes › Bateria/Energia)."
# fork: only when Kinbot was not running yet (a first install, or one that stopped halfway), and only where a screen exists.
if [ -z "$RUNNING" ]; then
  OPEN=""
  if [ "$OS" = Darwin ]; then OPEN="$(command -v open 2>/dev/null || true)"
  elif [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then OPEN="$(command -v xdg-open 2>/dev/null || true)"; fi
  if [ -n "$OPEN" ]; then
    say "Abrindo o Kinbot no navegador..."
    "$OPEN" "$APP_URL/?welcome=1" </dev/null >/dev/null 2>&1 &
  else
    say "Abra o endereço acima no navegador para começar."
  fi
fi

}

main "$@"
