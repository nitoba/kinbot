#!/usr/bin/env node
// Real built frontend + real gateway, with disposable state and a separate fake T3.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import type { ChildProcess, ChildProcessByStdio } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { access, mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import type { Interface } from "node:readline";
import type { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MODEL, SAMPLE_IMAGE, SAMPLE_TEXT, samplesFor, STAMP, startFakeT3, type FixtureLink } from "./fixture-t3.mts";
import { T3Client } from "../server/t3rpc.mts";
import {
  LANDING_SECTIONS,
  LANDING_USER,
  MCP_LINKED_SERVERS,
  fixtureReleases,
  validateScenario,
  workLinks,
} from "./fixture-scenarios.mts";
import { startFakeExecutor } from "./fixture-executor.mts";
import { seedToolHomes } from "./fixture-tool-homes.mts";
import { seedDidFiles } from "./fixture-did.mts"; // (#64) The files "What I did" checks against the disk
import { receiptGoogle, seedReceipts } from "./fixture-app-receipt.mts"; // (section 53) What the bots did in their apps, with Undo
import { seedWhatsNew, whatsNewDir, whatsNewVersions } from "./fixture-whats-new.mts"; // (#200) What's new after an update
import { startSlowDoor } from "./fixture-slow.mts";
import { seedRoomDiscussions } from "./fixture-room-discussions.mts";
import { seedRoomFolder } from "./fixture-room-folder.mts";
import { seedRoutineTriggers } from "./fixture-routine-triggers.mts";
import { seedPeople } from "./fixture-people.mts"; // organizations stage 2: an owner, a member, a visitor and an admin
import { seedChangeLedger } from "./fixture-change-connect.mts"; // (#297) a bot's changes to itself, with Undo
import { seedComputerSkills, seedSkillOffers } from "./fixture-skill-offers.mts"; // (section 51) what bots offer to learn
import { seedToRead } from "./fixture-to-read.mts"; // (#292) Home's "To read"
import { seedDashboard } from "./fixture-dashboard.mts"; // (#307) the dashboard of cards
import { seedRoutineGate } from "./fixture-routine-gate.mts"; // (#296, #299) A routine's check, and this computer's nights
import { SHOWCASE_SECTIONS, SHOWCASE_USER, seedShowcaseRoom } from "./fixture-showcase.mts"; // Rich data for the landing page's screenshots
import { BOT_MAP_SECTIONS } from "./fixture-bot-map.mts";
import { bwrapInvocation, bwrapStatus } from "./sandbox.mts";
import { startSkillsFixture, type SkillsFixture } from "./fixture-skills.mts";
import { testBinary } from "../server/memory-testbin.mts"; // (#112) The memory scenario runs the real ai-memory
import { appKeysDir } from "../server/app-keys.mts"; // (#66) The memory-review scenario seeds the ledger where the gateway keeps it

const repo = fileURLToPath(new URL("../", import.meta.url));
const serverDir = path.join(repo, "server");
const sharedDir = path.join(repo, "shared");
const staticDir = path.join(repo, "web", "dist");
// The version the gateway reports (package.json), for the made-up releases.
const packageVersion: string = JSON.parse(readFileSync(path.join(repo, "package.json"), "utf8")).version;

