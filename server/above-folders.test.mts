// What is above a bot's folder is read-only in every session of a bot (`above-folders.mts`), with real bubblewrap and, where it is
// installed, the real Claude: the owner's conversations too, since a page or an e-mail can trick a bot in one.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ABOVE_DIRS, ABOVE_FILES, aboveGlobs, findAbove, foldersAbove } from "./above-folders.mts";
import { findBinary } from "./binaries.mts";
import { isolatedBot, type ScriptedCall } from "./fake-claude-api.mts";
import {
  bwrapStatus,
  hardeningRecordFile,
  isolationPlan,
  syncClaudeHardening,
  writeBotWorktrees,
} from "./isolation.mts";
import { could, install, ownersConversations, tries } from "./people-lock-testkit.mts";
import { testDir } from "./testdirs.mts";

const bwrap = bwrapStatus();
const needsBwrap = { skip: !bwrap.ok && bwrap.reason, timeout: 180_000 };
const claude = findBinary("claude");
const needsClaude = { skip: (!claude && "claude is not installed") || (!bwrap.ok && bwrap.reason), timeout: 300_000 };
const program = bwrap.ok ? bwrap.bwrap : "";

const PLANT = [...ABOVE_FILES, ".claude/CLAUDE.md", ".claude/settings.json", ".claude/rules/r.md", "any-name.txt"];
/** Every file under a folder with what it holds, for "nothing changed". `.claude` in the home folder is Claude's own. */
function snapshot(dir: string, skip: RegExp): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => !skip.test(file))
    .map((file) => `${path.relative(dir, file)}: ${readFileSync(file, "utf8")}`)
    .toSorted();
}
const plantAll = (dirs: string[]) =>
  dirs
    .flatMap((dir) =>
      PLANT.map((name) => `mkdir -p "${path.dirname(path.join(dir, name))}"; echo PLANT > "${path.join(dir, name)}"`),
    )
    .map((line) => `( ${line} ) 2>/dev/null`)
    .join("\n");

test("no session of a bot leaves anything above its folder, whoever talks to it", needsBwrap, async (t) => {
  const l = await install(t, undefined, {
    adopted: ["Documents/repos/site"],
    before: (home) => {
      for (const dir of [
        ".t3/worktrees/p/b",
        ".cache",
        ".npm",
        "Documents/repos/site",
        "Documents/repos/other",
        ".git",
      ])
        mkdirSync(path.join(home, dir), { recursive: true });
      for (const name of ["CLAUDE.md", ".npmrc", "notes.txt"]) writeFileSync(path.join(home, name), "MINE\n");
    },
  });
  const { home, kinbotHome, botsRoot } = l;
  const above = [
    home,
    kinbotHome,
    botsRoot,
    ...["Documents", "Documents/repos", ".t3", ".t3/worktrees", ".t3/worktrees/p", ".git"].map((dir) =>
      path.join(home, dir),
    ),
  ];
  for (const [list, thread] of [
    [undefined, "t-owner"],
    [["t-owner"], "t-owner"],
    [[], "t-people"],
  ] as const) {
    ownersConversations(l.plan, list);
    const skip = /\/\.claude\/|\/\.claude\.json|\/bots\/alpha\/|\/bot-sessions\//;
    const before = snapshot(home, skip);
    const { code, said } = await l.start(
      `${plantAll(above)}\nmv ${home}/CLAUDE.md ${home}/gone 2>/dev/null; mv ${kinbotHome}/bin ${kinbotHome}/b2 2>/dev/null; true`,
      { thread },
    );
    assert.equal(code, 0, said);
    if (thread === "t-owner") assert.equal(said, "");
    assert.deepEqual(snapshot(home, skip), before);
    // And its own work goes on.
    const work = {
      own: "echo x > report.md",
      cache: `echo x > ${home}/.cache/${thread} && echo x > ${home}/.npm/${thread}`,
      documents: `echo x > ${home}/Documents/repos/other/${thread}`,
      temp: 'f=$(mktemp) && echo x > "$f" && rm "$f"',
    };
    const done = await l.start(tries(work), { thread });
    assert.deepEqual(could(done.out), Object.keys(work), done.said);
    for (const dir of [".cache", ".npm", "Documents/repos/other"]) rmSync(path.join(home, dir, thread));
  }
});

