// "What I did" (issue #64, board `18 · What I did`). The block at the end of a turn that did something: the files it
// touched, the commands it ran, the pages it opened, the tools and apps it called and the messages it sent, each checked
// against evidence and not against the bot's words.
//   - Evidence is T3's: the turn's own items (file changes, commands with their exit codes, MCP and tool calls, browser
//     navigation, messages to other chats). `collectEvidence` reads them and invents nothing.
//   - A file is also checked against the disk, at the time the block is read (`FileEvidence`, from the gateway). A file the
//     turn changed that is gone now is "deleted later"; one on another machine, or outside the bot's folder, "couldn't check".
//   - The final answer is read for files the bot says it made (`claimedFiles`). One with no event and nothing on disk is the
//     warning this exists for.
// Everything here is pure: the component draws a `WhatIDidBlock`, and a test can state each board state without a browser.
import { botDelivery, shortToolName } from "../botMessages.ts";
import type { Run, TurnItem } from "../types.ts";
import { claimedFiles, sameFile } from "./claimedFiles.ts";
import { isBrowserItem, domainOf } from "./browserActions.ts";
import { callTime, describeCall, type CallDescription } from "./toolCall.ts";
import { elapsed } from "./workLog.ts";
import { t } from "../i18n.ts";

/** What the gateway says about one path (`server/evidence.mts`). */
export type FileCheck =
  | { path: string; state: "present"; size: number; lines: number | null; modifiedAt: string }
  | { path: string; state: "missing" }
  | { path: string; state: "outside" };

export type FileOp = "created" | "edited" | "deleted";
export type FileEvent = {
  /** The path as T3 recorded it (absolute, usually). */
  path: string;
  /** Relative to the bot's folder when it is inside it, else the same as `path`. */
  shown: string;
  /** The path to ask the gateway about and to open in the Library, or null when the file is not in the bot's folder. */
  inside: string | null;
  op: FileOp;
  added: number;
  removed: number;
  failed: boolean;
  ordinal: number;
};
export type CommandEvent = {
  id: string;
  command: string;
  exitCode: number | null;
  failed: boolean;
  stopped: boolean;
  ms: number | null;
  ordinal: number;
};
export type PageEvent = { id: string; host: string; failed: boolean; ordinal: number };
export type ToolEvent = {
  id: string;
  /** (#297) A change the bot made to itself: its row carries Undo. */
  change?: { id: string; subject: "instructions" | "skill" | "setting" };
  label: string;
  target: string | null;
  failed: boolean;
  stopped: boolean;
  ordinal: number;
};
export type MessageEvent = { id: string; label: string; quote: string | null; failed: boolean; ordinal: number };

export type Evidence = {
  /** The bot's folder the paths were read against. */
  root: string;
  /** Folders inside the bot's folder the turn worked in (a command's `cd clone`, a file's own folder), relative to it: a
   *  claimed relative path is looked for there too. */
  bases: string[];
  files: FileEvent[];
  commands: CommandEvent[];
  pages: PageEvent[];
  tools: ToolEvent[];
  messages: MessageEvent[];
};

const NONE: Evidence = { root: "", bases: [], files: [], commands: [], pages: [], tools: [], messages: [] };
export const hasEvidence = (evidence: Evidence) =>
  evidence.files.length +
    evidence.commands.length +
    evidence.pages.length +
    evidence.tools.length +
    evidence.messages.length >
  0;

const time = (value: unknown) => {
  const ms = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : null;
};
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

function inputOf(item: TurnItem): Record<string, unknown> {
  const input = item.input ?? item.arguments;
  if (input && typeof input === "object" && !Array.isArray(input)) return input as Record<string, unknown>;
  if (typeof input === "string") {
    try {
      const parsed: unknown = JSON.parse(input);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      /* not JSON: no arguments */
    }
  }
  return {};
}

