// fork: whether a shell command a bot ran could have read something from outside (issue #66). A command that downloads is plain
// (`curl`, `wget`, `gh api`, `git clone`…). A script is not: `python3 scrape.py`, `node fetch.js` or `deno run https://…` say
// nothing about the network in their name. So an interpreter running code is judged by the code: inline code (`-c`, `-e`, a heredoc)
// is read from the command itself, and a script file is opened and read. A script that can't be opened, or that is fetched from a
// URL, counts as outside: when in doubt, ask. What a script imports from elsewhere (a local module that goes online) is not seen.
//
// Code and packages a bot fetches for its own work are not outside content (the owner's rule, docs/design/MEMORY.md): `git pull`,
// `pip install`, `npm i`, `ssh host 'cmd'` to the owner's machines and a local server that imports `http` stay inside. What is
// outside is text other people or sites wrote that the bot reads: a page, a search, mail, GitHub's issues, PRs and comments.
import path from "node:path";

/** Commands that read what others wrote by name: a page, a socket, DNS, mail, GitHub's issues and pull requests, a cloud's API. */
export const FETCH_COMMAND =
  /(?:^|[\s;&|(`$])(?:curl|wget|http|https|xh|lynx|w3m|links|aria2c|yt-dlp|youtube-dl|gallery-dl|scp|sftp|rsync|nc|ncat|socat|telnet|ftp|dig|nslookup|whois|openssl\s+s_client|gh\s+(?:api|search|browse|discussion|issue\s+(?:view|list|status)|pr\s+(?:view|list|diff|checks|status)|release\s+(?:view|list|download)|repo\s+view|gist\s+(?:view|list|clone)|run\s+(?:view|list|download)|workflow\s+view)|gcloud|aws|az|mutt|mail|mailx|fetchmail|offlineimap|mbsync|notmuch)(?=$|[\s;&|)`])|\/dev\/(?:tcp|udp)\/|Invoke-WebRequest|\biwr\b/iu;

export const URL_IN = /https?:\/\/[^\s"'<>)\]]+/iu;
const REMOTE_URL = /https?:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\])(?:[:/]|$))[^\s"'<>)\]]+/iu;

/** Python modules a client imports to read from elsewhere. */
const PY_CLIENT =
  "requests|urllib\\d?|httpx|aiohttp|http\\.client|socket|ftplib|smtplib|imaplib|poplib|telnetlib|websockets?|selenium|playwright|scrapy|mechanize|feedparser|pycurl|paramiko|boto3|googleapiclient";
/** JavaScript packages that only read from elsewhere (a client), unlike `http` or `net`, which a local server imports too. */
const JS_CLIENT =
  "axios|node-fetch|undici|got|ky|request|superagent|puppeteer|playwright|ws|socket\\.io-client|nodemailer|imap|imapflow";

/**
 * Code that reads from elsewhere: a client library, or a call that opens a connection out. A local server that merely imports `http`
 * (`node server.js`) is not this; `http.get(…)` is.
 */
export const NETWORK_CODE = new RegExp(
  [
    // `import requests`, and anywhere in a list: `import json, socket`, `import sys,http.client as h`.
    String.raw`\bimport\s+(?:[\w.]+(?:\s+as\s+\w+)?\s*,\s*)*(?:${PY_CLIENT})\b`,
    String.raw`\bfrom\s+(?:${PY_CLIENT})\b[\w.]*\s+import\b|\bfrom\s+http\s+import\s+(?:[\w\s,]*\b)?client\b`,
    String.raw`__import__\(\s*["'](?:socket|urllib|requests|http\.client|httpx)`,
    String.raw`\brequire\s*\(\s*["'\x60](?:${JS_CLIENT})["'\x60]`,
    String.raw`\bfrom\s+["'](?:${JS_CLIENT})["']|\bimport\s*\(\s*["'](?:${JS_CLIENT})["']`,
    String.raw`\brequire\s*\(\s*["'\x60](?:node:)?(?:https?|http2|net|tls)["'\x60]\s*\)\s*\.\s*(?:get|request|connect|createConnection)\s*\(`,
    String.raw`\b(?:https?|http2)\.(?:get|request)\s*\(|\b(?:net|tls)\.(?:connect|createConnection)\s*\(`,
    String.raw`\bfetch\s*\(`,
    String.raw`XMLHttpRequest|new\s+WebSocket\b|Deno\.connect|Bun\.connect`,
    String.raw`\burlopen\s*\(|\brequests\.\w+\s*\(`,
    String.raw`Net::HTTP|open-uri|LWP::|HTTP::Tiny|IO::Socket|Mojo::UserAgent|\bhttp\.(?:Get|Post|NewRequest)\(`,
    String.raw`file_get_contents\s*\(\s*["']https?:|curl_init|fsockopen`,
    String.raw`Invoke-WebRequest|Invoke-RestMethod|Net\.WebClient|System\.Net\.Http`,
    String.raw`/dev/(?:tcp|udp)/`,
  ].join("|"),
  "iu",
);

/** Programs that run code they are given. A shell is one too: `sh fetch.sh` is a script like any other. */
const INTERPRETER =
  /^(?:python(?:\d+(?:\.\d+)?)?|pypy3?|node|nodejs|deno|bun|ruby|perl|php|rscript|lua|pwsh|powershell|osascript|bash|sh|zsh|dash|ksh|fish)$/iu;
/** Python modules run with `-m` that go online. */
const NETWORK_MODULE = /^(?:yt_dlp|youtube_dl|gallery_dl|scrapy|webbrowser|smtplib|httpie|http\.client)\b/iu;
const SCRIPT_FILE =
  /\.(?:py|pyw|js|mjs|cjs|ts|mts|cts|tsx|jsx|rb|pl|pm|php|r|lua|ps1|sh|bash|zsh|fish|applescript|scpt)$/iu;
/** Prefixes that run the next word: `sudo`, `env A=1`, `time`, `timeout 5`, `uv run`… */
const WRAPPER = /^(?:sudo|env|time|nice|nohup|exec|command|builtin|stdbuf|ionice|caffeinate)$/iu;
const SCRIPT_MAX = 256 * 1024;

export type CommandContext = {
  /** The folder the command ran in, when the record says. Relative script paths are read from there. */
  cwd?: string | null;
  /** Reads a script the command ran, or null when it can't. Missing: every script counts as one that can't be read. */
  readScript?: (file: string) => string | null;
};

export type CommandOutside = { kind: "web"; url: string | null; label: string } | { kind: "file"; name: string };

/** Splits a command line into its simple commands, each as words, keeping quoted text whole. Good enough to find a program. */
export function commandWords(command: string): string[][] {
  const out: string[][] = [];
  let words: string[] = [];
  let word = "";
  let quote: string | null = null;
  let started = false;
  const endWord = () => {
    if (started) words.push(word);
    word = "";
    started = false;
  };
  const endCommand = () => {
    endWord();
    if (words.length) out.push(words);
    words = [];
  };
  for (let at = 0; at < command.length; at += 1) {
    const char = command[at]!;
    if (quote) {
      if (char === quote) quote = null;
      else if (char === "\\" && quote === '"' && at + 1 < command.length) word += command[++at];
      else word += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      started = true;
    } else if (char === "\\" && at + 1 < command.length) {
      word += command[++at];
      started = true;
    } else if (/[;&|\n()]/u.test(char)) endCommand();
    else if (/\s/u.test(char)) endWord();
    else {
      word += char;
      started = true;
    }
  }
  endCommand();
  return out;
}

const program = (word: string) => path.basename(word).toLowerCase();

/** The interpreter of one simple command, past `sudo`, `env A=1`, `uv run` and the like, with what follows it. */
function interpreterOf(words: string[]): { name: string; args: string[] } | null {
  let at = 0;
  while (at < words.length) {
    const word = words[at]!;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(word) || WRAPPER.test(program(word))) at += 1;
    else if (/^timeout$/iu.test(program(word))) at += 2;
    else if (/^(?:uv|poetry|pipenv|pdm|hatch|rye)$/iu.test(program(word)) && words[at + 1] === "run") at += 2;
    else if (word.startsWith("-") && at > 0) at += 1;
    else break;
  }
  const head = words[at];
  if (!head) return null;
  if (INTERPRETER.test(program(head))) return { name: program(head), args: words.slice(at + 1) };
  // `source env.sh` and `. ./env.sh` run a script in the shell itself.
  if (head === "source" || head === ".") return { name: "source", args: words.slice(at + 1) };
  // `./fetch.py`, `/home/me/bin/scrape`: a script run by its own first line (`#!`), with or without an extension.
  if (/^(?:\.{1,2}\/|\/)/u.test(head)) return { name: "script", args: [head, ...words.slice(at + 1)] };
  return null;
}