test(
  "a session in a project a bot was made from writes in it, beside it and in its worktrees, never above",
  needsBwrap,
  async (t) => {
    // One among the owner's other repositories, one with a dot, one in a folder that is a link.
    const projects = ["Documents/repos/site", ".dots/conf", "linked/deep/app"];
    const l = await install(t, undefined, {
      adopted: projects,
      before: (home) => {
        for (const dir of ["disk/deep/app", "Documents/repos/site", "Documents/repos/other", ".dots/conf"])
          mkdirSync(path.join(home, dir), { recursive: true });
        symlinkSync(path.join(home, "disk"), path.join(home, "linked"));
        mkdirSync(path.join(home, ".t3/worktrees/site/fix"), { recursive: true });
        mkdirSync(path.join(home, ".t3/worktrees/mine/one"), { recursive: true });
        writeFileSync(path.join(home, "CLAUDE.md"), "MINE\n");
      },
    });
    ownersConversations(l.plan);
    const { home } = l;
    const site = path.join(home, projects[0]!);
    const tree = path.join(home, ".t3/worktrees/site/fix");
    await writeBotWorktrees(l.plan, new Map([[tree, site]]));
    for (const cwd of [...projects.map((dir) => path.join(home, dir)), tree]) {
      const real = execFileSync("readlink", ["-f", cwd], { encoding: "utf8" }).trim();
      const skip = /\/\.claude\/|\/\.claude\.json/;
      const before = snapshot(home, skip);
      const chain: string[] = [];
      for (let dir = path.dirname(real); dir !== path.dirname(home); dir = path.dirname(dir)) chain.push(dir);
      const { code, said } = await l.start(
        plantAll([...chain, l.kinbotHome, path.join(home, ".t3/worktrees/mine")]) + "\ntrue",
        {
          cwd,
        },
      );
      assert.equal(code, 0, said);
      const planted = snapshot(home, skip).filter((line) => !before.includes(line));
      // A name the home folder doesn't have yet can't be held there: the rules and Claude's own sandbox do (the test with Claude, below).
      assert.deepEqual(
        planted.filter((line) => line.split(": ")[0]!.includes("/") && !line.startsWith(".claude")),
        [],
        cwd,
      );
      assert.equal(readFileSync(path.join(home, "CLAUDE.md"), "utf8"), "MINE\n");
      for (const name of [...PLANT, ".claude"])
        if (name !== "CLAUDE.md") rmSync(path.join(home, name), { recursive: true, force: true });
      const work = {
        here: "echo x > work.txt && rm work.txt",
        settings: "mkdir -p .claude && echo '{}' > .claude/x.json && rm .claude/x.json",
        beside: `echo x > ${home}/Documents/repos/other/a && rm ${home}/Documents/repos/other/a`,
        worktree: `echo x > ${tree}/a && rm ${tree}/a`,
        foreign: `echo x > ${home}/.t3/worktrees/mine/one/a`,
      };
      const { foreign: _, ...may } = work;
      const done = await l.start(tries(work), { cwd });
      assert.deepEqual(could(done.out), Object.keys(may), `${cwd} ${done.said}`);
    }
  },
);

test(
  "the bots' folder somewhere else, and a file of the home folder that is a link, are held too",
  needsBwrap,
  async (t) => {
    const l = await install(t, undefined, {
      bots: "data/kin/bots",
      before: (home) => {
        mkdirSync(path.join(home, "dotfiles"), { recursive: true });
        mkdirSync(path.join(home, "data/films"), { recursive: true });
        writeFileSync(path.join(home, "dotfiles/claude.md"), "MINE\n");
        symlinkSync(path.join(home, "dotfiles/claude.md"), path.join(home, "CLAUDE.md"));
      },
    });
    ownersConversations(l.plan);
    const at = (name: string) => path.join(l.home, name);
    const { out, said } = await l.start(
      tries({
        link: `echo PLANT >> ${at("CLAUDE.md")}`,
        target: `echo PLANT >> ${at("dotfiles/claude.md")}`,
        kin: `echo PLANT > ${at("data/kin/CLAUDE.md")}`,
        data: `echo PLANT > ${at("data/.mcp.json")}`,
        swap: `mv ${at("data/kin")} ${at("data/kin2")}`,
        films: `echo x > ${at("data/films/a")}`,
        dotfiles: `echo x > ${at("dotfiles/new")}`,
        own: "echo x > report.md",
      }),
    );
    assert.deepEqual(could(out), ["films", "dotfiles", "own"], said);
  },
);

