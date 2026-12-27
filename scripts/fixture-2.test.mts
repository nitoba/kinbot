// The fixture scenarios against the real gateway, part 2 of 3 (fixture.test.mts, fixture-3).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ADOPT_REPO, createFixture } from "./fixture.mts";
import { FIXTURE_PAIRING_CODE, startFakeT3, type FixtureLink } from "./fixture-t3.mts";
import { whatsNewVersions, writeWhatsNewVariant } from "./fixture-whats-new.mts"; // (#200)
import { fixtureReleases } from "./fixture-scenarios.mts";
import { T3Client } from "../server/t3rpc.mts";
import { type Json, bounded } from "./fixture-test-support.mts";

test("latest-t3 scenario serves T3 0.1.6–0.1.10 shapes through the real gateway", { timeout: 30000 }, async () => {
  const fixture = await createFixture({ scenario: "latest-t3" });
  const rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
  const first = (tag: string, payload: unknown) =>
    new Promise<Json>((resolve) => {
      const handle = rpc.stream(tag, payload, (value) => {
        handle.cancel();
        resolve(value);
      });
    });
  try {
    await rpc.connect();
    const { capabilities } = (await rpc.call("server.getConfig")).environment;
    assert.equal(capabilities.threadForceStop, true);
    assert.equal(capabilities.freshContext, true);
    assert.equal(capabilities.scheduledTaskThreadModes, true);
    const { tasks, timeZone } = await first("scheduledTasks.subscribe", {});
    assert.equal(timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone, "the zone its fixed-time routines run on");
    assert.deepEqual(
      tasks.map((task: Json) => task.threadMode),
      ["continue", "continue"],
    );
    assert.deepEqual(
      tasks.map((task: Json) => task.schedule.type),
      ["once", "fixed_time"],
    );
    assert.match(tasks[1].blockedByPolicy, /Example Org/);
    const shell = (await first("orchestration.subscribeShell", {})).snapshot;
    assert.ok(shell.projects.find((p: Json) => p.id === "project-gamma").archivedAt);
    const signIn = (await rpc.call("orchestration.getThreadProjection", { threadId: "thread-alpha" })).turnItems.find(
      (item: Json) => item.id === "fixture-secret-signin",
    );
    assert.deepEqual(
      [signIn.type, signIn.secretStatus, signIn.url],
      ["secret_request", "pending", "https://example.com/settings/tokens"],
    );
    assert.equal(shell.threads.find((t: Json) => t.id === "thread-alpha-child").pendingRuntimeRequest.kind, "command");
    await assert.rejects(
      rpc.dispatch({
        type: "runtime-request.respond",
        threadId: "thread-alpha",
        requestId: "fixture-child-approval",
        decision: "accept",
      }),
      /child thread/,
    );
    await rpc.dispatch({
      type: "runtime-request.respond",
      threadId: "thread-alpha-child",
      requestId: "fixture-child-approval",
      decision: "accept",
    });
    assert.deepEqual(
      await rpc.call("orchestration.forceStopThread", { threadId: "thread-beta", runId: "fixture-run-stuck" }),
      { outcome: "killed", sharedWithThreadIds: [] },
    );
    assert.deepEqual(
      shell.threads.find((t: Json) => t.id === "thread-alpha").pullRequests.map((pr: Json) => pr.number),
      [2, 10, 11, 21, 22, 23, 24],
    );
    const pr = (number: number) => ({
      projectId: "project-alpha",
      host: "github.com",
      repository: "example/generic",
      number,
    });
    assert.equal(
      (await rpc.call("pullRequests.detail", pr(2))).state,
      "merged",
      "stale open snapshot, merged upstream",
    );
    assert.equal((await rpc.call("pullRequests.detail", pr(22))).isDraft, true);
    assert.deepEqual(
      (await rpc.call("pullRequests.checks", pr(23))).checks.map((c: Json) => c.status),
      ["success", "failure"],
    );
    assert.equal((await rpc.call("pullRequests.detail", pr(24))).state, "open");
    assert.equal((await rpc.call("pullRequests.detail", pr(24))).state, "merged", "#24 merges after its first read");
    await rpc.call("projects.mutate", {
      type: "project.update",
      commandId: "unarchive",
      projectId: "project-gamma",
      archived: false,
    });
    const once = tasks[0];
    await rpc.call("scheduledTasks.upsert", {
      ...once,
      requireExisting: true,
      commandId: "fresh-routine",
      threadMode: "fresh_session",
    });
    await rpc.call("scheduledTasks.upsert", {
      ...once,
      threadMode: undefined,
      requireExisting: true,
      commandId: "keep-mode",
    });
    await rpc.dispatch({
      type: "message.dispatch",
      commandId: "fresh-send",
      threadId: "thread-alpha",
      messageId: "fresh-send",
      text: "Start over",
      attachments: [],
      freshContext: true,
    });
    const sent = (await rpc.call("orchestration.getThreadProjection", { threadId: "thread-alpha" })).turnItems
      .filter((item: Json) => item.freshContext === true)
      .map((item: Json) => item.messageId);
    assert.deepEqual(sent, ["fixture-fresh-routine-run", "fresh-send"]);
    const inspect = await (await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/interactions`)).json();
    assert.equal(inspect.tasks[0].threadMode, "fresh_session");
    assert.equal(inspect.request, "resolved");
    assert.equal(inspect.decision, "accept");
    assert.equal(inspect.run, "interrupted");
    assert.equal(inspect.gammaArchived, false);
  } finally {
    rpc.close();
    await fixture.close();
  }
});

test(
  "avatars scenario draws in side chats of an empty, archived job and never touches the main thread",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "avatars" });
    const rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
    const actor = { createdBy: "user", creationSource: "web" };
    const replies = async (threadId: string, count: number) => {
      for (let i = 0; i < 60; i++) {
        const found = (await rpc.call("orchestration.getThreadProjection", { threadId })).turnItems.filter(
          (item: Json) => item.type === "assistant_message",
        );
        if (found.length >= count) return found;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      throw new Error(`no reply ${count} in ${threadId}`);
    };
    try {
      await rpc.connect();
      const config = await rpc.call("server.getConfig");
      assert.equal(config.environment.capabilities.sideChats, true);
      assert.ok(
        config.providers.some(
          (provider: Json) =>
            provider.driver === "codex" && provider.models.some((model: Json) => model.slug === "gpt-6-luna"),
        ),
        "a fast model to draw with",
      );
      const bots = (await (await fetch(fixture.url + "/api/bots")).json()).bots;
      assert.ok(bots.filter((bot: Json) => bot.shape.startsWith("object:")).length >= 12);
      assert.equal(bots.find((bot: Json) => bot.slug === "bean").avatarDefinition.name, "Bean");
      assert.deepEqual(
        ["ink", "paper", "neon", "plum"].map((slug) => bots.find((bot: Json) => bot.slug === slug).color),
        ["#15131c", "#fbf9f2", "#39ff14", "#5b2a86"],
        "custom colours come back as stored",
      );
      const main = (await rpc.call("orchestration.getThreadProjection", { threadId: "thread-cat" })).turnItems.length;
      const fast = { instanceId: "codex", model: "gpt-6-luna", options: [{ id: "serviceTier", value: "priority" }] };
      await rpc.dispatch({
        type: "thread.create",
        ...actor,
        threadId: "job",
        projectId: "project-cat",
        title: "Avatar drawing job",
        modelSelection: fast,
        runtimeMode: "auto",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      await rpc.dispatch({ type: "thread.archive", threadId: "job" });
      let shell: Json;
      const stream = rpc.stream("orchestration.subscribeShell", {}, (item: Json) => {
        if (item.kind === "snapshot") shell = item.snapshot;
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      stream.cancel();
      assert.equal(
        shell.threads.some((thread: Json) => thread.id === "job"),
        false,
        "the job is archived, out of every list",
      );
      await rpc.dispatch({
        type: "thread.fork",
        ...actor,
        sourceThreadId: "job",
        targetThreadId: "drawing",
        sourcePoint: { type: "latest_stable" },
        sideChat: true,
        title: "Avatar drawing: a broken acorn",
      });
      assert.equal(
        (await rpc.call("orchestration.getThreadProjection", { threadId: "drawing" })).turnItems.length,
        0,
        "none of the Bot conversation",
      );
      await rpc.dispatch({
        type: "message.dispatch",
        threadId: "drawing",
        messageId: "drawing-1",
        text: "Draw one object avatar: a broken acorn.",
        ...actor,
      });
      const [first] = await replies("drawing", 1);
      assert.match(first.text, /"path":""/, "a broken drawing first");
      await rpc.dispatch({
        type: "message.dispatch",
        threadId: "drawing",
        messageId: "drawing-2",
        text: "That avatar didn't validate: body.path: path is empty",
        ...actor,
      });
      const [, fixed] = await replies("drawing", 2);
      assert.match(fixed.text, /"name": "Acorn"/, "and a valid one once asked to fix it");
      const inspect = await (await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/interactions`)).json();
      assert.deepEqual(
        inspect.calls.find((call: Json) => call.type === "message.dispatch").model,
        fast,
        "the option runs on the job model",
      );
      assert.equal(
        (await rpc.call("orchestration.getThreadProjection", { threadId: "thread-cat" })).turnItems.length,
        main,
      );
      await rpc.dispatch({ type: "thread.delete", threadId: "job" });
      await assert.rejects(
        rpc.call("orchestration.getThreadProjection", { threadId: "drawing" }),
        /Unknown fixture thread/,
        "deleting the job takes its options",
      );
    } finally {
      rpc.close();
      await fixture.close();
    }
  },
);