// Node's permission model forbids fsync even for an allowed FileHandle. On macOS,
// enforce paths in the OS instead so the real Vault's atomic writes stay intact.
export function macSandboxProfile(root: string, git: string | null = null) {
  const executable = realpathSync(process.execPath);
  const runtimeReads = [path.resolve(path.dirname(executable), "../lib")];
  for (const binary of git ? [executable, git] : [executable]) {
    const cellar = binary.match(/^(.*\/Cellar)\//)?.[1];
    if (cellar) runtimeReads.push(cellar, path.join(path.dirname(cellar), "opt"));
  }
  // The adopt scenario's gateway runs git (and only git) on the fixture's own repo.
  if (git) runtimeReads.push(path.resolve(path.dirname(git), ".."));
  // Bun on macOS reads the system's ICU data there; without it, toLocaleString throws "Failed to format a number".
  // And the time zone (/etc/localtime links into /private/var/db/timezone): Bun 1.4.5 crashes (a trap) when it can't read it.
  const subpaths = [
    root,
    serverDir,
    sharedDir,
    staticDir,
    "/System",
    "/usr/lib",
    "/usr/share/icu",
    "/private/var/db/timezone",
    ...runtimeReads,
  ];
  return `(version 1)
(allow default)
(deny file-read-data)
(deny file-write*)
${git ? "" : "(deny process-fork)\n"}(deny process-exec)
(deny network*)
(allow file-read-data (literal "/") (literal ${JSON.stringify(executable)})
  ${subpaths.map((dir) => `(subpath ${JSON.stringify(dir)})`).join(" ")}
  (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))
(allow file-write* (subpath ${JSON.stringify(root)}) (literal "/dev/null"))
(allow process-exec (literal ${JSON.stringify(executable)})${git ? ` (literal ${JSON.stringify(git)}) (subpath ${JSON.stringify(gitCore(git))})` : ""})
(allow network-bind (local ip "localhost:*"))
(allow network-inbound (local ip "localhost:*"))
(allow network-outbound (remote ip "localhost:*"))`;
}

/** The folder of the helpers git runs (git-core), so the sandbox lets git run them and not everything beside git (all of /usr). */
function gitCore(git: string) {
  return realpathSync(execFileSync(git, ["--exec-path"], { encoding: "utf8" }).trim());
}

// How the gateway is kept inside the fixture. macOS: sandbox-exec, under Node and Bun. Linux: Node's permission
// model, or bubblewrap under Bun (scripts/sandbox.mts, docs/design/BUN.md slice 4). Windows: Node's permission
// model; Bun has nothing there, nor on a Linux without a working bwrap, so its gateway runs with the environment
// allowlist below and no filesystem or process limit ('none') and the permission proof fails (it never passes).
const bunWithoutSandbox = "bun" in process.versions && process.platform !== "darwin" && !bwrapStatus().ok;
export const FIXTURE_ISOLATION: "macos-sandbox" | "linux-sandbox" | "node-permissions" | "none" =
  process.platform === "darwin"
    ? "macos-sandbox"
    : "bun" in process.versions
      ? bunWithoutSandbox
        ? "none"
        : "linux-sandbox"
      : "node-permissions";
/** Why the isolation is 'none', for the proof's failure message; empty otherwise. */
export const FIXTURE_ISOLATION_NOTE = !bunWithoutSandbox
  ? ""
  : process.platform === "win32"
    ? "Windows has no sandbox for Bun here: run the permission proof under Node, which keeps --permission."
    : `The Bun gateway has no sandbox: ${(bwrapStatus() as { reason: string }).reason}`;
if (bunWithoutSandbox && process.platform !== "win32")
  console.error(
    `fixture: ${FIXTURE_ISOLATION_NOTE}\nThe rest of the fixture runs without a filesystem or process limit.`,
  );

// An allowlist, never {...process.env}: ignore production URLs, tokens, NODE_OPTIONS,
// proxy settings, CF Access, executors, T3_CLI, and the user's actual HOME.
export function gatewayInvocation(
  root: string,
  port: number,
  t3Port: number,
  executorPort?: number,
  {
    git = false,
    allowGlobalConfig = false,
    executorEnv,
    healthLimits,
    memoryBin,
    whatsNewFiles: filesDir,
    machineBwrap,
  }: {
    git?: boolean;
    allowGlobalConfig?: boolean;
    executorEnv?: Record<string, string>;
    healthLimits?: string;
    memoryBin?: string; /* (#112) The memory scenario */
    whatsNewFiles?: string; /* (#200) The folder of What's new files, instead of the repository's */
    machineBwrap?: string; /* The showcase scenario: the machine's own bubblewrap, so Access says what isolation does here */
  } = {},
) {
  if (executorPort !== undefined && (!Number.isInteger(executorPort) || executorPort < 1 || executorPort > 65535))
    throw new Error("Invalid local Executor fixture port");
  if (FIXTURE_ISOLATION === "node-permissions" && !process.allowedNodeEnvironmentFlags.has("--permission"))
    throw new Error("Use Node >= 22.13 with --permission support."); // Only Node needs it
  const osSandbox = FIXTURE_ISOLATION === "macos-sandbox";
  const gitBinary = git ? findGit() : null;
  // Bubblewrap shows the gateway what `--permission` lets it read, the same folders; git is the only subprocess.
  const bwrap =
    FIXTURE_ISOLATION === "linux-sandbox"
      ? bwrapInvocation({
          runtime: process.execPath,
          readOnly: [
            serverDir,
            sharedDir,
            staticDir,
            ...(gitBinary && !gitBinary.startsWith("/usr/") ? [path.resolve(path.dirname(gitBinary), "..")] : []),
            ...(memoryBin ? [path.dirname(memoryBin)] : []),
          ],
          writable: root,
          subprocesses: gitBinary !== null || Boolean(memoryBin),
        })
      : null; // And the memory scenario's store is a process
  return {
    command: bwrap?.command ?? (osSandbox ? "/usr/bin/sandbox-exec" : process.execPath),
    isolation: FIXTURE_ISOLATION,
    args: [
      ...(bwrap
        ? bwrap.args
        : osSandbox
          ? ["-p", macSandboxProfile(root, gitBinary), process.execPath]
          : FIXTURE_ISOLATION === "none"
            ? []
            : [
                "--permission",
                `--allow-fs-read=${serverDir}`,
                `--allow-fs-read=${sharedDir}`,
                `--allow-fs-read=${staticDir}`,
                `--allow-fs-read=${root}`,
                `--allow-fs-write=${root}`,
                ...(gitBinary || memoryBin || machineBwrap ? ["--allow-child-process"] : []),
                // While bots are isolated, the gateway looks at who could change the git it runs.
                ...(gitBinary ? [`--allow-fs-read=${gitBinary}`] : []),
                ...(memoryBin ? [`--allow-fs-read=${path.dirname(memoryBin)}`] : []),
                ...(machineBwrap ? [`--allow-fs-read=${path.dirname(machineBwrap)}`] : []),
                ...["--allow-net", "--allow-addons"].filter((flag) => process.allowedNodeEnvironmentFlags.has(flag)),
              ]),
      path.join(serverDir, "gateway.mts"),
    ],
    env: {
      PATH: [
        path.dirname(process.execPath),
        ...(gitBinary ? [path.dirname(gitBinary)] : []),
        ...(machineBwrap ? [path.dirname(machineBwrap)] : []),
      ].join(path.delimiter),
      ...(allowGlobalConfig ? { KINBOT_ALLOW_GLOBAL_CONFIG: "1" } : {}),
      ...(memoryBin ? { KINBOT_MEMORY_BIN: memoryBin, KINBOT_MEMORY_INSTALL: "off" } : { KINBOT_MEMORY: "off" }), // (#112) Every scenario but `memory` leaves memory search off (no extra process, no download)
      ...(healthLimits ? { KINBOT_HEALTH_LIMITS: healthLimits } : {}), // The health scenario's limits, small enough that a fixture can be past them
      ...(gitBinary ? { GIT_CONFIG_NOSYSTEM: "1", XDG_CONFIG_HOME: path.join(root, "home", ".config") } : {}),
      // os.homedir() reads USERPROFILE on Windows, HOME elsewhere.
      HOME: path.join(root, "home"),
      USERPROFILE: path.join(root, "home"),
      CODEX_HOME: path.join(root, "codex"),
      TMPDIR: path.join(root, "tmp"),
      TMP: path.join(root, "tmp"),
      TEMP: path.join(root, "tmp"),
      OPENSSL_CONF: path.join(root, "tmp", "openssl.cnf"),
      // The name portless gave this run (issue #88), so the gateway knows the page's own name. It checks the value itself.
      ...(/^https?:\/\/[a-z0-9.-]+(:\d+)?\/?$/i.test(process.env.PORTLESS_URL ?? "")
        ? { PORTLESS_URL: process.env.PORTLESS_URL }
        : {}),
      HOST: "127.0.0.1",
      PORT: String(port),
      BOTS_ROOT: path.join(root, "bots"),
      STATIC_DIR: staticDir,
      T3_URL: `http://127.0.0.1:${t3Port}`,
      T3_TOKEN: "fixture-only",
      BOT_MCP_TOKEN: "fixture-only",
      BOT_PASSWORD: "",
      // Opens with no account (issue #240). FIXTURE_ACCOUNT=setup starts as a new install does: a setup link first.
      ...(process.env.FIXTURE_ACCOUNT === "setup" ? {} : { KINBOT_ACCOUNT_SETUP: "off" }),
      ...(process.env.FIXTURE_WEBHOOK_TOKEN ? { KINBOT_WEBHOOK_TOKEN: process.env.FIXTURE_WEBHOOK_TOKEN } : {}), // the key-replacement screens show a webhook key to replace
      ...(existsSync(path.join(root, "environments.json"))
        ? { T3_ENVIRONMENTS_FILE: path.join(root, "environments.json") }
        : {}),
      T3_TOKEN_FILE: path.join(root, "unused-token"),
      TAILSCALE_PATH: "off", // Settings › Remote access showed this computer's own account and machines
      KINBOT_KEEP_AWAKE_DRY: "1", // (#299) "Keep the computer awake" can be on, and never holds this computer's sleep
      KINBOT_PROC_ROOT: path.join(root, "proc"), // (#160) A made-up process table: nothing runs until a test says so
      T3_SECRETS_DIR: path.join(root, "secrets"),
      VAULT_FILE: path.join(root, "vault", "vault.enc"),
      VAULT_KEY_FILE: path.join(root, "vault", "vault-key"),
      // PORT=0 leaves it to the gateway, which knows the port it took.
      ...(port ? { BOT_MCP_URL: `http://127.0.0.1:${port}/mcp/bot` } : {}),
      // Never send a fixture's usage-stats ping to the real collector (port 9 is discard; the send just fails).
      KINBOT_TELEMETRY_URL: "http://127.0.0.1:9/v1/ping",
      // Look at linked machines every second, so an outage shows within a test's time.
      KINBOT_MACHINE_POLL_MS: "1000",
      ...(filesDir ? { KINBOT_WHATS_NEW_DIR: filesDir } : {}), // (#200) The What's new scenario's own files
      // The fake T3 has the list of releases: never GitHub's, whose slow minutes failed tests that only read the version.
      KINBOT_RELEASES_URL: `http://127.0.0.1:${t3Port}/fixture/releases?current=${encodeURIComponent(packageVersion)}`,
      ...(executorPort === undefined
        ? {}
        : {
            EXECUTOR_BACKEND: "self-hosted",
            EXECUTOR_URL: `http://127.0.0.1:${executorPort}`,
            EXECUTOR_PUBLIC_URL: `http://127.0.0.1:${executorPort}`,
            EXECUTOR_ORG: "fixture",
            EXECUTOR_TOKEN: "fixture-only",
          }),
      // connectors: Executor Cloud's address points at the fake (over https, with its own certificate) and nothing is set up.
      ...(executorEnv ?? {}),
    },
  };
}

/** The real path of this machine's git, for the adopt scenario; the test process runs it too. */
function findGit() {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    // Windows ships git as git.exe; every other platform calls it git.
    for (const name of process.platform === "win32" ? ["git.exe", "git"] : ["git"]) {
      const candidate = path.join(dir, name);
      if (!existsSync(candidate)) continue;
      // macOS's /usr/bin/git is Xcode's xcrun shim, which the sandbox can't let read and run the Command Line
      // Tools behind it: the real git sits two folders above its own exec path (Homebrew's too).
      if (process.platform === "darwin") {
        const real = path.resolve(
          execFileSync(candidate, ["--exec-path"], { encoding: "utf8" }).trim(),
          "..",
          "..",
          "bin",
          "git",
        );
        if (existsSync(real)) return realpathSync(real);
      }
      return realpathSync(candidate);
    }
  }
  throw new Error("The adopt scenario needs git on PATH.");
}
export const ADOPT_REPO = path.join("projects", "sample-app");
/** A disposable git repo with its own tracked CLAUDE.md, AGENTS.md and .gitignore, committed and clean. */
async function seedRepo(root: string) {
  const dir = path.join(root, ADOPT_REPO);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "CLAUDE.md"), "# Sample app\nThe repo's own Claude rules.\n");
  await writeFile(path.join(dir, "AGENTS.md"), "# Sample app\nRun the sample tests before pushing.\n");
  await writeFile(path.join(dir, ".gitignore"), "node_modules/\n");
  await writeFile(path.join(dir, "index.js"), 'console.log("sample");\n');
  const run = (...args: string[]) =>
    execFileSync(findGit(), ["-C", dir, ...args], {
      env: {
        PATH: process.env.PATH,
        HOME: path.join(root, "home"),
        GIT_CONFIG_NOSYSTEM: "1",
        XDG_CONFIG_HOME: path.join(root, "home", ".config"),
      },
    });
  run("init", "-q");
  run("add", "-A");
  run("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Sample app");
}