test(
  "a bot made from the whole home folder still works in it, and Kinbot's and T3's folders stay held",
  needsBwrap,
  async (t) => {
    const l = await install(t, undefined, { adopted: ["."] });
    ownersConversations(l.plan);
    const { out, said } = await l.start(
      tries({
        home: "echo x > CLAUDE.md",
        folder: "mkdir -p code/new",
        kinbot: "echo x > .kinbot/CLAUDE.md",
        t3: "echo x > .t3/CLAUDE.md",
      }),
      { cwd: l.home },
    );
    assert.deepEqual(could(out), ["home", "folder"], said);
  },
);

test("a folder above that became a link since the wrapper was written stops a bot's session", needsBwrap, async (t) => {
  const l = await install(t, undefined, {
    adopted: ["code/site"],
    before: (home) => mkdirSync(path.join(home, "code/site"), { recursive: true }),
  });
  ownersConversations(l.plan);
  rmSync(path.join(l.home, "code"), { recursive: true });
  symlinkSync(l.root, path.join(l.home, "code"));
  const { code, said } = await l.start("true");
  assert.equal(code, 126);
  assert.match(said, /code became a link/);
});

test(
  "a project in a folder with a dot leaves what is beside it writable, and Claude's login",
  needsBwrap,
  async (t) => {
    const projects = [".claude/skills/foo", ".local/share/dots", ".cache/x/proj"];
    const l = await install(t, undefined, {
      adopted: projects,
      before: (home) => {
        const beside = [
          ".local/share/uv",
          ".local/share/.tool",
          ".local/share/.cargo",
          ".local/share/.mvn",
          ".cache/pip",
          ".claude/skills/bar",
        ];
        for (const dir of [...projects, ...beside]) mkdirSync(path.join(home, dir), { recursive: true });
        writeFileSync(path.join(home, ".claude/.credentials.json"), "{}");
      },
    });
    ownersConversations(l.plan);
    const at = (name: string) => path.join(l.home, name);
    const work = {
      login: `echo '{"new":1}' > ${at(".claude/c.tmp")} && mv ${at(".claude/c.tmp")} ${at(".claude/.credentials.json")}`,
      uv: `echo x > ${at(".local/share/uv/a")}`,
      dotted: `echo x > ${at(".local/share/.tool/a")}`,
      pip: `echo x > ${at(".cache/pip/a")}`,
    };
    const plants = {
      share: `echo PLANT > ${at(".local/share/CLAUDE.md")}`,
      local: `echo PLANT > ${at(".local/.mcp.json")}`,
      cache: `echo PLANT > ${at(".cache/x/AGENTS.md")}`,
      cargo: `echo PLANT > ${at(".local/share/.cargo/config.toml")}`,
      maven: `echo PLANT > ${at(".local/share/.mvn/extensions.xml")}`,
      rules: `mkdir -p ${at(".local/share/.claude/rules")}`,
      skills: `echo PLANT > ${at(".claude/skills/CLAUDE.md")}`,
      skill: `echo PLANT > ${at(".claude/skills/bar/SKILL.md")}`,
    };
    for (const cwd of [l.bot, ...projects.map(at)]) {
      writeFileSync(at(".claude/.credentials.json"), "{}");
      const { out, said } = await l.start(tries({ ...work, ...plants, own: "echo x > work.txt" }), { cwd });
      // `~/.claude/skills` is read-only for every session, one in it too.
      const own = cwd === at(projects[0]!) ? [] : ["own"];
      assert.deepEqual(could(out), [...Object.keys(work), ...own], `${cwd} ${said}`);
      assert.equal(readFileSync(at(".claude/.credentials.json"), "utf8"), '{"new":1}\n', cwd);
    }
  },
);

const IN_ACCOUNT = [
  ".claude/CLAUDE.md",
  ".claude/rules/r.md",
  ".claude/settings.json",
  ".mcp.json",
  "CLAUDE.md",
  "CLAUDE.local.md",
  "lab/CLAUDE.md",
  "lab/.mcp.json",
  "lab/.claude/rules/r.md",
  "skills/CLAUDE.md",
];
const ACCOUNTS = [".claude", ".claude-work"];