/** A path made relative to the bot's folder. Null when it is not in it: nothing is guessed about other folders. */
export function insidePath(path: string, workspaceRoot: string): string | null {
  if (!path) return null;
  if (!path.startsWith("/")) return path.includes("..") ? null : path.replace(/^\.\//, "");
  const root = workspaceRoot.replace(/\/+$/, "");
  return root && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : null;
}

/** At most this many folders are sent with a check: the gateway looks for each claimed path in each. */
const MAX_BASES = 8;
const CD = /(?:^|[\s;&|'"(])cd\s+(["']?)([^\s"'&;|()]{1,300})\1\s*(?:&&|;|\|\|)/g;

/** The folders a command worked in: its own working directory when T3 records one, and each `cd X &&` in it. */
function commandFolders(item: TurnItem, command: string): string[] {
  const input = inputOf(item);
  const loose = item as unknown as Record<string, unknown>;
  const given = [loose.cwd, loose.workingDirectory, input.cwd, input.workdir, input.workingDirectory].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  for (const match of command.slice(0, 4000).matchAll(CD)) given.push(match[2]!);
  return given;
}

const CHANGE_SUBJECTS = { instructions: "instructions", skill: "skill", setting: "setting" } as const;
/** (#297) A change the bot made to itself through the gateway: its own sentence, and the change's id for Undo. */
function selfChangeOf(item: TurnItem): ToolEvent | null {
  const name = shortToolName(text(item.toolName) || text(item.tool) || text(item.name));
  const subject = /^self_change_(instructions|skill|setting)$/.exec(name)?.[1] as
    keyof typeof CHANGE_SUBJECTS | undefined;
  if (!subject || item.status !== "completed") return null;
  const output = typeof item.output === "string" ? item.output : JSON.stringify(item.output ?? "");
  const id = /\\?"changeId\\?"\s*:\s*\\?"(chg_[a-f0-9]{16})/.exec(output)?.[1];
  const summary = text(inputOf(item).summary).slice(0, 120);
  if (!id || !summary) return null;
  return {
    id: item.id,
    change: { id, subject: CHANGE_SUBJECTS[subject] },
    label: summary,
    target: null,
    failed: false,
    stopped: false,
    ordinal: item.ordinal,
  };
}

/** Tools that are the bot's housekeeping or that only look: they are not "something it did". */
const QUIET_TOOL =
  /^(memory_|vault_|orchestrator_|t3_(project|environment|queue|attachment|theme|mcp|worktree|preview|workflow|background|submit)|t3_thread_(read|list|search|organize|wait|group|update|configure)|schedule_task|list_|get_|read_|search_|find_|status$|tabs$|room_discussion_|html_|ui_show$|location_ask$|app_connect$|skill_offer$|device_|comment_on_issue|read_issue|link_)/i;
const MESSAGE_TOOL =
  /(^|_)(post|send)_?(message|email|mail|dm|chat|reply|text|sms|slack|telegram|discord|whatsapp)|^(slack|discord|telegram|whatsapp|gmail)[._-]?(post|send)|chat_postMessage|^t3_thread_send$/i;
const PAGE_TOOLS = new Set(["preview_navigate", "preview_open"]);

function messageOf(
  item: TurnItem,
  call: CallDescription,
  nameOf: (threadId: string) => string | undefined,
): MessageEvent | null {
  const name = shortToolName(text(item.toolName) || text(item.tool) || text(item.name));
  if (!MESSAGE_TOOL.test(name)) return null;
  const input = inputOf(item);
  const said =
    text(input.message) || text(input.text) || text(input.body) || text(input.content) || text(input.subject);
  const quote = said ? `“${said.replace(/\s+/g, " ").slice(0, 80)}${said.length > 80 ? "…" : ""}”` : null;
  const state = call.error || item.status === "failed";
  const delivery = botDelivery(item);
  const to = delivery
    ? nameOf(delivery.recipientThreadId)
    : name === "t3_thread_send"
      ? nameOf(text(input.threadId))
      : undefined;
  const channel =
    text(input.channel) || text(input.room) || text(input.chat) || text(input.to) || text(input.recipient);
  const label = to
    ? t("didLib.sentTo", { to })
    : channel
      ? `${/@/.test(channel) ? t("didLib.sentToShort") : t("didLib.postedIn")} ${channel}`
      : name === "t3_thread_send"
        ? t("didLib.sentChat")
        : t("didLib.sentMessage");
  return { id: item.id, label, quote, failed: Boolean(state), ordinal: item.ordinal };
}

// An item object is replaced when it changes, so what it says as a call is worked out once per version of it (the page
// reads every finished turn again on every new frame of the one that is going).
const described = new WeakMap<TurnItem, CallDescription | null>();
function describedCall(item: TurnItem): CallDescription | null {
  if (!described.has(item)) described.set(item, describeCall(item));
  return described.get(item)!;
}

/**
 * What one run did, from its turn items. Reads (files, searches, the web's own search) are not "something it did": the work
 * log's rows show them. A file the turn changed twice is one file; calls with the same words in a row are one row.
 */
export function collectEvidence(
  items: readonly TurnItem[],
  runId: string,
  {
    workspaceRoot,
    nameOfThread = () => undefined,
  }: { workspaceRoot: string; nameOfThread?: (threadId: string) => string | undefined },
): Evidence {
  const out: Evidence = { root: workspaceRoot, bases: [], files: [], commands: [], pages: [], tools: [], messages: [] };
  const files = new Map<string, FileEvent>();
  const folders: string[] = [];
  const pages = new Map<string, PageEvent>();
  const mine = items
    .filter((item) => item.runId === runId && !item.parentItemId)
    .toSorted((a, b) => a.ordinal - b.ordinal);
  for (const item of mine) {
    if (isBrowserItem(item)) {
      const tool = shortToolName(text(item.toolName) || text(item.tool) || text(item.name));
      if (PAGE_TOOLS.has(tool)) {
        const input = inputOf(item);
        const target =
          typeof input.target === "object" && input.target ? (input.target as Record<string, unknown>) : {};
        const host = domainOf(text(input.url) || text(target.url));
        if (host && !pages.has(host))
          pages.set(host, { id: item.id, host, failed: item.status === "failed", ordinal: item.ordinal });
      }
      continue;
    }
    const change = selfChangeOf(item);
    if (change) {
      out.tools.push(change);
      continue;
    }
    const call = describedCall(item);
    if (!call) continue;
    const failed = item.status === "failed";
    const stopped = /^(cancel+ed|interrupted|declined|stopped|aborted)$/i.test(String(item.status ?? ""));
    switch (call.kind) {
      case "edit": {
        const path = call.target;
        if (!path) break;
        const body = call.body?.type === "edit" ? call.body : null;
        const deleted = /^Deleted$/.test(call.words.done);
        const op: FileOp = deleted ? "deleted" : body?.created ? "created" : "edited";
        const held = files.get(path);
        const added = (call.changes?.added ?? 0) + (held?.added ?? 0);
        const removed = (call.changes?.removed ?? 0) + (held?.removed ?? 0);
        // A file created and then edited in the turn is a new file; the last change is what is on disk now.
        const merged: FileOp = deleted ? "deleted" : held?.op === "created" ? "created" : op;
        const inside = insidePath(path, workspaceRoot);
        files.set(path, {
          path,
          shown: inside ?? path,
          inside,
          op: merged,
          added,
          removed,
          failed: failed && !held ? true : (held?.failed ?? false) && failed,
          ordinal: held?.ordinal ?? item.ordinal,
        });
        break;
      }
      case "command":
        folders.push(...commandFolders(item, call.target ?? ""));
        out.commands.push({
          id: item.id,
          command: call.target ?? "",
          exitCode: call.exitCode,
          failed: failed || (call.exitCode !== null && call.exitCode !== 0),
          stopped,
          ms:
            time(item.completedAt) !== null && time(item.startedAt) !== null
              ? Math.max(0, time(item.completedAt)! - time(item.startedAt)!)
              : null,
          ordinal: item.ordinal,
        });
        break;
      case "fetch": {
        const host = call.target ? domainOf(call.target.replace(/…$/, "")) : null;
        if (host && !pages.has(host)) pages.set(host, { id: item.id, host, failed, ordinal: item.ordinal });
        break;
      }
      case "tool":
      case "app": {
        const message = messageOf(item, call, nameOfThread);
        if (message) {
          out.messages.push(message);
          break;
        }
        const name = shortToolName(text(item.toolName) || text(item.tool) || text(item.name));
        if (QUIET_TOOL.test(name) || stopped) break;
        const last = out.tools.at(-1);
        // "Used query_db on Postgres" three times in a row is one row.
        if (last && last.label === call.words.done && last.target === call.target && last.failed === failed) break;
        out.tools.push({
          id: item.id,
          label: call.words.done,
          target: call.target,
          failed,
          stopped,
          ordinal: item.ordinal,
        });
        break;
      }
      default:
        break;
    }
  }
  out.files = [...files.values()];
  out.pages = [...pages.values()];
  for (const file of out.files)
    if (file.inside?.includes("/")) folders.push(file.inside.slice(0, file.inside.lastIndexOf("/")));
  out.bases = [
    ...new Set(
      folders.flatMap((folder) => {
        if (folder.startsWith("~")) return [];
        const inside = insidePath(folder.replace(/\/+$/, ""), workspaceRoot);
        return inside && inside !== "." ? [inside] : [];
      }),
    ),
  ].slice(0, MAX_BASES);
  return hasEvidence(out) ? out : NONE;
}

// ---- the block ----

/** `quiet`: a claim that couldn't be confirmed but isn't sure enough to warn about ("not confirmed"); it counts for nothing. */
export type RowStatus = "ok" | "warn" | "fail" | "unchecked" | "pending" | "quiet";
export type RowKind = "file" | "command" | "page" | "tool" | "message";
export type FileKind = "edited" | "created" | "deleted" | "claimed";
export type EvidenceRow = {
  id: string;
  group: "files" | "commands" | "tools" | "pages";
  kind: RowKind;
  fileKind: FileKind | null;
  /** The main text: a path, a command, a host, "Posted in #infra". */
  label: string;
  /** Quieter text beside the label: a message's first words, "on Mac mini · couldn't check from here". */
  detail: string | null;
  /** The right-hand text: "+3 −1", "new · 42 lines", "exit 0 · 41 s", "visited", "sent", "deleted later". */
  meta: string;
  status: RowStatus;
  /** The sentence under the label of a row that needs a look. */
  note: string | null;
  /** Counts toward "N to look at". */
  look: boolean;
  /** Where the file opens in the Library; null for anything that is not a file in the bot's folder. */
  openPath: string | null;
  /** (#297) The bot's change to itself this row is: it carries Undo. */
  change?: ToolEvent["change"];
};
export type Tone = "checked" | "look" | "unchecked" | "stopped" | "offline" | "error" | "checking";
export type WhatIDidBlock = {
  rows: EvidenceRow[];
  groups: { key: EvidenceRow["group"]; title: string; rows: EvidenceRow[] }[];
  total: number;
  /** "7 things · 3 files, 2 commands, 1 page, 1 message", "1 file", "3 things before it stopped". */
  summary: string;
  /** The same without the count: "3 files, 2 commands" (a room's block says "Atlas did 3 things" before it). */
  parts: string;
  tone: Tone;
  /** The badge's words: "Checked", "1 to look at", "1 not checked", "Stopped", "Can't check offline",
   *  "Couldn't check" (the gateway answered with an error). */
  badge: string | null;
  looks: number;
  /** Whether it opens by itself: something needs a look. */
  opensItself: boolean;
  /** What to show the user a flagged item as, for Redo's message: one line each. */
  flagged: string[];
  /** The paths the gateway must be asked about, in the order the rows list them. */
  paths: string[];
};

const plural = (n: number, kind: "line" | "file" | "command" | "page" | "message" | "toolCall" | "thing") =>
  t("did.count", { n, kind });

function fileMeta(file: FileEvent, check: FileCheck | undefined): string {
  if (file.op === "created") {
    if (check?.state === "present")
      return t("did.newFile", { what: check.lines !== null ? plural(check.lines, "line") : bytes(check.size) });
    return t("did.new");
  }
  if (file.op === "deleted") return t("did.deleted");
  return file.added + file.removed > 0 ? `+${file.added} −${file.removed}` : t("did.edited");
}

function bytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10_240 ? 1 : 0).replace(/\.0$/, "")} KB`;
  return `${(size / 1024 / 1024).toFixed(1).replace(/\.0$/, "")} MB`;
}

/** Where a claimed path is in the bot's folder, as the gateway is asked about it; null for `~/…` and paths outside it. */
export const claimTarget = (claimed: string, root: string): string | null =>
  claimed.startsWith("~") ? null : insidePath(claimed, root);

/** The claims the turn's own file events don't already name. */
const openClaims = (evidence: Evidence, answer: string) =>
  claimedFiles(answer).filter((claim) => !evidence.files.some((file) => sameFile(claim.path, file.path)));

/** The files to ask the gateway about: the turn's own that are in the bot's folder, and the claimed ones the turn did not make. */
export function pathsToCheck(evidence: Evidence, answer: string): string[] {
  const paths = evidence.files.flatMap((file) => (file.inside ? [file.inside] : []));
  for (const claim of openClaims(evidence, answer)) {
    const target = claimTarget(claim.path, evidence.root);
    if (target) paths.push(target);
  }
  return [...new Set(paths)];
}

export type BuildInput = {
  evidence: Evidence;
  /** The run's final answer: read for the files it says it made. */
  answer: string;
  run: Pick<Run, "status"> | undefined;
  botName: string;
  /** The gateway's answer per path; null before it came (the checks are running) or when none could be made. */
  checks: ReadonlyMap<string, FileCheck> | null;
  /** The turn ran on another machine: its files are not on this disk, so they are not checked. */
  machine: string | null;
  /** This page can't reach the gateway: what was loaded is shown and nothing is checked. */
  offline: boolean;
  /** The gateway was reached but the check failed (a 404, a 500): nothing is checked, and it isn't called "offline". */
  checkFailed?: boolean;
  /** (#423) Its AI plan stopped it: it went on in another run, or waits for the plan. */
  plan?: "went" | "waits" | "asks";
};

const FAILED = new Set(["failed", "interrupted", "cancelled", "canceled", "stopped", "aborted"]);

export function buildBlock(input: BuildInput): WhatIDidBlock | null {
  const { evidence, answer, run, botName, checks, machine } = input;
  const checkFailed = !input.offline && input.checkFailed === true;
  // An error is drawn like offline (nothing checked); only the words differ.
  const offline = input.offline || checkFailed;
  const claims = openClaims(evidence, answer);
  const turnFailed = !input.plan && !!run && FAILED.has(String(run.status));
  const checking =
    !offline && !machine && checks === null && (evidence.files.some((f) => f.inside) || claims.length > 0);
  const rows: EvidenceRow[] = [];
  const flagged: string[] = [];
  const lastCommand = evidence.commands.at(-1);
  const deletedByCommand = (file: FileEvent) =>
    evidence.commands.some(
      (command) =>
        command.ordinal > file.ordinal &&
        /(?:^|[\s;&|])(rm|unlink|trash|del)\b/.test(command.command) &&
        (command.command.includes(file.shown) || command.command.includes(file.shown.split("/").at(-1)!)),
    );

  const fileRow = (file: FileEvent): EvidenceRow => {
    const base = {
      id: `file:${file.path}`,
      group: "files" as const,
      kind: "file" as const,
      fileKind: file.op as FileKind,
      label: file.shown,
      detail: null,
      meta: "",
      openPath: file.inside,
    };
    const check = file.inside ? checks?.get(file.inside) : undefined;
    if (file.failed)
      return { ...base, meta: t("did.failed"), status: "fail", note: t("didLib.notThrough"), look: !turnFailed };
    if (file.op === "deleted")
      return { ...base, meta: t("did.deleted"), status: "ok", note: null, look: false, openPath: null };
    if (machine)
      return {
        ...base,
        meta: fileMeta(file, undefined),
        detail: t("did.onMachine", { machine }),
        status: "unchecked",
        note: null,
        look: false,
        openPath: null,
      };
    if (!file.inside || check?.state === "outside")
      return {
        ...base,
        meta: fileMeta(file, undefined),
        detail: t("did.outside"),
        status: "unchecked",
        note: null,
        look: false,
        openPath: null,
      };
    if (offline) return { ...base, meta: fileMeta(file, undefined), status: "unchecked", note: null, look: false };
    if (!check) return { ...base, meta: fileMeta(file, undefined), status: "pending", note: null, look: false };
    if (check.state === "present")
      return { ...base, meta: fileMeta(file, check), status: "ok", note: null, look: false };
    // Changed in the turn and gone now: something deleted it (a later command of the turn, or someone after).
    if (deletedByCommand(file))
      return { ...base, meta: t("did.deleted"), status: "ok", note: null, look: false, openPath: null };
    return { ...base, meta: t("did.deletedLater"), status: "unchecked", note: null, look: false, openPath: null };
  };
  for (const file of evidence.files) rows.push(fileRow(file));

  for (const claim of claims) {
    const target = claimTarget(claim.path, evidence.root);
    const check = target ? checks?.get(target) : { path: claim.path, state: "outside" as const };
    const base = {
      id: `claim:${claim.path}`,
      group: "files" as const,
      kind: "file" as const,
      fileKind: "claimed" as const,
      label: claim.path,
      detail: null,
      openPath: target,
    };
    if (machine)
      rows.push({
        ...base,
        meta: "",
        detail: t("did.onMachine", { machine }),
        status: "unchecked",
        note: null,
        look: false,
        openPath: null,
      });
    else if (offline) rows.push({ ...base, meta: "", status: "unchecked", note: null, look: false });
    else if (!check) rows.push({ ...base, meta: "", status: "pending", note: null, look: false });
    else if (check.state === "present")
      rows.push({
        ...base,
        meta: check.lines !== null ? plural(check.lines, "line") : bytes(check.size),
        status: "ok",
        note: null,
        look: false,
      });
    else if (check.state === "outside")
      rows.push({
        ...base,
        meta: "",
        detail: t("did.outside"),
        status: "unchecked",
        note: null,
        look: false,
        openPath: null,
      });
    else if (!claim.sure)
      // "I added notes.md" is not sure enough to say it lied: a quiet row, never the amber one.
      rows.push({ ...base, meta: t("did.notConfirmed"), status: "quiet", note: null, look: false, openPath: null });
    else {
      rows.push({
        ...base,
        meta: "",
        status: "warn",
        note: t("didLib.saidCreated", { name: botName }),
        look: true,
        openPath: null,
      });
      flagged.push(t("didLib.flagged", { path: claim.path, name: botName }));
    }
  }

  for (const command of evidence.commands) {
    const exit =
      command.exitCode !== null
        ? t("did.exit", { code: command.exitCode })
        : command.failed
          ? t("did.failed")
          : t("did.done");
    const took = command.ms !== null && command.ms >= 1000 ? ` · ${callTime(command.ms, elapsed)}` : "";
    const failed = command.failed && !command.stopped;
    // A failed command in a turn that went on is not a problem by itself (a grep that finds nothing exits 1): it is red, and
    // asks for a look only when it was the last thing the bot ran, since then the answer rests on it. In a failed turn too:
    // that command is usually why it stopped, and Redo should start from it.
    const look = failed && command === lastCommand;
    rows.push({
      id: command.id,
      group: "commands",
      kind: "command",
      fileKind: null,
      label: command.command || t("didLib.aCommand"),
      detail: failed ? t("did.failed") : null,
      meta: command.stopped ? t("did.stopped") : `${exit}${took}`,
      status: failed ? "fail" : command.stopped ? "unchecked" : "ok",
      note: null,
      look,
      openPath: null,
    });
    if (look) flagged.push(`${command.command || t("didLib.aCommand")}: ${exit}`);
  }

  for (const tool of evidence.tools)
    rows.push({
      id: tool.id,
      group: "tools",
      kind: "tool",
      fileKind: null,
      label: tool.label,
      detail: tool.target,
      meta: tool.failed ? t("did.failed") : t("did.done"),
      status: tool.failed ? "fail" : "ok",
      note: null,
      look: false,
      openPath: null,
      ...(tool.change ? { change: tool.change } : {}),
    });
  for (const page of evidence.pages)
    rows.push({
      id: page.id,
      group: "pages",
      kind: "page",
      fileKind: null,
      label: page.host,
      detail: null,
      meta: page.failed ? t("did.failed") : t("did.visited"),
      status: page.failed ? "fail" : "ok",
      note: null,
      look: false,
      openPath: null,
    });
  for (const message of evidence.messages)
    rows.push({
      id: message.id,
      group: "pages",
      kind: "message",
      fileKind: null,
      label: message.label,
      detail: message.quote,
      meta: message.failed ? t("did.notSent") : t("did.sent"),
      status: message.failed ? "fail" : "ok",
      note: null,
      look: false,
      openPath: null,
    });

  if (rows.length === 0) return null;

  const order = ["files", "commands", "tools", "pages"] as const;
  const titles = {
    files: t("words.files"),
    commands: t("didLib.commands"),
    tools: t("didLib.toolsApps"),
    pages: t("didLib.pagesMessages"),
  };
  const groups = order.flatMap((key) => {
    const list = rows.filter((row) => row.group === key);
    return list.length ? [{ key, title: titles[key], rows: list }] : [];
  });

  const count = (kind: RowKind) => rows.filter((row) => row.kind === kind).length;
  const parts = [
    count("file") ? plural(count("file"), "file") : "",
    count("command") ? plural(count("command"), "command") : "",
    count("page") ? plural(count("page"), "page") : "",
    count("message") ? plural(count("message"), "message") : "",
    count("tool") ? plural(count("tool"), "toolCall") : "",
  ].filter(Boolean);
  const total = rows.length;
  const looks = rows.filter((row) => row.look).length;
  const notChecked = rows.filter((row) => row.status === "unchecked").length;

  let tone: Tone;
  if (turnFailed) tone = "stopped";
  else if (input.plan === "waits" || input.plan === "asks") tone = "unchecked";
  else if (checking && rows.some((row) => row.status === "pending")) tone = "checking";
  else if (looks > 0) tone = "look";
  else if (checkFailed) tone = "error";
  else if (offline) tone = "offline";
  else if (notChecked > 0) tone = "unchecked";
  else tone = "checked";

  const badge: Record<Tone, string | null> = {
    checked: t("didLib.checked"),
    look: t("did.toLook", { count: looks }),
    unchecked: t("did.notChecked", { count: notChecked }),
    stopped: t("words.stopped"),
    offline: t("didLib.offline"),
    error: t("didLib.couldnt"),
    checking: null,
  };
  const summary = turnFailed
    ? t("did.beforeStopped", { things: plural(total, "thing") })
    : parts.length === 1
      ? parts[0]!
      : `${plural(total, "thing")} · ${parts.join(", ")}`;
  return {
    rows,
    groups,
    total,
    summary,
    parts: parts.join(", "),
    tone,
    badge: input.plan === "waits" ? t("reserve.waitLine") : input.plan === "asks" ? t("reserve.askBadge") : badge[tone],
    looks,
    opensItself: tone === "look" || tone === "unchecked" || tone === "stopped",
    flagged,
    paths: pathsToCheck(evidence, answer),
  };
}