test("latest-t3 transcribes dictation audio carried by the real gateway", { timeout: 30000 }, async () => {
  const fixture = await createFixture({ scenario: "latest-t3" });
  const rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
  try {
    await rpc.connect();
    assert.equal((await rpc.call("server.getConfig")).environment.capabilities.voiceTranscription, true);
    const voice = (path: string, init: RequestInit = {}) =>
      fetch(fixture.url + "/t3/api/voice/" + path, {
        ...init,
        headers: {
          origin: fixture.url,
          "content-type": "application/octet-stream",
          ...(init.headers as Record<string, string>),
        },
      });
    const status = await (await voice("status")).json();
    assert.equal(status.supported, true);
    assert.equal(status.state, "ready");
    assert.deepEqual(status.languages, ["en", "es"]);
    // Two minutes of audio, larger than any JSON body the gateway itself accepts.
    const options = Buffer.from(
      JSON.stringify({
        speechLanguage: "es",
        speechTranslateToEnglish: false,
        speechCustomWords: [],
        speechRemoveFillerWords: true,
        speechSilenceFiltering: true,
      }),
    );
    const pcm = Buffer.from(new Float32Array(16000 * 120).fill(0.1).buffer);
    const head = Buffer.alloc(4);
    head.writeUInt32LE(options.length);
    const res = await voice("transcribe", { method: "POST", body: Buffer.concat([head, options, pcm]) });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { text: "Fixture transcript: 120.0 seconds in es" });
    const bad = await voice("transcribe", { method: "POST", body: Buffer.concat([head, options, pcm.subarray(0, 6)]) });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).reason, "invalid_audio");
  } finally {
    rpc.close();
    await fixture.close();
  }
});

test(
  "usage stats: off and unasked by default, with an exact preview from the real gateway",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture();
    try {
      const status = (await fixture.request("/api/telemetry")).body;
      assert.deepEqual(
        {
          enabled: status.enabled,
          asked: status.asked,
          choice: status.choice,
          blockedBy: status.blockedBy,
          lastSentAt: status.lastSentAt,
        },
        { enabled: false, asked: false, choice: null, blockedBy: null, lastSentAt: null },
      );
      const preview = (await fixture.request("/api/telemetry/preview")).body;
      assert.equal(preview.installId, status.installId);
      // The basic fixture's fake T3 reports no version and no provider turns, like T3 Code before 0.1.5: no token section.
      assert.deepEqual(
        { ...preview, installId: "x", kinbot: "x", node: "x", os: "x", arch: "x" },
        {
          schema: 1,
          installId: "x",
          kinbot: "x",
          t3code: null,
          node: "x",
          os: "x",
          arch: "x",
          bots: "2-5",
          routines: "0",
          features: { projects: false, autoUpdate: false, freshSessionRoutines: false },
        },
      );
      assert.equal((await fixture.request("/api/telemetry", "PUT", { enabled: "yes" })).status, 400);
      assert.equal((await fixture.request("/api/telemetry", "PUT", { enabled: true })).body.enabled, true);
      const reset = (await fixture.request("/api/telemetry/reset-id", "POST", {})).body;
      assert.notEqual(reset.installId, status.installId);
      // Saved across restarts.
      await fixture.restart();
      assert.deepEqual(
        [
          (await fixture.request("/api/telemetry")).body.enabled,
          (await fixture.request("/api/telemetry")).body.installId,
        ],
        [true, reset.installId],
      );
    } finally {
      await fixture.close();
    }
  },
);