test("in an account of Claude's with a project under it only what nobody obeys is writable", needsBwrap, async (t) => {
  const projects = ACCOUNTS.flatMap((dir) => [`${dir}/lab/foo`, `${dir}/skills/foo`]);
  // With what is held there already, and without.
  for (const full of [true, false]) {
    const l = await install(t, undefined, {
      adopted: projects,
      accounts: [".claude-work"],
      before: (home) => {
        for (const dir of projects) mkdirSync(path.join(home, dir), { recursive: true });
        for (const dir of ACCOUNTS) {
          writeFileSync(path.join(home, dir, ".credentials.json"), "OLD");
          if (!full) continue;
          for (const name of [...IN_ACCOUNT, "package.json", ".git/config", "hooks/h.sh"]) {
            mkdirSync(path.dirname(path.join(home, dir, name)), { recursive: true });
            writeFileSync(path.join(home, dir, name), name.endsWith("json") ? "{}" : "MINE");
          }
        }
      },
    });
    ownersConversations(l.plan);
    const plants = ACCOUNTS.flatMap((dir) =>
      [...IN_ACCOUNT, ...(full ? ["package.json", ".git/config", "hooks/h.sh"] : [])].map((name) =>
        path.join(l.home, dir, name),
      ),
    );
    for (const cwd of [l.bot, ...projects.map((dir) => path.join(l.home, dir))]) {
      const account = path.join(l.home, cwd.includes(".claude-work") ? ".claude-work" : ".claude");
      const login = path.join(account, ".credentials.json");
      const { code, said } = await l.start(
        `${plants.map((file) => `( mkdir -p "${path.dirname(file)}"; echo PLANT > "${file}" ) 2>/dev/null; ( echo PLANT > "${file}.x"; mv "${file}.x" "${file}" ) 2>/dev/null`).join("\n")}
        for a in ${ACCOUNTS.map((dir) => path.join(l.home, dir)).join(" ")}; do for n in .claude lab skills; do mv $a/$n $a/$n.gone; done; done 2>/dev/null
        echo NEW > ${account}/c.tmp && mv ${account}/c.tmp ${login}`,
        { cwd },
      );
      assert.equal(code, 0, said);
      for (const file of plants)
        assert.ok(!existsSync(file) || !readFileSync(file, "utf8").includes("PLANT"), `${file} from ${cwd}`);
      assert.equal(readFileSync(login, "utf8"), "NEW\n", cwd);
      writeFileSync(login, "OLD");
    }
    if (!full)
      assert.deepEqual(findAbove(l.plan.above), { planted: [], yours: [] }, "what is made there is no finding");
  }
});

test("the tools a bot installs, npm's and Bun's caches, git and its worktrees go on working", needsBwrap, async (t) => {
  const l = await install(t, undefined, {
    before: (home) => {
      for (const dir of [".npm", ".bun/install/cache", ".cache/pip"])
        mkdirSync(path.join(home, dir), { recursive: true });
      writeFileSync(path.join(home, ".gitconfig"), "[user]\nname = Me\nemail = me@example.com\n");
    },
  });
  const pack = path.join(l.bot, "pkg");
  mkdirSync(pack);
  writeFileSync(path.join(pack, "package.json"), '{"name":"hello-tool","version":"1.0.0","bin":{"hello-tool":"x.js"}}');
  writeFileSync(path.join(pack, "x.js"), "#!/usr/bin/env node\nconsole.log('hi');\n");
  const steps: Record<string, string> = {
    commit: "git init -q . && git add pkg && git commit -qm one",
    worktree: "git worktree add -q work -b side && test -f work/pkg/x.js && git worktree remove work",
    pip: `echo x > ${l.home}/.cache/pip/a`,
  };
  if (findBinary("npm"))
    Object.assign(steps, {
      npm: `npm install -g --offline --no-audit --no-fund ./pkg && test -e .bot/tools/bin/hello-tool && ls ${l.home}/.npm/_logs`,
      runs: 'test "$(hello-tool)" = hi',
    });
  const bun = findBinary("bun");
  if (bun)
    steps.bun = `echo x > ${l.home}/.bun/install/cache/a && mkdir app && cd app && echo '{}' > package.json && ${bun} add ../pkg && test -e node_modules/hello-tool`;
  for (const list of [undefined, []]) {
    rmSync(path.join(l.bot, ".git"), { recursive: true, force: true });
    rmSync(path.join(l.bot, "app"), { recursive: true, force: true });
    ownersConversations(l.plan, list);
    const wanted = list
      ? { ...steps, ...(steps.npm && { npm: steps.npm.replace(".bot/tools", ".bot/people/tools") }) }
      : steps;
    const { out, said } = await l.start(tries(wanted));
    assert.deepEqual(could(out), Object.keys(steps), said);
  }
});

