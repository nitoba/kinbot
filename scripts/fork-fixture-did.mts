// fork: the `what-i-did` fixture scenario (issue #64, board `18 · What I did`). Alpha has a chat for each state of the board's
// state sheet, over files that really exist (or don't) in Alpha's folder, because the block checks the disk:
//   "Production server"     the desktop board: one claimed report that isn't there (1 to look at, open, Ask Alpha and Redo)
//   "Weekly notes cleanup"  everything matches: collapsed with "Checked"
//   "One small fix"         one action, no groups
//   "Theme editor rewrite"  60 actions: 48 files, 9 commands, 3 pages, "Show all 60"
//   "Planning notes"        a file deleted later and one outside the folder: "2 not checked"
//   "Deploy that failed"    the turn failed: "3 things before it stopped"
//   "Price check"           a text-only turn (it only searched and read): no block
//   "Redone report"         a turn that was redone: "Redone below ↓" and "redo of 10:43", linked both ways
//   "Queued redo"           a Redo waiting behind the bot's work in another chat, with Cancel
//   "Compare VPS providers" is that other chat, working now.
// File names in the items are relative to Alpha's folder: T3 sends absolute ones, and the block reads both. A message sent in
// the fake T3 starts the usual scripted run, so pressing Redo here shows the new turn working.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { redoMessage } from "../web/src/lib/fork/redo.ts";
import type {
  FixtureInteractions,
  FixtureItem,
  FixtureModel,
  FixtureRun,
  FixtureThread,
} from "./fixture-scenarios.mts";

const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
/** What the block checks against: Alpha's folder in the fixture's home. */
export async function seedDidFiles(root: string) {
  const bot = path.join(root, "bots", "alpha");
  const put = async (file: string, text: string | Buffer) => {
    await mkdir(path.dirname(path.join(bot, file)), { recursive: true });
    await writeFile(path.join(bot, file), text);
  };
  await put("server/db/pool.ts", "export const pool = { max: 20 };\n");
  await put(
    "docs/runbooks/postgres-pool.md",
    Array.from({ length: 42 }, (_, at) => `Step ${at + 1}: check the pool.`).join("\n") + "\n",
  );
  await put("docs/plan.md", "# Plan\n\n- one\n- two\n");
  await put("notes/week.md", "Week notes\n");
  await put("notes/cleanup.md", "Cleanup done\n");
  await put("src/fix.ts", "export const fixed = true;\n");
  await put("reports/incident-2026-12-08-final.pdf", Buffer.from("%PDF-1.4\n%fixture\n"));
  for (let at = 0; at < 48; at++)
    await put(`web/src/components/settings/Panel${at}.tsx`, `export const Panel${at} = () => null;\n`);
}

