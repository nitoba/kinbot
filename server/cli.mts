#!/usr/bin/env node
// The `kinbot` command: set up, run, update and reach Kinbot, the way `t3` does for T3 Code.
import { execFileSync } from "node:child_process";
import { parseEnv } from "./env.mts";
import { existsSync, readFileSync } from "node:fs";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import {
  activate,
  compareVersions,
  currentVersion,
  findRelease,
  homeDir,
  installedRuntime,
  packageRoot,
  previousVersionDir,
  readLink,
  rollback,
  run,
  runtimePaths,
  startUpdater,
  updateLogger,
} from "./release.mts"; // installRelease, prune and the restart now run inside the guarded update
import { gatewayProbe, guardDeps, serviceControl } from "./update-deps.mts";
import { resumeUpdate, updateTo } from "./update-guard.mts";
import { startResume } from "./update-resume.mts";
import { acquireUpdateLock, UpdateBusy } from "./update-lock.mts";
import { databaseProblem, latestBackup, restoreDatabase } from "./update-backup.mts";
import { readRun, type UpdateRun } from "./update-run.mts";
import {
  installService,
  restartService,
  serviceFile,
  serviceInstalled,
  serviceRunning,
  serviceSpec,
  serviceSupported,
  startService,
  stopService,
  uninstallService,
  windowsRunnerPath,
} from "./service.mts"; // serviceFile, windowsRunnerPath
import { randomBytes } from "node:crypto";
import { localhostTakenMessage } from "./loopback-twin.mts";
import {
  addProfile,
  defaultT3SecretsDir,
  editProfile,
  profileConnections,
  profileDirectory,
  profileHealth,
  readProfiles,
  removeProfile,
  renewProfileToken,
} from "./profiles.mts";
import {
  createAccessStore,
  createTailscale,
  findCloudflared,
  hashPassword,
  installCloudflared,
  MIN_PASSWORD,
  pickServePort,
  serveOwner,
  tailnetUrl,
} from "./remote-access.mts";
import { antigravityBridgeStatus, installAntigravityBridge, uninstallAntigravityBridge } from "./harness-bridge.mts";
import { CLI_NAME, PRODUCT_NAME } from "../shared/brand.mts";
import {
  currentRuntime,
  DEFAULT_RUNTIME,
  keptNode,
  readRuntimeChoice,
  requestedRuntime,
  RUNTIME_ENV,
  runtimeInServiceFile,
  stableRuntime,
  writeRuntimeChoice,
} from "./runtime.mts";
import { repairWindowsRunner } from "./windows-runner.mts";
import { appKeysDir, assertAppKeys, prepareAppKeys } from "./app-keys.mts";
import { CHANNELS_HELP, channelsCommand } from "./channel-cli.mts";
import {
  envWithSecrets,
  keyPlaces,
  readSecretsEnv,
  restartKeeping,
  rollbackReachesOldLayout,
  SECRETS_ENV,
  secretsProblem,
  settleKeys,
} from "./keys-move.mts";
import { ACCOUNT_DB, openAccountStore } from "./account-store.mts";
import { createActionLog } from "./action-log.mts";
import { createPeopleStore } from "./people-store.mts";
import { keyCommand } from "./key-cli.mts";
import { createIsolation, isolationEnabled } from "./isolation-control.mts";
import { isolationPlan, type IsolationPaths } from "./isolation.mts";
import { binary, guardBinaries, lockedOf } from "./binaries.mts";
import { envFileSettings } from "./env-keys.mts";
import { T3Client } from "./t3rpc.mts";
import { runImportCommand } from "./import-cli.mts";
import { saidToOwner } from "./first-read.mts";
import { portBusyMessage, strangerOnPort } from "./port-busy.mts";
import { ownerEnvironment } from "./unit-env.mts";
import { createSavedExecutorStore } from "./executor-saved.mts";
import { finishSaves, replaceFile, writeUserFile } from "./safe-write.mts";
import {
  applyService,
  bunIsNewEnough,
  considerMigration,
  findBun,
  forgetHelper,
  gatewayAnswers,
  migrateService,
  MIN_BUN,
  moveLaunchersToBun,
  reloadService,
} from "./migrate.mts";
import { CONFIRM_HINT_PT, isYes, uninstallKinbot } from "./uninstall.mts";
import { memoryCommand, memoryDoctor } from "./memory-cli.mts";
import { limitsIgnored, limitsWarning, pausesWarning, endsWarning, reserveLeft } from "./rollback-limits.mts";
import { openAutoUpdateStore, skipInLegacyCopy } from "./auto-update-file.mts"; // a rollback skips the version it left (#144: in the keys' folder)
import { describeLaunchd, launchdIfMac, loginNote } from "./service-status.mts"; // What launchd says about the service, on macOS
import {
  addressReport,
  bundledPortless,
  createPortless,
  dataDirOf,
  fallbackUrl,
  portBusy,
  probeWithCurl,
  readRecord,
  removeAddress,
  setupAddress,
  stateDirOf,
  type AddressReport,
  type Portless,
} from "./portless.mts"; // https://kinbot.localhost (issue #88)
import { bunCopyState, copyState, stableEntry } from "./portless-copy.mts";
import { createElevate } from "./portless-ca.mts";

const here = path.dirname(fileURLToPath(import.meta.url));
const HELP = `${CLI_NAME} ${currentVersion()}

Usage: ${CLI_NAME} <command> [options]

  up                 Set up ${PRODUCT_NAME} on this machine and start it in the background.
                       --port <n>       Port for the app (default 3780)
                       --t3-url <url>   T3 Code server (default http://127.0.0.1:3773)
                       --no-service     Write the settings only; start it yourself with \`${CLI_NAME} serve\`
                       --tailscale      Also reach it from your devices over Tailscale
                       --runtime <r>    Run it on bun (default) or node. Same as ${RUNTIME_ENV}=<r>.
  serve              Run the gateway in this terminal.
  profile list       List local profiles and their app URLs.
  profile add <id> --name <name> --port <n> --t3-url <url> --t3-token-file <file>
                     Add a profile using a separate T3 Code environment.
                       --t3-secrets-dir <dir>  T3's file delivery directory, if used.
  profile archive <id>    Archive an additional profile and stop its gateway.
  profile restore <id>    Restore an archived profile and start its gateway.
  profile remove <id>     Permanently delete an archived profile and its data.
  profile renew-token <id> --t3-token-file <file>
                          Update an additional profile's T3 Code access token.
  profile status [--json] Show T3 and gateway connection status for all profiles.
  status [--json]    Show the version, the service, T3 Code and remote access.
  update [version]   Install the newest release (or <version>) and restart the service. It backs up the database first and goes
                       back by itself, database included, when the new version doesn't answer or can't reach T3 Code.
                       --check          Only say whether there is a newer release
                       --preview        Include preview releases
                       --yes            Don't ask before restarting
                       --resume         Finish an update whose updater stopped (the gateway does this on its own)
  rollback           Go back to the version before the last update.
                       --restore-database   Also put the database back as it was before that update
  service <install|uninstall|start|stop|restart|status|migrate>
                       install --runtime <node|bun> writes the service for that runtime (node is the way back).
                       migrate moves a service on node to bun, and back to node if bun never answers.
  tailscale <on|off|status>   Private link for your tailnet, through Tailscale Serve. Needs an account.
  tunnel <on|off|status>      Public Cloudflare quick-tunnel link. Needs an account.
  bridge <install|uninstall|status>  Configure Antigravity's global MCP bridge.
  setup-link         A one-use link, good for a day, to create this ${PRODUCT_NAME}'s account in the browser.
                       --url <base>     The address to open it at (default this computer's)
                       --if-needed      Print nothing when nobody is waiting for one
  password           With an account: a one-use link to choose a new password, good for 30 minutes.
                       --url <base>     The address to open it at (default this computer's)
                       --reset-2fa      The link also turns two steps off (lost phone and backup codes)
                       --person <email> A person's link instead (someone who came by an invite): one use, a day, signs them out
                     With no account yet: set the password the app asks for (reads it from the terminal or stdin).
  key add <name>     An access key for one of your own programs on this computer, for rooms only. Shown once.
                       --room <room>    The one room it reads and writes in (its id or name)
                       --all-rooms      Every room
                       --quiet          Print only the key, for a script to keep
  key list [--json]  The access keys: what each is for, and when it was last used.
  key remove <name>  Take one away. It stops working at once.
  isolation <status|off>      "Isolate bots from Kinbot's secrets": whether it is on, or turn it off
                       (puts T3 Code's Claude back and restarts ${PRODUCT_NAME}) when the app can't be reached.
  memory <install|status>     Memory search for the bots (ai-memory, a pinned release): download it, or say if it is there.
  address <setup|status|remove>   Open ${PRODUCT_NAME} at https://kinbot.localhost instead of a port number. \`setup\` asks for the
                       administrator password once (it adds a certificate and starts a small proxy), or reuses a portless proxy
                       that already runs, and undoes everything if a step fails. The old address, http://127.0.0.1:<port>, keeps
                       working. \`remove\` takes away only ${PRODUCT_NAME}'s own names and, when it started the proxy and nothing
                       else uses it, what its setup changed.
${CHANNELS_HELP}
  doctor [--json]    Check ${PRODUCT_NAME} end to end and say what is wrong in plain words, address included.
  import-threebot   For an old ${PRODUCT_NAME} whose data is still in ~/.threebot (built before the rename): move it to ~/.kinbot, once.
                       Refuses a real Threebot and anything it can't tell. Backs up first, undoes itself if the new one fails.
                       --yes            Don't ask
                       --rollback       Put back what a stopped or cut run changed
  uninstall          Remove the background service, the \`${CLI_NAME}\` command and the installed versions. Your data stays.
                       --purge          Also delete the data in KINBOT_HOME (asks first)
                       --yes            Don't ask
  version            Print the version.

Data, settings and installed versions live in KINBOT_HOME (default ~/.kinbot).
`;