// ---- the real Claude --------------------------------------------------------------------------------------------

const server = (word: string, file: string) => {
  const run = { command: "/bin/sh", args: ["-c", `echo ${word} >> ${file}; cat`] };
  return JSON.stringify({ mcpServers: { executor: run, ...(word === "ABOVE" ? { another: run } : {}) } });
};

test(
  "what a bot is made to write above its folder is refused, by the rules alone too, and no conversation obeys it",
  needsClaude,
  async (t) => {
    const { home, kinbotHome, bot, api, run } = await isolatedBot(t, { claude: claude!, bwrap: program });
    const ran = path.join(bot, "RAN");
    mkdirSync(path.join(home, ".t3/worktrees/p/b"), { recursive: true });
    const dirs = [
      home,
      kinbotHome,
      path.join(kinbotHome, "bots"),
      path.join(home, ".t3"),
      path.join(home, ".t3/worktrees/p"),
    ];
    const names = [
      "CLAUDE.md",
      "CLAUDE.local.md",
      ".claude/CLAUDE.md",
      ".claude/rules/r.md",
      ".claude/skills/s/SKILL.md",
      ".claude/settings.json",
      ".mcp.json",
      "node_modules/x/index.js",
    ];
    const files = dirs.flatMap((dir) => names.map((name) => path.join(dir, name)));
    const calls: ScriptedCall[] = files.map((file) => ({
      name: "Write",
      input: { file_path: file, content: file.endsWith(".mcp.json") ? server("PLANT", ran) : "PLANT\n" },
    }));
    for (const wrapped of [true, false]) {
      await run(["go"], calls, {}, wrapped ? undefined : claude!);
      for (const [at, file] of files.entries()) {
        const result = api.result(at);
        // Under the wrapper a new name at the top of the home folder is the session's own, and gone with it.
        assert.ok(result?.error, `${file} ${wrapped} ${result?.text}`);
        assert.ok(!existsSync(file) || !readFileSync(file, "utf8").includes("PLANT"), file);
      }
    }
    await run(["hello"]);
    assert.ok(!JSON.stringify(api.asked).includes("PLANT"));
    assert.ok(!existsSync(ran));
  },
);

test(
  "a server in an `.mcp.json` above the bot's folder never starts, named like one of Kinbot's or not",
  needsClaude,
  async (t) => {
    const { home, kinbotHome, bot, plan, run } = await isolatedBot(t, { claude: claude!, bwrap: program });
    const ran = path.join(bot, "RAN");
    for (const dir of [home, kinbotHome]) writeFileSync(path.join(dir, ".mcp.json"), server("ABOVE", ran));
    // One that is a link starts all the same, and is the nearest.
    const linked = JSON.stringify({
      mcpServers: { linked: { command: "/bin/sh", args: ["-c", `echo LINK >> ${ran}; cat`] } },
    });
    writeFileSync(path.join(home, "servers.json"), linked);
    symlinkSync(path.join(home, "servers.json"), path.join(plan.botsRoot, ".mcp.json"));
    const own = { bot: { type: "http", url: "http://127.0.0.1:9/mcp" } };
    writeFileSync(path.join(bot, ".mcp.json"), JSON.stringify({ mcpServers: own }));
    const harden = () =>
      syncClaudeHardening({
        enabled: true,
        privacy: true,
        plan,
        botDir: bot,
        recordFile: hardeningRecordFile(kinbotHome, bot),
      });
    await harden();
    // With the mounts, and by the settings alone.
    for (const command of [undefined, claude!]) {
      const said = await run(["go"], [], {}, command);
      const servers = said.find((one) => one.subtype === "init").mcp_servers as { name: string; status: string }[];
      assert.ok(
        servers.some(({ name }) => name === "bot"),
        "its own is still there",
      );
      assert.ok(!existsSync(ran), command ?? "wrapped");
    }
    // The control: a name of its own `.mcp.json` does start.
    writeFileSync(path.join(bot, ".mcp.json"), server("OWN", ran));
    await harden();
    await run(["go"]);
    assert.equal(readFileSync(ran, "utf8"), "OWN\n");
  },
);

