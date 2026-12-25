// (#279) The settings of a repository that can't make git run anything, reach a helper program or write somewhere else, with the values
// that keep them so. Health says every other one (`repo-notices.mts`): a list of the dangerous ones always lacks some, and one missing
// here only asks the owner once.

const FLAG = /^(?:|true|false|yes|no|on|off|-?\d+[kmg]?)$/i;
/** What git takes for yes or no where any other word is a program's name. */
const SWITCH = /^(?:|true|false|yes|no|on|off|0|1)$/i;
const WORD = /^[\w.,:%+ -]*$/;
const ANY = /[^]*/;

/** An address git reaches by itself: a path, or one of its own protocols. `<name>::<address>` and any other `<name>://` start a helper. */
export function plainAddress(value: string): boolean {
  if (/^[^/\\]*::/.test(value)) return false;
  const scheme = /^([^/:]*):\/\//.exec(value)?.[1];
  return scheme === undefined || /^(?:https?|ssh|git|file|git\+ssh|ssh\+git)$/i.test(scheme);
}

/**
 * The folder of an address on this computer, or null when it is somewhere else or a remote's name. A push there runs that repository's own
 * hooks, so one out of the bot's folder is said (`repo-notices.mts`).
 */
export function localFolder(name: string, value: string): string | null {
  const plain = name.toLowerCase();
  const isRemote = /^branch\..*\.(?:remote|pushremote)$/s.test(plain) || plain === "remote.pushdefault";
  if (!isRemote && !/^(?:remote|submodule)\..*\.(?:url|pushurl)$/s.test(plain)) return null;
  const file = /^file:\/\/[^/]*(\/[^]*)$/i.exec(value);
  if (file) return file[1]!;
  if (value === "" || /^[^/]*:/.test(value)) return null; // `scheme://` or `host:path`
  return isRemote && !value.includes("/") ? null : value;
}

