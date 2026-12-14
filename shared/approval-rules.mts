// a bot's "Always allow" and "Never allow" rules (issue #62), as a pure model shared by the gateway (which keeps
// them in <appDir>/approval-rules.json and answers T3's approvals with them) and the web app (which draws them).
//
// What T3 can and can't do, read from its bundled contracts (T3 0.1.x): a thread's runtime policy is a mode
// (`approval-required`, `auto`, `auto-accept-edits`, `full-access`) and, for a provider, an approval and a sandbox
// policy. There is no per-tool or per-command rule list, and in `full-access` T3 answers "yes" itself and never
// asks. So a rule is enforced by the gateway, which answers T3's own approval request with the person's rule:
// - "Never allow" declines the request. "Never" wins over every "Always allow" and over every level.
// - "Always allow" accepts a request that matches exactly its scope, and nothing else.
// - T3 asks nothing in Full access, so a bot with a "Never" rule runs at T3's `approval-required` mode instead
//   (`modeUnderRules`) and the gateway answers for the level. The one rule that ties the rest together: a "Never" rule
//   never turns into an automatic accept. Full access accepts only what it could read and T3 itself would have
//   accepted in Full access (`unmatchedAnswer`); anything it can't read with certainty goes to the person.

import { translate, type Locale } from "./i18n/index.mts";

export type RuleEffect = "allow" | "never";
export const RULE_EFFECTS = ["allow", "never"] as const;

/** What T3 calls a request that asks for approval (anything but a question or a sign-in refresh). */
export const APPROVAL_KINDS = ["command", "file-change", "file-read", "permission", "mcp-elicitation"] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

export type RuleScope =
  /** A command whose words start with `prefix` ("git status" matches `git status -s`, not `git statusx`). */
  | { type: "command"; prefix: string }
  /** A tool by the name T3 shows for it ("Run mcp_t3-code_launch"). */
  | { type: "tool"; name: string }
  /** A connected app (an MCP server or Executor app) by the name T3 shows for it. */
  | { type: "app"; name: string }
  /** Every request of one kind: all file changes, say. */
  | { type: "kind"; kind: ApprovalKind };

export type ApprovalRule = {
  id: string;
  effect: RuleEffect;
  scope: RuleScope;
  createdAt: string;
};

/** What a request says about itself, read from T3's `approval_request` turn item. */
export type RequestFacts = {
  kind: string;
  /** The command line alone: Codex adds `cwd <dir>` and `network <protocol> <host>` lines to the prompt, which are not the command. */
  command: string | null;
  tool: string | null;
  app: string | null;
  /** The request asks to reach the network (Codex's `network` line, or a permissions request for it). T3 asks the person for it even in Full access. */
  network: boolean;
  /** A Codex permissions request (`read <path>`, `write <path>`, `network`): it can carry any kind, and T3 asks the person for it even in Full access. */
  permissions: boolean;
  /** One of T3's own MCP servers asking (it carries `pushHooks`): T3 asks the person for it even in Full access. */
  own: boolean;
  /** The provider driver the request came from (`nativeItemRef.driver`), when T3 says. */
  driver: string | null;
  /**
   * (#338) The bot's `executor_send_file` (or its resume) on the `bot` server: the gateway calls Executor for it, so a rule on
   * Executor is a rule on it ("Never: executor" stops it) and a rule on the `bot` server never lets it through.
   */
  sendsFile?: true;
};

/** The name the bots' Executor server has (`mcp__executor__*`), the one an app rule on Executor says. */
export const EXECUTOR_APP = "executor";
/** `executor_send_file` and `executor_send_file_resume`, as a tool name ends in T3's request (`mcp__bot__executor_send_file`). */
const SEND_FILE_TOOL = /(?:^|[^A-Za-z0-9])executor_send_file(?:_resume)?(?![A-Za-z0-9_])/u;

export const MAX_RULES = 200;
export const MAX_TEXT = 200;

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);

const CWD_LINE = /^cwd\s+\S.*$/u;
const NETWORK_LINE = /^network\s+\S+\s+\S+.*$/u;
/** The lines of Codex's permissions prompt (`codexPermissionsApprovalPrompt`): `read <path>`, `write <path>`, `network`. */
const PERMISSIONS_LINE = /^(?:(?:read|write)\s+\S.*|network)$/u;