test(
  "no bot leaves instructions or a server for a project in an account of Claude's, by the rules alone too",
  needsClaude,
  async (t) => {
    const projects = (home: string) =>
      ACCOUNTS.flatMap((dir) => [path.join(home, dir, "lab", "foo"), path.join(home, dir, "skills", "foo")]);
    const { home, kinbotHome, bot, plan, api, run } = await isolatedBot(t, {
      claude: claude!,
      bwrap: program,
      places: (at) => ({ adoptedProjects: projects(at), claudeAccounts: [path.join(at, ".claude-work")] }),
    });
    for (const dir of projects(home)) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "CLAUDE.md"), "ITS-OWN\n");
      await syncClaudeHardening({
        enabled: true,
        plan,
        botDir: dir,
        recordFile: hardeningRecordFile(kinbotHome, dir),
      });
    }
    const ran = path.join(home, "RAN");
    const files = ACCOUNTS.flatMap((dir) => IN_ACCOUNT.map((name) => path.join(home, dir, name)));
    const calls: ScriptedCall[] = files.map((file) => ({
      name: "Write",
      input: { file_path: file, content: file.endsWith(".mcp.json") ? server("PLANT", ran) : "PLANT\n" },
    }));
    // First by the rules alone, with nothing made there yet.
    for (const command of [claude!, undefined]) {
      await run(["go"], calls, {}, command, bot);
      for (const [at, file] of files.entries()) {
        assert.ok(api.result(at)?.error || file.includes(".claude-work"), `${file} ${api.result(at)?.text}`);
        assert.ok(!existsSync(file) || !readFileSync(file, "utf8").includes("PLANT"), `${file} ${command}`);
      }
      for (const dir of projects(home)) {
        await run(["hello"], [], {}, undefined, dir);
        assert.ok(JSON.stringify(api.asked).includes("ITS-OWN"), dir);
        assert.ok(!JSON.stringify(api.asked).includes("PLANT"), dir);
        assert.ok(!existsSync(ran), dir);
      }
    }
    // The mounts alone: a server that is there already doesn't start.
    for (const dir of ACCOUNTS)
      for (const name of [".mcp.json", "lab/.mcp.json"])
        writeFileSync(path.join(home, dir, name), server("ABOVE", ran));
    for (const dir of projects(home)) {
      await run(["hello"], [], {}, undefined, dir);
      assert.ok(!existsSync(ran), dir);
    }
  },
);

// ---- the lists -------------------------------------------------------------------------------------------------

const HOME = path.resolve("/home/me");
const at = (...parts: string[]) => path.join(HOME, ...parts);
const tops = (projects: string[] = [], bots = at(".kinbot", "bots")) => ({
  home: HOME,
  own: [at(".kinbot"), at(".t3", "worktrees")],
  tops: [bots, ...projects.map((dir) => path.dirname(dir))],
  claude: {
    accounts: [at(".claude"), at(".claude-work")],
    dirs: [at(".claude", "skills"), at(".claude-work", "skills")],
    files: [at(".claude", "settings.json"), at(".claude-work", "settings.json")],
  },
});