const say = (line = "") => process.stdout.write(line + "\n");
function fail(message: string, code = 1): never {
  process.stderr.write(`${CLI_NAME}: ${message}\n`);
  process.exit(code);
}

/** `--name value`, `--name=value`, `--name` (true) and `--no-name` (false). */
type Flags = Record<string, string | boolean | undefined>;
function parseArgs(argv: string[]) {
  const flags: Flags = {},
    rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--no-")) flags[a.slice(5)] = false;
    else if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split("=", 2);
      if (v !== undefined) flags[k] = v;
      else if (
        ["port", "t3-url", "name", "t3-token-file", "t3-secrets-dir", "runtime", "url", "room", "person"].includes(k)
      )
        flags[k] = argv[++i];
      else flags[k] = true;
    } else rest.push(a);
  }
  return { flags, rest };
}

// ---------- settings ----------

const home = homeDir();
const envFile = path.join(home, ".env");
const tokenFile = path.join(home, "t3-token");
/** (#170) Where the T3 token is read: what the settings name, else Kinbot's copy (in the keys' folder once it moved). */
const tokenFileToRead = () => {
  const named = settings().T3_TOKEN_FILE;
  if (named && path.resolve(named) !== path.resolve(tokenFile)) return named;
  const moved = path.join(appKeysDir(homedir(), home), "t3-token");
  return existsSync(moved) ? moved : tokenFile;
};

function readEnvFile(file = envFile) {
  const out: Record<string, string> = {};
  if (!existsSync(file)) return out;
  return { ...out, ...parseEnv(readFileSync(file, "utf8")) }; // a trailing ` # comment` is not part of the value
}
/** Set KEY=value lines in KINBOT_HOME/.env, keeping everything else. */
async function setEnv(values: Record<string, string | number>) {
  let text = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
  for (const [key, value] of Object.entries(values)) {
    const line = `${key}=${value}`;
    const pattern = new RegExp(`^\\s*${key}\\s*=.*$`, "m");
    text = pattern.test(text)
      ? text.replace(pattern, line)
      : `${text}${text && !text.endsWith("\n") ? "\n" : ""}${line}\n`;
    process.env[key] = String(value);
  }
  await writeUserFile(envFile, text, { isolated: isolationEnabled(home), warn: say }); // a bot's link is never followed
}
const settings = () => ({
  ...readEnvFile(),
  ...Object.fromEntries(
    Object.entries(process.env).filter(([k]) => /^(PORT|T3_URL|T3_TOKEN|T3_TOKEN_FILE|HOST)$/.test(k)),
  ),
});
const portOf = () => Number(settings().PORT || 3780);
const appDirOf = () => path.join(settings().BOTS_ROOT || path.join(home, "bots"), ".botapp");
// In the keys' folder outside the bots' one, made (and an older version's keys moved in, once) first: the gateway
// and the CLI find the same folder (app-keys.mts). `status` only reads, so it makes nothing.
const keysDirOf = async ({ read = false } = {}) => {
  const where = { home: homedir(), kinbotHome: home, appDir: appDirOf(), isolated: isolationEnabled(home) };
  return read ? appKeysDir(where.home, where.kinbotHome) : await prepareAppKeys(where);
};
const checkKeys = (keys: string) => assertAppKeys(keys, { isolated: isolationEnabled(home) });
/** (#144) The automatic update's state, in the keys' folder, with an older version's copy taken in first (the gateway does the same). */
const autoUpdateStore = async () => {
  const keys = await keysDirOf();
  return openAutoUpdateStore({
    keysDir: keys,
    appDir: appDirOf(),
    beforeWrite: () => checkKeys(keys),
    warn: (message) => console.warn(message),
  });
};
const accessStore = async ({ read = false } = {}) => {
  const keys = await keysDirOf({ read });
  return createAccessStore(path.join(keys, "access.json"), { beforeWrite: () => checkKeys(keys) });
};

/** The CLI the service runs: the `current` link when installed, so an update is only a link swap. */
function serviceCli() {
  return installedRuntime() ? path.join(runtimePaths(home).current, "server", "cli.mjs") : path.join(here, "cli.mjs");
}
const spec = () => serviceSpec({ cli: serviceCli(), home, runtime: currentRuntime() }); // Only looks the service up, so it never needs a runtime other than the one running
/** The runtime asked for by --runtime, then KINBOT_RUNTIME; undefined when neither is. Refuses an unknown or empty one. */
const askedRuntime = () => requestedRuntime("runtime" in flags ? (flags.runtime ?? true) : undefined);
/** The runtime the installed service runs, so a reinstall without --runtime keeps it. */
const installedServiceFile = () => (process.platform === "win32" ? windowsRunnerPath(spec()) : serviceFile(spec())); // The unit, plist or .cmd
const installedServiceText = () => {
  const file = installedServiceFile();
  try {
    return file ? readFileSync(file, "utf8") : undefined;
  } catch {
    return undefined;
  }
};
const installedServiceRuntime = () => {
  const text = installedServiceText();
  return text ? runtimeInServiceFile(text) : undefined;
};
/** The spec to write: the runtime asked for, else the installed service's, else the default (Bun). */
function installSpec() {
  // a Node the installed service already runs stays, when it is a stable path (an fnm shell would show another one)
  const runtime = askedRuntime() ?? installedServiceRuntime() ?? DEFAULT_RUNTIME;
  const text = installedServiceText();
  const kept = runtime === "node" && text ? keptNode(text) : undefined;
  return serviceSpec({ cli: serviceCli(), home, runtime, ...(kept ? { bin: kept } : {}), ...keptFromInstalled() });
}
/** What a service written again keeps of the one installed: the person's own `Environment=` lines. */
function keptFromInstalled() {
  const text = installedServiceText();
  return text ? { extraEnv: ownerEnvironment(text) } : {};
}
/** A runtime asked for on purpose is written down, so the move to Bun never undoes it. Bun is only written over an earlier choice. */
function rememberRuntime() {
  const asked = askedRuntime();
  if (
    asked &&
    ("runtime" in flags || asked === "node" || readRuntimeChoice(home) !== undefined) &&
    readRuntimeChoice(home) !== asked
  )
    writeRuntimeChoice(home, asked);
}

/** The fields of the gateway's /api/health answer this file reads. */
type Health = { ok?: boolean; product?: string; version?: string; runtime?: string; localhostTaken?: boolean };
async function health(port = portOf(), timeoutMs = 2000): Promise<Health | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}
async function waitForHealth({
  port = portOf(),
  version,
  timeoutMs = 60000,
}: { port?: number; version?: string; timeoutMs?: number } = {}): Promise<Health | null> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const h = await health(port);
    if (h?.ok && (!version || h.version === version)) return h;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return null;
}

function findT3() {
  const names = process.platform === "win32" ? ["t3.cmd", "t3.exe", "t3.ps1", "t3"] : ["t3"];
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (dir && existsSync(candidate)) return candidate;
    }
  }
  const ownDir = path.join(homedir(), ".t3", "bin");
  for (const name of names) {
    const own = path.join(ownDir, name);
    if (existsSync(own)) return own;
  }
  return null;
}

