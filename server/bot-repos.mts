// (#279) Linux, with bots isolated: a bot's clones and the repositories it makes go in one folder inside its own, `repos/`, and its own
// repository keeps the settings and hooks it had. The wrapper holds those (`isolation.mts`, `ownRepoLock`). Bubblewrap can't refuse a
// name that doesn't exist yet, so a new repository elsewhere is refused by a `git` the session finds first: it tells a bot that does as
// it is told where to go, and stops nobody who goes around it. Health (`repo-notices.mts`) looks at what is there.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { PRODUCT_NAME } from "../shared/brand.mts";
import { replaceFileSync } from "./safe-write.mts";

/** The folder of a bot's clones, inside its own. */
export const REPOS_DIR = "repos";

/** The session's own folder (the bot's, or the worktree it starts in), for the `git` below. */
export const GIT_ROOT_KEY = "KINBOT_GIT_ROOT";

const GIT_FOLDER = "git-first";

/** Options that take the next word, by command: what is left is a path or an address. */
const TAKES_NEXT = {
  clone:
    "-o|-b|-u|-c|-j|--origin|--branch|--upload-pack|--config|--jobs|--template|--reference|--reference-if-able|--separate-git-dir|--depth|--shallow-since|--shallow-exclude|--filter|--server-option|--bundle-uri|--ref-format|--revision",
  init: "-b|--initial-branch|--template|--separate-git-dir|--object-format|--ref-format",
  worktree: "-b|-B|--reason",
};