test("usage stats count Bot token usage per model from T3 provider turns (latest-t3)", { timeout: 30000 }, async () => {
  const fixture = await createFixture({ scenario: "latest-t3" });
  try {
    const preview = (await fixture.request("/api/telemetry/preview")).body;
    assert.equal(preview.t3code, "0.1.8-nightly.20261106.4275");
    assert.equal(preview.routines, "2-5");
    assert.deepEqual(preview.tokens, {
      // Two turns in Alpha's main thread and one in its child, with the models T3 reported.
      "fixture-opus": {
        turns: 3,
        inputTokens: 15400,
        cachedInputTokens: 11500,
        cacheCreationTokens: 500,
        outputTokens: 1040,
      },
      // Beta's turn names no model, so its run's selected model is used.
      "fixture-idle": { turns: 1, inputTokens: 500, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 50 },
    });
    assert.doesNotMatch(JSON.stringify(preview), /Alpha|Beta|Gamma|Generic|thread-|project-|\/bots\//);
  } finally {
    await fixture.close();
  }
});

test(
  "Settings › Usage routes count Bot turns into a 0600 ledger of numbers, and never send transcript paths (latest-t3)",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture({ scenario: "latest-t3" });
    try {
      // Both routes take GET only and only 7 or 30 days. (The login gate in front of every /api route is
      // covered where a password is set; this fixture runs the open dev setup.)
      for (const route of ["/api/usage/bots?days=7", "/api/usage/accounts?days=7"])
        assert.equal((await fixture.request(route, "POST", {})).status, 405, `${route} POST`);
      assert.equal((await fixture.request("/api/usage/bots?days=9")).status, 400);
      assert.equal((await fetch(fixture.url + "/api/usage/bots?days=7")).headers.get("cache-control"), "no-store");
      const bots = await fixture.request("/api/usage/bots?days=7");
      assert.equal(bots.status, 200);
      assert.equal(bots.body.days.length, 7);
      const byBot = (slug: string) => bots.body.rows.filter((row: Json) => row.bot === slug);
      // Alpha's main thread (two turns) and its child (one) count for Alpha; Beta's turn uses its run's model.
      assert.deepEqual(
        byBot("alpha").map((row: Json) => [row.model, row.turns, row.input, row.cached, row.cacheWrite, row.output]),
        [["fixture-opus", 3, 3400, 11500, 500, 1040]],
      );
      assert.deepEqual(
        byBot("beta").map((row: Json) => [row.model, row.turns, row.output]),
        [["fixture-idle", 1, 50]],
      );
      // Read again: the same turns replace their entries rather than counting twice.
      assert.deepEqual(
        (await fixture.request("/api/usage/bots?days=30")).body.rows
          .filter((row: Json) => row.bot === "alpha")
          .map((row: Json) => row.turns),
        [3],
      );
      const ledgerFile = path.join(fixture.root, "bots", ".botapp", "usage", "ledger.json");
      const ledger = await readFile(ledgerFile, "utf8");
      if (process.platform !== "win32") assert.equal((await stat(ledgerFile)).mode & 0o777, 0o600);
      assert.deepEqual(Object.keys(JSON.parse(ledger)).sort(), ["entries", "since", "version"]);
      assert.doesNotMatch(ledger, /Generic|Alpha|Beta|prompt|text|\/bots\//, "counts only, no messages or paths");
      const accounts = await fixture.request("/api/usage/accounts?days=30");
      assert.equal(accounts.status, 200);
      assert.deepEqual(
        accounts.body.accounts.map((a: Json) => [
          a.account,
          a.input + a.cached + a.cacheWrite + a.output,
          a.unpricedRecords,
        ]),
        [
          ["Claude", 1360000, 0],
          ["Claude (work)", 328000, 2],
          ["codex", 6000, 0],
        ],
      );
      assert.doesNotMatch(JSON.stringify(accounts.body), /sourcePath|projects|sessions|fixture-user|elsewhere/);
      const asked = (await fixture.request("/t3/fixture/interactions")).body.calls.filter(
        (call: Json) => call.tag === "server.getUsageSummary",
      );
      assert.equal(asked.length, 1);
      assert.match(asked[0].sinceDay, /^\d{4}-\d{2}-\d{2}$/);
    } finally {
      await fixture.close();
    }
  },
);

test(
  "a Project in a git repo becomes a Bot in place, keeps git status clean, and turns back without losing anything",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "adopt" });
    try {
      const repo = path.join(fixture.root, ADOPT_REPO);
      const gitEnv = {
        PATH: process.env.PATH,
        HOME: path.join(fixture.root, "home"),
        USERPROFILE: path.join(fixture.root, "home"), // os.homedir() on Windows
        GIT_CONFIG_NOSYSTEM: "1",
        XDG_CONFIG_HOME: path.join(fixture.root, "home", ".config"),
      };
      const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", env: gitEnv });
      const status = () => git("status", "--porcelain", "--untracked-files=all");
      const read = (file: string) => readFile(path.join(repo, file), "utf8");
      const before = {
        status: status(),
        head: git("rev-parse", "HEAD"),
        exclude: await read(".git/info/exclude"),
        claude: await read("CLAUDE.md"),
        agents: await read("AGENTS.md"),
        gitignore: await read(".gitignore"),
      };
      assert.equal(before.status, "");

      const listed = await fixture.request("/api/adoptable-projects");
      assert.equal(listed.status, 200);
      assert.deepEqual(
        listed.body.projects
          .filter((p: Json) => !p.blocked)
          .map((p: Json) => [p.id, p.workspaceRoot, p.git, p.environmentId]),
        [["project-app", repo, true, "local"]],
        "only the plain project, not the Bots",
      );

      const worktree = await fixture.request("/api/bots/adopt", "POST", {
        projectId: "project-app",
        threadId: "thread-app-wt",
        name: "App Keeper",
      });
      assert.equal(worktree.status, 400, "a thread in another worktree would never read the Bot's files");
      assert.match(worktree.body.error, /separate worktree/);
      assert.equal(status(), "", "a refused adoption leaves nothing behind");
      const adopted = await fixture.request("/api/bots/adopt", "POST", {
        projectId: "project-app",
        threadId: "thread-app-1",
        name: "App Keeper",
        shape: "sphere",
        color: "teal",
      });
      assert.equal(adopted.status, 200, JSON.stringify(adopted.body));
      assert.equal(adopted.body.slug, "app-keeper");
      assert.equal(adopted.body.adopted, true);
      assert.equal(adopted.body.workspaceRoot, repo);
      assert.equal(adopted.body.projectId, "project-app");
      assert.equal(
        adopted.body.mainThreadId,
        "thread-app-1",
        "the picked thread, history included, is the main conversation",
      );
      assert.equal(adopted.body.environmentId, "local");

      // Instructions in the files each provider reads, the repo's own files untouched, git clean.
      const claudeLocal = await read("CLAUDE.local.md");
      assert.match(claudeLocal, /You are \*\*App Keeper\*\*/);
      assert.match(claudeLocal, /`\.bot\/memory\/MEMORY\.md`/);
      const override = await read("AGENTS.override.md");
      assert.match(override, /You are \*\*App Keeper\*\*/);
      assert.match(override, /Run the sample tests before pushing\./, "Codex's override carries the repo's AGENTS.md");
      assert.equal(JSON.parse(await read(".bot/bot.json")).name, "App Keeper");
      assert.match(await read(".bot/memory/MEMORY.md"), /App Keeper memory/);
      assert.ok(JSON.parse(await read(".mcp.json")).mcpServers.bot.url.endsWith("/mcp/bot"));
      const bridgeConfig = JSON.parse(await read(".bot/mcp.json"));
      assert.equal(
        bridgeConfig.mcpServers.bot.headers.Authorization,
        JSON.parse(await read(".mcp.json")).mcpServers.bot.headers.Authorization,
        "the Antigravity bridge's copy has the Bot's own servers",
      );
      assert.equal(JSON.parse(await read(".claude/settings.local.json")).enableAllProjectMcpServers, true);
      assert.equal(JSON.parse(await read(".claude/settings.local.json")).sandbox, undefined); // Isolation is off, so no sandbox settings
      // (#111) The owner's own sessions in their project read this file too, so their ai-memory is left as it is.
      assert.equal(JSON.parse(await read(".claude/settings.local.json")).disableAllHooks, undefined);
      assert.equal(JSON.parse(await read(".claude/settings.local.json")).deniedMcpServers, undefined);
      assert.match(await read(".codex/config.toml"), /\[mcp_servers\.bot\]/);
      assert.match(
        await read(".git/info/exclude"),
        /# kinbot:app-keeper:start[^\n]*\n\/\.bot\/\n\/CLAUDE\.local\.md\n\/AGENTS\.override\.md\n/,
      );
      assert.equal(await read("CLAUDE.md"), before.claude);
      assert.equal(await read("AGENTS.md"), before.agents);
      assert.equal(await read(".gitignore"), before.gitignore);
      assert.equal(status(), "", "git status stays clean");
      assert.equal(git("rev-parse", "HEAD"), before.head);
      const registry = JSON.parse(await readFile(path.join(fixture.root, "bots", ".botapp", "adopted.json"), "utf8"));
      assert.deepEqual(
        registry.bots.map((b: Json) => [b.slug, b.path, b.environmentId, b.projectId]),
        [["app-keeper", repo, "local", "project-app"]],
      );

      // Discovery, memory and the Project, which keeps its own name.
      const bot = (await fixture.request("/api/bots")).body.bots.find((b: Json) => b.slug === "app-keeper");
      assert.equal(bot.workspaceRoot, repo);
      const memory = await fixture.request("/api/memory?slug=app-keeper");
      assert.equal(memory.body.bot.path, ".bot/memory/MEMORY.md");
      assert.match(memory.body.bot.text, /App Keeper memory/);
      const saved = await fixture.request("/api/memory", "PUT", {
        slug: "app-keeper",
        scope: "bot",
        text: "# App Keeper memory\n\n- The sample app ships on Fridays.\n",
        expectedRevision: memory.body.bot.revision,
      });
      assert.equal(saved.status, 200);
      // Written one after the other: the first being there says nothing of the second.
      const both = async () =>
        (await Promise.all([read("CLAUDE.local.md"), read("AGENTS.override.md")])).every((text) =>
          text.includes("ships on Fridays"),
        );
      for (let i = 0; i < 50 && !(await both()); i++) await new Promise((r) => setTimeout(r, 200));
      assert.match(await read("CLAUDE.local.md"), /ships on Fridays/, "memory reaches the instructions");
      assert.match(await read("AGENTS.override.md"), /ships on Fridays/);
      // Standing instructions: kept in .bot/, copied into both managed blocks right away, repo untouched.
      const instructions = await fixture.request("/api/instructions?slug=app-keeper");
      assert.equal(instructions.status, 200, JSON.stringify(instructions.body));
      assert.equal(instructions.body.path, ".bot/INSTRUCTIONS.md");
      assert.equal(instructions.body.text, "");
      const savedInstructions = await fixture.request("/api/instructions", "PUT", {
        slug: "app-keeper",
        text: "## What this Bot does\n- Keep the sample app green.\n",
        expectedRevision: instructions.body.revision,
      });
      assert.equal(savedInstructions.status, 200, JSON.stringify(savedInstructions.body));
      assert.equal(await read(".bot/INSTRUCTIONS.md"), "## What this Bot does\n- Keep the sample app green.\n");
      for (const file of ["CLAUDE.local.md", "AGENTS.override.md"]) {
        assert.match(
          await read(file),
          /## Standing instructions[\s\S]*Keep the sample app green\.\n[\s\S]*<!-- bot:managed:end -->/,
          file,
        );
      }
      assert.equal(
        (
          await fixture.request("/api/instructions", "PUT", {
            slug: "app-keeper",
            text: "stale",
            expectedRevision: instructions.body.revision,
          })
        ).status,
        409,
      );
      assert.equal(await read("AGENTS.md"), before.agents);
      assert.equal(status(), "", "git status stays clean");
      const t3projects = (await fixture.request("/t3/api/projects")).body.projects;
      assert.equal(t3projects.find((p: Json) => p.id === "project-app").title, "Sample App");
      assert.equal(status(), "");
      assert.deepEqual(
        (await fixture.request("/api/adoptable-projects")).body.projects.filter((p: Json) => !p.blocked),
        [],
      );
      assert.equal(
        (await fixture.request("/api/bots/adopt", "POST", { projectId: "project-app", name: "Again" })).status,
        409,
      );
      assert.equal(
        (await fixture.request("/api/bots/app-keeper", "DELETE")).status,
        409,
        "deleting never trashes the project",
      );

      // Turn back into a plain project.
      const released = await fixture.request("/api/bots/app-keeper/release", "POST", {});
      assert.equal(released.status, 200, JSON.stringify(released.body));
      assert.ok(!released.body.bots.some((b: Json) => b.slug === "app-keeper"));
      for (const gone of [".bot", "CLAUDE.local.md", "AGENTS.override.md", ".mcp.json", ".claude", ".codex", ".pi"])
        assert.equal(existsSync(path.join(repo, gone)), false, gone);
      assert.equal(await read(".git/info/exclude"), before.exclude);
      assert.equal(status(), "");
      assert.equal(git("rev-parse", "HEAD"), before.head);
      assert.equal(await read("CLAUDE.md"), before.claude);
      assert.equal(await read("AGENTS.md"), before.agents);
      const archive = released.body.archive;
      assert.ok(archive.startsWith(path.join(fixture.root, "bots", ".botapp", "adopted-archive", "app-keeper-")));
      assert.match(await readFile(path.join(archive, "memory", "MEMORY.md"), "utf8"), /ships on Fridays/);
      assert.ok(existsSync(path.join(archive, "library")));
      assert.equal(existsSync(path.join(archive, "mcp.json")), false, "the archive keeps no bearer");
      assert.deepEqual(
        JSON.parse(await readFile(path.join(fixture.root, "bots", ".botapp", "adopted.json"), "utf8")).bots,
        [],
      );
      const projectsAfter = (await fixture.request("/t3/api/projects")).body.projects;
      assert.equal(projectsAfter.find((p: Json) => p.id === "project-app").title, "Sample App", "the Project stays");
      assert.ok(
        !(await readFile(path.join(fixture.root, "codex", "config.toml"), "utf8").catch(() => "")).includes(repo),
        "Codex trust adoption added is taken back",
      );

      // Again, with a new main conversation instead of an existing thread.
      const fresh = await fixture.request("/api/bots/adopt", "POST", {
        projectId: "project-app",
        threadId: null,
        name: "App Keeper",
        shape: "sphere",
        color: "teal",
      });
      assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
      assert.ok(
        fresh.body.mainThreadId && !["thread-app-1", "thread-app-2"].includes(fresh.body.mainThreadId),
        "a new main thread",
      );
      assert.equal(status(), "");
      // What somebody wrote of it isn't a later bot's of the same name.
      const { slug, name } = fresh.body;
      const marks = path.join(fixture.root, "bots", ".botapp", "person-marks.json");
      const words = {
        [`bot:${slug}:name`]: [{ text: name, by: "Ana" }],
        "bot:alpha:name": [{ text: "Alpha", by: "Ana" }],
      };
      await writeFile(marks, JSON.stringify({ version: 1, words, levels: {} }));
      await fixture.restart();
      assert.equal((await fixture.request(`/api/bots/${slug}/release`, "POST", {})).status, 200);
      assert.deepEqual(Object.keys(JSON.parse(await readFile(marks, "utf8")).words), ["bot:alpha:name"]);
      assert.equal(status(), "");
      assert.equal(await read(".git/info/exclude"), before.exclude);
    } finally {
      await fixture.close();
    }
  },
);