export function seedDid({
  threads,
  items,
  runs,
  model,
}: {
  threads: FixtureThread[];
  items: Map<string, FixtureItem[]>;
  runs: Map<string, FixtureRun[]>;
  model: FixtureModel;
}) {
  const alpha = threads.find((thread) => thread.id === "thread-alpha")!;
  const chat = (id: string, title: string, seconds: number, extra: Partial<FixtureThread> = {}) => {
    const thread: FixtureThread = {
      ...alpha,
      id,
      title,
      tags: ["kinbot:chat"],
      pendingRuntimeRequest: null,
      pinnedAt: null,
      archivedAt: null,
      status: "idle",
      activeRunId: null,
      latestRunId: null,
      modelSelection: model,
      latestVisibleMessage: null,
      lastVisitedAt: ago(seconds - 60),
      createdAt: ago(seconds + 900),
      updatedAt: ago(seconds),
      latestUserMessageAt: ago(seconds + 200),
      latestRunCompletedAt: ago(seconds),
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
      ...extra,
    };
    threads.push(thread);
    items.set(id, []);
    runs.set(id, []);
    return thread;
  };
  /** A turn's items from one counter, so the ordinals read in order. */
  const turn = (
    threadId: string,
    runId: string,
    {
      at,
      task,
      status = "completed",
      ended = at - 60,
      userMessageId = `${runId}-m`,
    }: { at: number; task: string; status?: string; ended?: number | null; userMessageId?: string },
  ) => {
    let ordinal = items.get(threadId)!.length;
    const push = (type: string, seconds: number, extra: object, took = 1) => {
      const start = ago(seconds);
      items.get(threadId)!.push({
        id: `${threadId}-${++ordinal}`,
        threadId,
        ordinal,
        type,
        runId,
        status: "completed",
        title: null,
        startedAt: start,
        completedAt: new Date(Date.now() - (seconds - took) * 1000).toISOString(),
        updatedAt: start,
        parentItemId: null,
        ...extra,
      } as FixtureItem);
    };
    let clock = at;
    return {
      user: (text = task, extra: object = {}) =>
        push(
          "user_message",
          clock,
          { messageId: userMessageId, createdBy: "user", creationSource: "web", attachments: [], text, ...extra },
          0,
        ),
      step: (type: string, extra: object, took = 1) => push(type, (clock -= 2), extra, took),
      say: (text: string) => push("assistant_message", (clock -= 2), { messageId: `${runId}-a`, text }, 0),
      finish: () => {
        runs.get(threadId)!.push({
          id: runId,
          threadId,
          ordinal: runs.get(threadId)!.length + 1,
          status,
          requestedAt: ago(at),
          startedAt: ago(at),
          completedAt: ended === null ? null : ago(ended),
          modelSelection: model,
          userMessageId,
        } as FixtureRun);
        Object.assign(
          threads.find((thread) => thread.id === threadId)!,
          { latestRunId: runId, latestRunStartedAt: ago(at) },
        );
      },
    };
  };
  const reads = (t: ReturnType<typeof turn>, names: string[]) =>
    names.forEach((name) =>
      t.step("dynamic_tool", { toolName: "Read", input: { path: name }, output: `contents of ${name}` }, 0.2),
    );
  const post = (t: ReturnType<typeof turn>) =>
    t.step("dynamic_tool", {
      toolName: "mcp__chat__post_message",
      input: { channel: "#infra", text: "Prod pool fixed, details in the runbook" },
      output: '{"ok":true}',
    });

  // Production server: the desktop board.
  const prod = chat("thread-did-prod", "Production server", 300);
  const p = turn(prod.id, "did-prod-1", {
    at: 700,
    task: "Yesterday's deploy made the server slow. Can we roll it back?",
  });
  p.user();
  reads(p, [
    "/var/log/nginx/error.log",
    "/var/log/nginx/access.log",
    "/etc/nginx/sites-enabled/app",
    "/srv/app/config/database.yml",
    "/srv/app/config/puma.rb",
    "/srv/app/log/production.log",
  ]);
  p.step(
    "command_execution",
    { input: "git log -3 --oneline --stat", exitCode: 0, output: "a3f9c21 db: shrink pool" },
    4,
  );
  p.step("file_change", {
    fileName: "server/db/pool.ts",
    additions: 3,
    deletions: 1,
    diffStr: "@@ -1 +1 @@\n-export const pool = { max: 5 };\n+export const pool = { max: 20 };",
  });
  p.step("file_change", {
    fileName: "docs/runbooks/postgres-pool.md",
    changes: [{ operation: "add" }],
    newStr: "Step 1\n",
    additions: 42,
    deletions: 0,
  });
  p.step("command_execution", { input: "git revert a3f9c21 --no-edit", exitCode: 0, output: "Revert done" });
  p.step("command_execution", { input: "deploy --hot prod", exitCode: 0, output: "deployed" }, 41);
  p.step("web_search", { patterns: ["https://status.hetzner.com/"], results: [] }, 2);
  post(p);
  p.say(
    "Done. I reverted a3f9c21, redeployed, and the pool is back to 20 connections. I wrote the incident report to reports/incident-2026-12-08.pdf and posted a summary in #infra.",
  );
  p.finish();

  // Everything matches.
  const clean = chat("thread-did-checked", "Weekly notes cleanup", 3600);
  const c = turn(clean.id, "did-checked-1", { at: 3700, task: "Tidy my notes from this week." });
  c.user();
  c.step("file_change", { fileName: "notes/week.md", additions: 3, deletions: 1 });
  c.step("file_change", {
    fileName: "notes/cleanup.md",
    changes: [{ operation: "add" }],
    newStr: "Cleanup done\n",
    additions: 1,
    deletions: 0,
  });
  c.step("command_execution", { input: "ls notes", exitCode: 0, output: "week.md cleanup.md" });
  c.step("command_execution", { input: "wc -l notes/*.md", exitCode: 0, output: "2 total" });
  c.say("Done. Your notes are tidy and the cleanup log is in notes/cleanup.md. I added notes/follow-ups.md for later.");
  c.finish();

  // One action.
  const one = chat("thread-did-one", "One small fix", 5400);
  const o = turn(one.id, "did-one-1", { at: 5500, task: "Fix the typo in src/fix.ts." });
  o.user();
  o.step("file_change", { fileName: "src/fix.ts", additions: 1, deletions: 1 });
  o.say("Fixed the typo.");
  o.finish();

  // 60 actions.
  const many = chat("thread-did-many", "Theme editor rewrite", 7200);
  const m = turn(many.id, "did-many-1", { at: 7400, task: "Rewrite the theme editor." });
  m.user();
  for (let at = 0; at < 48; at++)
    m.step(
      "file_change",
      {
        fileName: `web/src/components/settings/Panel${at}.tsx`,
        additions: 120 - at,
        deletions: 8,
        ...(at === 2 ? { changes: [{ operation: "add" }], newStr: "x\n" } : {}),
      },
      0.3,
    );
  for (let at = 0; at < 9; at++)
    m.step("command_execution", { input: `bun test shard-${at}`, exitCode: 0, output: "ok" }, 3);
  for (const host of ["developer.mozilla.org", "tailwindcss.com", "react.dev"])
    m.step("web_search", { patterns: [`https://${host}/docs`], results: [] }, 2);
  m.say("Rewrote the theme editor across 48 files; the tests pass.");
  m.finish();

  // Deleted later and couldn't check.
  const later = chat("thread-did-later", "Planning notes", 9000);
  const l = turn(later.id, "did-later-1", { at: 9100, task: "Draft the plan and update the hosts file." });
  l.user();
  l.step("file_change", {
    fileName: "notes/draft-plan.md",
    changes: [{ operation: "add" }],
    newStr: "draft\n",
    additions: 5,
    deletions: 0,
  });
  l.step("file_change", { fileName: "/srv/infra/hosts.yml", additions: 2, deletions: 0 });
  l.step("file_change", {
    fileName: "docs/plan.md",
    changes: [{ operation: "add" }],
    newStr: "plan\n",
    additions: 4,
    deletions: 0,
  });
  l.say("The plan is in docs/plan.md and I updated the hosts file.");
  l.finish();

  // The turn failed.
  const failed = chat("thread-did-failed", "Deploy that failed", 10800, { status: "idle" });
  const f = turn(failed.id, "did-failed-1", { at: 10900, task: "Roll back and deploy.", status: "failed" });
  f.user();
  f.step("file_change", { fileName: "server/db/pool.ts", additions: 3, deletions: 1 });
  f.step("command_execution", { input: "git revert a3f9c21 --no-edit", exitCode: 0, output: "ok" });
  f.step(
    "command_execution",
    { input: "deploy --hot prod", status: "failed", exitCode: 1, output: "deploy: connection refused" },
    2,
  );
  f.finish();

  // Text only: it read and searched, and said so.
  const price = chat("thread-did-text", "Price check", 12600);
  const t = turn(price.id, "did-text-1", { at: 12700, task: "Which of the three is cheapest for my load?" });
  t.user();
  reads(t, ["docs/pricing.md"]);
  t.step("web_search", { query: "hetzner cx32 price", results: [] }, 2);
  t.say("Hetzner's CX32 is the cheapest of the three for your load. Want me to set one up?");
  t.finish();

  // A turn that was redone, linked both ways. The redo made a different file, so the first turn's warning is still true.
  const redone = chat("thread-did-redo", "Redone report", 600);
  const r1 = turn(redone.id, "did-redo-1", { at: 1500, task: "Write the incident report as a PDF." });
  r1.user();
  r1.step("command_execution", { input: "git log -5 --oneline", exitCode: 0, output: "a3f9c21" });
  r1.say("Done. I wrote the incident report to reports/incident-2026-12-08.pdf.");
  r1.finish();
  const r2 = turn(redone.id, "did-redo-2", { at: 700, task: "", userMessageId: "did-redo-2-m" });
  r2.user(
    redoMessage({
      ref: { runId: "did-redo-1", at: ago(1500) },
      task: "Write the incident report as a PDF.",
      note: "The PDF report is missing, and use the template in docs/templates.",
      flagged: ["reports/incident-2026-12-08.pdf: Alpha said it created this file, but it isn't there"],
    }),
  );
  r2.step(
    "command_execution",
    { input: "pandoc docs/templates/incident.md -o reports/incident-2026-12-08-final.pdf", exitCode: 0, output: "" },
    6,
  );
  r2.step("file_change", {
    fileName: "reports/incident-2026-12-08-final.pdf",
    changes: [{ operation: "add" }],
    newStr: "%PDF\n",
    additions: 1,
    deletions: 0,
  });
  r2.say("Done. I used the template and saved reports/incident-2026-12-08-final.pdf this time.");
  r2.finish();

  // Alpha is busy in another chat: a redo asked here waits in line, as T3 keeps a queued message: a message and a queued run.
  const busy = chat("thread-did-busy", "Compare VPS providers", 5, {
    status: "running",
    activeRunId: "did-busy-1",
    latestRunId: "did-busy-1",
  });
  const b = turn(busy.id, "did-busy-1", {
    at: 60,
    task: "Compare Hetzner, OVH and DigitalOcean.",
    status: "running",
    ended: null,
  });
  b.user();
  b.step("web_search", { query: "hetzner cx32 price", results: [] }, 6);
  b.finish();
  const queued = chat("thread-did-queued", "Queued redo", 1800);
  const q = turn(queued.id, "did-queued-1", { at: 1900, task: "Write the incident report as a PDF." });
  q.user();
  q.step("command_execution", { input: "git log -5 --oneline", exitCode: 0, output: "a3f9c21" });
  q.say("Done. I wrote the incident report to reports/incident-2026-12-08.pdf.");
  q.finish();
  const messages = new Map([
    [
      queued.id,
      [
        {
          id: "did-queued-2-m",
          threadId: queued.id,
          role: "user" as const,
          attachments: [],
          createdBy: "user",
          creationSource: "web",
          runId: "did-queued-2",
          text: redoMessage({
            ref: { runId: "did-queued-1", at: ago(1900) },
            task: "Write the incident report as a PDF.",
            note: "The PDF is missing.",
          }),
        },
      ],
    ],
  ]);
  runs.get(queued.id)!.push({
    id: "did-queued-2",
    threadId: queued.id,
    ordinal: 2,
    status: "queued",
    requestedAt: ago(20),
    startedAt: ago(20),
    completedAt: null,
    modelSelection: model,
    userMessageId: "did-queued-2-m",
    queuePosition: 1,
  } as FixtureRun & { queuePosition: number });

  const calls: { type: string; threadId: string }[] = [];
  return {
    requests: new Map(),
    messages,
    inspect: () => ({ fixtureOnly: true, scenario: "what-i-did", calls }),
    armFailure: () => false,
    respond: () => null,
  } satisfies FixtureInteractions & { messages: typeof messages };
}