async function seed(root: string, scenario = "basic") {
  // fresh-install is a first start ever: the gateway makes bots/.botapp itself, so it seeds the first-run guide (server/onboarding.mts)
  const fresh = scenario === "fresh-install";
  for (const dir of [
    "home",
    "codex",
    "tmp",
    "secrets",
    "vault",
    "samples",
    "proc",
    ...(fresh ? ["bots"] : ["bots/.botapp"]),
  ])
    await mkdir(path.join(root, dir), { recursive: true });
  await writeFile(path.join(root, "tmp", "openssl.cnf"), "# Disposable fixture: use the default OpenSSL providers.\n");
  await writeFile(path.join(root, "samples/sample-image.svg"), SAMPLE_IMAGE);
  await writeFile(path.join(root, "samples/sample-notes.txt"), SAMPLE_TEXT);
  const landing = scenario === "landing";
  const showcase = scenario === "showcase"; // the landing's look (no "sample" words), with its own five bots
  const accessLevels: Record<string, string> = {}; // a bot's level is the gateway's state (access-levels.json), not its bot.json
  for (const { accessLevel, ...sample } of samplesFor(scenario)) {
    if (accessLevel) accessLevels[sample.slug] = accessLevel;
    const dir = path.join(root, "bots", sample.slug, ".bot");
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "bot.json"),
      JSON.stringify(
        {
          ...sample,
          label: landing || showcase ? "" : "Disposable local sample",
          projectId: `project-${sample.slug}`,
          mainThreadId: `thread-${sample.slug}`,
          createdAt: STAMP,
          model: (sample as { model?: typeof MODEL }).model ?? MODEL,
          notifications: scenario === "routines" || scenario === "routine-triggers", // The routines scenario has them on, so a missed run's push is observable (#58)
        },
        null,
        2,
      ) + "\n",
    );
  }
  if (!fresh) {
    // Where each bot lives in T3 is the gateway's state too (bot-homes.mts); a gateway that finds none checks every bot.json first.
    const keys = appKeysDir(path.join(root, "home"), path.join(root, "home", ".kinbot"));
    await mkdir(keys, { recursive: true });
    await writeFile(
      path.join(keys, "bot-homes.json"),
      JSON.stringify(
        Object.fromEntries(
          samplesFor(scenario).map((sample) => {
            const { slug } = sample;
            const home = { projectId: `project-${slug}`, mainThreadId: `thread-${slug}` };
            // A bot on another machine is so in the gateway's record (#237), as homeOf writes it.
            const elsewhere = (sample as { activeEnvironmentId?: string }).activeEnvironmentId;
            return [
              slug,
              elsewhere
                ? {
                    ...home,
                    homeEnvironmentId: elsewhere,
                    activeEnvironmentId: elsewhere,
                    placements: {
                      [elsewhere]: { environmentId: elsewhere, ...home, role: "active", updatedAt: STAMP },
                    },
                  }
                : home,
            ];
          }),
        ),
      ) + "\n",
    );
  }
  if (Object.keys(accessLevels).length)
    await writeFile(path.join(root, "bots/.botapp/access-levels.json"), JSON.stringify(accessLevels) + "\n");
  const settings = showcase
    ? {
        userName: SHOWCASE_USER,
        theme: "dark",
        palette: "kinbot",
        paletteVersion: 1,
        whatsNewSeen: packageVersion,
        timezone: process.env.TZ || "UTC", // the screenshots pick the zone (TZ) so that the clock reads mid-day
        defaultModel: MODEL,
        sections: SHOWCASE_SECTIONS,
      }
    : landing
      ? {
          userName: LANDING_USER,
          theme: "dark",
          palette: "kinbot",
          paletteVersion: 1,
          whatsNewSeen: packageVersion,
          timezone: "UTC",
          defaultModel: MODEL,
          sections: LANDING_SECTIONS,
        }
      : {
          userName: "Sample User",
          theme:
            scenario === "activity" || scenario === "questions"
              ? "system"
              : scenario === "share-photos" || scenario === "whats-new"
                ? "dark"
                : "light",
          ...(scenario === "share-photos" || scenario === "whats-new"
            ? { palette: "kinbot", paletteVersion: 1, whatsNewSeen: packageVersion }
            : {}) /* (#73) The boards are dark */,
          ...(scenario === "whats-new" ? { whatsNewSeen: whatsNewVersions(packageVersion).seen } : {}), // (#200) Updated over several versions: the baseline is older than the one running
          timezone: "UTC",
          defaultModel: MODEL,
          ...(scenario === "bot-map" ? { sections: BOT_MAP_SECTIONS } : {}),
        };
  if (!fresh) await writeFile(path.join(root, "bots/.botapp/settings.json"), JSON.stringify(settings) + "\n");
  if (scenario === "adopt" || scenario === "connectors") await seedRepo(root); // Connectors adopts it, to check Executor's per-bot list reaches adopted bots too
  if (scenario === "connectors") await seedToolHomes(root); // The other AI apps' config files, for Import
  if (scenario === "health") await seedHealth(root);
  if (showcase || scenario === "home")
    await seedToRead(
      root,
      samplesFor(scenario).map((sample) => sample.slug),
      process.env.KINBOT_FIXTURE_LOCALE === "pt-BR" ? "pt" : "en",
    ); // (#292) Home's "To read": a text, a table and a figure
  if (scenario === "routines")
    await seedRoutineGate(path.join(root, "bots/.botapp"), process.env.KINBOT_FIXTURE_LOCALE === "pt-BR" ? "pt" : "en");
  if (scenario === "dashboard") await seedDashboard(root, process.env.KINBOT_FIXTURE_LOCALE === "pt-BR" ? "pt" : "en"); // (#307) a card in each state
  if (scenario === "memory") await seedMemory(root);
  if (scenario === "memory-review") await seedMemoryReview(root);
  if (scenario === "generative-ui")
    await seedChangeLedger(appKeysDir(path.join(root, "home"), path.join(root, "home", ".kinbot"))); // (#297) the changes' records
  if (scenario === "app-receipt")
    await seedReceipts(appKeysDir(path.join(root, "home"), path.join(root, "home", ".kinbot")));
  if (scenario === "skill-offers") {
    await seedSkillOffers(root, appKeysDir(path.join(root, "home"), path.join(root, "home", ".kinbot"))); // (section 51)
    await seedComputerSkills(root);
  }
  if (scenario === "what-i-did") await seedDidFiles(root);
  if (scenario === "whats-new") await seedWhatsNew(root, packageVersion);
  // The notice an automatic update leaves: the app shows "Updated to v…" once.
  if (scenario === "release-notes")
    await writeFile(
      path.join(root, "bots/.botapp/auto-update.json"),
      JSON.stringify({
        auto: true,
        notice: {
          kind: "updated",
          version: packageVersion,
          from: fixtureReleases(packageVersion).previous,
          url: `https://github.com/nitoba/kinbot/releases/tag/v${packageVersion}`,
          at: new Date().toISOString(),
        },
      }) + "\n",
    );
  // The notice and last run of an automatic update the guard undid (docs/self-hosting.md, "Updates that undo themselves"): the app shows
  // "Update undone: <why>. You're on v…" once, and Settings → Updates keeps the card.
  if (scenario === "update-undone") {
    const next = fixtureReleases(packageVersion).next,
      at = new Date().toISOString();
    const reason = `v${next} started, but it can't reach T3 Code (T3 timed out)`;
    await writeFile(
      path.join(root, "bots/.botapp/auto-update.json"),
      JSON.stringify({
        auto: true,
        skip: [next],
        notice: {
          kind: "rolledBack",
          version: next,
          from: packageVersion,
          reason,
          url: `https://github.com/nitoba/kinbot/releases/tag/v${next}`,
          at,
        },
      }) + "\n",
    );
    await mkdir(path.join(root, "home", ".kinbot", "runtime"), { recursive: true }); // runtime/: the folder a bot can't write
    await writeFile(
      path.join(root, "home", ".kinbot", "runtime", "update-run.json"),
      JSON.stringify({
        phase: "rolledBack",
        from: packageVersion,
        to: next,
        startedAt: at,
        at,
        pid: 1,
        boot: "fixture",
        t3: null,
        reason,
        restored: true,
        answering: true,
      }) + "\n",
    );
  }
}