test(
  "linked machines: discovered from T3, remote threads read and messaged in the app, one offline alert per outage, pairing for a direct route",
  { timeout: 60000 },
  async () => {
    const scratch = await mkdtemp(path.join(tmpdir(), "bot-peer-"));
    const peer = await startFakeT3(scratch, 0, { environmentId: "fixture-peer" });
    const links: FixtureLink[] = [
      {
        environmentId: "fixture-peer",
        label: "Fixture laptop",
        urls: [`http://127.0.0.1:${peer.port}`],
        status: "reachable",
        threads: [
          {
            threadId: "remote-1",
            title: "Remote sample work",
            status: "running",
            messages: [
              { type: "user_message", text: "Fix the generic sample" },
              { type: "assistant_message", text: "Working on the **generic sample**." },
            ],
          },
          {
            threadId: "remote-long",
            title: "Long sample work",
            status: "idle",
            messages: Array.from({ length: 8 }, (_, i) => ({
              type: i % 2 ? ("assistant_message" as const) : ("user_message" as const),
              text: `Step ${i + 1}`,
            })),
          },
        ],
        tasks: [{ parentThreadId: "thread-alpha", threadId: "remote-1", title: "Remote sample work" }],
      },
    ];
    const fixture = await createFixture({ links });
    let rpc: T3Client | undefined;
    const until = async (what: string, check: () => Promise<boolean>, ms = 15000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await check()) return;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      assert.fail(`timed out waiting for ${what}\n${fixture.logs}`);
    };
    const alphaMessages = async () =>
      (await bounded(rpc!.call("orchestration.getThreadProjection", { threadId: "thread-alpha" }))).turnItems
        .filter((item: Json) => item.type === "user_message" && item.text.startsWith("From Kinbot:"))
        .map((item: Json) => item.text);
    try {
      rpc = new T3Client({ baseUrl: `http://127.0.0.1:${fixture.t3Port}`, token: "fixture-only" });
      await bounded(rpc.connect());
      // Discovery through the local T3, no routes file: this machine first, the linked one with its versions.
      const { machines, linksSupported } = (await fixture.request("/api/machines?fresh=1")).body;
      assert.equal(linksSupported, true);
      assert.deepEqual(
        machines.map((m: Json) => [m.environmentId, m.local, m.status, m.route]),
        [
          ["fixture-only", true, "online", "local"],
          ["fixture-peer", false, "online", "linked"],
        ],
      );
      assert.equal(machines[1].t3Version, "fixture");
      assert.equal(machines[1].laptop, true);
      // Remote threads open inside the app, and read and send through T3's forwarded tools.
      const link = await fetch(fixture.url + "/api/thread-link?environmentId=fixture-peer&threadId=remote-1", {
        redirect: "manual",
      });
      assert.equal(link.headers.get("location"), "/?environment=fixture-peer&thread=remote-1");
      const read = (await fixture.request("/api/machines/fixture-peer/threads/remote-1")).body.read;
      assert.equal(read.thread.title, "Remote sample work");
      assert.deepEqual(
        read.items.map((item: Json) => item.text),
        ["Fix the generic sample", "Working on the **generic sample**."],
      );
      // A thread opens at its newest messages: newer T3 reads backward within its size budget; older ones (lenient or strict) read forward.
      const longRead = async () =>
        (await fixture.request("/api/machines/fixture-peer/threads/remote-long")).body.read.items.map(
          (item: Json) => item.text,
        );
      const allSteps = Array.from({ length: 8 }, (_, i) => `Step ${i + 1}`);
      assert.deepEqual(await longRead(), allSteps);
      links[0].readBudget = 3;
      assert.deepEqual(await longRead(), ["Step 6", "Step 7", "Step 8"]);
      assert.deepEqual(
        (await fixture.request("/api/machines/fixture-peer/threads/remote-long?after=5")).body.read.items.map(
          (item: Json) => item.text,
        ),
        ["Step 7", "Step 8"],
      );
      delete links[0].readBudget;
      links[0].strictArgs = true;
      assert.deepEqual(await longRead(), allSteps);
      delete links[0].strictArgs;
      assert.equal(
        (
          await fixture.request("/api/machines/fixture-peer/threads/remote-1/messages", "POST", {
            text: "A generic follow-up",
          })
        ).status,
        200,
      );
      assert.equal(links[0].threads[0].messages.at(-1)!.text, "A generic follow-up");
      assert.equal((await fixture.request("/api/machines/elsewhere/threads/remote-1")).status, 404);
      // The machine goes quiet with the Bot's task running there: one message to Alpha, then one when it's back.
      links[0].status = "unreachable";
      await until("the offline alert", async () => (await alphaMessages()).length === 1);
      const [alert] = await alphaMessages();
      assert.match(
        alert,
        /^From Kinbot: Fixture laptop went to sleep with this thread running:\n- \[Remote sample work\]\(t3-thread:\/\/v2\/fixture-peer\/remote-1\)/,
      );
      const away = await fixture.request("/api/machines/fixture-peer/threads/remote-1");
      assert.equal(away.status, 503);
      assert.match(away.body.error, /Fixture laptop isn't reachable right now \(it's asleep\)/);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      assert.equal((await alphaMessages()).length, 1, "no repeat while it stays away");
      links[0].status = "reachable";
      await until("the back-online message", async () => (await alphaMessages()).length === 2);
      assert.match((await alphaMessages())[1], /^From Kinbot: Fixture laptop is back online/);
      // Pairing swaps a code for a direct route: live T3 traffic and files then go straight to that machine.
      assert.equal((await fixture.request("/api/machines/fixture-peer/pair", "POST", { code: "WRONG" })).status, 502);
      assert.equal(
        (await fixture.request("/api/machines/fixture-peer/pair", "POST", { code: FIXTURE_PAIRING_CODE })).status,
        200,
      );
      assert.equal((await fixture.request("/api/machines?fresh=1")).body.machines[1].route, "direct");
      assert.equal(
        (await (await fetch(fixture.url + "/t3/environments/fixture-peer/.well-known/t3/environment")).json())
          .environmentId,
        "fixture-peer",
      );
      const asset = await fetch(fixture.url + "/t3/environments/fixture-peer/fixture/attachments/sample-image");
      assert.equal(asset.headers.get("content-type"), "image/svg+xml");
      // Where coding work runs reaches every Bot's instructions.
      assert.equal(
        (
          await fixture.request("/api/settings", "PUT", {
            codingWork: {
              preferred: { environmentId: "fixture-peer", label: "Fixture laptop" },
              fallback: { environmentId: "local", label: "This machine" },
            },
          })
        ).status,
        200,
      );
      const agents = await readFile(path.join(fixture.root, "bots/alpha/AGENTS.md"), "utf8");
      assert.match(
        agents,
        /## Where coding work runs\n- Coding work .* runs on \*\*Fixture laptop\*\* \(environmentId `fixture-peer`\)/,
      );
      assert.equal(
        (await fixture.request("/api/settings", "PUT", { codingWork: { preferred: { environmentId: "../x" } } }))
          .status,
        400,
      );
    } finally {
      rpc?.close();
      await fixture.close();
      await peer.close();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);