/**
 * The command line and what Codex appended to it. Only Codex does: its prompt is the command, then at most one `cwd <dir>` line,
 * then at most one `network <protocol> <host>` line. For any other driver nothing is cut: a `cwd -rf /x` line there is part of the
 * command, which then has two lines and is never accepted without the person.
 */
export function splitPrompt(
  prompt: string | null,
  driver: string | null = null,
): { command: string | null; network: boolean; permissions: boolean } {
  if (!prompt) return { command: null, network: false, permissions: false };
  const lines = prompt.split(/\r?\n/u).map((line) => line.trimEnd());
  while (lines.length && !lines.at(-1)!.trim()) lines.pop();
  const permissions = lines.length > 0 && lines.every((line) => PERMISSIONS_LINE.test(line.trim()));
  let network = permissions && lines.some((line) => line.trim() === "network");
  if (driver === "codex") {
    if (lines.length > 1 && NETWORK_LINE.test(lines.at(-1)!.trim())) {
      network = true;
      lines.pop();
    }
    if (lines.length > 1 && CWD_LINE.test(lines.at(-1)!.trim())) lines.pop();
  }
  return { command: lines.join("\n").trim() || null, network, permissions };
}

const firstLine = (value: string | null) =>
  value
    ?.split(/\r?\n/u)
    .find((line) => line.trim())
    ?.trim() ?? null;

/** The facts of an approval item. Only an `approval_request` has any; null for a question or anything else. */
export function factsOf(item: unknown): RequestFacts | null {
  if (!item || typeof item !== "object") return null;
  const entry = item as Record<string, unknown>;
  if (entry.type !== "approval_request") return null;
  const kind = text(entry.requestKind);
  if (!kind) return null;
  const prompt = text(entry.prompt);
  const ref = entry.nativeItemRef;
  const driver = ref && typeof ref === "object" ? text((ref as Record<string, unknown>).driver) : null;
  const split = splitPrompt(prompt, driver);
  const tool = kind === "permission" ? firstLine(text(entry.title) ?? prompt) : null;
  const app = text(entry.appName);
  // A tool permission names the tool; an MCP call Codex asks about names the server and says the tool in its words.
  const sendsFile =
    (kind === "permission" && tool !== null && SEND_FILE_TOOL.test(tool)) ||
    (kind === "mcp-elicitation" &&
      app?.toLowerCase() === "bot" &&
      SEND_FILE_TOOL.test(`${text(entry.title) ?? ""}\n${prompt ?? ""}`));
  return {
    kind,
    command: kind === "command" ? split.command : null,
    tool,
    app,
    network: split.network,
    permissions: split.permissions,
    own: entry.pushHooks !== undefined && entry.pushHooks !== null,
    driver,
    ...(sendsFile ? { sendsFile: true as const } : {}),
  };
}

/** One line that changes whenever what the request would do changes: the title is wording, not the action. */
export function fingerprint(facts: RequestFacts | null): string {
  return facts
    ? JSON.stringify([
        facts.kind,
        facts.command,
        facts.tool,
        facts.app,
        facts.network,
        facts.permissions,
        facts.own,
        facts.sendsFile ?? false,
      ])
    : "";
}

// ---- commands ----