/** The commands a simple command runs for it: `find … -exec <cmd> ;` and `xargs <cmd>` run their command like a direct one. */
function runsInside(words: string[]): string[][] {
  const head = program(words[0] ?? "");
  if (head === "find") {
    const out: string[][] = [];
    for (let at = 0; at < words.length; at += 1) {
      if (!/^-(?:exec|execdir|ok|okdir)$/u.test(words[at]!)) continue;
      let end = at + 1;
      while (end < words.length && words[end] !== ";" && words[end] !== "+") end += 1;
      out.push(words.slice(at + 1, end).filter((word) => word !== "{}"));
      at = end;
    }
    return out;
  }
  if (head === "xargs") {
    let at = 1;
    while (at < words.length && words[at]!.startsWith("-")) at += /^-[IinPLsdE]$/u.test(words[at]!) ? 2 : 1;
    return at < words.length ? [words.slice(at)] : [];
  }
  return [];
}

/** Flags that take inline code, per interpreter. */
const INLINE = /^(?:-c|-e|-E|-p|-r|--eval|--print|-Command|-command|eval)$/u;

/** The script an interpreter runs, or null when it runs inline code, a module, a REPL or a package script. */
function scriptOf(name: string, args: string[]): { file: string } | { module: string } | null {
  if (name === "source" || name === "script") return args[0] ? { file: args[0] } : null;
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at]!;
    if (INLINE.test(arg)) return null;
    if (arg === "-m" && /^python|^pypy/u.test(name)) return { module: args[at + 1] ?? "" };
    if (arg.startsWith("-")) continue;
    // `deno run x.ts`, `bun run x.ts`: the verb comes first. `bun test` and `bun run build` run the project's own scripts.
    if ((name === "deno" || name === "bun") && /^(?:run|x)$/u.test(arg)) continue;
    if (/^https?:\/\//iu.test(arg) || SCRIPT_FILE.test(arg) || arg.includes("/")) return { file: arg };
    return null;
  }
  return null;
}