test(
  "release-notes scenario: the real gateway passes on the offered and the running release notes, and the update notice",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture({ scenario: "release-notes" });
    try {
      const { status, body } = await fixture.request("/api/system");
      assert.equal(status, 200);
      const { next } = fixtureReleases(body.version);
      assert.equal(body.updateAvailable, true);
      assert.equal(body.latest.version, next);
      assert.match(
        body.latest.notes,
        new RegExp(`^\\*\\*v${next.replace(/\./g, "\\.")}\\*\\* · 9 changes from 4 contributors`),
      );
      assert.match(body.latest.notes, /<summary>Full changelog<\/summary>/);
      assert.equal(body.current.version, body.version);
      assert.match(body.current.notes, /^## What's Changed\n\* Landing: show the GitHub star count by @RokaSwK/);
      assert.deepEqual([body.notice.kind, body.notice.version], ["updated", body.version]);
      assert.equal(body.runtime, process.versions.bun ? "bun" : "node");
      assert.equal(body.runtimeNote, null);
    } finally {
      await fixture.close();
    }
  },
);

// What's new after an update (issue #200) on the real gateway: the baseline a first start sets, the versions since the one seen
// (files, a release body, English only), the rules of the saved "seen" version, and a file that changes between two requests.
test(
  "whats-new scenario: the real gateway lists the versions since the one seen and keeps the seen version forward only",
  { timeout: 40000 },
  async () => {
    const fixture = await createFixture({ scenario: "whats-new" });
    try {
      const system = (await fixture.request("/api/system")).body;
      const v = whatsNewVersions(system.version);
      const settings = (await fixture.request("/api/settings")).body;
      assert.equal(settings.whatsNewSeen, v.seen, "the scenario starts a few versions behind");

      const all = (await fixture.request(`/api/whats-new?since=${v.seen}`)).body;
      assert.equal(all.current, system.version);
      assert.deepEqual(
        all.versions.map((x: any) => [x.version, x.important, x.file !== null, x.notes !== null]),
        [
          [system.version, true, true, false],
          [v.previous, false, false, true],
          [v.fixes, false, true, false],
          [v.english, false, true, false],
        ],
        "a file, GitHub's release body, a file of only fixes, a file in English only",
      );
      assert.equal(all.versions[0].file.items.length, 5);
      assert.equal(all.versions[0].file.moreFixes, 12);
      assert.match(all.versions[1].notes, /^## What's Changed\n\* Landing: show the GitHub star count/);
      assert.equal(all.more, false);
      assert.deepEqual(
        (await fixture.request("/api/whats-new")).body.versions.map((x: any) => x.version),
        [system.version],
        "without ?since only the running one",
      );

      // The seen version: forward only, never newer than the running Kinbot, and it is the same on every device (it is in the settings).
      assert.equal(
        (await fixture.request("/api/settings", "PUT", { whatsNewSeen: system.version })).body.whatsNewSeen,
        system.version,
      );
      assert.equal(
        (await fixture.request("/api/settings", "PUT", { whatsNewSeen: v.seen })).body.whatsNewSeen,
        system.version,
        "never back",
      );
      assert.equal((await fixture.request("/api/settings", "PUT", { whatsNewSeen: "99.0.0" })).status, 400);
      assert.equal((await fixture.request("/api/settings", "PUT", { whatsNewSeen: "soon" })).status, 400);
      assert.equal((await fixture.request("/api/settings")).body.whatsNewSeen, system.version);

      // Every state of the boards is a file away: the next request sees it.
      await writeWhatsNewVariant(fixture.root, system.version, "fixes-only");
      const fixesOnly = (await fixture.request(`/api/whats-new?since=${v.seen}`)).body.versions[0];
      assert.deepEqual(
        [fixesOnly.important, fixesOnly.file.items.length, fixesOnly.file.fixes.length > 0],
        [false, 0, true],
      );
      await writeWhatsNewVariant(fixture.root, system.version, "no-notes");
      const none = (await fixture.request(`/api/whats-new?since=${v.seen}`)).body.versions[0];
      assert.deepEqual([none.file, none.notes, none.important], [null, null, false]);
      await assert.rejects(writeWhatsNewVariant(fixture.root, system.version, "nope"), /Variant must be one of/);
    } finally {
      await fixture.close();
    }
  },
);

test("a settings.json that can't be read shows the notes instead of hiding them", { timeout: 30000 }, async () => {
  const fixture = await createFixture({ scenario: "basic" });
  try {
    const file = path.join(fixture.root, "bots", ".botapp", "settings.json");
    await writeFile(file, "{ broken");
    assert.match((await fixture.request("/api/settings")).body.whatsNewSeen, /^\d+\.\d+\.\d+$/);
    assert.equal(await readFile(file, "utf8"), "{ broken", "and the file is left alone");
  } finally {
    await fixture.close();
  }
});

test(
  "a first start sets the What's new baseline and shows nothing: the running version is already seen",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture({ scenario: "basic" });
    try {
      const system = (await fixture.request("/api/system")).body;
      const running = system.version;
      assert.deepEqual(
        [system.error, system.latest?.version],
        [null, running],
        "the fixture's own list, never GitHub's",
      );
      assert.equal((await fixture.request("/api/settings")).body.whatsNewSeen, running);
      assert.deepEqual(
        (await fixture.request(`/api/whats-new?since=${running}`)).body.versions.map((x: any) => x.version),
        [running],
      );
    } finally {
      await fixture.close();
    }
  },
);

// The guarded update's two faces on the real gateway: what it keeps saying about the last update, and the deep health check it answers.
test(
  "update-undone scenario: the real gateway says why the last update was undone, and answers /api/health/ready on this device only",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture({ scenario: "update-undone" });
    try {
      const { status, body } = await fixture.request("/api/system");
      assert.equal(status, 200);
      assert.deepEqual(
        [body.lastUpdate.phase, body.lastUpdate.from, body.lastUpdate.restored],
        ["rolledBack", body.version, true],
      );
      assert.match(body.lastUpdate.reason, /^v\d+\.\d+\.\d+ started, but it can't reach T3 Code/);
      assert.deepEqual(
        [body.notice.kind, body.notice.from, body.notice.reason],
        ["rolledBack", body.version, body.lastUpdate.reason],
      );

      const ready = await fetch(`${fixture.url}/api/health/ready`);
      assert.equal(ready.status, 200);
      const check = await ready.json();
      assert.equal(check.ok, true, JSON.stringify(check));
      assert.equal(check.version, body.version);
      assert.equal(check.t3.connected, true);
      assert.ok(check.bots.total >= 1 && check.bots.checked, "a Bot listed its threads");
      assert.deepEqual(check.problems, []);
      // Through a proxy (a tunnel, Tailscale Serve) it is refused: the answer names T3's version and the Bots.
      assert.equal(
        (await fetch(`${fixture.url}/api/health/ready`, { headers: { "x-forwarded-for": "203.0.113.7" } })).status,
        403,
      );
      assert.equal((await fetch(`${fixture.url}/api/health/ready`, { headers: { "cf-ray": "abc" } })).status, 403);
    } finally {
      await fixture.close();
    }
  },
);

test(
  "a helper Bot written by another Bot gets its standing instructions before its first session",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture();
    try {
      const dir = path.join(fixture.root, "bots", "helper");
      await mkdir(path.join(dir, ".bot"), { recursive: true });
      await writeFile(
        path.join(dir, ".bot", "bot.json"),
        JSON.stringify({
          name: "Helper",
          label: "Docs",
          shape: "sphere",
          color: "teal",
          createdBy: "Alpha",
          instructions: "## What this Bot does\n- Keep the docs true.\n",
          brief: "Read the docs folder.",
        }),
      );
      let agents = "";
      for (let i = 0; i < 75 && !agents.includes("Keep the docs true"); i++) {
        await new Promise((r) => setTimeout(r, 200));
        agents = await readFile(path.join(dir, "AGENTS.md"), "utf8").catch(() => "");
      }
      assert.match(agents, /<!-- bot:managed:end -->\n\n## What this Bot does\n- Keep the docs true\.\n$/);
      let meta: Json = {};
      for (let i = 0; i < 50; i++) {
        meta = JSON.parse(await readFile(path.join(dir, ".bot", "bot.json"), "utf8"));
        if (meta.instructions == null) break;
        await new Promise((r) => setTimeout(r, 200));
      }
      assert.equal(meta.instructions ?? null, null, "the seed is cleared once written");
      assert.doesNotMatch(agents, /Read the docs folder/, "the brief is a first message, not a standing instruction");
    } finally {
      await fixture.close();
    }
  },
);