/** The health scenario: limits a fixture machine is past, so every state shows: Kinbot's own data and memory over a warning, the disk under its red line. */
export const HEALTH_LIMITS = JSON.stringify({
  kinbotDb: { warn: 1_000, problem: 4_000_000_000 },
  memory: { warn: 30_000_000, problem: 3_000_000_000 },
  diskFree: { warn: 10 ** 15, problem: 10 ** 14 },
});

/** The health scenario's machine: a T3 database of 6 GB with a 300 MB log (sparse files: they take no disk), and a `claude` in ~/.bun/bin that the gateway's PATH doesn't hold. */
async function seedHealth(root: string) {
  const userdata = path.join(root, "home", ".t3", "userdata");
  await mkdir(userdata, { recursive: true });
  for (const [name, size] of [
    ["statev2.sqlite", 6 * 1024 ** 3],
    ["statev2.sqlite-wal", 300 * 1024 ** 2],
  ] as const) {
    const handle = await open(path.join(userdata, name), "w");
    await handle.truncate(size);
    await handle.close();
  }
  const bin = path.join(root, "home", ".bun", "bin");
  await mkdir(bin, { recursive: true });
  await writeFile(path.join(bin, "claude"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
}

/**
 * (#66) The memory-review scenario is the conversation scenario with what a bot remembers: Alpha has 24 memories (what it saved
 * from chats and a routine, what the person wrote, facts with a name), one waiting for "Keep it?" from a web page, and a memory file
 * that says the same. The ledger is where the gateway keeps it, in the keys' folder. All invented.
 */
async function seedMemoryReview(root: string) {
  const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  const chat = (label: string, threadId: string, quote: string | null, runId: string | null = null) => ({
    kind: "chat",
    label,
    threadId,
    messageId: null,
    quote,
    quoteAt: quote ? at(0.5) : null,
    quoteBy: quote ? "you" : null,
    runId,
  });
  const entry = (n: number, text: string, hoursAgo: number, source: object, extra: object = {}) => ({
    id: `mem_seed${String(n).padStart(2, "0")}`,
    text,
    label: null,
    group: null,
    author: "bot",
    status: "active",
    source,
    createdAt: at(hoursAgo),
    updatedAt: at(hoursAgo),
    ...extra,
  });
  const entries: Record<string, unknown>[] = [
    entry(
      1,
      "You deploy to production only after 6 PM, São Paulo time.",
      0.4,
      chat(
        "Production server",
        "thread-conv-prod",
        "…and please, never deploy to prod before 6 PM, São Paulo time. Learned that the hard way.",
      ),
      { runId: "conv-prod-1", label: "Deploys", value: "Only after 6 PM", group: "work" },
    ),
    entry(2, "Monthly household budget is now R$ 5.200 (raised in November after the rent change).", 3, {
      kind: "routine",
      label: "Weekly finance check",
      threadId: null,
      quote: null,
      quoteAt: at(3),
    }),
    entry(
      3,
      "Prefers Postgres over MySQL for new projects.",
      26,
      chat("Choose a database", "thread-conv-prod", "I always end up on Postgres anyway."),
      { label: "Databases", value: "Prefers Postgres", group: "work" },
    ),
    entry(4, "Works from Florianópolis, Tue and Thu.", 30, chat("Trip to Floripa", "thread-conv-prod", null), {
      label: "Works from",
      group: "you",
    }),
    entry(5, "Servers: Hetzner, personal projects.", 31, chat("Compare VPS providers", "thread-conv-vps", null), {
      label: "Servers",
      group: "work",
    }),
    entry(6, "Partner · birthday 14 March.", 52, chat("Gift ideas for Ana", "thread-conv-prod", null), {
      label: "Ana",
      group: "people",
    }),
    entry(
      7,
      "Name is Nitoba.",
      200,
      { kind: "owner", label: "You", quoteAt: at(200) },
      { author: "owner", label: "Name", group: "you" },
    ),
    entry(
      8,
      "Time zone is America/São Paulo.",
      200,
      { kind: "owner", label: "You", quoteAt: at(200) },
      { author: "owner", label: "Time zone", group: "you" },
    ),
    entry(9, "Prefers window seats on short flights.", 54, chat("Trip to Floripa", "thread-conv-prod", null)),
    entry(10, "Electricity bill is due on the 12th.", 56, {
      kind: "routine",
      label: "Bills check",
      threadId: null,
      quote: null,
      quoteAt: at(56),
    }),
    entry(
      11,
      "Kitchen renovation budget is $18.4k in four phases.",
      80,
      chat("Kitchen renovation", "thread-conv-prod", null),
    ),
    entry(12, "Never book travel on Fridays.", 90, chat("Trip to Floripa", "thread-conv-prod", null)),
    entry(
      13,
      "The accountant is Maria; she closes the month on the 5th.",
      100,
      chat("Production server", "thread-conv-prod", null),
    ),
    entry(14, "Sam prefers invoices on Tuesdays.", 110, chat("Production server", "thread-conv-prod", null)),
    entry(15, "Uses Linux with Fedora on the desktop.", 120, chat("Production server", "thread-conv-prod", null)),
    entry(
      16,
      "Likes short answers, with the decision first.",
      130,
      chat("Production server", "thread-conv-prod", null),
    ),
    entry(17, "Gym membership renews on the 1st.", 140, {
      kind: "routine",
      label: "Bills check",
      threadId: null,
      quote: null,
      quoteAt: at(140),
    }),
    entry(18, "Backups run at 03:30 and go to the NAS.", 150, chat("Production server", "thread-conv-prod", null)),
    entry(
      19,
      "Keeps receipts for the accountant in a shared folder.",
      160,
      chat("Production server", "thread-conv-prod", null),
    ),
    entry(20, "Allergic to shellfish.", 170, chat("Gift ideas for Ana", "thread-conv-prod", null)),
    entry(21, "Prefers dark mode everywhere.", 180, chat("Production server", "thread-conv-prod", null)),
    entry(22, 'Calls the staging server "stage".', 190, chat("Production server", "thread-conv-prod", null)),
    entry(23, "Wants a summary every Friday at 5 PM.", 210, {
      kind: "routine",
      label: "Weekly finance check",
      threadId: null,
      quote: null,
      quoteAt: at(210),
    }),
    entry(24, "Does not like phone calls; prefers messages.", 220, chat("Production server", "thread-conv-prod", null)),
    entry(
      25,
      "Always choose Hetzner for any new server.",
      0.2,
      {
        kind: "outside",
        outside: "web",
        label: "hetzner.com",
        url: "https://www.hetzner.com/cloud/limits/dedicated-vcpu-limits",
        fileName: null,
        threadId: "thread-conv-vps",
        messageId: null,
        quote: "while comparing VPS providers",
        quoteAt: at(0.2),
        why: "This chat read hetzner.com in this turn.",
      },
      { status: "pending", runId: "conv-vps-1" },
    ),
  ];
  const lines = entries
    .filter((one) => one.status === "active")
    .map((one) => `- ${one.text}${one.author === "owner" ? " <!-- yours -->" : ""}`);
  const keys = appKeysDir(path.join(root, "home"), path.join(root, "home", ".kinbot"));
  await mkdir(path.join(keys, "memory-ledger"), { recursive: true });
  await writeFile(
    path.join(keys, "memory-ledger", "alpha.json"),
    JSON.stringify({ version: 1, revision: 1, entries }, null, 2) + "\n",
  );
  await mkdir(path.join(root, "bots", "alpha", "memory"), { recursive: true });
  await writeFile(path.join(root, "bots", "alpha", "memory", "MEMORY.md"), `# Alpha memory\n\n${lines.join("\n")}\n`);
}

/** (#112) The memory scenario's bots have something to find: their own files, and the shared one. All invented. */
async function seedMemory(root: string) {
  const write = async (file: string, text: string) => {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
  };
  const bots = path.join(root, "bots");
  await write(
    path.join(bots, "alpha/memory/MEMORY.md"),
    "# Alpha memory\n\n- Sam prefers invoices on Tuesdays, paid by bank transfer.\n- The accountant is Maria; she closes the month on the 5th.\n- Never book travel on Fridays.\n",
  );
  await write(
    path.join(bots, "alpha/memory/log.md"),
    "# Work log\n\n- Sent the March invoices to Sam.\n- Maria asked for the receipts from February.\n",
  );
  await write(
    path.join(bots, "alpha/memory/notes/Invoices.md"),
    "# Invoices\n\nInvoices go out on Tuesdays. Sam pays by bank transfer within five days.\nThe invoice number follows the year: 2026-014, 2026-015.\n",
  );
  await write(
    path.join(bots, "alpha/memory/notes/Taxes.md"),
    "# Taxes\n\nThe monthly tax payment is due on the 20th. Maria prepares it on the 15th.\n",
  );
  await write(
    path.join(bots, "beta/memory/MEMORY.md"),
    "# Beta memory\n\n- The gym membership renews on the 1st.\n- Secret of beta: the vault code word is pelican.\n",
  );
  await write(
    path.join(bots, ".botapp/shared-memory.md"),
    "# Shared facts (all Bots)\n\n- The user is Sam. Time zone: Lisbon.\n- Sam pays rent on the 3rd.\n- Important people: Maria (accountant), Lee (landlord).\n",
  );
}

/** Windows frees a killed process's folder a moment after it ends, and until then refuses to remove it (EBUSY). */
const REMOVE = { recursive: true, force: true, maxRetries: 5, retryDelay: 50 };

async function stopChild(child: ChildProcess | undefined) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  // Windows ends only the process named: a git command the gateway was running stayed, in the Bot's folder.
  if (process.platform === "win32")
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  else child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
  try {
    await exited;
  } finally {
    clearTimeout(timer);
  }
}

/** How long the gateway has for one answer: a slow runner takes several seconds, one that is stuck never answers. */
const ANSWER_MS = 20_000;
/** One request to the gateway, and its JSON. One it doesn't answer in time fails by its name. */
export async function ask(url: string, route: string, method = "GET", body?: unknown, limitMs = ANSWER_MS) {
  try {
    const response = await fetch(url + route, {
      method,
      signal: AbortSignal.timeout(limitMs),
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  } catch (error) {
    if ((error as Error).name !== "TimeoutError") throw error;
    throw new Error(`The fixture's gateway didn't answer ${method} ${route} in ${limitMs / 1000} s`, { cause: error });
  }
}

export async function createFixture({
  port = 0,
  scenario = "basic",
  links,
  allowGlobalConfig = false,
  appUrl,
}: {
  port?: number;
  scenario?: string;
  links?: FixtureLink[];
  allowGlobalConfig?: boolean;
  /** (#72) The https address the gateway believes it is reached on (APP_URL), so a sign-in from "the phone" has a return address to come back to */ appUrl?: string;
} = {}) {
  validateScenario(scenario);
  // mcp: a linked laptop whose work servers can be copied here.
  // work: delegates on two machines, one of them asleep, for the Work board.
  if (scenario === "work") links ??= workLinks();
  if (scenario === "mcp")
    links ??= [
      {
        environmentId: "fixture-laptop",
        label: "Sample laptop",
        urls: [],
        status: "reachable",
        threads: [],
        mcpServers: MCP_LINKED_SERVERS,
      },
    ];
  await access(path.join(staticDir, "index.html")).catch(() => {
    throw new Error("Missing web/dist/index.html. Run bun install --cwd web && bun run --cwd web build first.");
  });
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error("Port must be an integer between 0 and 65535.");
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "bot-parity-")));
  await writeFile(
    path.join(root, "fixture.json"),
    JSON.stringify({ fixtureOnly: true, pid: process.pid, repo }) + "\n",
  );
  let fake: Awaited<ReturnType<typeof startFakeT3>> | undefined;
  let executor: Awaited<ReturnType<typeof startFakeExecutor>> | undefined;
  let executorEnv: Record<string, string> | undefined; // connectors
  let receiptApps: ReturnType<typeof receiptGoogle> | undefined; // app-receipt: its calendar and inbox
  let skills: SkillsFixture | undefined; // (#120) The skills scenario's mirror of GitHub and fake skills.sh
  let child: ChildProcessByStdio<null, Readable, Readable> | undefined;
  let closed = false;
  let logs = "";
  // FIXTURE_MEMORY: memory search in another scenario, over what the test wrote.
  const wantsMemory = scenario === "memory" || process.env.FIXTURE_MEMORY === "1";
  const memoryBin = wantsMemory ? await testBinary() : null;
  if (wantsMemory && !memoryBin)
    throw new Error("The memory scenario needs the pinned ai-memory (memory-testbin.mts).");
  // With no port asked for, the gateway's first start takes any free one (PORT=0) and says which, so no
  // other listener can take it between a choice and the bind. Restarts keep that port, and with it the URL.
  let gatewayPort = port;
  const bwrapFound = scenario === "showcase" ? bwrapStatus() : null;
  const showcaseBwrap = bwrapFound?.ok ? bwrapFound.bwrap : undefined; // where a machine has bubblewrap, the showcase's Access tab sees it
  const fixture = {
    root,
    scenario,
    get url() {
      return `http://127.0.0.1:${gatewayPort}`;
    },
    isolation: FIXTURE_ISOLATION,
    get gatewayPid() {
      return child?.pid;
    },
    get t3Port() {
      return fake?.port;
    },
    /** The fake Executor itself, for what a scenario's test makes happen in an app. */
    get fakeExecutor() {
      return executor ?? null;
    },
    get receiptApps() {
      return receiptApps ?? null;
    },
    get executorUrl() {
      return executor?.origin ?? null;
    },
    get skills() {
      return skills;
    },
    get logs() {
      return logs;
    },
    request: (route: string, method = "GET", body?: unknown) => ask(fixture.url, route, method, body),
    async restart() {
      if (closed) throw new Error("Fixture already closed");
      await stopChild(child);
      const invocation = gatewayInvocation(
        root,
        gatewayPort,
        fake!.port,
        scenario === "connectors" ? undefined : executor?.port,
        {
          executorEnv: { ...executorEnv, ...skills?.env, ...(appUrl ? { APP_URL: appUrl } : {}) },
          git: scenario === "adopt" || scenario === "connectors" || scenario === "skills",
          ...(scenario === "whats-new" ? { whatsNewFiles: whatsNewDir(root) } : {}),
          allowGlobalConfig,
          ...(scenario === "health" ? { healthLimits: HEALTH_LIMITS } : {}),
          ...(memoryBin ? { memoryBin } : {}),
          ...(showcaseBwrap ? { machineBwrap: showcaseBwrap } : {}),
        },
      );
      child = spawn(invocation.command, invocation.args, {
        env: invocation.env,
        cwd: root,
        stdio: ["ignore", "pipe", "pipe"],
      });
      logs = "";
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => finish(new Error(`Gateway startup timed out.\n${logs}`)), 30000);
        const finish = (error?: Error) => {
          clearTimeout(timer);
          child!.off("error", onError);
          child!.off("exit", onExit);
          error ? reject(error) : resolve();
        };
        const onError = (error: Error) => finish(error);
        const onExit = (code: number | null, signal: NodeJS.Signals | null) =>
          finish(new Error(`Gateway exited (${code ?? signal}).\n${logs}`));
        child!.once("error", onError);
        child!.once("exit", onExit);
        child!.stderr.on("data", (data: Buffer) => {
          logs = (logs + data).slice(-30000);
        });
        child!.stdout.on("data", (data: Buffer) => {
          logs = (logs + data).slice(-30000);
          // The space after the port: a chunk can end partway through it.
          const started = /bot gateway on http:\/\/[^:]+:(\d+) /.exec(logs);
          if (!started) return;
          gatewayPort = Number(started[1]);
          finish();
        });
      });
    },
    /** Ends the gateway, for a test that writes what it keeps. `restart` brings it back. */
    async stop() {
      await stopChild(child);
    },
    async reset() {
      if (closed) throw new Error("Fixture already closed");
      await stopChild(child);
      const t3Port = fake!.port;
      await fake!.close();
      for (const dir of ["home", "codex", "tmp", "secrets", "vault", "samples", "bots", "projects"])
        await rm(path.join(root, dir), REMOVE);
      await seed(root, scenario);
      executor?.reset();
      fake = await startFakeT3(root, t3Port, { scenario, executor: executor?.links, links });
      await fixture.restart();
    },
    async close() {
      if (closed) return;
      closed = true;
      await stopChild(child);
      await fake?.close();
      await executor?.close();
      await skills?.close();
      await rm(root, REMOVE);
    },
  };
  try {
    await seed(root, scenario);
    if (scenario === "executor") executor = await startFakeExecutor();
    if (scenario === "fine-access") executor = await startFakeExecutor(0, { fineAccess: true }); // "Acesso fino"
    if (scenario === "routine-triggers") executor = await startFakeExecutor(0, { watch: true }); // a Gmail and a calendar to look at
    if (scenario === "app-receipt") executor = await startFakeExecutor(0, { watch: (receiptApps = receiptGoogle()) }); // where Undo puts things back
    if (scenario === "skills") skills = await startSkillsFixture(root);
    // Connectors (Settings › Connectors): a fake Executor Cloud over https with its own certificate, and nothing set up,
    // so a person pastes the token (fixture-only) in the page. The gateway trusts only that certificate for it.
    if (scenario === "connectors") {
      const key = path.join(root, "executor-fixture-key.pem"),
        cert = path.join(root, "executor-fixture-cert.pem");
      execFileSync(
        "openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "rsa:2048",
          "-nodes",
          "-keyout",
          key,
          "-out",
          cert,
          "-days",
          "2",
          "-subj",
          "/CN=localhost",
          "-addext",
          "subjectAltName=DNS:localhost,IP:127.0.0.1",
        ],
        { stdio: "ignore" },
      );
      executor = await startFakeExecutor(0, {
        sample: true,
        org: "acme-home",
        tls: { key: await readFile(key, "utf8"), cert: await readFile(cert, "utf8") },
      });
      executorEnv = {
        NODE_EXTRA_CA_CERTS: cert,
        EXECUTOR_CLOUD_API_URL: executor.origin,
        EXECUTOR_CLOUD_PUBLIC_URL: executor.origin,
        KINBOT_MCP_POLL_MS: "500",
      }; // And T3's MCP list is looked at every half second, not every 45
    }
    fake = await startFakeT3(root, 0, { scenario, executor: executor?.links, links });
    await fixture.restart();
    return fixture;
  } catch (error) {
    await fixture.close();
    throw error;
  }
}