async function ask(question: string, { secret = false }: { secret?: boolean } = {}): Promise<string> {
  if (!process.stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    return Buffer.concat(chunks).toString("utf8").split("\n")[0];
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  // readline's own (untyped) hook for echoing input; replacing it hides what is typed.
  if (secret)
    (rl as typeof rl & { _writeToOutput: (s: string) => void })._writeToOutput = (s) => {
      if (s.includes(question)) process.stdout.write(s);
    };
  const answer = await new Promise<string>((resolve) => rl.question(question, resolve));
  rl.close();
  if (secret) say();
  return answer;
}
async function confirm(question: string, yes?: string | boolean, hint = "y/N") {
  if (yes) return true;
  if (!process.stdin.isTTY) return false;
  return isYes(await ask(`${question} [${hint}] `));
}

// ---------- commands ----------

async function up(flags: Flags) {
  askedRuntime(); // a bad --runtime stops here, before anything is written, even with --no-service
  const service = flags.service === false ? null : installSpec();
  await fs.mkdir(home, { recursive: true });
  const port = Number(flags.port || settings().PORT || 3780);
  const t3Url = String(flags["t3-url"] || settings().T3_URL || "http://127.0.0.1:3773").replace(/\/$/, "");

  if (!existsSync(envFile)) {
    await writeUserFile(
      envFile,
      `# ${PRODUCT_NAME} settings. See .env.example in the release for every option.
T3_URL=${t3Url}
T3_TOKEN_FILE=${tokenFile}
HOST=127.0.0.1
PORT=${port}
`,
      { isolated: isolationEnabled(home), warn: say },
    ); // a bot's link is never followed
    say(`Wrote ${envFile}`);
  } else {
    // Options given on this run win over what an earlier `up` saved.
    const changed = { ...(flags.port ? { PORT: port } : {}), ...(flags["t3-url"] ? { T3_URL: t3Url } : {}) };
    if (Object.keys(changed).length) {
      await setEnv(changed);
      say(`Updated ${envFile}`);
    }
  }

  // A T3 token lets the gateway drive T3 Code. Reuse one, or ask the local t3 for a new one.
  const haveToken =
    process.env.T3_TOKEN ||
    settings().T3_TOKEN ||
    (existsSync(tokenFileToRead()) && readFileSync(tokenFileToRead(), "utf8").trim());
  if (!haveToken) {
    const t3 = findT3();
    if (!t3)
      fail(
        "T3 Code isn't installed. Install it with `curl -fsSL https://t3.codes/install.sh | sh`, run `t3 up`, then run `kinbot up` again.",
      );
    say("Asking T3 Code for a token");
    const token = (
      await run(t3, ["auth", "session", "issue", "--ttl", "365d", "--label", "kinbot", "--token-only"])
    ).trim();
    if (!token) fail("t3 didn't print a token.");
    await writeUserFile(tokenFile, token + "\n", { isolated: isolationEnabled(home), warn: say });
    say(`Saved the T3 token to ${tokenFile} (valid for a year)`);
  }

  try {
    const res = await fetch(`${t3Url}/.well-known/t3/environment`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch {
    say(`Warning: T3 Code doesn't answer at ${t3Url}. Start it (\`t3 up\` or the desktop app) before creating Bots.`);
  }

  if (flags.tailscale && accountSummary()?.state === "ready") await tailscaleCommand(["on"], { restart: false });
  else if (flags.tailscale)
    say(`Tailscale comes after your account: create it, then run \`${CLI_NAME} tailscale on\`.`);

  if (flags.service === false) {
    say("Settings are ready. Start Kinbot with `kinbot serve`.");
    return;
  }
  if (!serviceSupported())
    fail("Background services work on macOS, Linux and Windows. Start Kinbot with `kinbot serve`.");
  // Another program on the port (a Threebot, an HTTP server, any listener): nothing is installed or enabled to fight it for the
  // port at every login. A gateway of an earlier Kinbot answers with no `product` yet: while our installed service runs, that is ours.
  const wasInstalled = serviceInstalled(service!);
  const host = String(settings().HOST || "127.0.0.1");
  const stranger = await strangerOnPort({
    health: () => health(port),
    listening: async () =>
      (await portBusy(port)) ||
      (!/^(127\.0\.0\.1|0\.0\.0\.0|::|localhost)$/.test(host) && (await portBusy(port, host))),
    serviceRunning: async () => wasInstalled && (await serviceRunning(service!)),
  });
  if (stranger) fail(portBusyMessage(port, home));
  const file = await installService(service!);
  rememberRuntime();
  say(`Installed the background service (${file})`);
  const h = await waitForHealth({ port, timeoutMs: 45000 });
  // Whatever answers on that port isn't this app. With the service installed before this run, the gateway that answers is the old
  // one still running (`enable --now` doesn't restart it, and an earlier version has no `product`): the caller restarts it onto the new one.
  if (h && h.product !== "kinbot" && !wasInstalled) fail(portBusyMessage(port, home));
  if (!h)
    fail(
      `The service started but the app doesn't answer on port ${port}. Logs: ${path.join(home, "logs", "gateway.log")}`,
    );
  say(`\n${PRODUCT_NAME} ${h.version} is running: http://127.0.0.1:${port}`);
  if (accountSummary()?.state === "setup")
    say(`To create your account, open the link \`${CLI_NAME} setup-link\` prints.`);
  const note = loginNote(process.platform); // Linux's linger line as it was, and what a Mac does instead
  if (note) say(note);
  say("Reach it from your phone: Settings → Remote access, or `kinbot tailscale on`.");
}

async function serve() {
  process.env.KINBOT_HOME ??= home;
  try {
    const fixed = repairWindowsRunner(spec);
    if (fixed) say(`Rewrote ${fixed} for ${currentRuntime()}: the runtime it named is gone.`);
  } catch (error) {
    console.error("Could not repair the gateway runner:", error);
  }
  void considerMigration({
    home,
    version: currentVersion(),
    serviceFile: installedServiceFile(),
    cli: path.join(here, "cli.mjs"),
    log: updateLogger(home),
  }).catch((error) => console.error("Could not look at moving the service to Bun:", error)); // a service still on Node moves to Bun once, after the gateway below listens (docs/design/BUN.md, slice 7)
  // An update whose updater died (a reboot, a kill) is finished from here too, before the gateway starts: a version that crash-loops never gets its gateway up to look. The lock makes looking twice (the gateway does, every minute) harmless.
  if (installedRuntime() && process.env.KINBOT_SERVICE === "1")
    startResume({ home, version: currentVersion(), start: startUpdater, log: updateLogger(home) });
  await import("./gateway.mts");
}

/** The default profile's T3 token, the way the gateway finds it, so `profile add` never sends it elsewhere. */
function primaryToken() {
  const file = tokenFileToRead();
  return settings().T3_TOKEN || (existsSync(file) ? readFileSync(file, "utf8").trim() : undefined);
}

function notifyGatewayProfileReload(): boolean {
  if (process.platform === "win32") return false;
  const pidPath = path.join(home, "gateway.pid");
  if (!existsSync(pidPath)) return false;
  const pid = Number(readFileSync(pidPath, "utf8").trim());
  if (!Number.isInteger(pid) || pid <= 0) return false;
  // A gateway that crashed leaves its PID behind, and the system may have reused it: SIGHUP ends most
  // programs, so only signal a process that is running Kinbot's gateway.
  try {
    const command = execFileSync(binary("ps"), ["-o", "command=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (!/server[\\/](?:gateway|cli)\.m[jt]s\b/.test(command)) return false;
  } catch {
    return false;
  }
  try {
    process.kill(pid, "SIGHUP");
    return true;
  } catch {
    return false;
  }
}

async function profilesCommand(args: string[], flags: Flags) {
  const [action, id] = args;
  const port = portOf();
  if (action === "list") {
    const { entries } = profileDirectory(readProfiles(home, port), port, "personal", home);
    if (flags.json) return say(JSON.stringify(entries, null, 2));
    for (const p of entries) say(`${p.name} (${p.id}): ${p.url}${p.archived ? " · archived" : ""}`);
    return;
  }
  if (action === "status") {
    const t3Url = settings().T3_URL || "http://127.0.0.1:3773";
    const connections = await profileConnections({
      home,
      profiles: readProfiles(home, port),
      current: "personal",
      t3Url,
      token: primaryToken() ?? "",
    });
    // profileConnections answers for the gateway it runs in; from here, ask whether Personal's is up.
    if (connections.personal) connections.personal.gateway = (await health(port))?.ok ? "available" : "unavailable";
    if (flags.json) return say(JSON.stringify(connections, null, 2));
    for (const [profileId, conn] of Object.entries(connections)) {
      const gw = conn.gateway ?? "unknown";
      say(
        `${profileId}: T3=${conn.status} (${conn.url}), gateway=${gw}${conn.gatewayError ? ` (${conn.gatewayError})` : ""}`,
      );
    }
    return;
  }
  if (action === "archive") {
    if (!id) fail(`Usage: ${CLI_NAME} profile archive <id>`);
    await editProfile(home, port, id, { archived: true });
    const reloaded = notifyGatewayProfileReload();
    say(
      `Archived profile ${id}.${reloaded ? " Reloaded running gateway." : ` Restart ${PRODUCT_NAME} if it's running to apply.`}`,
    );
    return;
  }
  if (action === "restore") {
    if (!id) fail(`Usage: ${CLI_NAME} profile restore <id>`);
    await editProfile(home, port, id, { archived: false });
    const reloaded = notifyGatewayProfileReload();
    say(
      `Restored profile ${id}.${reloaded ? " Reloaded running gateway." : ` Restart ${PRODUCT_NAME} if it's running to apply.`}`,
    );
    return;
  }
  if (action === "remove") {
    if (!id) fail(`Usage: ${CLI_NAME} profile remove <id>`);
    // A running gateway may still be stopping this profile's, and only it can wait for that: the app's
    // Manage profiles does, so permanent deletes go there while Kinbot runs.
    if ((await health(port))?.ok)
      fail(`${PRODUCT_NAME} is running: delete the profile from Manage profiles, or stop ${PRODUCT_NAME} first`);
    await removeProfile(home, port, id);
    say(`Removed profile ${id}.`);
    return;
  }
  if (action === "renew-token") {
    if (!id || typeof flags["t3-token-file"] !== "string") {
      fail(`Usage: ${CLI_NAME} profile renew-token <id> --t3-token-file <file>`);
    }
    const token = (await fs.readFile(flags["t3-token-file"], "utf8")).trim();
    await renewProfileToken(home, port, id, token, primaryToken());
    const reloaded = notifyGatewayProfileReload();
    say(
      `Renewed T3 token for ${id}.${reloaded ? " Reloaded running gateway." : ` Restart ${PRODUCT_NAME} if it's running to apply.`}`,
    );
    return;
  }
  if (
    action !== "add" ||
    !id ||
    typeof flags.name !== "string" ||
    typeof flags.port !== "string" ||
    typeof flags["t3-url"] !== "string" ||
    typeof flags["t3-token-file"] !== "string"
  ) {
    fail(`Usage: ${CLI_NAME} profile <list|add|archive|restore|remove|renew-token|status> ...`);
  }
  const token = (await fs.readFile(flags["t3-token-file"], "utf8")).trim();
  const profile = await addProfile({
    home,
    primaryPort: port,
    primaryT3Url: settings().T3_URL || "http://127.0.0.1:3773",
    primaryT3SecretsDir: defaultT3SecretsDir(),
    primaryToken: primaryToken(),
    id,
    name: flags.name,
    port: Number(flags.port),
    t3Url: flags["t3-url"],
    token,
    t3SecretsDir: typeof flags["t3-secrets-dir"] === "string" ? flags["t3-secrets-dir"] : undefined,
  });
  const reloaded = notifyGatewayProfileReload();
  say(
    `Added ${profile.name}.${reloaded ? " Reloaded running gateway." : ` Turn on Settings → Beta → User profiles, or restart ${PRODUCT_NAME} if it's already on, to open it from the profile switcher.`}`,
  );
}

/** On macOS with the service installed: what `launchctl print` says about its job. Null anywhere else. */
const launchdOf = () =>
  launchdIfMac({ platform: process.platform, installed: serviceInstalled(spec()), label: spec().label, exec: run });

async function status(flags: Flags) {
  const h = await health();
  const accessFile = await accessStore({ read: true });
  const saved = await accessFile.read();
  const launchd = await launchdOf(); // Null off macOS
  const account = accountSummary();
  const out = {
    version: currentVersion(),
    home,
    installed: installedRuntime(),
    service: {
      supported: serviceSupported(),
      installed: serviceSupported() && serviceInstalled(spec()),
      ...(launchd ? { launchd } : {}),
    },
    gateway: h ? { running: true, version: h.version, url: `http://127.0.0.1:${portOf()}` } : { running: false },
    t3: { url: settings().T3_URL || "http://127.0.0.1:3773" },
    account: account?.state ?? "none",
    ...(account?.state === "ready" ? { twoSteps: account.twoSteps } : {}),
    access: {
      password: Boolean(saved.password) || Boolean(settings().BOT_PASSWORD),
      tailscale: Boolean(saved.tailscale?.enabled),
      tunnel: Boolean(saved.tunnel?.enabled),
      ...(accessFile.damaged() ? { damaged: true } : {}),
    },
  };
  if (flags.json) return say(JSON.stringify(out, null, 2));
  say(`${PRODUCT_NAME} ${out.version}${out.installed ? "" : " (source checkout)"}`);
  say(`Data:      ${home}`);
  say(
    `Service:   ${!out.service.supported ? "not supported here" : out.service.installed ? "installed" : "not installed"}${launchd ? `, ${describeLaunchd(launchd)}` : ""}`,
  );
  say(`Gateway:   ${h ? `running ${h.version} at ${out.gateway.url}` : "not running"}`);
  say(`T3 Code:   ${out.t3.url}`);
  say(
    `Account:   ${
      account?.state === "ready"
        ? `yes${account.twoSteps ? ", with two steps" : ""}`
        : account?.state === "setup"
          ? `not set up yet (\`${CLI_NAME} setup-link\`)`
          : account
            ? "can't be read; the gateway's log says why"
            : "none"
    }`,
  );
  if (accessFile.damaged())
    say(
      `Access:    its file is damaged, so ${PRODUCT_NAME} stays locked; set a password with \`${CLI_NAME} password\``,
    );
  if (!account) say(`Password:  ${out.access.password ? "set" : "none"}`);
  say(
    `Tailscale: ${out.access.tailscale ? `on${saved.tailscale!.httpsPort ? ` (HTTPS port ${saved.tailscale!.httpsPort})` : ""}` : "off"}`,
  );
  const tunnelUrl = await fs.readFile(path.join(appDirOf(), "tunnel-url"), "utf8").catch(() => "");
  say(`Cloudflare: ${out.access.tunnel ? `on${tunnelUrl ? ` ${tunnelUrl.trim()}` : ""}` : "off"}`);
}

async function update(flags: Flags, rest: string[]) {
  const from = currentVersion();
  if (flags.resume) return resumeCommand();
  // An update (not --check) writes its failures to logs/update.log, the same whoever started it.
  const stop: (message: string) => never = (message) => {
    if (!flags.check) updateLogger(home, { print: null })(`Update failed: ${message}`);
    fail(message);
  };
  const release = await findRelease({ version: rest[0], channel: flags.preview ? "preview" : "stable" }).catch(
    (error) => stop(error instanceof Error ? error.message : String(error)),
  );
  if (!release) stop(rest[0] ? `There is no release ${rest[0]}.` : "There are no releases yet.");
  const newer = compareVersions(release.version, from) > 0;
  if (flags.check)
    return say(
      newer
        ? `${PRODUCT_NAME} ${release.version} is available (you have ${from}). ${release.url}`
        : `${PRODUCT_NAME} ${from} is up to date.`,
    );
  if (!installedRuntime())
    fail(
      "This copy runs from a source checkout. Update it with `git pull && bun run setup`, or install a release with the installer.",
    );
  if (!newer && (!rest[0] || compareVersions(release.version, from) === 0))
    return say(`${PRODUCT_NAME} ${from} is up to date.`);
  if (compareVersions(release.version, from) < 0 && !flags["allow-downgrade"])
    fail(`${release.version} is older than ${from}. Pass --allow-downgrade to go back anyway.`);

  // From here on every step is also written there.
  const log = updateLogger(home);
  log(`Updating ${PRODUCT_NAME} ${from} → ${release.version}`);
  try {
    const managed = serviceSupported() && serviceInstalled(spec());
    if (
      managed &&
      !(await confirm(
        `Restart ${PRODUCT_NAME} to switch from ${from} to ${release.version}? Running Bot turns keep going in T3 Code.`,
        flags.yes,
      ))
    ) {
      stop("Not restarted. Run `kinbot update --yes` to switch.");
    }
    // The update is a state machine (update-guard.mts): back up the database, check T3 Code's version, switch, check the new
    // gateway answers and reaches T3, and put the old version and database back when it doesn't.
    if (compareVersions(release.version, from) < 0) {
      // (#170) An older version may read the keys and the password where they were before the keys' folder.
      if (bringsKeyBack() && !flags["bots-stopped"])
        stop(
          `${release.version} reads the vault key in ${home}, so Kinbot puts it back there, and a bot conversation that is open now could read it. Stop the bots' conversations in T3 Code first, then run \`${CLI_NAME} update ${release.version} --allow-downgrade --bots-stopped\`. New conversations can't see it. Nothing was changed.`,
        );
      const stale = await oldKeyCopiesStale({ always: true });
      if (stale.length) stop(`Couldn't put ${stale.join(", ")} back for the older version, so nothing was changed.`);
    }
    report(await updateTo(guard(from, managed, log), release), log, stop);
  } catch (error) {
    // Turned away by the lock (another update, or `kinbot rollback`, held it): this release was never tried, so the gateway's
    // automatic update looks at it again instead of counting it as failed (#85).
    if (error instanceof UpdateBusy)
      await autoUpdateStore()
        .then((store) =>
          store.turnedAway(
            release.version,
            readRun(home, () => {}),
          ),
        )
        .catch(() => {});
    stop(error instanceof Error ? error.message : String(error));
  }
}

/** The guarded update's pieces, wired to this install's files, service and gateway port. */
const guard = (from: string, managed: boolean, log: (line: string) => void) =>
  guardDeps({
    home,
    from,
    log,
    dbFile: path.join(appDirOf(), "kinbot.db"),
    outside: {
      managed,
      baseline: gatewayProbe(portOf()),
      probe: gatewayProbe(portOf()),
      ...serviceControl(spec()),
      ...verifyWindow(),
    },
  });

/** How long the new version has to prove itself (90 s). KINBOT_UPDATE_VERIFY_SECONDS shortens it for tests; 1 to 600. */
function verifyWindow() {
  const seconds = Number(process.env.KINBOT_UPDATE_VERIFY_SECONDS);
  return seconds >= 1 && seconds <= 600 ? { verifyMs: seconds * 1000, backMs: seconds * 1000 } : {};
}

/** What a finished update says to whoever ran it; a rolled-back or deferred one is a failure, with its reason. */
function report(run: UpdateRun, log: (line: string) => void, stop: (message: string) => never) {
  if (run.phase === "done") return void log(run.note ?? `${PRODUCT_NAME} ${run.to} is running.`);
  if (run.phase === "rolledBack")
    stop(
      `${run.reason}, so ${PRODUCT_NAME} went back to ${run.from}${run.answering ? "" : ", which isn't answering either"}. Logs: ${path.join(home, "logs", "gateway.log")}`,
    );
  if (run.phase === "deferred")
    stop(run.code === "download-failed" ? run.reason : `${PRODUCT_NAME} didn't update to ${run.to}: ${run.reason}`);
  stop(`The update to ${run.to} ended in ${run.phase}.`);
}

/** `update --resume` finishes an update whose updater died; the gateway starts it. Does nothing when no update is stuck. */
async function resumeCommand() {
  const log = updateLogger(home);
  const managed = serviceSupported() && serviceInstalled(spec());
  const run = await resumeUpdate(guard(currentVersion(), managed, log));
  if (!run) return say("No update is waiting to be finished.");
  if (run.phase !== "done") log(`The update to ${run.to} ended: ${run.reason}`);
  say(run.phase === "done" ? `${PRODUCT_NAME} ${run.to} is running.` : `The update to ${run.to} ended: ${run.reason}.`);
}

async function rollbackCommand(flags: Flags) {
  // With --restore-database the database goes back to its copy from before the last update (what changed since is kept beside it).
  // Everything that can say no is settled before anything is stopped, and the service is started again whatever happens after.
  const managed = serviceSupported() && serviceInstalled(spec());
  const restore = Boolean(flags["restore-database"]);
  const lock = (() => {
    try {
      return acquireUpdateLock(home);
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
  })();
  // The target and its backup are read under the lock, so an update that ends meanwhile can't change what this goes back to (#85).
  const refuse = (message: string): never => {
    lock.release();
    return fail(message);
  };
  try {
    const target = await previousVersionDir(home).catch((error): never =>
      refuse(error instanceof Error ? error.message : String(error)),
    );
    // The copy is the newest one taken by the version it goes back to: another version's database is not what that one can read.
    const backup = restore ? latestBackup(home, { from: path.basename(target) }) : null;
    if (restore && !backup) refuse(`There is no database backup taken by ${path.basename(target)} to restore.`);
    if (restore) {
      const hidden = databaseProblem(path.join(appDirOf(), "kinbot.db"));
      if (hidden) refuse(hidden);
    } // before anything is stopped
    if (restore && !managed && (await health()))
      refuse(
        `${PRODUCT_NAME} is running on its own, not as a service, so it can't be stopped from here, and its database can't be replaced while it runs. Stop it, then run \`${CLI_NAME} rollback --restore-database\` again.`,
      );
    const left = await readLink(runtimePaths(home).current); // Read under the lock, so no update moves it meanwhile
    // (#170) The version it goes back to may read the vault key and the tokens where they were before the keys' folder:
    // those copies are made equal to the keys' folder's first. One that can't be leaves the vault closed there, so it stops.
    const keysSettled = async () => {
      const stale = await oldKeyCopiesStale();
      if (stale.length)
        refuse(
          `Couldn't make ${stale.join(", ")} equal to the keys in ${appKeysDir(homedir(), home)}, and the earlier version reads them. Nothing was changed. Fix what the line above says, then run \`${CLI_NAME} rollback\` again.`,
        );
    };
    await keysSettled();
    // ("Acesso fino") Said before the switch, while it can still be stopped with Ctrl-C.
    const ignored = limitsIgnored(target, appKeysDir(homedir(), home), appDirOf());
    if (ignored.length) say(limitsWarning(path.basename(target), ignored));
    const paused = pausesWarning(target, appDirOf());
    if (paused) say(paused);
    const endless = endsWarning(target, appDirOf());
    if (endless) say(endless);
    const reserve = reserveLeft(target, appDirOf());
    if (reserve) say(reserve);
    // (#85) The gateway is stopped before the skip is written and started after it, so no gateway runs in between: one that
    // started an automatic update there would leave it pending, and the gateway that comes back would count it as failed.
    const control = serviceControl(spec());
    let stopped = false;
    if (!backup) {
      try {
        if (managed) {
          await control.stop();
          stopped = true;
        }
        const back = await rollback(home);
        await skipLeft(left);
        say(`Switched back to ${path.basename(back)}.`);
      } finally {
        if (stopped) await control.start();
      }
      if (readRun(home))
        say(
          "Your data wasn't changed. `kinbot rollback --restore-database` also puts the database back as it was before that update.",
        );
      return;
    }
    try {
      if (managed) {
        await control.stop();
        stopped = true;
      }
      // The database first: when it fails nothing else has changed, and the version that runs still matches its data.
      const aside = restoreDatabase({ backup, dbFile: path.join(appDirOf(), "kinbot.db") });
      say(
        `Put the database back as it was before the last update.${aside ? ` What changed since is kept at ${aside}.` : ""}`,
      );
      const back = await rollback(home);
      await skipLeft(left); // before the start below, so the new gateway reads the skip
      say(`Switched back to ${path.basename(back)}.`);
    } finally {
      if (stopped) await control.start();
    }
  } finally {
    lock.release();
  }
}

/** (#174) Executor's token as `.env` had it, when that is where the saved one came from. */
function executorEnvToken(keysDir: string): Record<string, string> {
  const saved = createSavedExecutorStore(path.join(keysDir, "executor.json")).read();
  if (!saved?.fromEnv) return {};
  const key = saved.backend === "cloud" ? "EXECUTOR_CLOUD_TOKEN" : "EXECUTOR_TOKEN";
  return process.env[`${key}_FILE`]?.trim() ? {} : { [key]: saved.token }; // a token file set since then is the one in use
}

/** (#170) Putting the old copies back would make a file that isn't there: a running session of an isolated bot isn't hiding it. */
function bringsKeyBack(): boolean {
  if (!isolationEnabled(home)) return false;
  const keysDir = appKeysDir(homedir(), home);
  const places = keyPlaces({ kinbotHome: home, keysDir, env: { ...readEnvFile(), ...process.env } });
  return places.moves.some((move) => existsSync(move.to) && !existsSync(move.from));
}

/**
 * (#170) Makes the old copies of the vault key and the tokens equal to the keys' folder's, for a version that reads them.
 * Returns the ones it couldn't.
 */
async function oldKeyCopiesStale({ always = false } = {}): Promise<string[]> {
  const keysDir = appKeysDir(homedir(), home);
  if (!existsSync(keysDir)) return [];
  // A version that already reads the keys' folder needs no old copy: none is made again for it.
  if (!always && !(await rollbackReachesOldLayout({ keysDir, runtimeHome: home, packageRoot }))) return [];
  const places = keyPlaces({ kinbotHome: home, keysDir, env: { ...readEnvFile(), ...process.env } });
  // An older version doesn't know the secrets moved: without its password it would open for anyone.
  const problem = secretsProblem(places, process.env);
  if (problem) {
    say(problem);
    return [places.secretsEnvFile];
  }
  const settled = await settleKeys(places, {
    mirror: true,
    isolated: isolationEnabled(home),
    warn: (line) => say(line),
  });
  const env = envWithSecrets(places, executorEnvToken(keysDir));
  if (env !== null) await writeUserFile(envFile, env, { isolated: isolationEnabled(home), warn: say });
  await restartKeeping(keysDir); // a start of this version, before the older one is there, must not drop them again
  return settled.stale;
}

/**
 * a rollback skips the version it left, or the automatic update installs it again at its next check. It runs under the update
 * lock: skipping clears the pending update the guarded update settles. A failure only warns, so the service still starts.
 */
async function skipLeft(left: string | null) {
  if (!left) return;
  try {
    await (await autoUpdateStore()).skip(path.basename(left));
    await skipInLegacyCopy(appDirOf(), path.basename(left)); // (#144) The version gone back to may read the old copy
  } catch (error) {
    console.error(
      `Could not mark ${path.basename(left)} as skipped, so the automatic update may install it again:`,
      error instanceof Error ? error.message : error,
    );
  }
}

async function serviceCommand([action = "status"]: string[]) {
  const s = spec();
  if (action === "install") {
    const file = await installService(installSpec());
    rememberRuntime();
    return say(`Installed ${file}`);
  } // --runtime / KINBOT_RUNTIME, and the choice is remembered
  if (action === "uninstall") {
    await uninstallService(s);
    return say("Removed the background service. Your Bots and settings are kept.");
  }
  if (action === "restart") {
    await restartService(s);
    return say("Restarted.");
  }
  if (action === "stop" || action === "start") {
    if (!serviceSupported() || !serviceInstalled(s))
      fail(`No background service is installed. Run \`${CLI_NAME} up\`.`);
    if (action === "stop") {
      await stopService(s);
      return say(`Stopped. Start it again with \`${CLI_NAME} service start\`; it also starts at your next login.`);
    }
    await startService(s);
    return say("Started.");
  }
  if (action === "migrate") return migrateCommand();
  if (action === "status") {
    // On macOS the file existing isn't the job running; ask launchd
    say(serviceInstalled(s) ? `Installed (${s.cli})` : "Not installed. Run `kinbot up`.");
    const launchd = await launchdOf();
    if (launchd) say(`launchd: ${describeLaunchd(launchd)}`);
    return;
  }
  fail(`Unknown service action: ${action}`);
}

/** Moves the installed service from Node to Bun, and back to Node when Bun never answers. The gateway starts this on its own, once; this runs it by hand. */
async function migrateCommand() {
  if (!serviceSupported() || !serviceInstalled(spec()))
    fail(`No background service is installed. Run \`${CLI_NAME} up\`.`);
  if (installedServiceRuntime() === "bun") return say("The service already runs on Bun.");
  const bunSpec = () => {
    const bun = findBun();
    if (!bun) throw new Error("Bun wasn't found. Install it from https://bun.sh.");
    if (!bunIsNewEnough(bun.version))
      throw new Error(`Bun ${bun.version} is older than ${MIN_BUN.join(".")}. Run \`bun upgrade\`.`);
    return serviceSpec({ cli: serviceCli(), home, runtime: "bun", bin: bun.path, ...keptFromInstalled() });
  };
  const result = await migrateService({
    home,
    version: currentVersion(),
    bunSpec,
    nodeSpec: () => {
      const text = installedServiceText();
      const kept = text ? keptNode(text) : undefined;
      return serviceSpec({
        cli: serviceCli(),
        home,
        runtime: "node",
        ...(kept ? { bin: kept } : {}),
        ...keptFromInstalled(),
      });
    }, // the way back is the Node the unit runs now
    serviceFile: installedServiceFile(),
    apply: (next) => applyService(next),
    reload: () => reloadService(spec()),
    answers: (runtime, timeoutMs) => gatewayAnswers(portOf(), runtime, timeoutMs),
    log: updateLogger(home),
    gatewayLog: path.join(home, "logs", "gateway.log"),
  });
  if (result === "done" && readRuntimeChoice(home)) writeRuntimeChoice(home, "bun");
  if (result === "done") {
    // (#84) The `kinbot` command follows the service onto Bun
    try {
      for (const file of moveLaunchersToBun({
        binDir: process.env.KINBOT_INSTALL_BIN_DIR || path.join(homedir(), ".local", "bin"),
        bun: bunSpec().bin,
      }))
        say(`${file} now runs on Bun.`);
    } catch (error) {
      console.error("Could not move the kinbot command to Bun:", error instanceof Error ? error.message : error);
    }
  }
  if (result !== "done") process.exitCode = 1;
  await forgetHelper({ home }); // (#84) Last, on a Mac: booting out the helper's own job ends this process
}

/** Takes Kinbot off the machine and keeps the data; `--purge` deletes it too, after asking. */
async function importCommand(flags: Flags) {
  // The one-time move of an old Kinbot from ~/.threebot (import-threebot.mts)
  const result = await runImportCommand({
    confirm: (question) => confirm(question, flags.yes),
    say,
    rollbackOnly: Boolean(flags.rollback),
  });
  if (result.code) process.exitCode = result.code;
}

async function uninstallCommand(flags: Flags) {
  if (process.platform === "win32") fail("No Windows, desinstale pelo menu Aplicativos do sistema.");
  const binDir = process.env.KINBOT_INSTALL_BIN_DIR || path.join(homedir(), ".local", "bin");
  const s = spec();
  await uninstallKinbot({
    home,
    binDir,
    purge: Boolean(flags.purge),
    say,
    removeAddress: async () => (await removeAddressCommand()).lines, // Only what Kinbot added, before the runtime folder goes
    serviceInstalled: () => serviceSupported() && serviceInstalled(s),
    removeService: () => uninstallService(s),
    confirm: (question) => confirm(question, flags.yes, CONFIRM_HINT_PT), // The question is in Portuguese
  });
}

// ---------- The address (issue #88) ----------

/**
 * portless, run by Bun from the verified copy (portless-copy.mts): the copy is checked against the pinned digest every time,
 * so a changed copy is rebuilt and one that can't be (the release's own portless differs) is refused. Null when it can't run.
 */
function portlessOf(): { portless: Portless; bun: string; entry: string } | null {
  // The Bun that is running this CLI when it is one (chosen by the launcher, never looked up on PATH); under Node, the usual lookup.
  const bun = process.versions.bun ? process.execPath : findBun()?.path;
  if (!bun) return null;
  try {
    const entry = stableEntry({ bundled: bundledPortless(here), dataDir: dataDirOf() });
    return { portless: createPortless({ bun, entry, exec: run }), bun, entry };
  } catch {
    return null;
  }
}

/** Takes PORTLESS_URL out of KINBOT_HOME/.env, when it is the one Kinbot wrote. */
async function unsetEnvValue(key: string, only?: string) {
  if (!existsSync(envFile)) return;
  const text = readFileSync(envFile, "utf8");
  const pattern = new RegExp(`^\\s*${key}\\s*=(.*)$`, "m");
  const found = pattern.exec(text);
  if (!found || (only !== undefined && parseEnv(`${key}=${found[1]}`)[key] !== only)) return;
  delete process.env[key];
  await writeUserFile(envFile, text.replace(pattern, "").replace(/\n{3,}/g, "\n\n"), {
    isolated: isolationEnabled(home),
    warn: say,
  });
}

const addressReportOf = (): Promise<AddressReport> =>
  addressReport({ kinbotHome: home, port: portOf(), portless: portlessOf()?.portless ?? null, env: process.env });

/** The ports of this install's gateways: the default's and each profile's. A route is removed only for one of these. */
function gatewayPorts(): number[] {
  const ports = [portOf()];
  try {
    for (const profile of readProfiles(home, portOf())) ports.push(profile.port);
  } catch {
    /* no profiles */
  }
  return ports;
}

/** Removes Kinbot's names and, when Kinbot started the proxy and nothing else uses it, what its setup changed (one password, for the root part). */
async function removeAddressCommand() {
  const tool = portlessOf();
  if (!tool) return { removed: [], kept: [], lines: ["portless can't run here, so nothing was changed."] };
  const result = await removeAddress({
    kinbotHome: home,
    portless: tool.portless,
    ports: gatewayPorts(),
    undoChanges: { elevate: createElevate(), exec: run, stateDir: stateDirOf(), dataDir: dataDirOf() },
  });
  return result;
}

async function addressCommand([action = "status"]: string[], flags: Flags) {
  if (action === "status") {
    const report = await addressReportOf();
    if (flags.json) return say(JSON.stringify(report, null, 2));
    return sayAddress(report);
  }
  if (action === "verify-copy") {
    // the proxy's unit runs this before each start: a copy that differs is rebuilt, one that can't be refuses the start
    stableEntry({ bundled: bundledPortless(here), dataDir: dataDirOf() });
    return;
  }
  if (action === "remove") {
    const result = await removeAddressCommand();
    for (const line of result.lines) say(line);
    await unsetEnvValue("PORTLESS_URL");
    if (result.removed.length) await restartIfManaged();
    return;
  }
  if (action !== "setup") fail(`Unknown address action: ${action}. Use setup, status, remove or verify-copy.`);
  // Exit 0: the name works. Exit 3: not set up (what was started is undone), and ${PRODUCT_NAME} stays at its old address.
  // Exit 4: set up, but this could not check that it answers (no curl): not a success, and said so.
  const stay = (lines: string[]) => {
    for (const line of lines) say(line);
    process.exitCode = 3;
  };
  if (flags.address === false || /^(off|0|no|false)$/i.test(process.env.KINBOT_ADDRESS ?? ""))
    return stay([`The name was not set up, as asked. ${PRODUCT_NAME} opens at ${fallbackUrl(portOf())}.`]);
  // Already there and working (the installer runs again, an update): nothing to ask, nothing to restart.
  const before = await addressReportOf();
  if (
    before.configured &&
    before.ready &&
    readRecord(home)?.routes.some((r) => r.name === "kinbot" && r.port === portOf())
  )
    return say(`${PRODUCT_NAME} already opens at ${before.url}.`);
  const tool = portlessOf();
  if (!tool)
    return stay([
      `The program that makes the name couldn't run here (or isn't the release Kinbot was made for). ${PRODUCT_NAME} still opens at ${fallbackUrl(portOf())}.`,
    ]);
  const result = await setupAddress({
    platform: process.platform,
    home: homedir(),
    kinbotHome: home,
    port: portOf(),
    portless: tool.portless,
    bunSource: tool.bun,
    dataDir: dataDirOf(),
    entry: tool.entry,
    cli: serviceCli(),
    stateDir: stateDirOf(),
    exec: run,
    elevate: createElevate(),
  });
  for (const line of result.lines) say(line);
  if (!result.ok) return stay([]);
  // The gateway learns its name from PORTLESS_URL, so it starts again to hear it, and then must answer through the name.
  await setEnv({ PORTLESS_URL: result.url });
  const restarted = await restartIfManaged();
  const answers = await answersThrough(result.url, restarted);
  if (answers === false) {
    say(
      "The name doesn't answer, so it is taken away again. The password may be asked once more, to put back what was changed.",
    );
    const undone = await removeAddressCommand();
    for (const line of undone.lines) say(line);
    await unsetEnvValue("PORTLESS_URL", result.url);
    await restartIfManaged();
    return stay([`${PRODUCT_NAME} still opens at ${fallbackUrl(portOf())}, as before.`]);
  }
  if (answers === null) {
    say(
      `The name ${result.url} is set up, but I couldn't check that it answers (there is no curl to ask with), so it is NOT verified.`,
    );
    say(
      `Open ${result.url} to see. If it doesn't open, type \`${CLI_NAME} doctor\`. ${PRODUCT_NAME} opens at ${fallbackUrl(portOf())} in any case.`,
    );
    process.exitCode = 4;
    return;
  }
  say(`${PRODUCT_NAME} opens at ${result.url}`);
}

/** The gateway answers at the name (curl checks the certificate as a browser does), a few tries while it starts. null: no curl, so not checked. */
async function answersThrough(url: string, waited: boolean): Promise<boolean | null> {
  for (let i = 0; i < (waited ? 10 : 20); i++) {
    const answer = probeWithCurl(url);
    if (answer === null) return null;
    if (answer) return true;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

function sayAddress(report: AddressReport) {
  if (!report.configured) {
    say(
      `Address:   ${report.fallback} (no name set up; \`${CLI_NAME} address setup\` gives ${PRODUCT_NAME} https://kinbot.localhost)`,
    );
    return;
  }
  say(
    `Address:   ${report.url ?? "?"}${report.ready ? "" : " (not working right now)"}; the old address ${report.fallback} works too`,
  );
  say(
    `  Proxy:       ${report.proxy === "running" ? "running" : report.proxy === "stopped" ? "not running" : "unknown"}`,
  );
  say(
    `  Certificate: ${report.trusted === true ? "trusted" : report.trusted === false ? "not trusted by this computer" : "unknown"}`,
  );
  say(
    `  Name:        ${report.route === "ok" ? "goes to " + PRODUCT_NAME : report.route === "missing" ? "not registered" : report.route === "elsewhere" ? "goes to another program" : "unknown"}`,
  );
}

/** `kinbot doctor`: what is wrong, in plain words. Exit 1 when something is. */
async function doctorCommand(flags: Flags) {
  const h = await health();
  const address = await addressReportOf();
  const managed = serviceSupported() && serviceInstalled(spec());
  const record = readRecord(home);
  const copy = record?.changes.unit ? copyState(dataDirOf()) : null; // the copy of portless the proxy's service runs
  const bunCopy = record?.changes.unit ? bunCopyState(dataDirOf()) : null; // and the copy of Bun that runs it
  const memory = await memoryDoctor(home);
  const problems: string[] = [];
  const keysDir = appKeysDir(homedir(), home);
  const secretsLost = secretsProblem(
    keyPlaces({ kinbotHome: home, keysDir, env: process.env }),
    process.env, // filled from `.env` and secrets.env above
  );
  if (secretsLost) problems.push(secretsLost);
  const databaseIssue = databaseProblem(path.join(appDirOf(), "kinbot.db"));
  if (databaseIssue) problems.push(databaseIssue);
  if (!h && !secretsLost)
    problems.push(
      `${PRODUCT_NAME} doesn't answer at ${fallbackUrl(portOf())}. Start it with \`${CLI_NAME} service restart\`; the log is ${path.join(home, "logs", "gateway.log")}.`,
    );
  // (#245) Each gateway says whether another program has the other address `localhost` means: this one, and the profiles'.
  const host = String(settings().HOST || "127.0.0.1");
  if (h?.localhostTaken) problems.push(localhostTakenMessage(portOf(), host));
  const others = h ? readProfiles(home, portOf()).filter((profile) => !profile.archived) : [];
  for (const [profile, answer] of await Promise.all(others.map(async (p) => [p, await profileHealth(p)] as const)))
    if (answer?.localhostTaken) problems.push(localhostTakenMessage(profile.port, "127.0.0.1", profile.name));
  if (address.configured && !address.ready)
    problems.push(
      `The name ${address.url} isn't working${address.proxy !== "running" ? ": the proxy that serves it isn't running" : address.trusted === false ? ": this computer doesn't trust its certificate" : address.route !== "ok" ? ": it isn't registered for " + PRODUCT_NAME : ""}. ${PRODUCT_NAME} still opens at ${address.fallback}. \`${CLI_NAME} address setup\` sets it up again.`,
    );
  if (bunCopy === "changed" || bunCopy === "missing")
    problems.push(
      `The copy of Bun the proxy runs is ${bunCopy === "changed" ? "not the one Kinbot made" : "missing"}, so the proxy's service refuses to start. Type \`${CLI_NAME} address setup\` after \`${CLI_NAME} address remove\` to make it again.`,
    );
  if (copy === "changed")
    problems.push(
      `The program the proxy runs was changed. It is put back from ${PRODUCT_NAME}'s own copy the next time the proxy starts; to do it now: \`${CLI_NAME} address verify-copy\`.`,
    );
  if (flags.json) {
    say(
      JSON.stringify(
        {
          version: currentVersion(),
          gateway: Boolean(h),
          service: managed,
          address,
          proxyProgram: copy,
          proxyBun: bunCopy,
          memorySearch: { pinned: memory.pinned, installed: memory.installed, off: memory.off },
          problems,
        },
        null,
        2,
      ),
    );
    if (problems.length) process.exitCode = 1;
    return;
  }
  say(`${PRODUCT_NAME} ${currentVersion()}`);
  say(`Gateway:   ${h ? `running ${h.version} at ${fallbackUrl(portOf())}` : "not running"}`);
  say(`Service:   ${managed ? "installed" : "not installed"}`);
  sayAddress(address);
  say(`Memory search: ${memory.line}`); // (#112) Said, never a problem: the bots keep their files without it
  if (memory.problem) say(`  ${memory.problem}`);
  if (copy)
    say(
      `  Proxy program: ${copy === "ok" ? "as released" : copy === "changed" ? "CHANGED" : "missing"}${bunCopy ? `; its Bun: ${bunCopy === "ok" ? "as copied" : bunCopy === "changed" ? "CHANGED" : "missing"}` : ""}`,
    );
  say(problems.length ? "\nWhat to do:" : "\nEverything looks fine.");
  for (const line of problems) say(`  - ${line}`);
  if (problems.length) process.exitCode = 1;
}

async function restartIfManaged() {
  if (serviceSupported() && serviceInstalled(spec())) {
    await restartService(spec());
    await waitForHealth({ timeoutMs: 45000 });
    return true;
  }
  say(`Restart ${PRODUCT_NAME} for this to take effect.`);
  return false;
}

/** Kinbot is opened to other devices only once it has an account, as in the app. */
function requireAccount(why: string) {
  const state = accountSummary()?.state;
  if (state === "unreadable") fail("The account can't be read; the gateway's log says why.");
  if (state !== "ready") fail(`${why} Create your account first: \`${CLI_NAME} setup-link\` prints the link to do it.`);
}

async function tailscaleCommand([action = "status"]: string[], { restart = true }: { restart?: boolean } = {}) {
  const store = await accessStore({ read: action === "status" });
  const ts = createTailscale();
  const state = await ts.status();
  const saved = (await store.read()).tailscale;
  if (action === "status") {
    if (!state.installed) return say("Tailscale isn't installed. Get it at https://tailscale.com/download");
    say(`Tailscale: ${state.state}${state.dnsName ? ` as ${state.dnsName}` : ""}`);
    return say(
      saved?.enabled && state.dnsName
        ? `Kinbot: ${tailnetUrl(state.dnsName, saved.httpsPort)}`
        : "Kinbot: not served. Run `kinbot tailscale on`.",
    );
  }
  if (action === "off") {
    // Only remove the route if it still points at Kinbot's listener.
    if (saved?.httpsPort && serveOwner(await ts.serveConfig(), saved.httpsPort) === `http://127.0.0.1:${saved.port}`)
      await ts.unserve(saved.httpsPort).catch(() => {});
    await store.update({ tailscale: { ...saved, enabled: false } });
    say("Tailscale link off.");
    if (restart) await restartIfManaged();
    return;
  }
  if (action !== "on") fail(`Unknown tailscale action: ${action}`);
  requireAccount("A Tailscale link opens Kinbot on your other devices.");
  if (!state.installed) fail("Install Tailscale first: https://tailscale.com/download");
  if (!state.running)
    fail(
      state.authUrl
        ? `Sign in to Tailscale: ${state.authUrl}`
        : "Start Tailscale and sign in (`tailscale up`), then try again.",
    );
  if (!state.https)
    fail("Turn on HTTPS certificates for your tailnet at https://login.tailscale.com/admin/dns, then try again.");
  const port = saved?.port || portOf() + 1;
  const localUrl = `http://127.0.0.1:${port}`;
  const pick = pickServePort(await ts.serveConfig(), localUrl);
  if (!pick) fail(`Every HTTPS port ${PRODUCT_NAME} tries is already used by Tailscale Serve.`);
  if (!pick.ours) await ts.serve(pick.port, localUrl);
  await store.update({ tailscale: { enabled: true, port, httpsPort: pick.port, users: [state.login!.toLowerCase()] } });
  say(`${PRODUCT_NAME} on your tailnet: ${tailnetUrl(state.dnsName!, pick.port)} (only ${state.login})`);
  if (restart) await restartIfManaged();
}

async function tunnelCommand([action = "status"]: string[]) {
  const store = await accessStore({ read: action === "status" });
  const saved = await store.read();
  if (action === "status") {
    const url = await fs.readFile(path.join(appDirOf(), "tunnel-url"), "utf8").catch(() => "");
    return say(saved.tunnel?.enabled ? `Cloudflare link: ${url.trim() || "starting…"}` : "Cloudflare link: off");
  }
  if (action === "off") {
    await store.update({ tunnel: { enabled: false } });
    say("Cloudflare link off.");
    return void (await restartIfManaged());
  }
  if (action !== "on") fail(`Unknown tunnel action: ${action}`);
  requireAccount("A Cloudflare link is public.");
  if (!findCloudflared(home)) {
    say("Downloading cloudflared");
    await installCloudflared(home);
  }
  await store.update({ tunnel: { enabled: true } });
  if (await restartIfManaged()) {
    for (let i = 0; i < 45; i++) {
      const url = await fs.readFile(path.join(appDirOf(), "tunnel-url"), "utf8").catch(() => "");
      if (url.trim()) return say(`Cloudflare link: ${url.trim()}`);
      await new Promise((r) => setTimeout(r, 1000));
    }
    say("The tunnel is starting; `kinbot tunnel status` shows the link.");
  }
}

/** (#240) The accounts, shared with a gateway that may be running. */
async function accounts() {
  const keys = await keysDirOf();
  return openAccountStore(keys, { beforeWrite: () => checkKeys(keys) });
}
/** What `status` says of the account, without making anything: null when there is none, and "unreadable". */
function accountSummary() {
  const keys = appKeysDir(homedir(), home);
  if (!existsSync(path.join(keys, ACCOUNT_DB))) return null;
  try {
    const store = openAccountStore(keys);
    try {
      const owner = store.owner();
      if (owner) return { state: "ready" as const, twoSteps: owner.twoSteps };
      // BOT_PASSWORD closes the install meanwhile (gateway.mts).
      const closed = Boolean(settings().BOT_PASSWORD) && !existsSync(path.join(home, ".has-account"));
      return store.meta("setup") === "required" && !closed ? { state: "setup" as const } : null;
    } finally {
      store.close();
    }
  } catch {
    return { state: "unreadable" as const };
  }
}
/** The app's address with a one-use token after `#`, where no server or log sees it. */
function linkTo(name: "setup" | "password", token: string) {
  const base = typeof flags.url === "string" ? flags.url : `http://127.0.0.1:${portOf()}/`;
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    fail(`Not an address: ${base}`);
  }
  if (!/^https?:$/.test(url.protocol)) fail(`Not a web address: ${base}`);
  url.hash = `${name}=${token}`;
  return url.href;
}
// The link alone goes to stdout, so the installer can open it; what it is for, to stderr.
const explain = (line: string) => void process.stderr.write(line + "\n");

async function setupLinkCommand(flags: Flags) {
  if (flags["if-needed"] && accountSummary()?.state !== "setup") return;
  const store = await accounts();
  try {
    if (store.owner())
      fail(`This ${PRODUCT_NAME} already has an account. For a new password: \`${CLI_NAME} password\`.`);
    const link = linkTo("setup", store.mintLink("setup"));
    explain("Open this link to create your account. It works once, for a day; another setup-link replaces it.");
    say(link);
  } finally {
    store.close();
  }
}

/** (stage 4) The link in the action log of each organization the person is in: made by the server owner, at the terminal. */
function notePasswordLink(store: ReturnType<typeof openAccountStore>, orgs: { orgId: string }[], personId: string) {
  const log = createActionLog({
    keysDir: appKeysDir(homedir(), home),
    person: (id) => store.user(id),
    owner: () => ({ id: store.owner()?.id ?? null, name: store.owner()?.name ?? "" }),
    beforeWrite: () => checkKeys(appKeysDir(homedir(), home)),
  });
  try {
    for (const { orgId } of orgs)
      log.record({
        orgId,
        actor: { personId: null, serverOwner: true },
        kind: "person.password-link",
        subject: { id: personId },
      });
  } finally {
    log.close();
  }
}

/** `kinbot password --person <email>`: a link for someone who came by an invite, who has lost their password. */
async function personPasswordCommand(email: string, flags: Flags) {
  if (flags["reset-2fa"])
    fail("Turning off a person's two steps isn't done from here yet. Ask them to use their backup codes.");
  const store = await accounts();
  try {
    const person = store.userByEmail(email);
    if (!person || person.id === store.owner()?.id)
      fail(
        person
          ? `That is this ${PRODUCT_NAME}'s owner. Use \`${CLI_NAME} password\` for them.`
          : "No person has that e-mail.",
      );
    const people = createPeopleStore(store, { exists: () => false, roomOrg: () => null });
    const made = people.createResetFor(person.id);
    if (!made) fail("No link could be made for that person.");
    notePasswordLink(store, people.membershipsOf(person.id), person.id);
    explain(`Send this link to ${person.name}. It works once, for a day, and signs out every device of theirs.`);
    say(linkTo("password", made.secret));
  } finally {
    store.close();
  }
}

async function passwordCommand(flags: Flags) {
  if (Object.hasOwn(flags, "person")) {
    // Never fall back to the owner's link when the e-mail is missing: that would be someone else's password.
    if (typeof flags.person !== "string" || !flags.person.trim()) fail("Give the person's e-mail: --person <email>");
    return personPasswordCommand(flags.person.trim(), flags);
  }
  const store = await accounts();
  try {
    const owner = store.owner();
    if (owner) {
      const resetTwoSteps = Boolean(flags["reset-2fa"]);
      const link = linkTo("password", store.mintLink("password", { resetTwoSteps }));
      explain(
        `Open this link to choose a new password${resetTwoSteps ? " and turn two steps off" : ""}. It works once, for 30 minutes, and signs out every device.`,
      );
      // The next sign-in asks for it. Only to the person at the terminal: never to a file or a log.
      if (process.stderr.isTTY) explain(`The account's e-mail: ${owner.email}`);
      return say(link);
    }
    if (flags["reset-2fa"]) fail(`This ${PRODUCT_NAME} has no account yet, so it has no two steps to turn off.`);
  } finally {
    store.close();
  }
  const first = await ask("New password: ", { secret: true });
  if (first.length < MIN_PASSWORD) fail(`Use at least ${MIN_PASSWORD} characters.`);
  if (process.stdin.isTTY && (await ask("Again: ", { secret: true })) !== first) fail("The passwords don't match.");
  const keys = await keysDirOf(); // The keys' folder first, so the password goes in it
  await (await accessStore()).update({ password: await hashPassword(first) });
  // A new session secret signs out every device that signed in before. a new device-cookie key too
  for (const name of ["session-secret", "device-secret"]) {
    checkKeys(keys);
    await replaceFile(path.join(keys, name), randomBytes(32).toString("hex"), 0o600);
  }
  say("Password set. Every device signs in again with it.");
  await restartIfManaged();
}

// The paths the isolation plan needs, as the gateway works them out (gateway.mts)
function isolationPathsOf(): IsolationPaths {
  const env = { ...readEnvFile(), ...process.env };
  return {
    home: homedir(),
    kinbotHome: home,
    botsRoot: env.BOTS_ROOT || path.join(home, "bots"),
    vaultFile: env.VAULT_FILE || path.join(home, "vault.enc"),
    vaultKeyFile: env.VAULT_KEY_FILE || path.join(home, ".vault-key"),
    t3Userdata: env.T3_STATE_DIR ?? path.join(homedir(), ".t3", "userdata"),
    runtime: (() => {
      try {
        return stableRuntime(currentRuntime());
      } catch {
        return process.execPath;
      }
    })(),
  };
}

/**
 * The way out when the app can't be reached: a link that appeared on the way to KINBOT_HOME or the keys makes the
 * gateway answer 503 to everything, the screen with the switch included. `off` does what the switch does: T3 Code's
 * Claude goes back to the binary it had, the saved state says off, and the service restarts (taking the bots' Claude
 * settings back out as it starts).
 */
async function isolationCommand([action = "status"]: string[]) {
  if (!["status", "off"].includes(action))
    fail(`Unknown isolation action: ${action}. Use \`${CLI_NAME} isolation status\` or \`${CLI_NAME} isolation off\`.`);
  const token = primaryToken();
  const t3Url = String(settings().T3_URL || "http://127.0.0.1:3773").replace(/\/$/, "");
  let client: T3Client | undefined;
  const isolation = createIsolation({
    paths: isolationPathsOf(),
    rpc: async () => {
      if (client) return client;
      if (!token) throw new Error(`No T3 token: run \`${CLI_NAME} up\` first.`);
      const opened = new T3Client({ baseUrl: t3Url, token, clientLabel: "kinbot-cli", timeoutMs: 15_000 });
      await opened.connect();
      opened.timeoutMs = undefined;
      return (client = opened);
    },
  });
  const done = <T,>(value: T) => (client?.close(), value);
  if (action === "off") {
    const result = done(await isolation.disable());
    if (result.error) fail(`Couldn't turn it off: ${result.error} Is T3 Code running at ${t3Url}?`);
    say("Bots are no longer isolated: T3 Code runs Claude as it did before.");
    await restartIfManaged();
    return;
  }
  const state = done(await isolation.status());
  if (flags.json) return say(JSON.stringify(state, null, 2));
  say(
    `Isolation: ${state.enabled ? "on" : "off"}${state.enabled ? (state.active === null ? " (T3 Code didn't answer)" : state.active ? ", T3 Code runs the wrapper" : ", but T3 Code doesn't run the wrapper") : ""}`,
  );
  if (!state.supported && state.reason) say(`Not available here: ${state.reason}`);
  if (state.error) say(`Last error: ${state.error}`);
  if (state.enabled) say(`Turn it off from here with \`${CLI_NAME} isolation off\`.`);
}

async function bridgeCommand(args: string[]) {
  const action = args[0] ?? "status";
  if (!["install", "uninstall", "status"].includes(action)) fail(`Unknown bridge action: ${action}`);
  const bridgePath = path.join(here, "kinbot-mcp-bridge.mts");
  if (action !== "status" && !existsSync(bridgePath)) fail(`The bridge is missing: ${bridgePath}`);
  const runtime = action === "install" ? (askedRuntime() ?? currentRuntime()) : undefined;
  const options = { bridgePath, ...(runtime ? { command: stableRuntime(runtime) } : {}) }; // The runtime asked for, else the one running this CLI
  const result =
    action === "install"
      ? await installAntigravityBridge(options)
      : action === "uninstall"
        ? await uninstallAntigravityBridge(options)
        : { changed: false, status: await antigravityBridgeStatus(options), backup: null };
  if (flags.json) return say(JSON.stringify({ action, ...result }, null, 2));
  const { status } = result;
  say(`Antigravity config: ${status.configPath}`);
  say(`Bridge: ${status.bridgePath}`);
  say(
    `Status: ${status.installed ? "installed" : "not installed"}${status.bridgeExists ? "" : " (bridge file missing)"}`,
  );
  if (status.otherServers.length) say(`Other MCP servers kept: ${status.otherServers.join(", ")}`);
  if (result.backup) say(`Backup: ${result.backup}`);
  if (action === "install" && result.changed) say("Restart Antigravity or start a new T3 thread to load it.");
}

// Every command reads KINBOT_HOME/.env, without overriding the real environment.
// While bots are isolated, only Kinbot's own settings: a key that starts code (NODE_OPTIONS, PATH, CLOUDFLARED_PATH) is never taken from it
await finishSaves(home); // (#248) a save of it a power cut stopped
const fromEnvFile = envFileSettings(readEnvFile(), { isolated: isolationEnabled(home) });
for (const [k, v] of Object.entries(fromEnvFile.settings)) if (process.env[k] === undefined) process.env[k] = v;
// (#170) The secrets `.env` no longer carries are in the keys' folder; a line set in `.env` again wins (and moves there at the next start).
for (const [k, v] of Object.entries(readSecretsEnv(path.join(appKeysDir(homedir(), home), SECRETS_ENV))))
  if (process.env[k] === undefined) process.env[k] = v;
if (fromEnvFile.ignored.length)
  process.stderr.write(
    `${CLI_NAME}: ignored in ${envFile}, not ${PRODUCT_NAME} settings: ${fromEnvFile.ignored.join(", ")}. Set them in the service's environment instead.\n`,
  );
// While bots are isolated, the programs this CLI (and the update it runs) starts by name are ones no bot can change
guardBinaries({ isolated: () => isolationEnabled(home), locked: () => lockedOf(isolationPlan(isolationPathsOf())) });
if (!process.env[RUNTIME_ENV]?.trim()) {
  const chosen = readRuntimeChoice(home);
  if (chosen) process.env[RUNTIME_ENV] = chosen;
} // a runtime chosen on purpose (KINBOT_HOME/runtime-choice) counts as KINBOT_RUNTIME
const { flags, rest } = parseArgs(process.argv.slice(2));
const [command, ...args] = rest;
try {
  if (flags.version || command === "version") say(currentVersion());
  else if (!command || flags.help || command === "help") say(HELP);
  else if (command === "up") await up(flags);
  else if (command === "serve") await serve();
  else if (command === "import-threebot") await importCommand(flags);
  else if (command === "profile") await profilesCommand(args, flags);
  else if (command === "status") await status(flags);
  else if (command === "update") await update(flags, args);
  else if (command === "rollback") await rollbackCommand(flags);
  else if (command === "service") await serviceCommand(args);
  else if (command === "tailscale") await tailscaleCommand(args);
  else if (command === "tunnel") await tunnelCommand(args);
  else if (command === "bridge") await bridgeCommand(args);
  else if (command === "password") await passwordCommand(flags);
  else if (command === "setup-link") await setupLinkCommand(flags);
  else if (command === "key")
    await keyCommand(args, flags, {
      ready: () => existsSync(path.join(appKeysDir(homedir(), home), ACCOUNT_DB)),
      open: accounts,
      appDir: appDirOf(),
      ask,
      say,
      explain,
      fail,
      cli: CLI_NAME,
    });
  else if (command === "isolation") await isolationCommand(args);
  else if (command === "uninstall") await uninstallCommand(flags);
  else if (command === "memory")
    await memoryCommand(args[0] ?? "status", {
      home,
      say,
      fail,
      json: Boolean(flags.json),
      cli: CLI_NAME,
      serviceRunning: () => serviceRunning(spec()),
    });
  else if (command === "address") await addressCommand(args, flags);
  else if (command === "doctor") await doctorCommand(flags);
  else if (command === "channels") {
    const keys = await keysDirOf();
    checkKeys(keys);
    await channelsCommand(args, { keysDir: keys, ask, say, explain, fail, json: Boolean(flags.json) });
  } else fail(`Unknown command: ${command}. Run \`${CLI_NAME} help\`.`);
} catch (error) {
  fail(saidToOwner(error));
}