const READS = new Set(
  "add blame branch checkout cherry-pick commit describe diff log merge reset restore rev-parse shortlog show stash status switch tag worktree".split(
    " ",
  ),
);
const REACHES = new Set(["fetch", "pull", "push"]);
/** An alias for one of git's own commands, with no option that names a program or a file to write. */
function plainAlias(value: string): boolean {
  const [command = "", ...words] = value.trim().split(/\s+/);
  if (!READS.has(command) && !REACHES.has(command)) return false;
  return words.every((word) => {
    // An option written with a quote or an escape in its name reads as another one here.
    if (/^["'\\]/.test(word) || /^-[^=]*["'\\]/.test(word)) return false;
    if (word.startsWith("--ou")) return false; // --output, however short
    if (!REACHES.has(command)) return true;
    return !/["'\\]/.test(word) && !/^--(?:up|rec|e|se)/.test(word) && plainAddress(word); // --upload-pack, --receive-pack, --exec
  });
}

/** Settings whose section has no name in the middle: the key, and the values it may have. */
const PLAIN: Record<string, [keys: string, value: RegExp][]> = {
  core: [
    [
      "bare filemode ignorecase precomposeunicode symlinks logallrefupdates repositoryformatversion autocrlf safecrlf trustctime preloadindex untrackedcache splitindex sparsecheckout sparsecheckoutcone quotepath longpaths protecthfs protectntfs fscache multipackindex commitgraph compression loosecompression bigfilethreshold deltabasecachelimit packedgitlimit packedgitwindowsize abbrev warnambiguousrefs maxtreedepth",
      /^(?:|true|false|yes|no|on|off|auto|input|warn|always|keep|-?\d+[kmg]?)$/i,
    ],
    ["eol whitespace checkstat sharedrepository commentchar commentstring createobject hidedotfiles", /^\S{0,40}$/],
    ["fsmonitor", SWITCH],
    ["hookspath", /^(?:|\/dev\/null)$/],
  ],
  user: [["name email signingkey useconfigonly", ANY]],
  author: [["name email", ANY]],
  committer: [["name email", ANY]],
  extensions: [
    ["worktreeconfig preciousobjects noop relativeworktrees", FLAG],
    ["objectformat compatobjectformat refstorage", /^(?:sha1|sha256|files|reftable)$/i],
    ["partialclone", /^[\w.-]+$/],
  ],
  init: [["defaultbranch defaultrefformat defaultobjectformat", /^[\w./-]*$/]],
  remote: [["pushdefault", /^[\w./-]*$/]],
  submodule: [
    ["recurse fetchjobs propagatebranches", FLAG],
    ["active alternatelocation alternateerrorstrategy", /^[\w./*:() -]*$/],
  ],
  push: [["default autosetupremote followtags recursesubmodules useforceifincludes negotiate gpgsign", WORD]],
  pull: [["rebase ff", WORD]],
  fetch: [
    [
      "prune prunetags parallel writecommitgraph recursesubmodules fsckobjects showforcedupdates output unpacklimit all negotiationalgorithm",
      WORD,
    ],
  ],
  merge: [
    ["ff conflictstyle renames renamelimit log stat autostash verifysignatures branchdesc directoryrenames", WORD],
  ],
  rebase: [["autosquash autostash updaterefs stat missingcommitscheck abbreviatecommands rebasemerges backend", WORD]],
  diff: [
    [
      "algorithm renames renamelimit colormoved colormovedws context interhunkcontext noprefix mnemonicprefix submodule indentheuristic wserrorhighlight relative statgraphwidth ignoresubmodules",
      WORD,
    ],
  ],
  log: [["date decorate abbrevcommit follow showsignature showroot graphcolors initialdecorationset", WORD]],
  status: [
    ["short branch showstash showuntrackedfiles submodulesummary aheadbehind relativepaths renames renamelimit", WORD],
  ],
  commit: [["gpgsign verbose cleanup status", WORD]],
  tag: [["sort gpgsign forcesignannotated", WORD]],
  branch: [["autosetupmerge autosetuprebase sort", WORD]],
  checkout: [["defaultremote guess workers thresholdforparallelism", WORD]],
  gc: [
    [
      "auto autodetach autopacklimit packrefs prunepackobjects pruneexpire worktreepruneexpire reflogexpire reflogexpireunreachable aggressivedepth aggressivewindow bigpackthreshold writecommitgraph logexpiry cruftpacks",
      WORD,
    ],
  ],
  maintenance: [["auto autodetach strategy", WORD]],
  index: [["version threads recordendofindexentries recordoffsettable sparse skiphash", FLAG]],
  feature: [["manyfiles experimental", FLAG]],
  rerere: [["enabled autoupdate", FLAG]],
  grep: [["linenumber column extendedregexp patterntype fullname fallbacktonoindex threads", WORD]],
  i18n: [["commitencoding logoutputencoding", WORD]],
  credential: [["username usehttppath", ANY]],
  lfs: [
    ["repositoryformatversion concurrenttransfers activitytimeout batch locksverify allowincompletepush", FLAG],
    ["fetchinclude fetchexclude", ANY],
  ],
  // Not `proxy`, nor a server that isn't checked: with the two, somebody in between gets the owner's password.
  http: [
    ["sslverify", /^(?:|true|yes|on|1)$/i],
    [
      "postbuffer version extraheader lowspeedlimit lowspeedtime followredirects maxrequests maxrequestbuffer useragent",
      ANY,
    ],
  ],
  protocol: [["version", FLAG]],
};
/** Whole sections where a flag or a word can do nothing. */
const WORDS_ONLY = /^(?:advice|color|column|pack|receive|transfer|pager)$/;

/** And the ones with a name in the middle (`branch.<name>.remote`). */
const NAMED: Record<string, (key: string, value: string) => boolean> = {
  // Git reads five keys here; the rest are notes of other programs (GitHub's, an editor's), which it ignores.
  branch: (key, value) =>
    /^(?:remote|pushremote)$/.test(key)
      ? plainAddress(value)
      : key === "rebase"
        ? WORD.test(value)
        : key !== "mergeoptions",
  remote: (key, value) =>
    /^(?:url|pushurl)$/.test(key)
      ? plainAddress(value)
      : /^(?:fetch|push|tagopt|partialclonefilter|gh-resolved|followremotehead|serveroption)$/.test(key) ||
        (/^(?:prune|prunetags|mirror|promisor|skipfetchall|skipdefaultupdate)$/.test(key) && FLAG.test(value)),
  submodule: (key, value) =>
    key === "url"
      ? plainAddress(value)
      : key === "update"
        ? /^(?:checkout|rebase|merge|none)$/.test(value)
        : /^(?:active|branch|ignore|shallow|fetchrecursesubmodules)$/.test(key),
  color: (_key, value) => WORD.test(value),
  http: (key, value) => PLAIN.http!.some(([keys, allowed]) => keys.split(" ").includes(key) && allowed.test(value)),
  credential: (key) => key === "username" || key === "usehttppath",
  lfs: (key) => key === "access" || key === "locksverify",
  protocol: (key, value) => key === "allow" && /^never$/i.test(value),
};
const OWN_PROTOCOLS = /^protocol\.(?:https?|git|ssh|file)\.allow$/;

/** Whether git runs, reaches and writes nothing else because of this setting (`name` as git prints it). */
export function harmless(name: string, value: string): boolean {
  const first = name.indexOf(".");
  const last = name.lastIndexOf(".");
  if (first < 0) return false;
  const section = name.slice(0, first).toLowerCase();
  const key = name.slice(last + 1).toLowerCase();
  if (section === "alias") return plainAlias(value);
  if (OWN_PROTOCOLS.test(name.toLowerCase())) return /^(?:always|never|user)$/i.test(value);
  if (first !== last) return Boolean(Object.hasOwn(NAMED, section) && NAMED[section]!(key, value));
  if (WORDS_ONLY.test(section)) return section === "pager" ? SWITCH.test(value) || value === "cat" : WORD.test(value);
  if (!Object.hasOwn(PLAIN, section)) return false;
  return PLAIN[section]!.some(([keys, allowed]) => keys.split(" ").includes(key) && allowed.test(value));
}