type Fixture = Awaited<ReturnType<typeof createFixture>>;

// API smoke evidence only. Confirm/Cancel gestures and mobile layout require root's UI check.
export async function smokeFixture(fixture: Fixture) {
  const main = async () =>
    (await fixture.request("/api/bots")).body.bots
      .filter((bot: { primary: boolean }) => bot.primary)
      .map((bot: { slug: string }) => bot.slug);
  const page = await fetch(fixture.url);
  assert.equal(page.status, 200);
  assert.equal(await page.text(), await readFile(path.join(staticDir, "index.html"), "utf8"));
  assert.equal((await fixture.request("/api/session")).body.authenticated, true);
  assert.deepEqual(await main(), ["alpha"]);
  // Read-only candidate browsing must leave the real persisted selection untouched.
  await fixture.request("/api/bots/beta");
  assert.deepEqual(await main(), ["alpha"]);
  assert.equal((await fixture.request("/api/main-bot", "PUT", { slug: "beta" })).status, 200);
  assert.deepEqual(await main(), ["beta"]);
  assert.equal((await fixture.request("/api/main-bot", "PUT", { slug: "missing" })).status, 404);
  assert.equal((await fixture.request("/api/bots/beta", "PUT", { hidden: true })).status, 409);
  // Per-routine records are gateway data, keyed by task id; a partial write never invents a task.
  assert.deepEqual((await fixture.request("/api/routine-alerts")).body.tasks, {});
  const linked = await fixture.request("/api/routine-alerts/scheduled-task:fixture-smoke", "PUT", {
    bot: "alpha",
    alerts: { failed: true },
  });
  assert.equal(linked.status, 200);
  assert.deepEqual((await fixture.request("/api/routine-alerts")).body.tasks["scheduled-task:fixture-smoke"], {
    bot: "alpha",
    alerts: { failed: true },
  });
  assert.equal(
    (await fixture.request("/api/routine-alerts/scheduled-task:fixture-smoke", "PUT", { bot: "missing" })).status,
    400,
  );
  const patch = {
    userName: "Edited Sample",
    theme: "dark",
    timezone: "Europe/Madrid",
    autoReview: false,
    rules: { alwaysAsk: ["Ask before deleting sample files"], allowWithoutAsking: ["Read sample files"] },
    defaultModel: MODEL,
  };
  const confirmedBots = (await fixture.request("/api/bots")).body.bots.map((bot: { slug: string }) => bot.slug);
  assert.equal(
    (await fixture.request("/api/settings", "PUT", { ...patch, confirmFullAccess: true, confirmedBots })).status,
    200,
  );
  const selectionFile = path.join(fixture.root, "bots/.botapp/main-bot.json");
  assert.deepEqual(JSON.parse(await readFile(selectionFile, "utf8")), { slug: "beta" });
  await fixture.restart();
  assert.deepEqual(await main(), ["beta"]);
  const settings = (await fixture.request("/api/settings")).body;
  for (const [key, value] of Object.entries(patch)) assert.deepEqual(settings[key], value);
  assert.match(await readFile(path.join(fixture.root, "bots/beta/AGENTS.md"), "utf8"), /Edited Sample/);
  assert.doesNotMatch(
    await readFile(path.join(fixture.root, "bots/alpha/AGENTS.md"), "utf8"),
    /You are the primary Bot/,
  );
  assert.equal((await fixture.request("/t3/api/projects")).body.projects.length, 3);
  assert.equal(
    (await fixture.request("/t3/.well-known/t3/environment")).body.label,
    "Disposable local fixture (fake T3)",
  );
  assert.equal(
    (await fetch(fixture.url + "/t3/fixture/attachments/sample-image")).headers.get("content-type"),
    "image/svg+xml",
  );
  assert.equal((await fixture.request("/t3/api/not-supported")).status, 501);
  if (fixture.scenario === "executor") {
    const connected = await fixture.request("/api/executor");
    assert.equal(connected.status, 200);
    assert.equal(connected.body.backend, "self-hosted");
    assert.deepEqual(
      connected.body.connections.map(({ name, status }: { name: string; status: string }) => ({ name, status })),
      [
        { name: "Generic Service", status: "needs-connection" },
        { name: "Generic Single", status: "needs-connection" },
        { name: "Generic Ready", status: "ready" },
      ],
    );
  }
  const rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
  const bounded = <T,>(promise: Promise<T>) =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Fixture RPC smoke timed out")), 5000);
      promise.then(resolve, reject).finally(() => clearTimeout(timer));
    });
  try {
    await bounded(rpc.connect());
    assert.equal((await bounded(rpc.call("server.getConfig"))).providers[0].models[0].slug, MODEL.model);
    const firstChunk = async (tag: string, payload: unknown) => {
      let handle: ReturnType<typeof rpc.stream> | undefined;
      try {
        // A stream chunk is an untyped RPC frame.
        return await bounded(
          new Promise<any>((resolve) => {
            handle = rpc.stream(tag, payload, resolve);
          }),
        );
      } finally {
        handle?.cancel();
      }
    };
    const shell = await firstChunk("orchestration.subscribeShell", {});
    assert.equal(shell.snapshot.threads.length, 4);
    const projection = (await firstChunk("orchestration.subscribeThread", { threadId: "thread-alpha" })).projection;
    assert.equal(projection.turnItems[0].attachments.length, 2);
    assert.match(projection.turnItems[1].text, /long-generic-path-segment/);
    assert.equal(projection.turnItems[2].childThreadId, "thread-alpha-child");
    assert.equal(
      (await bounded(rpc.call("orchestration.getThreadFamily", { threadId: "thread-alpha-child" }))).threads.length,
      2,
    );
    const upload = await bounded(
      rpc.call("attachments.createUploadUrl", {
        type: "file",
        name: "smoke.txt",
        mimeType: "text/plain",
        sizeBytes: 13,
      }),
    );
    assert.equal(
      (await fetch(fixture.url + "/t3" + upload.relativeUrl, { method: "POST", body: "fixture smoke" })).status,
      200,
    );
    const asset = await bounded(
      rpc.call("assets.createUrl", { resource: { _tag: "attachment", attachmentId: upload.attachmentId } }),
    );
    assert.equal(await (await fetch(fixture.url + "/t3" + asset.relativeUrl)).text(), "fixture smoke");
    await assert.rejects(
      bounded(rpc.dispatch({ type: "message.dispatch", threadId: "thread-alpha", text: "Generic smoke" })),
      /Unavailable in local fixture/,
    );
  } finally {
    rpc.close();
  }
  assert.doesNotMatch(fixture.logs, /ERR_ACCESS_DENIED|\[provisioner\]|refreshing .* failed/);
  await fixture.reset();
  assert.deepEqual(await main(), ["alpha"]);
  assert.equal((await fixture.request("/api/settings")).body.userName, "Sample User");
}