/** A word as the shell reads it once quotes and backslashes are taken away: `'rm'`, `"rm"`, `r\\m` and `\\rm` are all `rm`. */
const unquote = (word: string) => word.replace(/['"\\]/gu, "");
/** The file's name in a path: `/bin/rm` is `rm`. */
const base = (word: string) => unquote(word).split("/").findLast(Boolean) ?? "";
const wordsOf = (command: string) => unquote(command).trim().split(/\s+/u).filter(Boolean);

/** The parts of a shell line that run on their own: `a && b | c; d` is four commands, and `$(x)` or `` `x` `` runs too. */
export function commandParts(command: string): string[] {
  return unquote(command)
    .split(/&&|\|\||[;|&\n\r`()]|\$\{?|\{|\}/u)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** A line that is one plain command: nothing chains, pipes, redirects, substitutes or escapes another one. */
export function isSimpleCommand(command: string): boolean {
  return !/[;|&<>`$(){}\n\r\\]/u.test(command);
}

/**
 * Programs that run another program (or a script the line carries): the words after them are the real command, so a rule
 * on text can't tell what runs. `find` and `xargs` run what they are given (`-exec`, `-delete`), the shells and the
 * interpreters run a string, and `sudo`, `env`, `nice`… are launchers.
 */
const WRAPPERS = new Set([
  "sudo",
  "doas",
  "su",
  "env",
  "command",
  "builtin",
  "exec",
  "eval",
  "source",
  ".",
  "nice",
  "ionice",
  "nohup",
  "time",
  "timeout",
  "stdbuf",
  "setsid",
  "watch",
  "xargs",
  "find",
  "parallel",
  "flock",
  "chroot",
  "runuser",
  "strace",
  "ltrace",
  "unbuffer",
  "script",
  "xvfb-run",
  "busybox",
  "bash",
  "sh",
  "zsh",
  "dash",
  "ksh",
  "fish",
  "csh",
  "tcsh",
  "pwsh",
  "powershell",
  "cmd",
  "osascript",
  "awk",
  "gawk",
  "mawk",
  "lua",
  "deno",
  "bun",
  "node",
  "nodejs",
  "npx",
  "bunx",
  "pnpx",
  "uvx",
  "pipx",
  "xdg-open",
  "open",
]);
const INTERPRETER = /^(?:python|pypy|perl|ruby|php|tclsh|wish)[0-9.]*$/u;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u;
/** Flags that make a program run something else, or write where it was told. */
const RISKY_FLAGS = new Set(["-exec", "-execdir", "-ok", "-okdir", "-delete", "--output", "--exec"]);
/**
 * Long options that make a program run another one or write where it was told. A program that parses options (git, and most GNU ones)
 * accepts any unambiguous start of a long option, so `--rece=` is `--receive-pack=`, `--exe=` is `--exec=` and `--upl=` is
 * `--upload-pack=`: a word is one of these when its name (the part before `=`) is a start of any of them. Reading it as the option
 * only blocks more.
 */
const PROGRAM_OPTIONS = [
  "receive-pack",
  "upload-pack",
  "exec",
  "exec-path",
  "output",
  "ext-diff",
  "textconv",
  "show-signature",
  "config",
  "config-env",
  "pre",
  "pre-glob",
  "hostname-bin",
  "search-zip",
  "to-command",
  "checkpoint-action",
  "compress-program",
];
export function runsProgramOption(word: string): boolean {
  const named = /^--([a-z][a-z-]*)(?:=.*)?$/u.exec(word);
  return !!named && PROGRAM_OPTIONS.some((option) => option.startsWith(named[1]));
}
/** A glob character anywhere on the line: the shell expands it into names the words don't show (`/usr/bin/r?` is `rm`). */
export const hasGlob = (command: string) => /[*?[]/u.test(command);

/** What makes `git` run another program: `-c`, `-x`, `--exec`, an `alias`, a `!` command, `submodule foreach`, `bisect run`, a difftool. */
const GIT_RISKY_WORDS = new Set([
  "-c",
  "-x",
  "--exec",
  "--ext-diff",
  "-O",
  "--open-files-in-pager",
  "foreach",
  "difftool",
  "mergetool",
  "filter-branch",
  "instaweb",
  "daemon",
]);
const gitRuns = (words: string[]) =>
  words.some(
    (word) => GIT_RISKY_WORDS.has(word) || word.startsWith("-O") || word.startsWith("!") || word.startsWith("alias."),
  ) ||
  (words.includes("bisect") && words.includes("run"));

/** Whether a word launches or hides another command (a wrapper, an interpreter, an `X=1` assignment, a `$`). */
export function isWrapperWord(word: string): boolean {
  const name = base(word).toLowerCase();
  return WRAPPERS.has(name) || INTERPRETER.test(name) || ASSIGNMENT.test(unquote(word)) || /[$]/u.test(word);
}

/**
 * A command that is what it says as far as its words show: one line, nothing chained or substituted, a program named plainly
 * (no glob: `/usr/bin/r[m]`), no wrapper or interpreter in front, no flag that makes it run something else. Reading the words
 * can't prove a program doesn't run another (`taskset`, `systemd-run`, `npm exec`, `make`, `sed '1e …'`…), so this is what an
 * Always allow prefix needs, and **not** what Full access accepts under a Never rule on commands: that is `isSafeCommand`.
 */
export function isPlainCommand(command: string): boolean {
  if (!isSimpleCommand(command)) return false;
  const words = wordsOf(command);
  if (!words.length || isWrapperWord(words[0]) || /[*?[\]]/u.test(words[0])) return false;
  const git = base(words[0]) === "git";
  // `make -f x` runs the recipes of a file the line names, `--eval` runs what it is given.
  if (base(words[0]) === "make" && words.some((word) => word === "-f" || /^--(?:file|makefile|eval)/u.test(word)))
    return false;
  return (
    !words.some(
      (word) =>
        runsProgramOption(word) ||
        RISKY_FLAGS.has(word) ||
        word.startsWith("--output=") ||
        word.startsWith("--upload-pack") ||
        word.startsWith("--receive-pack") ||
        word.startsWith("--config-env"),
    ) && !(git && gitRuns(words))
  );
}

/**
 * The only programs Full access accepts on its own under a Never rule on commands (an allowlist: a blocklist of wrappers can't
 * win, there is always another way to run a program). Each one reads or prints and runs nothing else, named plainly (no path,
 * so `./del` that is `rm` renamed is not here). Everything not here goes to the person.
 *  - `ls`, `cat`, `head`, `tail`, `wc`, `pwd`, `echo`, `grep`: no option runs a program;
 *  - `rg`, except `--pre`, `--hostname-bin` and `-z`/`--search-zip`, which run one;
 *  - `git status`, `log`, `diff`, `show`, `branch`, with no option before the subcommand and none of `-c`, `-x`, `--exec`,
 *    `--output`, `--ext-diff`, `alias`, `!…`; `branch` only to list. (Git runs what its own config names, such as a pager or an
 *    fsmonitor; a bot that wrote that config can make it run something. That is the limit of this list.)
 */
const SAFE_PROGRAMS = new Set(["ls", "cat", "head", "tail", "wc", "pwd", "echo", "grep", "rg", "git"]);
const SAFE_GIT = new Set(["status", "log", "diff", "show", "branch"]);
const GIT_BRANCH_LISTING = new Set([
  "-a",
  "-r",
  "-v",
  "-vv",
  "--list",
  "--all",
  "--remotes",
  "--verbose",
  "--show-current",
]);
const RG_RUNS = (word: string) => /^-[A-Za-z]*z[A-Za-z]*$/u.test(word) || runsProgramOption(word);
/** `tail -f` and `-F` (also in a cluster, `-fn5`) never end, and would hang a turn. */
const TAIL_FOLLOWS = (word: string) => /^-[A-Za-z0-9]*[fF][A-Za-z0-9]*$/u.test(word) || word.startsWith("--f");

export function isSafeCommand(command: string): boolean {
  if (!isPlainCommand(command) || hasGlob(command)) return false;
  const words = wordsOf(command);
  const program = words[0];
  if (!SAFE_PROGRAMS.has(program)) return false;
  // A device (`/dev/zero`, `/dev/stdin`) can block or never end: not read on its own.
  if (words.some((word) => word.startsWith("/dev/"))) return false;
  if (program === "tail") return !words.some(TAIL_FOLLOWS);
  if (program === "rg") return !words.some(RG_RUNS);
  if (program !== "git") return true;
  if (!SAFE_GIT.has(words[1] ?? "")) return false;
  if (words[1] !== "branch") return true;
  // `git branch` lists with no arguments or with listing flags; a bare name creates a ref, and only `--list` makes it a pattern.
  const rest = words.slice(2);
  const flags = rest.filter((word) => word.startsWith("-"));
  if (!flags.every((word) => GIT_BRANCH_LISTING.has(word))) return false;
  return rest.every((word) => word.startsWith("-")) || flags.includes("--list");
}

/** Programs that run others by subcommand: an Always allow of the bare name covers only the safe ones (`git` covers `git status`, not `git rebase -x`). */
const MULTIPLEXERS = new Set([
  "git",
  "npm",
  "pnpm",
  "yarn",
  "cargo",
  "make",
  "docker",
  "kubectl",
  "gh",
  "pip",
  "systemctl",
]);

/** Whether `command` starts with the words of `prefix`, word by word (the first word is exactly that program, not a file of that name elsewhere). */
function startsWithWords(command: string, prefix: string): boolean {
  const have = wordsOf(command);
  const want = wordsOf(prefix);
  return want.length > 0 && want.length <= have.length && want.every((word, index) => have[index] === word);
}

const LONG_FLAGS: ReadonlyArray<readonly [string, string]> = [
  ["force", "f"],
  ["recursive", "r"],
];
/**
 * The single-letter flags of a word: `-rf` is r and f, and `--force` is f, as are `--for`, `--forc`… (a long flag may be cut to any
 * start of it, so every start of `force` or `recursive` counts as it). A word that is not a flag cluster is null.
 */
function flagLetters(word: string): string[] | null {
  const long = /^--([a-z][a-z-]*)$/u.exec(word);
  if (long) {
    const hit = LONG_FLAGS.filter(([name]) => name.startsWith(long[1])).map(([, letter]) => letter);
    return hit.length ? hit : null;
  }
  // `-R` and `-r` are the same recursion for the programs a Never rule is likely to name; reading them alike only blocks more.
  return /^-[A-Za-z0-9]+$/u.test(word) ? [...word.slice(1).replace(/R/gu, "r")] : null;
}
/** What may stand before the program a Never rule names: launchers, assignments and options (`sudo -n`, `bash -lc`, `X=1`). */
// A bare number is an option's value (`nice -n 5 rm`, `timeout 5 rm`).
const launcher = (word: string) => isWrapperWord(word) || word.startsWith("-") || /^\d+$/u.test(word);

/**
 * Whether a Never rule's words are in the command: its program anywhere a launcher could have put it (`/bin/rm`, `sudo rm`,
 * `bash -c "rm …"`, `xargs rm`), its flags as a set (`-rf`, `-fr` and `-r -f` are the same), its other words anywhere after.
 * This is the "no" side of the line, so it errs toward blocking: more is declined than the words alone say.
 */
function neverCoversCommand(prefix: string, command: string): boolean {
  const want = wordsOf(prefix);
  if (!want.length) return false;
  const head = base(want[0]);
  const letters = new Set<string>();
  const rest: string[] = [];
  for (const word of want.slice(1)) {
    const flags = flagLetters(word);
    if (flags) flags.forEach((letter) => letters.add(letter));
    else rest.push(word);
  }
  return commandParts(command).some((part) => {
    const have = wordsOf(part);
    return have.some((word, at) => {
      if (base(word) !== head || !have.slice(0, at).every(launcher)) return false;
      const tail = have.slice(at + 1);
      const present = new Set(tail.flatMap((entry) => flagLetters(entry) ?? []));
      return [...letters].every((letter) => present.has(letter)) && rest.every((entry) => tail.includes(entry));
    });
  });
}

/**
 * The second level of "Never": the rule's program is somewhere on the line as a word (quotes taken off, split at anything that
 * isn't part of a name), and so are the rule's other words and flags (as a set), though not in a way `neverCoversCommand` could
 * read: `git rebase -x 'rm -rf /x'`, `npm exec -- rm -rf`, `git config alias.z '!rm -rf'`, `rsync -e 'rm -rf …'`. The request is
 * then the person's and nothing accepts it, not even an Always allow prefix. (`rm y` under a rule on `rm -rf` doesn't name
 * `-rf`, and `git log` under a rule on `git push` doesn't name `push`: neither is a mention.)
 */
function neverMentions(prefix: string, command: string): boolean {
  const want = wordsOf(prefix);
  const head = base(want[0] ?? "");
  if (!head) return false;
  const tokens = unquote(command)
    .split(/[^A-Za-z0-9_./~-]+/u)
    .filter(Boolean);
  if (!tokens.some((token) => token.split("/").findLast(Boolean) === head)) return false;
  const present = new Set(tokens.flatMap((token) => flagLetters(token) ?? []));
  return want.slice(1).every((word) => {
    const flags = flagLetters(word);
    return flags ? flags.every((letter) => present.has(letter)) : tokens.includes(word);
  });
}

/**
 * Whether a rule's scope covers a request. "Never" looks through quotes, paths and launchers and at every part of a chained
 * line, so `cd x && rm -rf y`, `/bin/rm -fr y` and `sudo rm -r -f y` are all caught by `rm -rf`. "Always allow" covers only
 * one plain command (`isPlainCommand`): `git status; rm -rf /` and `find . -delete` are not `git status` or `find`.
 * `strict`: the bot also has a Never rule on commands, so an allow of every command covers plain commands only.
 */
export function covers(effect: RuleEffect, scope: RuleScope, facts: RequestFacts, strict = false): boolean {
  switch (scope.type) {
    case "kind":
      if (facts.kind !== scope.kind) return false;
      return (
        effect === "never" ||
        !strict ||
        scope.kind !== "command" ||
        (facts.command !== null && isSafeCommand(facts.command))
      );
    case "app": {
      const name = scope.name.toLowerCase();
      // A file the gateway sends through Executor is Executor's: never let through by a rule on the server that offers the tool.
      // A Never on that server still stops it (T3 names no app for a Claude tool permission: the tool is the bot server's).
      if (facts.sendsFile)
        return name === EXECUTOR_APP || (effect === "never" && (name === "bot" || facts.app?.toLowerCase() === name));
      return facts.app !== null && facts.app.toLowerCase() === name;
    }
    case "tool":
      return facts.tool !== null && facts.tool.toLowerCase() === scope.name.toLowerCase();
    case "command": {
      if (facts.kind !== "command" || !facts.command) return false;
      if (effect === "allow") {
        if (facts.network || !isPlainCommand(facts.command) || !startsWithWords(facts.command, scope.prefix))
          return false;
        // Beside a Never rule on commands a glob anywhere on the line hides names the words don't show (`/usr/bin/r?` is `rm`).
        if (strict && hasGlob(facts.command)) return false;
        // The bare name of a program that runs others by subcommand covers the safe ones only.
        const named = wordsOf(scope.prefix);
        return named.length !== 1 || !MULTIPLEXERS.has(named[0]) || isSafeCommand(facts.command);
      }
      return neverCoversCommand(scope.prefix, facts.command);
    }
  }
}

/**
 * (#338) The Never rule that stops `executor_send_file` (or its resume) before the gateway calls Executor, if any: a Never on
 * Executor (the app, its `call`/`execute` tools), on the tool itself, on the `bot` server, or on every request of the kind a tool
 * call is asked as. The gateway checks this itself, so the rule holds even where T3 never asks about the bot server's tools.
 */
export function neverSendsFile(rules: readonly ApprovalRule[]): ApprovalRule | null {
  const plain: RequestFacts = {
    kind: "permission",
    command: null,
    tool: null,
    app: null,
    network: false,
    permissions: false,
    own: false,
    driver: null,
    sendsFile: true,
  };
  const asked: RequestFacts[] = [
    // An answer to an approval sends the file as much as the call does: a rule on either tool stops both.
    { ...plain, tool: "mcp__bot__executor_send_file" },
    { ...plain, tool: "mcp__bot__executor_send_file_resume" },
    { ...plain, tool: `mcp__${EXECUTOR_APP}__call` },
    { ...plain, tool: `mcp__${EXECUTOR_APP}__execute` },
    { ...plain, kind: "mcp-elicitation", app: "bot" },
    { ...plain, kind: "mcp-elicitation", app: EXECUTOR_APP },
  ];
  return (
    rules.find((rule) => rule.effect === "never" && asked.some((facts) => covers("never", rule.scope, facts))) ?? null
  );
}

export type RuleDecision =
  | { decision: "decline"; effect: "never"; rule: ApprovalRule }
  | { decision: "accept"; effect: "allow"; rule: ApprovalRule }
  /** A Never rule's program is on the line but not where the rule can read it: the person decides, and nothing accepts it. */
  | { decision: "ask"; effect: "ask"; rule: ApprovalRule };

/** What the rules say about a request: a "Never" first, then a Never that only mentions it (the person's), else an "Always allow", else nothing (null). */
export function decide(rules: readonly ApprovalRule[], facts: RequestFacts | null): RuleDecision | null {
  if (!facts) return null;
  const never = rules.find((rule) => rule.effect === "never" && covers("never", rule.scope, facts));
  if (never) return { decision: "decline", effect: "never", rule: never };
  const mentioned =
    facts.kind === "command" && facts.command
      ? rules.find(
          (rule) =>
            rule.effect === "never" &&
            rule.scope.type === "command" &&
            neverMentions(rule.scope.prefix, facts.command!),
        )
      : undefined;
  if (mentioned) return { decision: "ask", effect: "ask", rule: mentioned };
  const strict = hasNeverOnCommands(rules);
  const allow = rules.find((rule) => rule.effect === "allow" && covers("allow", rule.scope, facts, strict));
  return allow ? { decision: "accept", effect: "allow", rule: allow } : null;
}

// ---- the words ----

/** What a scope covers, in plain words: "commands that start with `git status`", "the Gmail app". */
export function describeScope(scope: RuleScope, locale: Locale = "en"): string {
  switch (scope.type) {
    case "command":
      return translate(locale, "approval.scope.prefix", {
        prefix: scope.prefix,
      });
    case "tool":
      return translate(locale, "approval.scope.tool", { name: scope.name });
    case "app":
      return translate(locale, "approval.scope.app", { name: scope.name });
    case "kind":
      return translate(locale, `approval.scope.${scope.kind}`);
  }
}

/** The scope a rule made from this request starts with: as narrow as the request lets it be. */
export function suggestScope(facts: RequestFacts | null): RuleScope | null {
  if (!facts) return null;
  // A permissions request (`read …`, `write …`, `network`) names no command, tool or app a rule could say in words.
  if (facts.permissions) return null;
  if (facts.app) return { type: "app", name: facts.app };
  if (facts.kind === "command" && facts.command) {
    const [first, second] = wordsOf(commandParts(facts.command)[0] ?? "");
    if (!first) return null;
    // `git status` rather than `git`: a second word that is a plain word (not a flag, a path or a value) names the action.
    const plainSecond = second && /^[a-z][a-z0-9:_-]*$/u.test(second) ? second : null;
    return {
      type: "command",
      prefix: plainSecond ? `${first} ${plainSecond}` : first,
    };
  }
  if (facts.kind === "permission") {
    const name = facts.tool?.replace(/\s+/gu, " ").slice(0, MAX_TEXT);
    return name ? { type: "tool", name } : null;
  }
  return (APPROVAL_KINDS as readonly string[]).includes(facts.kind)
    ? { type: "kind", kind: facts.kind as ApprovalKind }
    : null;
}

// ---- parsing ----

const clean = (value: unknown) => {
  const found = text(value);
  return found && found.length <= MAX_TEXT && !/[\n\r]/u.test(found) ? found.replace(/\s+/gu, " ") : null;
};

export function parseScope(input: unknown): RuleScope | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const scope = input as Record<string, unknown>;
  switch (scope.type) {
    case "command": {
      const prefix = clean(scope.prefix);
      return prefix ? { type: "command", prefix } : null;
    }
    case "tool": {
      const name = clean(scope.name);
      return name ? { type: "tool", name } : null;
    }
    case "app": {
      const name = clean(scope.name);
      return name ? { type: "app", name } : null;
    }
    case "kind":
      return typeof scope.kind === "string" && (APPROVAL_KINDS as readonly string[]).includes(scope.kind)
        ? { type: "kind", kind: scope.kind as ApprovalKind }
        : null;
    default:
      return null;
  }
}

export const sameScope = (a: RuleScope, b: RuleScope) => JSON.stringify(a) === JSON.stringify(b);

export function parseEffect(value: unknown): RuleEffect | null {
  return value === "allow" || value === "never" ? value : null;
}

/** A stored rule, or null when it is not exactly a rule: a damaged entry is dropped, never guessed at. */
export function parseRule(input: unknown): ApprovalRule | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const { id, effect, scope, createdAt } = input as Record<string, unknown>;
  const parsedEffect = parseEffect(effect);
  const parsedScope = parseScope(scope);
  if (typeof id !== "string" || !id || id.length > 80 || !parsedEffect || !parsedScope) return null;
  if (typeof createdAt !== "string" || Number.isNaN(Date.parse(createdAt))) return null;
  return { id, effect: parsedEffect, scope: parsedScope, createdAt };
}

export function parseRules(input: unknown): ApprovalRule[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const rules: ApprovalRule[] = [];
  for (const entry of input) {
    const rule = parseRule(entry);
    if (!rule || seen.has(rule.id)) continue;
    seen.add(rule.id);
    rules.push(rule);
  }
  return rules.slice(0, MAX_RULES);
}

// ---- what a rule does to a bot's mode ----

export const hasNever = (rules: readonly ApprovalRule[] | null | undefined) =>
  !!rules?.some((rule) => rule.effect === "never");

/** A Never rule on commands (a command prefix, or every command): the kind a text match can't fully see through. */
export const hasNeverOnCommands = (rules: readonly ApprovalRule[] | null | undefined) =>
  !!rules?.some(
    (rule) =>
      rule.effect === "never" &&
      (rule.scope.type === "command" || (rule.scope.type === "kind" && rule.scope.kind === "command")),
  );

/**
 * The T3 runtime mode a bot runs at. A "Never" rule can only be enforced on what T3 asks about, and T3 asks nothing in
 * Full access (and little in Auto-review, where its reviewer lets safe actions through unseen), so a bot with one runs at
 * `approval-required`: T3 asks, and the gateway answers by the rules and the bot's level. Without a "Never" rule the
 * level's own mode stands.
 */
export function modeUnderRules(mode: string, rules: readonly ApprovalRule[] | null | undefined): string {
  return hasNever(rules) && (mode === "full-access" || mode === "auto" || mode === "auto-accept-edits")
    ? "approval-required"
    : mode;
}

/**
 * THE one switch for a file change while a bot has a Never rule on commands: it goes to the person, even in Full access (the owner's call).
 * Why: a bot could write `.git/config` (`core.fsmonitor`, `diff.external`), `~/.bashrc` or `~/.local/bin/ls` through an accepted file
 * change and then run an allowlisted `git status` or `ls` that runs what it wrote. With the file change asked about, the two-step
 * attack stops at the first step. The price is a question for every file change of a bot under such a rule. Pinned by tests.
 */
export function fileChangeUnderCommandNever(
  _facts: RequestFacts,
  _rules: readonly ApprovalRule[],
): "accept" | "person" {
  return "person";
}

/**
 * What a request no rule covers gets while a bot runs under "Never" rules. Only Full access answers, and only "yes", and only
 * for what T3 would itself have accepted in Full access *and* what this model can be sure of. The rest goes to the person,
 * never to an automatic accept:
 *  - T3 asks the person even in Full access for a command that reaches the network, for every Codex permissions request, and
 *    for its own MCP servers' questions;
 *  - with a Never rule on commands, a command is accepted only if it is on the allowlist (`isSafeCommand`: `ls`, `cat`,
 *    `git status`…): reading the words can't prove any other program doesn't run the one the rule names. A tool permission of
 *    any driver is not accepted either: its command is not in the words.
 * Without a Never rule on commands (an app or a file rule), a command is accepted as T3 would. With one, an MCP tool call
 * (Codex asks for it as an elicitation) goes to the person too: its server may write files or run programs.
 */
export function unmatchedAnswer(
  level: string,
  rules: readonly ApprovalRule[],
  facts: RequestFacts | null,
): "accept" | null {
  if (level !== "full-access" || !hasNever(rules) || !facts) return null;
  if (facts.network || facts.permissions || facts.own) return null;
  const onCommands = hasNeverOnCommands(rules);
  switch (facts.kind) {
    case "command":
      // Without a Never rule on commands, a command is what T3 itself accepts in Full access (the network line is out above).
      return !onCommands || (facts.command !== null && isSafeCommand(facts.command)) ? "accept" : null;
    case "file-change":
      return onCommands && fileChangeUnderCommandNever(facts, rules) !== "accept" ? null : "accept";
    case "file-read":
      return "accept";
    case "mcp-elicitation":
      // Codex asks for an MCP tool call this way; a filesystem or shell server could write the config a later safe command runs.
      return onCommands ? null : "accept";
    case "permission":
      // Another driver's tool permission; Codex's own are the permissions requests above, and an unknown driver is not known to be safe.
      return !onCommands && facts.driver !== null && facts.driver !== "codex" ? "accept" : null;
    default:
      return null;
  }
}
