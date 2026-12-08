// fork: whether a shell command a bot ran could have read something from outside (issue #66). A command that downloads is plain
// (`curl`, `wget`, `gh api`, `git clone`…). A script is not: `python3 scrape.py`, `node fetch.js` or `deno run https://…` say
// nothing about the network in their name. So an interpreter running code is judged by the code: inline code (`-c`, `-e`, a heredoc)
// is read from the command itself, and a script file is opened and read. A script that can't be opened, or that is fetched from a
// URL, counts as outside: when in doubt, ask. What a script imports from elsewhere (a local module that goes online) is not seen.
import path from "node:path";

/** Commands that fetch, sync or read mail by name. */
export const FETCH_COMMAND =
  /(?:^|[\s;&|(`$])(?:curl|wget|http|https|xh|lynx|w3m|links|aria2c|yt-dlp|youtube-dl|gallery-dl|scp|sftp|rsync|ssh|nc|ncat|telnet|ftp|gh\s+(?:api|issue|pr|release|repo)|git\s+(?:clone|fetch|pull)|npm\s+(?:view|info|pack)|pip3?\s+download|docker\s+pull|gcloud|aws|az|mutt|mail|mailx|fetchmail|offlineimap|mbsync|notmuch)(?=$|[\s;&|)`])|\bfetch\s*\(|\brequests\.(?:get|post)|\burllib\.|Invoke-WebRequest|\biwr\b/iu;

export const URL_IN = /https?:\/\/[^\s"'<>)\]]+/iu;
const REMOTE_URL = /https?:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\])(?:[:/]|$))[^\s"'<>)\]]+/iu;

/** Code that opens a connection: the modules and calls that do it in Python, JavaScript, Ruby, Perl, PHP and PowerShell. */
export const NETWORK_CODE = new RegExp(
  [
    String.raw`\bimport\s+(?:requests|urllib\d?|httpx|aiohttp|http\.client|socket|ftplib|smtplib|imaplib|poplib|telnetlib|websockets?|selenium|playwright|scrapy|mechanize|feedparser|pycurl|paramiko|boto3|googleapiclient)\b`,
    String.raw`\bfrom\s+(?:requests|urllib\d?|httpx|aiohttp|http|socket|ftplib|smtplib|imaplib|poplib|websockets?|selenium|playwright|scrapy|mechanize|feedparser|paramiko|boto3|googleapiclient)\b[\w.]*\s+import\b`,
    String.raw`__import__\(\s*["'](?:socket|urllib|requests|http|httpx)`,
    String.raw`\brequire\s*\(\s*["'\x60](?:node:)?(?:https?|http2|net|tls|dgram|dns|axios|node-fetch|undici|got|request|superagent|puppeteer|playwright|ws|socket\.io-client|nodemailer|imap|imapflow)["'\x60]`,
    String.raw`\bfrom\s+["'](?:node:)?(?:https?|http2|net|tls|dgram|dns|axios|node-fetch|undici|got|ky|puppeteer|playwright|ws|nodemailer|imapflow)["']`,
    String.raw`\bimport\s*\(\s*["'](?:node:)?(?:https?|net|tls|axios|node-fetch|undici|got)["']`,
    String.raw`\bfetch\s*\(`,
    String.raw`XMLHttpRequest|new\s+WebSocket\b|Deno\.connect|Bun\.connect`,
    String.raw`\burlopen\s*\(|\brequests\.\w+\s*\(`,
    String.raw`net/http|open-uri|Net::HTTP|LWP::|HTTP::Tiny|IO::Socket|Mojo::UserAgent`,
    String.raw`file_get_contents\s*\(\s*["']https?:|curl_init|fsockopen`,
    String.raw`Invoke-WebRequest|Invoke-RestMethod|Net\.WebClient|System\.Net\.Http`,
  ].join("|"),
  "iu",
);

/** Programs that run code they are given. A shell is one too: `sh fetch.sh` is a script like any other. */
const INTERPRETER =
  /^(?:python(?:\d+(?:\.\d+)?)?|pypy3?|node|nodejs|deno|bun|ruby|perl|php|rscript|lua|pwsh|powershell|osascript|bash|sh|zsh|dash|ksh|fish)$/iu;
/** Python modules run with `-m` that go online. */
const NETWORK_MODULE =
  /^(?:pip|pip3|http|http\.server|urllib|requests|httpx|yt_dlp|youtube_dl|scrapy|webbrowser|smtplib)\b/iu;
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
  // `./fetch.py` or `/home/me/bin/scrape.sh`: a script run by its own first line.
  if (/^(?:\.{1,2}\/|\/)/u.test(head) && SCRIPT_FILE.test(head))
    return { name: "script", args: [head, ...words.slice(at + 1)] };
  return null;
}

/** Flags that take inline code, per interpreter. */
const INLINE = /^(?:-c|-e|-E|-p|-r|--eval|--print|-Command|-command|eval)$/u;

/** The script an interpreter runs, or null when it runs inline code, a module, a REPL or a package script. */
function scriptOf(name: string, args: string[]): { file: string } | { module: string } | null {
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

const goesOnline = (code: string) => NETWORK_CODE.test(code) || FETCH_COMMAND.test(code) || REMOTE_URL.test(code);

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
    return { kind: "web", url: URL_IN.exec(command)?.[0] ?? null, label: "a command that downloads" };
  const words = commandWords(command);
  for (const simple of words) {
    const found = interpreterOf(simple);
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
    if (code === null)
      return { kind: "web", url: null, label: `a script Kinbot couldn't check (${path.basename(target.file)})` };
    if (goesOnline(code))
      return {
        kind: "web",
        url: REMOTE_URL.exec(code)?.[0] ?? null,
        label: `a script that goes online (${path.basename(target.file)})`,
      };
  }
  const opened = command.split(/\s+/u).find((part) => downloads.test(part));
  return opened ? { kind: "file", name: path.basename(opened) } : null;
}