test(
  "a room launches one idle thread per member in its own project, with the Bot's own runtime mode",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "rooms" });
    let rpc: T3Client | undefined;
    try {
      const created = await fixture.request("/api/rooms", "POST", {
        name: "Design review",
        members: ["alpha", "beta"],
        settings: { runtimeMode: "full-access" },
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const room = created.body.room;
      assert.deepEqual(
        room.members.map((member: Json) => [member.slug, member.status, typeof member.threadId]),
        [
          ["alpha", "ready", "string"],
          ["beta", "ready", "string"],
        ],
      );
      assert.ok(
        room.members.every((member: Json) => member.runtimeMode !== "full-access"),
        "a room never raises a Bot's runtime mode",
      );
      const listed = await fixture.request("/api/rooms");
      assert.deepEqual(
        listed.body.rooms.map((entry: Json) => entry.name),
        ["Design review"],
      );
      const sent = await fixture.request(`/api/rooms/${room.id}/messages`, "POST", {
        text: "@Beta what do you think?",
      });
      assert.equal(sent.status, 202, JSON.stringify(sent.body));
      let turn: Json = null;
      for (let i = 0; i < 100 && turn?.status !== "done"; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        turn = (await fixture.request(`/api/rooms/${room.id}`)).body.room.turns[0];
      }
      assert.equal(turn.status, "done", "the addressed Bot answered");
      assert.deepEqual(
        turn.runs.map((run: Json) => [run.slug, run.status]),
        [["beta", "replied"]],
        "only the Bot that was named answers",
      );
      // Start over keeps the threads and the next message to each member opens a fresh session.
      rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
      await bounded(rpc.connect());
      const reset = await fixture.request(`/api/rooms/${room.id}/reset`, "POST", {});
      assert.equal(reset.status, 200, JSON.stringify(reset.body));
      assert.deepEqual(reset.body.room.turns, []);
      assert.deepEqual(
        reset.body.room.members.map((member: Json) => member.threadId),
        room.members.map((member: Json) => member.threadId),
        "the threads stay",
      );
      const upload = (await bounded(
        rpc.call("attachments.createUploadUrl", {
          type: "file",
          name: "notes.txt",
          mimeType: "text/plain",
          sizeBytes: 5,
        }),
      )) as Json;
      const file = { type: "file", id: upload.attachmentId, name: "notes.txt", mimeType: "text/plain", sizeBytes: 5 };
      const filesOnly = await fixture.request(`/api/rooms/${room.id}/messages`, "POST", {
        text: "",
        mentions: ["beta"],
        attachments: [file],
      });
      assert.equal(filesOnly.status, 202, JSON.stringify(filesOnly.body));
      let sentItem: Json = null;
      for (let i = 0; i < 100 && !sentItem; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        const projection = (await bounded(
          rpc.call("orchestration.getThreadProjection", { threadId: room.members[1].threadId }),
        )) as Json;
        sentItem = projection.turnItems.filter((item: Json) => item.type === "user_message").at(-1);
        if (sentItem?.text?.includes("what do you think")) sentItem = null;
      }
      assert.ok(sentItem, "the file reached the addressed Bot");
      assert.equal(sentItem.freshContext, true, "the first message after Start over opens a fresh session");
      assert.deepEqual(
        sentItem.attachments.map((attachment: Json) => attachment.name),
        ["notes.txt"],
      );
      assert.match(sentItem.text, /The user sent these files without a message/);
      const removed = await fixture.request(`/api/rooms/${room.id}`, "DELETE", {});
      assert.equal(removed.status, 200);
      assert.deepEqual((await fixture.request("/api/rooms")).body.rooms, []);
      assert.deepEqual(removed.body.threads, { deleted: 2, failed: [] }, "deleting a room deletes its member threads");
    } finally {
      rpc?.close();
      await fixture.close();
    }
  },
);

test(
  "a room follows a member run that delegated, and the line is the run its child woke",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "rooms" });
    try {
      const created = await fixture.request("/api/rooms", "POST", {
        name: "Delegated review",
        members: ["alpha", "beta"],
        settings: {},
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const room = created.body.room;
      const sent = await fixture.request(`/api/rooms/${room.id}/messages`, "POST", {
        text: "@Beta delegate two checks",
      });
      assert.equal(sent.status, 202, JSON.stringify(sent.body));
      let turn: Json = null;
      for (let i = 0; i < 150 && turn?.status !== "done"; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        turn = (await fixture.request(`/api/rooms/${room.id}`)).body.room.turns[0];
      }
      assert.equal(
        turn.status,
        "done",
        `the turn closes after the wake-up run, got ${JSON.stringify(turn)}\n${fixture.logs}`,
      );
      assert.match(
        turn.runs[0].replyRunId,
        /fixture-wake-/,
        "the line is the run the delegated child woke, not the progress note",
      );
      assert.equal(turn.runs[0].status, "replied");
    } finally {
      await fixture.close();
    }
  },
);

test(
  "a room's long work: the bot answers, its command goes on past a restart of the gateway, and its end brings the bot back",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "rooms" });
    try {
      const { room } = (
        await fixture.request("/api/rooms", "POST", { name: "videos", members: ["alpha", "beta"], settings: {} })
      ).body;
      const until = async (label: string, look: (turns: Json[]) => unknown): Promise<Json[]> => {
        for (let i = 0; i < 200; i += 1) {
          const { turns } = (await fixture.request(`/api/rooms/${room.id}`)).body.room;
          if (look(turns)) return turns;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        throw new Error(`Timed out waiting for ${label}\n${fixture.logs}`);
      };
      const text = "@Alpha render it [leaves 6 s, 5 min ago: Render the video]";
      await fixture.request(`/api/rooms/${room.id}/messages`, "POST", { text });
      const [left] = await until("the command", (turns) => turns[0]?.status === "done" && turns[0].runs[0].work);
      const [work] = left!.runs[0].work;
      assert.deepEqual([work.what, work.end], ["Render the video", undefined]);
      const lines = await fixture.request(`/api/rooms/${room.id}/work/${work.id}`);
      assert.equal(lines.body.text, "Bundling the project\nFrame 1290/4120, 41 frames/s");
      await fixture.restart();
      const turns = await until("the bot to come back", (all) => all[1]?.status === "done");
      assert.equal(turns[0]!.runs[0].work[0].end, "done");
      assert.deepEqual([turns[1]!.text, turns[1]!.woke.work, turns[1]!.runs[0].status], ["", work.id, "replied"]);
    } finally {
      await fixture.close();
    }
  },
);