const SCRIPT = `#!/bin/sh
# Written by ${PRODUCT_NAME} (server/bot-repos.mts), first on the PATH of a bot's session: the same git, but for a new repository outside
# ${REPOS_DIR}/ and a change to the settings of the bot's own repository, which it refuses with what to do instead.
here=\${0%/*}
real=; set -f; IFS=:
for dir in $PATH; do [ "$dir" != "$here" ] && [ -f "$dir/git" ] && [ -x "$dir/git" ] && real=$dir/git && break; done
unset IFS; set +f
[ -n "$real" ] || { echo "git: not found" >&2; exit 127; }
root=\${${GIT_ROOT_KEY}:-}
[ -n "$root" ] && [ -z "\${GIT_DIR:-}" ] || exec "$real" "$@"

no() { echo "${PRODUCT_NAME}: $1" >&2; exit 128; }
# The full path of $1, seen from $at; what isn't there yet is kept as written.
full() {
  case "$1" in /*) f=$1 ;; *) f=$at/$1 ;; esac
  rest=
  while [ ! -d "$f" ]; do f=\${f%/}; rest=/\${f##*/}$rest; f=\${f%/*}; [ -n "$f" ] || f=/; done
  f=$(cd "$f" && pwd -P)$rest
}
# A new repository at $1 is fine in ${REPOS_DIR}/, or outside the bot's folder (what may be written there isn't this script's to say).
place() {
  full "$1"
  case "$rest/" in */../*) no "write the folder without '..': a clone or a new repository goes in $root/${REPOS_DIR}/<name>." ;; esac
  case "$f/" in "$root/${REPOS_DIR}"/?*) return ;; "$root"/*) no "a clone or a new repository goes in $root/${REPOS_DIR}/<name>. Run it again with that folder." ;; esac
}
own() { no "the settings of your own folder's repository are locked, so this can't change them. $1"; }

at=$(pwd -P); skip=; cmd=; n=0
for word in "$@"; do
  n=$((n + 1))
  if [ "$skip" = at ]; then full "$word"; at=$f; skip=; continue; elif [ -n "$skip" ]; then skip=; continue; fi
  case "$word" in
    -C) skip=at ;;
    -c | --exec-path | --namespace | --super-prefix | --config-env | --attr-source) skip=1 ;;
    --git-dir* | --work-tree*) exec "$real" "$@" ;;
    -*) ;;
    *) cmd=$word; break ;;
  esac
done
case "$cmd" in clone | init | worktree | submodule | config | remote | branch | push | switch | checkout) ;; *) exec "$real" "$@" ;; esac

# The words after the command that aren't options ($1 names the options that take the next one), as w1, w2 and how many.
w1=; w2=; count=0; flags=" "
# Short options may come together (-qb main), the last one with its word after it or joined to it (-bmain).
letters() {
  set -- "$1" "$1"
  while [ -n "$1" ]; do
    set -- "\${1#?}" "$1"; letter=-\${2%"$1"}; flags="$flags$letter "
    case "|$takes|" in *"|$letter|"*) [ -n "$1" ] || skip=1; return ;; esac
  done
}
read_words() {
  takes=$1; shift; i=0; skip=; only=
  for word in "$@"; do
    i=$((i + 1)); [ "$i" -gt "$n" ] || continue
    [ -n "$skip" ] && { skip=; continue; }
    if [ -z "$only" ]; then
      case "$word" in --) only=1; continue ;; --*) flags="$flags$word "; case "|$takes|" in *"|$word|"*) skip=1 ;; esac; continue ;; -?*) letters "\${word#-}"; continue ;; esac
    fi
    count=$((count + 1)); case "$count" in 1) w1=$word ;; 2) w2=$word ;; esac
  done
}
has() { for flag in "$@"; do case "$flags" in *" $flag "* | *" $flag="*) return 0 ;; esac; done; return 1; }

case "$cmd" in
  clone)
    read_words '${TAKES_NEXT.clone}' "$@"
    [ -n "$w1" ] || exec "$real" "$@"
    if [ -z "$w2" ]; then w2=\${w1%/}; w2=\${w2%/.git}; w2=\${w2##*[/:]}; w2=\${w2%.git}; fi
    place "$w2" ;;
  init)
    read_words '${TAKES_NEXT.init}' "$@"
    place "\${w1:-.}" ;;
  worktree)
    read_words '${TAKES_NEXT.worktree}' "$@"
    [ "$w1" = add ] && [ -n "$w2" ] && place "$w2" ;;
esac
# The rest is only about the bot's own repository: the nearest .git is the one in its folder.
g=$at; while [ -n "$g" ] && [ ! -e "$g/.git" ]; do g=\${g%/*}; done
[ "$g" = "$root" ] || exec "$real" "$@"
case "$cmd" in
  submodule)
    read_words '-b|--branch|--name|--reference|--depth' "$@"
    [ "$w1" = add ] && no "a submodule is a new repository: clone it in $root/${REPOS_DIR}/<name> instead." ;;
  config)
    read_words '-f|--file|--blob|--type|--default|--comment|--value|--url' "$@"
    has --global --system -f --file --blob && exec "$real" "$@"
    case "$w1" in set | unset | edit | rename-section | remove-section) write=1 ;; get | list | get-color | get-colorbool) write= ;; *) write=; [ "$count" -ge 2 ] && ! has --get --get-all --get-regexp --get-urlmatch --get-color --get-colorbool && write=1 ;; esac
    has --add --replace-all --unset --unset-all --rename-section --remove-section -e --edit && write=1
    [ -n "$write" ] && own "Give the setting to the one command that needs it: git -c <name>=<value> <command>. In a repository in ${REPOS_DIR}/ you can change it." ;;
  remote)
    read_words '-t|-m' "$@"
    case "$w1" in add | rename | remove | rm | set-url | set-head | set-branches) own "Work with a remote in a clone in ${REPOS_DIR}/, or name the address in the command: git fetch <url>, git push <url> <branch>." ;; esac ;;
  branch)
    read_words '-u|--set-upstream-to|--contains|--points-at' "$@"
    has -u --set-upstream-to --unset-upstream && own "Name the branch in the command instead: git pull <remote> <branch>, git push <remote> <branch>."
    # Git also forgets the branch's settings, can't, and says so though the branch is gone: only that is left out.
    if has -d -D --delete; then
      exec 3>&1; said=$("$real" "$@" 2>&1 >&3); done=$?
      [ -z "$said" ] || printf '%s\\n' "$said" | grep -v -e 'could not write config file' -e 'update of config-file failed' >&2
      exit "$done"
    fi
    has -m -M --move -c -C --copy && own "To rename a branch, make the new one and delete the old one: git switch -c <new>, git branch -D <old>." ;;
  switch | checkout)
    read_words '-b|-B|-c|-C|--orphan' "$@"
    has -t --track && own "Make the branch without -t: git switch -c <name> <remote>/<branch>." ;;
  push)
    read_words '-o|--push-option|--repo|--receive-pack|--exec' "$@"
    has -u --set-upstream && own "Push without -u: git push <remote> <branch>." ;;
esac
# A branch made from a remote's would be told to follow it, which is a setting.
exec "$real" -c branch.autoSetupMerge=false "$@"
`;

/** Writes the session's `git` in the folder of the wrapper, which no bot writes; gives the folder to put first on its PATH. */
export function installSessionGit(binDir: string): string {
  const dir = path.join(binDir, GIT_FOLDER);
  mkdirSync(dir, { recursive: true });
  replaceFileSync(path.join(dir, "git"), SCRIPT, 0o755);
  return dir;
}