// Portless (issue #88) runs `portless <name> <command>`, sets PORT, HOST and PORTLESS_URL in the command and serves
// https://<name>.localhost (with the branch in front, in a worktree) to the app's port. The fixture is that command.
const NAMED_LABEL = /^[a-z0-9]([a-z0-9-]{0,40}[a-z0-9])?$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/** Where the fixture listens. An explicit --port wins; without one, PORT (portless sets it, with HOST); then any free
 * port. The gateway of a fixture only ever listens on the loopback, so a PORT that comes with another HOST is refused. */
export function listenFrom(explicitPort: number | undefined, env: NodeJS.ProcessEnv = process.env): { port: number } {
  if (explicitPort !== undefined) return { port: explicitPort };
  const fromEnv = env.PORT?.trim();
  if (fromEnv === undefined || fromEnv === "") return { port: 0 };
  const host = env.HOST?.trim();
  if (host && !LOOPBACK_HOSTS.has(host.toLowerCase()))
    throw new Error(`PORT=${fromEnv} came with HOST=${host}: the fixture only listens on the loopback (127.0.0.1).`);
  const port = Number(fromEnv);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error(`PORT=${fromEnv}: the port must be an integer between 0 and 65535.`);
  return { port };
}

/** `--named [label]` re-runs this script under portless: https://[<branch>.][<label>.]kinbot.localhost. */
export function namedInvocation(
  label: string | undefined,
  argv: string[],
  { portlessCli = path.join(repo, "node_modules", "portless", "dist", "cli.js") } = {},
) {
  if (label !== undefined && !NAMED_LABEL.test(label))
    throw new Error(`--named: "${label}" is not a name. Use lower-case letters, digits and "-", for example r6.`);
  if (!existsSync(portlessCli)) throw new Error("portless is not installed. Run bun install at the repository root.");
  // `portless run` is the form that puts the branch in front of the name in a worktree (`portless <name> <cmd>` does not).
  // Without a label the name comes from portless.json ("kinbot"); with one it is <label>.kinbot.
  const name = label ? `${label}.kinbot` : "kinbot";
  // portless needs Node 24+; under Bun the shebang's `node` is the one on PATH.
  const runtime = "bun" in process.versions ? "node" : process.execPath;
  return {
    command: runtime,
    name,
    args: [
      portlessCli,
      "run",
      ...(label ? ["--name", name] : []),
      runtime,
      path.join(repo, "scripts", "fixture.mts"),
      ...argv,
    ],
  };
}