// Rooms with discussions, end to end through the real gateway: a Bot hands a long job to a discussion
// with its own MCP bearer, the user works in it, and a Bot @mentioned from outside joins (and is taken back).
test(
  "room-discussions scenario: a Bot opens a discussion with its tools, the user follows and resolves it, an outside Bot joins with Undo, and deleting the room deletes it all",
  { timeout: 120000 },
  async () => {
    const fixture = await createFixture({ scenario: "room-discussions" });
    let rpc: T3Client | undefined;
    const until = async <T,>(
      label: string,
      read: () => Promise<T | null | undefined | false>,
      tries = 150,
    ): Promise<T> => {
      for (let i = 0; i < tries; i += 1) {
        const value = await read();
        if (value) return value;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error(`Timed out waiting for ${label}\n${fixture.logs}`);
    };
    const room = async (id: string): Promise<Json> => (await fixture.request(`/api/rooms/${id}`)).body.room;
    const channels = async (): Promise<Json[]> => (await fixture.request("/api/rooms")).body.rooms;
    const bearerOf = async (slug: string) => {
      const file = path.join(fixture.root, "bots", slug, ".mcp.json");
      await until(`${slug}'s .mcp.json`, async () => existsSync(file));
      return JSON.parse(await readFile(file, "utf8")).mcpServers.bot.headers.Authorization as string;
    };
    const tool = async (authorization: string, name: string, args: Json) => {
      const response = await fetch(fixture.url + "/mcp/bot", {
        method: "POST",
        headers: { authorization, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      });
      assert.equal(response.status, 200);
      const { result } = (await response.json()) as Json;
      return { isError: result.isError === true, text: result.content[0].text as string };
    };
    /** The Bot is answering: its run is recorded and has no outcome yet. */
    const answering = (turns: Json[], slug: string) =>
      turns.find(
        (turn) => turn.status === "running" && turn.runs.some((run: Json) => run.slug === slug && !run.status),
      );
    try {
      rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
      await bounded(rpc.connect());
      const alpha = await bearerOf("alpha");
      const created = await fixture.request("/api/rooms", "POST", {
        name: "Design review",
        members: ["alpha", "beta"],
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const channel = created.body.room;
      assert.deepEqual(
        channel.members.map((member: Json) => member.runtimeMode),
        ["approval-required", "full-access"],
        "each member thread is at its Bot's level",
      );

      // The user sends a long job to Alpha; while Alpha answers, it hands the job to a discussion.
      assert.equal(
        (
          await fixture.request(`/api/rooms/${channel.id}/messages`, "POST", {
            text: "@Alpha long job",
            mentions: ["alpha"],
          })
        ).status,
        202,
      );
      const turn = await until("Alpha's run", async () => answering((await room(channel.id)).turns, "alpha"));
      const unknown = await fetch(fixture.url + "/mcp/bot", {
        method: "POST",
        headers: { authorization: "Bearer not-a-bearer", "content-type": "application/json" },
        body: "{}",
      });
      assert.equal(unknown.status, 401, "a bearer the gateway does not know is refused");
      // BOT_MCP_TOKEN itself, the shared secret every bot's key is made from: no bot's (#306).
      const shared = await fetch(fixture.url + "/mcp/bot", {
        method: "POST",
        headers: { authorization: "Bearer fixture-only", "content-type": "application/json" },
        body: "{}",
      });
      assert.equal(shared.status, 401, "the shared bearer cannot say which Bot is asking");
      assert.match(((await shared.json()) as Json).error, /shared bot key no longer opens the bot tools/);
      const refused = await tool(alpha, "room_discussion_open", { room: "Design review", title: "x".repeat(61) });
      assert.equal(refused.isError, true);
      assert.match(refused.text, /longer than 60/);
      const beta = await tool(await bearerOf("beta"), "room_discussion_open", {
        room: "Design review",
        title: "Not mine",
      });
      assert.match(beta.text, /not answering a message in a room/, "Beta was not addressed, so it cannot open one");
      const opened = await tool(alpha, "room_discussion_open", {
        room: "Design review",
        title: "Server update",
        with: ["Beta"],
        plan: "Upgrade, then reboot.",
      });
      assert.equal(opened.isError, false, opened.text);
      const discussionId: string = JSON.parse(opened.text).id;

      // The channel list nests it; its anchor is the reply Alpha was giving.
      let listed = await channels();
      assert.deepEqual(
        listed.map((entry) => entry.name),
        ["Design review"],
        "a discussion's room is not listed beside its channel",
      );
      const [summary] = listed[0].discussions;
      assert.deepEqual(
        [summary.id, summary.title, summary.state.state, summary.follow],
        [discussionId, "Server update", "active", "following"],
      );
      assert.deepEqual(summary.anchor, { turnId: turn.id, slug: "alpha" });
      assert.deepEqual(
        summary.members.map((member: Json) => member.slug),
        ["alpha", "beta"],
      );

      // Its threads are launched like a room's, named after it, at each Bot's own level, and it starts from what the user said.
      const child = await room(discussionId);
      assert.equal(child.name, "Design review › Server update");
      assert.equal(child.parentId, channel.id);
      assert.match(child.guidance, /Opened by Alpha from #Design review\. Plan: Upgrade, then reboot\./);
      const threadOf = async (threadId: string) =>
        ((await bounded(rpc!.call("orchestration.getThreadProjection", { threadId }))) as Json).thread;
      const alphaThread = await threadOf(child.members[0].threadId);
      assert.equal(alphaThread.title, "#Design review › Server update");
      assert.equal(alphaThread.runtimeMode, "approval-required", "Alpha's discussion thread has Alpha's level");
      assert.equal((await threadOf(child.members[1].threadId)).runtimeMode, "full-access", "and Beta's has Beta's");
      const first = await until("the discussion's first turn", async () =>
        (await room(discussionId)).turns.find((entry: Json) => entry.status === "done"),
      );
      assert.equal(first.text, "@Alpha long job", "the discussion starts with the user's own message");
      assert.deepEqual(
        first.runs.map((run: Json) => [run.slug, run.status]),
        [["alpha", "replied"]],
        "the lead answers",
      );

      // The user replies in the discussion; the channel's own turn is a separate slot.
      assert.equal(
        (
          await fixture.request(`/api/rooms/${discussionId}/messages`, "POST", {
            text: "Thanks, go on",
            mentions: ["alpha"],
          })
        ).status,
        202,
      );
      await until("the reply turn", async () =>
        (await room(discussionId)).turns.find(
          (entry: Json) => entry.text === "Thanks, go on" && entry.status === "done",
        ),
      );
      assert.equal(listed[0].discussions[0].replies, 0, "the earlier list was a snapshot");
      listed = await channels();
      assert.equal(listed[0].discussions[0].replies, 2, "two replies by the Bots in the discussion");

      // The user resolves, reopens and mutes it, through the routes.
      const patch = (body: Json) =>
        fixture.request(`/api/rooms/${channel.id}/discussions/${discussionId}`, "PATCH", body);
      const resolved = await patch({ state: "resolved", summary: "Upgrade done" });
      assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
      assert.deepEqual(
        [
          resolved.body.discussion.state.state,
          resolved.body.discussion.state.by,
          resolved.body.discussion.state.summary,
        ],
        ["resolved", { kind: "user" }, "Upgrade done"],
      );
      assert.equal((await patch({ state: "active" })).body.discussion.state.state, "active");
      assert.equal((await patch({ follow: "muted" })).body.discussion.follow, "muted");
      assert.equal((await channels())[0].discussions[0].follow, "muted");
      // Alpha resolves it too, from inside its own run, with its own tool.
      assert.equal(
        (await fixture.request(`/api/rooms/${discussionId}/messages`, "POST", { text: "Wrap up", mentions: ["alpha"] }))
          .status,
        202,
      );
      await until("Alpha's run in the discussion", async () => answering((await room(discussionId)).turns, "alpha"));
      const byBot = await tool(alpha, "room_discussion_resolve", { summary: "Rebooted and checked." });
      assert.equal(byBot.isError, false, byBot.text);
      const botResolved = (await channels())[0].discussions[0].state;
      assert.deepEqual(
        [botResolved.state, botResolved.by, botResolved.summary],
        ["resolved", { kind: "bot", slug: "alpha" }, "Rebooted and checked."],
      );
      assert.equal((await patch({ state: "active" })).body.discussion.state.state, "active", "the user can reopen it");

      // Gamma, who is not in the room, is @mentioned after Alpha's long job ends: it joins, and the join can be undone.
      await until("the channel's turn", async () => (await room(channel.id)).turns[0].status === "done");
      const mention = await fixture.request(`/api/rooms/${channel.id}/messages`, "POST", {
        text: "@Gamma can you check this too?",
        mentions: ["gamma"],
      });
      assert.equal(mention.status, 202, JSON.stringify(mention.body));
      const joined = await room(channel.id);
      assert.deepEqual(
        joined.members.map((member: Json) => member.slug),
        ["alpha", "beta", "gamma"],
      );
      assert.equal(typeof joined.members[2].threadId, "string", "Gamma has a thread of its own");
      const [join] = (await channels())[0].joins;
      assert.deepEqual([join.slug, join.turnId, join.canUndo], ["gamma", mention.body.turn.id, true]);
      // The turn says she is answering before her message is sent, and an Undo then leaves T3 with no run at all: wait for T3's.
      const gammaRuns = async () =>
        (
          (await bounded(
            rpc!.call("orchestration.getThreadProjection", { threadId: joined.members[2].threadId }),
          )) as Json
        ).runs as Json[];
      await until("Gamma's run", async () => (await gammaRuns()).at(-1)?.status === "running");
      const undone = await fixture.request(`/api/rooms/${channel.id}/joins/${join.id}/undo`, "POST", {});
      assert.equal(undone.status, 200, JSON.stringify(undone.body));
      const after = await room(channel.id);
      assert.deepEqual(
        after.members.map((member: Json) => member.slug),
        ["alpha", "beta"],
      );
      assert.deepEqual(
        after.formerMembers.map((member: Json) => member.slug),
        ["gamma"],
      );
      assert.equal((await gammaRuns()).at(-1)?.status, "interrupted", "Undo stopped Gamma's run");
      assert.equal((await channels())[0].joins[0].canUndo, false);
      assert.equal(
        (await fixture.request(`/api/rooms/${channel.id}/joins/${join.id}/undo`, "POST", {})).status,
        200,
        "asking twice is the same answer",
      );

      // Deleting the channel deletes the discussion: its threads, its room and its record.
      const threadIds = [...after.members, ...after.formerMembers, ...child.members].map(
        (member: Json) => member.threadId as string,
      );
      assert.equal(new Set(threadIds).size, 5);
      const removed = await fixture.request(`/api/rooms/${channel.id}`, "DELETE", {});
      assert.equal(removed.status, 200, JSON.stringify(removed.body));
      assert.deepEqual(removed.body.threads, { deleted: 3, failed: [] });
      assert.deepEqual(await channels(), []);
      assert.equal((await fixture.request(`/api/rooms/${discussionId}`)).status, 404);
      for (const threadId of threadIds)
        await assert.rejects(
          bounded(rpc.call("orchestration.getThreadProjection", { threadId })),
          /Unknown fixture thread/,
          `thread ${threadId} is gone`,
        );
      const file = JSON.parse(
        await readFile(path.join(fixture.root, "bots", ".botapp", "room-discussions.json"), "utf8"),
      );
      assert.deepEqual([Object.keys(file.discussions), file.joins], [[], []]);
    } finally {
      rpc?.close();
      await fixture.close();
    }
  },
);

test("the gateway turns T3 auto-settle off for Bot main threads soon after it starts", { timeout: 30000 }, async () => {
  const fixture = await createFixture();
  let rpc: T3Client | undefined;
  try {
    rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
    await bounded(rpc.connect());
    const bots = (await fixture.request("/api/bots")).body.bots as Json[];
    const ids = bots.map((bot) => bot.mainThreadId).filter(Boolean) as string[];
    assert.ok(ids.length >= 3);
    const kept = async () =>
      (
        await Promise.all(
          ids.map(
            async (threadId) =>
              (await bounded(rpc!.call("orchestration.getThreadProjection", { threadId }))).thread.autoSettleDisabledAt,
          ),
        )
      ).every(Boolean);
    let done = false;
    for (let i = 0; i < 100 && !done; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      done = await kept();
    }
    assert.ok(done, "every Bot main thread has auto-settle off");
  } finally {
    rpc?.close();
    await fixture.close();
  }
});

test(
  "with Beta → Settle Bot threads on, the gateway settles quiet Bot threads in T3 and leaves the user's own alone",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture({ scenario: "adopt" });
    let rpc: T3Client | undefined;
    try {
      rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
      await bounded(rpc.connect());
      const bots = (await fixture.request("/api/bots")).body.bots as Json[];
      const ids = bots.map((bot) => bot.mainThreadId).filter(Boolean) as string[];
      assert.ok(ids.length >= 3);
      const state = async (threadId: string) =>
        (await bounded(rpc!.call("orchestration.getThreadProjection", { threadId }))).thread.settledOverride;
      await new Promise((resolve) => setTimeout(resolve, 6000));
      assert.deepEqual(
        await Promise.all(ids.map(state)),
        ids.map(() => null),
        "off by default: nothing is settled",
      );
      const saved = await fixture.request("/api/settings", "PUT", {
        beta: { projects: false, settleBotThreads: true },
      });
      assert.equal(saved.status, 200);
      assert.equal(saved.body.beta.settleBotThreads, true);
      let done = false;
      for (let i = 0; i < 50 && !done; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        done = (await Promise.all(ids.map(state))).every((s) => s === "settled");
      }
      assert.ok(
        done,
        `every Bot main thread is settled: ${JSON.stringify(await Promise.all(ids.map(state)))}\n${fixture.logs.slice(-3000)}`,
      );
      assert.equal(await state("thread-app-1"), null, "a thread in the user's own project stays active");
    } finally {
      rpc?.close();
      await fixture.close();
    }
  },
);

test("with Beta → roomFolder on, a room is given a project folder, or told why not", { timeout: 30000 }, async () => {
  const fixture = await createFixture({ scenario: "providers" });
  try {
    const folder = path.join(fixture.root, "home", "site");
    mkdirSync(folder, { recursive: true });
    const members = ((await fixture.request("/api/bots")).body.bots as Json[]).slice(0, 2).map((bot) => bot.slug);
    const settings = { model: { instanceId: "claudeAgent", model: "claude-opus-5-6" } };
    const { room } = (await fixture.request("/api/rooms", "POST", { name: "site", members, settings })).body;
    const at = `/api/rooms/${room.id}/folder`;
    const off = await fixture.request(at, "PUT", { path: folder });
    assert.deepEqual([off.status, off.body.code], [409, "off"]);
    const saved = await fixture.request("/api/settings", "PUT", { beta: { roomFolder: true } });
    assert.equal(saved.body.beta.roomFolder, true);
    for (const [given, code] of [
      [path.join(fixture.root, "home"), "refused"],
      [path.join(fixture.root, "nope"), "missing"],
    ]) {
      const refused = await fixture.request(at, "PUT", { path: given });
      assert.deepEqual([refused.status, refused.body.code], [409, code], JSON.stringify(refused.body));
    }
    const given = await fixture.request(at, "PUT", { path: folder });
    assert.equal(given.status, 200, JSON.stringify(given.body));
    assert.deepEqual(given.body.room.folder, {
      path: folder,
      usable: true,
      members: members.map((slug) => ({ slug, loads: true })),
    });
    assert.equal("folder" in (await fixture.request(at, "DELETE")).body.room, false);
  } finally {
    await fixture.close();
  }
});

test(
  "a room isn't given the folder of a bot made from a project, whoever's room it is and whenever the bot was made",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "adopt" });
    try {
      const folder = path.join(fixture.root, ADOPT_REPO);
      const members = ((await fixture.request("/api/bots")).body.bots as Json[]).slice(0, 2).map((bot) => bot.slug);
      await fixture.request("/api/settings", "PUT", { beta: { roomFolder: true } });
      const { room } = (await fixture.request("/api/rooms", "POST", { name: "site", members })).body;
      const at = `/api/rooms/${room.id}`;
      const given = await fixture.request(`${at}/folder`, "PUT", { path: folder });
      assert.equal(given.body.room?.folder?.usable, true, JSON.stringify(given.body));
      const adopted = await fixture.request("/api/bots/adopt", "POST", {
        projectId: "project-app",
        name: "App Keeper",
      });
      assert.equal(adopted.status, 200, JSON.stringify(adopted.body));
      const { reason, message, usable } = (await fixture.request(at)).body.room.folder;
      assert.deepEqual([usable, reason], [false, "bot"]);
      assert.match(message, /App Keeper/);
      const refused = await fixture.request(`${at}/folder`, "PUT", { path: folder });
      assert.deepEqual([refused.status, refused.body.code], [409, "bot"]);
    } finally {
      await fixture.close();
    }
  },
);

test("global provider configuration is left alone by default", async () => {
  const fixture = await createFixture();
  try {
    assert.equal(existsSync(path.join(fixture.root, "codex", "AGENTS.md")), false);
    assert.equal(existsSync(path.join(fixture.root, "home", ".claude", "CLAUDE.md")), false);
  } finally {
    await fixture.close();
  }
});

test(
  "chats can give permissions: the gateway keeps the block in each provider's global instructions in step with the switch",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture({ allowGlobalConfig: true });
    const codex = path.join(fixture.root, "codex", "AGENTS.md");
    const claude = path.join(fixture.root, "home", ".claude", "CLAUDE.md");
    try {
      // With global writes enabled, the default block is written at startup where the fixture's T3 providers read them (CODEX_HOME, HOME/.claude).
      assert.equal((await fixture.request("/api/settings")).body.chatPermissions, true);
      for (const file of [codex, claude])
        assert.match(
          await readFile(file, "utf8"),
          /kinbot:chat-permissions start[\s\S]*carry the user's permission[\s\S]*kinbot:chat-permissions end/,
        );
      assert.equal((await fixture.request("/api/settings", "PUT", { chatPermissions: "yes" })).status, 400);
      // Off removes the block; a file holding only the block goes away, the user's own text stays.
      await writeFile(claude, `# Mine\n\n${await readFile(claude, "utf8")}`);
      assert.equal(
        (await fixture.request("/api/settings", "PUT", { chatPermissions: false })).body.chatPermissions,
        false,
      );
      assert.equal(existsSync(codex), false);
      assert.equal(await readFile(claude, "utf8"), "# Mine\n");
      // Stays off across a restart, and on again puts it back once.
      await fixture.restart();
      assert.equal(existsSync(codex), false);
      await fixture.request("/api/settings", "PUT", { chatPermissions: true });
      assert.equal((await readFile(claude, "utf8")).split("kinbot:chat-permissions end").length, 2);
    } finally {
      await fixture.close();
    }
  },
);

// Kinbot's chats are Conversations in the bot's project; the fake T3 keeps the commands the chat list sends.