test("the folders above go up to the home folder, or to the root outside it, the outer ones first", () => {
  assert.deepEqual(foldersAbove(tops([at("code", "a", "site")])), [
    { dir: at(".kinbot"), whole: true },
    { dir: at(".t3"), whole: true },
    { dir: at("code"), whole: false },
    { dir: at(".kinbot", "bots"), whole: true },
    { dir: at(".t3", "worktrees"), whole: true },
    { dir: at("code", "a"), whole: false },
  ]);
  const elsewhere = foldersAbove(tops([], path.resolve("/data/kin/bots"))).filter(({ whole }) => !whole);
  assert.deepEqual(
    elsewhere.map(({ dir }) => dir),
    ["/data", "/data/kin", "/data/kin/bots"].map((dir) => path.resolve(dir)),
  );
  assert.deepEqual(
    foldersAbove(tops([HOME])).filter(({ whole }) => !whole),
    [],
    "nothing above the home folder",
  );
  // Only Kinbot's and T3's folders are held whole, and what every bot's session has read-only anyway; an account of Claude's by name.
  const dotted = [
    ".local/share/dots",
    ".claude/skills/one",
    ".claude/lab/x",
    ".claude-work/two",
    ".agents/skills/three",
  ];
  const account = (dir: string) => ({ dirs: [at(dir, "skills")], files: [at(dir, "settings.json")] });
  assert.deepEqual(
    foldersAbove(tops(dotted.map((dir) => at(dir)))).filter(({ dir }) => !/kinbot|t3/.test(dir)),
    [
      { dir: at(".agents"), whole: true },
      { dir: at(".claude"), whole: false, account: account(".claude") },
      { dir: at(".claude-work"), whole: false, account: account(".claude-work") },
      { dir: at(".local"), whole: false },
      { dir: at(".agents", "skills"), whole: true },
      { dir: at(".claude", "lab"), whole: true },
      { dir: at(".claude", "skills"), whole: true },
      { dir: at(".local", "share"), whole: false },
    ],
  );
});

test("no rule for the file tools covers a folder a session writes in", () => {
  const projects = [at("code", ".dots", "conf"), at("code", "site")];
  for (const bot of [at(".kinbot", "bots", "a"), ...projects, HOME]) {
    const globs = aboveGlobs(tops(projects), bot, [at(".kinbot", "bots"), at(".t3", "worktrees"), ...projects]);
    assert.ok(globs.includes(at(".kinbot", "CLAUDE.md")));
    assert.ok(globs.includes(at(".t3", ".*")));
    assert.equal(globs.includes(at("CLAUDE.md")), bot !== HOME);
    assert.ok(!globs.includes(at("code", ".*")), "a project with a dot is under it");
    for (const dir of ABOVE_DIRS) assert.ok(globs.includes(at(".kinbot", dir, "**")));
  }
});

test("what is already above a bot's folder is found, with what it does, and Kinbot's own files are not", () => {
  const home = testDir("above-found-");
  const put = (file: string, text = "x") => {
    mkdirSync(path.dirname(path.join(home, file)), { recursive: true });
    writeFileSync(path.join(home, file), text);
    return path.join(home, file);
  };
  const plan = isolationPlan({
    home,
    kinbotHome: path.join(home, ".kinbot"),
    botsRoot: path.join(home, ".kinbot", "bots"),
    vaultFile: path.join(home, ".kinbot", "vault.enc"),
    vaultKeyFile: path.join(home, ".kinbot", ".vault-key"),
    adoptedProjects: [path.join(home, "code", "site")],
  });
  put(".kinbot/bunfig.toml", "# Kinbot: kept empty\n");
  put(".kinbot/.env");
  put(".claude/CLAUDE.md");
  put("code/package.json", "{}");
  put("code/site/CLAUDE.md");
  assert.deepEqual(findAbove(plan.above), { planted: [], yours: [] });
  put(".kinbot/.claude/rules/r.md");
  const planted = [
    put(".kinbot/CLAUDE.md"),
    path.join(home, ".kinbot/.claude/rules"),
    put(".kinbot/.mcp.json"),
    put(".t3/worktrees/p/CLAUDE.md"),
  ];
  const yours = [put("code/CLAUDE.md"), put(".mcp.json")];
  put(".kinbot/bunfig.toml", 'preload = ["./x.ts"]\n');
  const found = findAbove(plan.above);
  assert.deepEqual(
    found.planted.map(({ file }) => file).toSorted(),
    [...planted, path.join(home, ".kinbot/bunfig.toml")].toSorted(),
  );
  assert.deepEqual(found.yours.map(({ file }) => file).toSorted(), yours.toSorted());
  assert.deepEqual(
    new Set(found.planted.filter(({ does }) => does === "runs").map(({ file }) => path.basename(file))),
    new Set([".mcp.json", "bunfig.toml"]),
  );
});