function readScriptAt(file: string, context: CommandContext): string | null {
  if (!context.readScript) return null;
  const full = path.isAbsolute(file) ? file : context.cwd ? path.join(context.cwd, file) : null;
  if (!full) return null;
  try {
    const text = context.readScript(full);
    return text === null ? null : text.slice(0, SCRIPT_MAX);
  } catch {
    return null;
  }
}

/** A shell script is judged by the commands it runs; any other language by its code. */
const goesOnline = (code: string, shell: boolean) => NETWORK_CODE.test(code) || (shell && FETCH_COMMAND.test(code));
const isShell = (file: string, code: string) =>
  /\.(?:sh|bash|zsh|ksh|fish)$/iu.test(file) || /^#!.*\b(?:ba|z|k|da|fi)?sh\b/u.test(code);

/**
 * What a command read from outside, or null. `downloads` tells a path that is a downloads folder (`downloads/`, `inbox/`…), whose
 * files count as outside content the moment the command opens one.
 */
export function outsideOfCommand(
  command: string,
  downloads: RegExp,
  context: CommandContext = {},
): CommandOutside | null {
  if (!command) return null;
  if (FETCH_COMMAND.test(command))
    return { kind: "web", url: URL_IN.exec(command)?.[0] ?? null, label: "a command that reads the web" };
  const simple = commandWords(command);
  const all = [...simple, ...simple.flatMap(runsInside)];
  for (const words of all) {
    const found = interpreterOf(words);
    if (!found) continue;
    // Inline code, a heredoc, `-c`: it is in the command line itself.
    if (NETWORK_CODE.test(command))
      return { kind: "web", url: URL_IN.exec(command)?.[0] ?? null, label: "a script that goes online" };
    const target = scriptOf(found.name, found.args);
    if (!target) continue;
    if ("module" in target) {
      if (NETWORK_MODULE.test(target.module)) return { kind: "web", url: null, label: "a script that goes online" };
      continue;
    }
    if (/^https?:\/\//iu.test(target.file)) return { kind: "web", url: target.file, label: "a script from the web" };
    if (downloads.test(target.file)) return { kind: "file", name: path.basename(target.file) };
    const code = readScriptAt(target.file, context);
    // A path run by its own name that isn't a script (a program) says nothing; a script that can't be read is asked about.
    if (found.name === "script" && (code === null ? !SCRIPT_FILE.test(target.file) : !code.startsWith("#!"))) continue;
    if (code === null)
      return { kind: "web", url: null, label: `a script Kinbot couldn't check (${path.basename(target.file)})` };
    if (goesOnline(code, found.name === "source" || isShell(target.file, code)))
      return {
        kind: "web",
        url: REMOTE_URL.exec(code)?.[0] ?? null,
        label: `a script that goes online (${path.basename(target.file)})`,
      };
  }
  const opened = command.split(/\s+/u).find((part) => downloads.test(part));
  return opened ? { kind: "file", name: path.basename(opened) } : null;
}