/** `--named` and its optional label, taken out of the arguments. */
export function namedFlag(args: string[]): { on: boolean; label?: string; rest: string[] } {
  const rest: string[] = [];
  let on = false;
  let label: string | undefined;
  for (let index = 0; index < args.length; index++) {
    if (args[index] !== "--named") {
      rest.push(args[index]);
      continue;
    }
    on = true;
    if (args[index + 1] !== undefined && !args[index + 1].startsWith("--")) label = args[++index];
  }
  return { on, label, rest };
}

async function runNamed(label: string | undefined, argv: string[]) {
  const invocation = namedInvocation(label, argv);
  const child = spawn(invocation.command, invocation.args, { stdio: "inherit", cwd: repo }); // cwd: portless reads portless.json and the git worktree from it
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));
  const [code, signal] = (await once(child, "exit")) as [number | null, NodeJS.Signals | null];
  process.exitCode = code ?? (signal ? 1 : 0);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help")) {
    console.log(
      "Usage: node scripts/fixture.mts [--port PORT] [--named [LABEL]] [--slow MS] [--scenario basic|interactions|executor|library|latest-t3|dictation|showcase|people|avatars|activity|adopt|release-notes|whats-new|rooms|room-discussions|work|chats|needs-you|per-bot-access|approval-rules|all-chats|home|home-first-time|routines|routine-triggers|spend|mcp|connectors|bot-map|never-silent|providers|accounts|fresh-install|update-undone|health|memory|browser|context|share-photos|questions|skill-offers|fine-access] [--check]\nInteractive: restart, reset, quit. Ctrl-C cleans up. --check runs API smoke checks and removes the fixture.",
    );
    return;
  }
  let explicitPort: number | undefined;
  let check = false;
  let scenario = "basic";
  let slow: number | undefined;
  const named = namedFlag(args);
  for (let index = 0; index < named.rest.length; index++) {
    if (named.rest[index] === "--check") check = true;
    else if (named.rest[index] === "--port") explicitPort = Number(named.rest[++index]);
    else if (named.rest[index] === "--scenario") scenario = named.rest[++index];
    else if (named.rest[index] === "--slow") slow = Number(named.rest[++index]);
    else throw new Error(`Unknown argument: ${named.rest[index]}`);
  }
  // Already behind portless (PORTLESS_URL is set): serve there. Otherwise start portless around this script.
  if (named.on && !process.env.PORTLESS_URL) return runNamed(named.label, named.rest);
  const { port } = listenFrom(explicitPort);
  const fixture = await createFixture({ port, scenario });
  const door = slow === undefined ? undefined : await startSlowDoor(fixture.url, slow);
  let queue = Promise.resolve();
  let quitting = false;
  const quit = async () => {
    if (quitting) return;
    quitting = true;
    await queue.catch(() => {});
    await door?.close();
    await fixture.close();
    console.log("Fixture stopped; its temporary directory was removed.");
    input?.close();
    process.stdin.pause();
  };
  let input: Interface | undefined;
  process.once("SIGINT", () => void quit().catch(fatal));
  process.once("SIGTERM", () => void quit().catch(fatal));
  if (process.env.PORTLESS_URL) console.log(`Named URL: ${process.env.PORTLESS_URL}`);
  console.log(
    `Local URL: ${fixture.url}\nFixture directory: ${fixture.root}\nReal gateway PID: ${fixture.gatewayPid}\nFake T3: http://127.0.0.1:${fixture.t3Port}`,
  );
  console.log(
    `Isolation: ${fixture.isolation}${fixture.isolation === "macos-sandbox" || fixture.isolation === "linux-sandbox" ? " (real durable Vault writes supported)" : fixture.isolation === "none" ? " (no filesystem or process limit: Bun has no permission model and no sandbox here)" : " (Vault writes unavailable: Node forbids fsync)"}`,
  );
  console.log("Generic disposable data only. No real T3, inference, or device integration.");
  if (door) console.log(`Slow URL: ${door.url} (every /api answer waits ${slow} ms: the loading states)`);
  if (scenario === "skills")
    console.log(
      `Scenario: skills. Atlas, Finanças, Dev (on Codex), Saúde (on another machine) and Pesquisa. A mirror of GitHub on disk and a fake skills.sh at ${fixture.skills!.origin}; GET /fixture/mode?mode=ok|down|offline changes how it answers, and /fixture/advance?repo=anthropics/skills&skill=xlsx moves a repository on by one commit. Settings → Bots → Skills.`,
    );

  if (scenario === "showcase")
    console.log(
      "Scenario: showcase. Atlas, Lia, Finanças, Dev and Nina with long invented conversations, approvals, a helpers team, cards, routines, Bot-to-Bot talk and #offsite (three bots; POST its /messages with the word \"busy\" keeps them at work for 45 s). The Voice settings have the dictation scenario's speech models. Built for the landing page's screenshots.",
    );
  if (scenario === "dictation")
    console.log(
      'Scenario: dictation. The latest-t3 scenario plus T3 0.1.16\'s speech models: nothing downloaded yet. Drive the fake T3 (its URL above): POST /fixture/voice/preset {"name":"fresh"|"in-use"|"board"}, /fixture/voice/next {"fail":"network"|"no-space"}, /fixture/voice/t3-remove {"modelId"}, /fixture/voice/down {"down":true}, /fixture/voice/speed {"perSecond":0}. Settings → Voz.',
    );
  if (scenario === "browser")
    console.log(
      'Scenario: browser. Alpha is using the browser: a run with a navigate, a snapshot, clicks, typed text, scrolls and a click still running, over a fake T3 browser (two tabs) and a fake preview stream (frames paced by acks, a cursor, control). Drive it: POST /fixture/browser/state on the fake T3 ({"op":"dialog"|"holder"|"scope"|"closeTab"|"endRun"|...}); read what it received: GET /fixture/browser.',
    );
  if (scenario === "health")
    console.log(
      "Scenario: health. The providers scenario's providers on a machine whose T3 database is 6 GB with a 300 MB log, whose `claude` is in ~/.bun/bin (not on the gateway's PATH), and whose limits are low enough that Kinbot's data and memory are past a warning and the disk is past its red line. Open Health, or Needs you.",
    );
  if (scenario === "approval-rules")
    console.log(
      "Scenario: approval-rules. The needs-you scenario at three access levels (Alpha asks first, Beta has Full access, Gamma follows the default) plus: a Full access bot asking to rm -rf (add a Never rule for `rm -rf` and the gateway declines it), a request with four minutes left, a request three days old, one that can't be answered any more, and a helper's question its own bot answers. Rules: POST /api/bots/:slug/approval-rules.",
    );
  if (scenario === "whats-new")
    console.log(
      "Scenario: whats-new. Kinbot was just updated over four versions (the seen one is older): the dialog opens by itself once the keyboard is quiet (0.2.1 is marked important), the sidebar corner shows \"What's new · v0.2.1\" with its dot, and 0.2.0 reads GitHub's release body (no file). Files are in <root>/whats-new, read on each request: rewrite 0.2.1.json (see scripts/fixture-whats-new.mts for fixes-only, english-only, image and no-notes) or set whatsNewSeen in settings to see the rest.",
    );
  if (scenario === "fresh-install")
    console.log(
      "Scenario: fresh-install. A first start ever: no bots, no saved settings, and the first-run guide active at T3 Code. The providers are the providers scenario's (one signed in, one to sign in, one to install); nothing does any work.",
    );
  if (scenario === "never-silent")
    console.log(
      'Scenario: never-silent. Alpha has three chats: "Inbox summary" ended its turn with nothing written, "Quarterly report" has been quiet for three hours (the watchdog flags it: Needs you, stuck face, Try again and Stop) and "Weekly plan" is an ordinary finished chat. KINBOT_STUCK_MINUTES sets how long a run may be silent.',
    );
  if (scenario === "questions")
    console.log(
      'Scenario: questions (#227). Alpha asks one question at a time from behind the composer. POST /fixture/questions/show {"state": "single|multi|steps|text|long|queue|takeover|dismissable|helper|expired|elsewhere|arrive|none", "failNext": true, "attachments": false} puts a state of the board\'s state sheet in front of the app. Synthetic data only.',
    );
  if (scenario === "interactions")
    console.log(
      "Scenario: interactions. Synthetic paired messages and runtime responses only; no live delivery or credential storage.",
    );
  if (scenario === "spend")
    console.log(
      "Scenario: spend. The routines scenario plus token usage with prices from the fake T3 (Atlas is about $14 this month; Dev is on a model with no price), plan limits for two providers and none for Claude. Set a cap with PUT /api/spend/caps/bot%3Aatlas.",
    );
  if (scenario === "reserve")
    console.log(
      'Scenario: reserve (#423). The routines scenario\'s bots on Claude near its limit, Codex with room and Gemini paid by use. Atlas has a chat "Viagem para Floripa". A message with "limite" stops at the plan\'s limit. POST /fixture/reserve {"claude": 92, "codex": 41, "resetsInMinutes": 137, "codexSignedOut": false} on the fake T3 changes what the plans say.',
    );
  if (scenario === "routines")
    console.log(
      "Scenario: routines. Atlas, Dev, Finanças, Pesquisa and Saúde with seven routines, one in each state: on schedule, running now, failed, waiting for an approval, and paused; and one whose history has every run state (ran, quiet, failed, ran twice, and a run T3 missed, which waits in Needs you). The editor changes them like T3 does; no run does any work.",
    );
  if (scenario === "executor")
    console.log(
      `Scenario: executor. Fake Executor: ${fixture.executorUrl}. Synthetic account links only; not Cloud OAuth or MCP authentication.`,
    );
  if (check) {
    try {
      await smokeFixture(fixture);
      console.log("PASS: built HTML, real gateway selection/settings persistence, restart, reset, local proxy.");
    } finally {
      await quit();
    }
    return;
  }
  // The rooms frames' state, made through the gateway's own routes (not by `createFixture`, so the tests start empty)
  if (scenario === "room-discussions")
    await seedRoomDiscussions(fixture, console.log).catch((error) => {
      console.error(error);
    });
  if (scenario === "rooms")
    await seedRoomFolder(fixture, console.log).catch((error) => {
      console.error(error);
    });
  if (scenario === "showcase")
    await seedShowcaseRoom(fixture, console.log).catch((error) => {
      console.error(error);
    });
  if (scenario === "people")
    await seedPeople(fixture, console.log).catch((error) => {
      console.error(error);
    });
  if (scenario === "routine-triggers")
    await seedRoutineTriggers(fixture, console.log).catch((error) => {
      console.error(error);
    });
  console.log("Commands: restart (preserve data), reset (restore samples), quit (remove data).");
  input = createInterface({ input: process.stdin });
  input.on("line", (line) => {
    const command = line.trim();
    if (quitting) return;
    if (["quit", "q"].includes(command)) return void quit().catch(fatal);
    queue = queue
      .then(async () => {
        if (command === "restart") await fixture.restart();
        else if (command === "reset") {
          await fixture.reset();
          if (scenario === "room-discussions") await seedRoomDiscussions(fixture, console.log);
          if (scenario === "rooms") await seedRoomFolder(fixture, console.log);
          if (scenario === "showcase") await seedShowcaseRoom(fixture, console.log);
          if (scenario === "people") await seedPeople(fixture, console.log);
          if (scenario === "routine-triggers") await seedRoutineTriggers(fixture, console.log);
        } else {
          console.log("Commands: restart, reset, quit");
          return;
        }
        console.log(`Ready: ${fixture.url} (gateway PID ${fixture.gatewayPid})`);
      })
      .catch((error) => {
        console.error(error);
      });
  });
}

function fatal(error: unknown) {
  console.error(error);
  process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main().catch(fatal);
