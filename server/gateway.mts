// Bot gateway: serves the web app, guards it with a password, proxies T3 Code,
// and reads/writes the small JSON files that describe Bots. No database.
import { createPendingQueue, MAX_CLIENT_BUFFERED_BYTES, MAX_UPSTREAM_BUFFERED_BYTES, MAX_WS_PAYLOAD, messageBytes, sendWithin } from "./ws-limits.mts";
import { createCloudTranscription, LIVE_CONNECT_MS, MAX_AUDIO_BYTES, MAX_LIVE_FRAME_BYTES, relayLiveDictation } from "./cloud-transcription.mts";
import http, { type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from "node:http";
import { createServer as createNetServer, type AddressInfo, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { promises as fs, existsSync, readFileSync, unlinkSync, watch } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, WebSocket, type RawData } from "ws";
import { renderAgentsMd, mergeManaged, type TemplateSettings } from "./bot-template.mts";
import { memorySignature, readMemoryFiles, readSnapshot, saveMemoryFile, type MemorySnapshot } from "./memory.mts";
import { memoryTidyPrompt, setMemoryTidy, type MemoryTidyFrequency } from "./memory-tidy.mts";
import { ADOPTED_INSTRUCTIONS, instructionTextError, readAdoptedInstructions, readInstructions, readTextIfExists, sanitizeInstructions, saveInstructions, type InstructionsTarget } from "./instructions.mts";
import { withFileLock } from "./file-lock.mts";
import { syncT3AntigravityBridge } from "./harness-bridge.mts";
import { tokenForBot, tokenMatches } from "./bot-token.mts";
import { createSiteIcons, normalizeDomain } from "./site-icons.mts";
import { createCompressionCache, encodeBody, isCompressible, pickEncoding } from "./static-compression.mts";
import { startProvisioner } from "./provisioner.mts";
import { keepThreadsActive, settleQuietThreads } from "./auto-settle.mts";
import { archivedBotIdentities } from "./bot-identities.mts";
import { createMainBotRegistry, type Bot, type BotPatch } from "./main-bot.mts";
import { createBotMap, readBotMapThread } from "./bot-map.mts";
import { withRoomThreads } from "./fork-bot-talk.mts"; // fork: the Bot map knows a Bot's room threads
import {
  CLAUDE_FILE, CODEX_FILE, CONFIG_FILES, LOCAL_ENVIRONMENT, archiveAdoptedData, createAdoptedData, excludePatterns, gitRepo, mergeJsonFile, planAdoption,
  projectAgentsMd, readAdopted, registerAdopted, samePath, undoAdoptionFiles, unregisterAdopted, updateAdopted, withProjectAgents,
  writeExcludeBlock, type AdoptedBot, type AdoptedFile,
} from "./adopted-bots.mts";
import { createHash } from "node:crypto";
import { createEnvironmentRouter, environmentPath, type EnvironmentTarget } from "./environment-routes.mts";
import { createThreadLinkResolver } from "./thread-link.mts";
import { createMachines, pairedRoutesFile, readRoutes, type Machine, type PeerLink } from "./machines.mts";
import { createOutageAlerts, remoteThreads, type BotWork } from "./machine-alerts.mts";
import { createAlertPost } from "./fork-alert-post.mts"; // fork
import { createT3Mcp, T3ToolError } from "./t3-mcp.mts";
import type { CodingWork } from "./bot-template.mts";
import { accessTokenFrom, createAccessVerifier } from "./access.mts";
import { createVault, loadOrCreateKey } from "./vault.mts"; // fork: loadOrCreateKey
import { createBotTools, handleMcpHttp, type ExtraTools, type McpAuth } from "./vault-mcp.mts";
import { T3Client } from "./t3rpc.mts";
import { executorConfiguration, executorMcpDefinition, publicExecutorConfiguration, type ExecutorProfile } from "./executor-config.mts";
import { createExecutorClient } from "./executor-client.mts";
import { createThreadMeta, createThreadPreviews } from "./thread-meta.mts";
import { roomThreadIds } from "./fork-room-preamble.mts"; // fork
import { createRoutineHistoryRoutes } from "./routine-history.mts";
import { createRoutineAlertRoutes, createRoutinePrefs, routineOwner } from "./routine-alerts.mts"; // fork: routineOwner, for spend caps
import { createPushNotifier, createPushStore, type PushPayload } from "./push.mts";
import { restartNotice, restartNoticeDue, stoppedUnexpectedly } from "./fork-notices.mts"; // fork: Kinbot says when it came back from a crash
import { objectAvatarPatch } from "./object-avatars.mts";
import { avatarColorPatch } from "../shared/avatar-color.mts";
import { allowedOrigins, sameOriginRequest } from "./request-origin.mts";
import { createFileOnce, holdsFolder, removeInside, unreadableFolder, replaceFile, replaceFileSync, writeInside } from "./fork-safe-write.mts"; // fork
import { safeEqual } from "./safe-equal.mts";
import { createAccessStore, createRemoteAccess, remoteAppOrigin } from "./remote-access.mts";
import {
  DEFAULT_UPDATE_INTERVAL_MS,
  DEFAULT_UPDATE_JITTER_RATIO,
  channelFor,
  createUpdateChecker,
  currentVersion,
  installedRuntime,
  runtimePaths,
  startUpdateChecks,
  startUpdater,
  updateLogger,
} from "./release.mts";
import { botThreadOwner, botThreads, busyBotThreads, createAutoUpdateStore, createAutoUpdater, versionInstalled, type BotThread } from "./auto-update.mts";
import { checkReadiness } from "./fork-readiness.mts"; // fork: /api/health/ready, what a guarded update checks after it switches
import { readRun, summarize } from "./fork-update-run.mts"; // fork: the guarded update's saved state
import { startResume } from "./fork-update-resume.mts"; // fork: the updater that finishes an update whose updater died
import { exposureConfig, landingPath, onTailnet, tailnetUserAllowed } from "./exposure.mts";
import { createProjects } from "./projects.mts";
import { createRooms } from "./rooms.mts";
import { createRoomEngine } from "./room-turn.mts";
import { createRoomRoutes, type RoomBotView } from "./rooms-routes.mts"; // fork: the Bot view type
import { createRoomDiscussions, followNotify, roomHasPending } from "./fork-room-discussions.mts"; // fork
import { createRoomDiscussionFlow, createRoomDiscussionRoutes } from "./fork-room-routes.mts"; // fork
import { createRoomMcpTools } from "./fork-room-mcp.mts"; // fork
import { PROJECT_TOOLS, createProjectTools } from "./projects-mcp.mts";
import { createProjectRoutes } from "./projects-routes.mts";
import { BETA_DEFAULTS, betaSettings, patchBeta, settleBetaDefaults, type SavedSettings } from "./beta.mts";
import { DEFAULT_PALETTE, PALETTE_VERSION, settlePalette } from "./palette.mts"; // fork: Kinbot's palette is the default
import { applyChatPermissions } from "./chat-permissions.mts";
import { aggregateTurnUsage, createTelemetry, MIN_T3_FOR_TOKENS, versionAtLeast, type PayloadInput } from "./telemetry.mts";
import { accountsFromBuckets, createUsageLedger, dayIn, nextScanWatermark, turnsFromProjection, usageDays, usageEntryFilter, type UsageEntry } from "./bot-usage.mts";
import { AVATAR_BODY_LIMIT, avatarImagePatch, decodeAvatarImage, storeAvatarImage, readAvatarImage } from "./avatar-images.mts";
import { APP_BADGE_URL, appBadgePng, botBadgePng, botFace, botIdentity, roomIdentity } from "./bot-icons.mts"; // fork: botIdentity, for spend pushes
import { desktopPatch } from "./desktop.mts";
import { createEventStream } from "./routes/events.mts";
import { createAuthRoutes } from "./routes/auth.mts";
import { createBotRoutes } from "./routes/bots.mts";
import { createBotOnce } from "./fork-bot-create.mts"; // fork
import { createMachineRoutes } from "./routes/machines.mts";
import { createMcpRoutes } from "./routes/mcp.mts";
import { createMcpServers } from "./mcp-servers.mts";
import { createWebhookRoutes } from "./routes/webhooks.mts";
import type { HttpError } from "./routes/router.mts";
import { createDatabase } from "./db.mts";
import { createT3Adapter } from "./t3-adapter.mts";
import { sandboxConfig } from "./sandbox.mts";
import { addLocalProfile, createProfileT3Guard, editProfile, isLocalProfileRequest, profileConnections, profileDirectory, readProfiles, removeProfile, renewProfileToken, startProfileGateways } from "./profiles.mts";
import { CLI_NAME, PRODUCT_NAME } from "../shared/brand.mts"; // fork
import { globalRuntimeMode } from "../shared/access-level.mts"; // fork
import { createAccessLevelStore, createAccessReconciler, createReconnector, createSharedConnection, T3_CONNECT_TIMEOUT_MS, withLevels, withoutLevel, withSavedLevel } from "./fork-access.mts"; // fork
import { createAccessRoutes } from "./fork-access-routes.mts"; // fork
import { flowRegistry, startCli } from "./fork-providers-cli.mts"; // fork
import { createProviders } from "./fork-providers.mts"; // fork
import { createProviderRoutes, requestIsRemote } from "./fork-providers-routes.mts"; // fork
import { createOnboardingRoutes, createOnboardingStore } from "./fork-onboarding.mts"; // fork
import { createDismissedRoutes, createDismissedStore } from "./fork-needs-dismissed.mts"; // fork: failures dismissed from Needs you
import { openChannelToParent } from "./fork-ipc.mts"; // fork
import { currentRuntime, stableRuntime } from "./fork-runtime.mts"; // fork
import { runtimeNote } from "./fork-migrate.mts"; // fork
import { listenOnHeld } from "./fork-listen.mts"; // fork
import { configHome, guardCommand, hardeningRecordFile, isolationPlan, linkedSecret, makeHiddenPaths, syncClaudeHardening, type IsolationPaths } from "./fork-isolation.mts"; // fork
import { guardBinaries, lockedOf } from "./fork-binaries.mts"; // fork
import { assertAppKeys, isolationTrustProblem, prepareAppKeys } from "./fork-app-keys.mts"; // fork
import { createSpendGuard, createPriceSource, type GuardTask } from "./fork-spend.mts"; // fork: spend and caps (#55, #56)
import { liveRunFromProjection, recently, type LiveProjection } from "./fork-spend-live.mts"; // fork
import { createSpendRoutes } from "./fork-spend-routes.mts"; // fork
import { spendPush } from "./fork-spend-notice.mts"; // fork
import { isTaggedBotChat } from "../shared/bot-chat.mts"; // fork
import { parseCapKey } from "../shared/spend-cap.mts"; // fork
import { createIsolation, createIsolationRoutes, isolatedInstances, isolationEnabled, PASSWORD_KEEPS_ISOLATION, requestAuthed } from "./fork-isolation-control.mts"; // fork

/** A browser tab as T3's preview.list reports it; only the fields used here. */
type PreviewSession = { runtime?: string; tabId: string; navStatus?: { url?: string; title?: string } };
/** A new Bot as the app posts it. objectAvatarPatch and decodeAvatarImage check the avatar fields. */
type NewBot = {
  name?: string; label?: string; shape?: string; color?: string; material?: unknown; avatarDefinition?: unknown; avatarImage?: unknown;
  section?: string | null; pinned?: unknown; primary?: unknown; model?: unknown; instructions?: string; [key: string]: unknown;
};
type McpServer = { type: string; url: string | undefined; headers: Record<string, string> };

const here = path.dirname(fileURLToPath(import.meta.url));
const resolveThreadLink = createThreadLinkResolver();
const dataRoot = process.env.THREEBOT_HOME ?? path.join(homedir(), ".threebot");
const cfg: {
  port: number; host: string; t3Url: string; botsRoot: string; staticDir: string; password: string;
  vaultFile: string; vaultKeyFile: string; t3SecretsDir: string; botMcpUrl?: string;
} = {
  port: Number(process.env.PORT ?? 3780),
  host: process.env.HOST ?? "127.0.0.1",
  t3Url: (process.env.T3_URL ?? "http://127.0.0.1:3773").replace(/\/$/, ""),
  botsRoot: process.env.BOTS_ROOT ?? path.join(dataRoot, "bots"),
  staticDir: process.env.STATIC_DIR ?? path.join(here, "..", "web", "dist"),
  password: process.env.BOT_PASSWORD ?? "",
  vaultFile: process.env.VAULT_FILE ?? path.join(dataRoot, "vault.enc"),
  vaultKeyFile: process.env.VAULT_KEY_FILE ?? path.join(dataRoot, ".vault-key"),
  // Where T3's request_secret (delivery "file") leaves values; vault_save_login moves them into the Vault.
  t3SecretsDir: process.env.T3_SECRETS_DIR ?? path.join(homedir(), ".t3", "userdata", "secrets", "files"),
};
// PORT=0 takes any free port, as the test fixture does: bind it before anything reads cfg.port or opens a
// socket that could take it, and the HTTP server takes this listener over below. Nothing knows the port
// until the startup line prints it, so no request arrives before then.
const anyPort = cfg.port === 0 ? createNetServer() : undefined;
if (anyPort) {
  await new Promise<void>((resolve, reject) => { anyPort.once("error", reject); anyPort.listen(0, cfg.host, resolve); });
  cfg.port = (anyPort.address() as AddressInfo).port;
}
const profileId = process.env.THREEBOT_PROFILE_ID ?? "personal";
const secondaryProfile = profileId !== "personal";
let onProfileDisconnect: () => void = () => process.exit(0);
if (secondaryProfile) {
  // fork: the lifeline is a pipe on fd 3 (fork-ipc.mts), not Node's IPC, so it also works under Bun
  const parent = openChannelToParent();
  if (!parent) process.exit(0);
  parent.once("disconnect", () => onProfileDisconnect());
}
const profileRoot = secondaryProfile ? process.env.THREEBOT_PROFILE_ROOT! : dataRoot;
const profileRootPort = secondaryProfile ? Number(process.env.THREEBOT_PROFILE_ROOT_PORT) : cfg.port;
function readProfileList() {
  return readProfiles(profileRoot, profileRootPort);
}
let managedProfiles: ReturnType<typeof startProfileGateways> | undefined;
const checkProfileT3 = secondaryProfile
  ? createProfileT3Guard(cfg.t3Url, process.env.THREEBOT_PROFILE_ENVIRONMENT ?? "")
  : undefined;
const executorConfig = executorConfiguration();
// Bots reach their own tool server (the Vault) here, from this machine only.
cfg.botMcpUrl = (process.env.BOT_MCP_URL ?? `http://127.0.0.1:${cfg.port}/mcp/bot`).replace(/\/$/, "");
// Where the T3 token lives: what the settings say, else the CLI's copy in the data folder, else a
// token dropped beside the server (how installer releases ship it).
const tokenPath = process.env.T3_TOKEN_FILE
  ?? (existsSync(path.join(dataRoot, "t3-token")) ? path.join(dataRoot, "t3-token") : path.join(here, ".t3-token"));
const token = (process.env.T3_TOKEN ?? readIfExists(tokenPath) ?? "").trim();
if (!token) {
  console.error("No T3 token: set T3_TOKEN or T3_TOKEN_FILE");
  process.exit(1);
}
const appDir = path.join(cfg.botsRoot, ".botapp");
const firstStart = !existsSync(appDir); // fork: a new install updates itself (auto-update.mts seedNewInstall)
await fs.mkdir(appDir, { recursive: true });
// fork: seeded right away: a first start that stops before the rest of startup must not leave a new install off.
if (firstStart) await createAutoUpdateStore(path.join(appDir, "auto-update.json")).seedNewInstall().catch((error) => console.error("auto-update: couldn't save its default", error));
// fork: the first-run guide (R6): a first start begins it, an install that already ran has it done. Seeded here for the same reason.
// A secondary profile's first start doesn't: its owner already set up T3 and the providers on the default profile. Seeded `done`.
// `events` (below) exists by the time anything changes the state; seeding never emits.
const onboarding = createOnboardingStore({ file: path.join(appDir, "onboarding.json"), onChange: (state) => events.emit("onboarding", state) });
const needsDismissed = createDismissedStore({ file: path.join(appDir, "needs-dismissed.json"), onChange: (dismissed) => events.emit("needs-dismissed", dismissed) }); // fork
await onboarding.seed(firstStart && !secondaryProfile).catch((error) => console.error("onboarding: couldn't save its first state", error));
/**
 * fork: with bots isolated and a link a bot could swap on the way to the keys or THREEBOT_HOME, nothing the gateway
 * would read can be trusted: it says why in the log and answers every request 503 until it is fixed and restarted.
 */
async function holdClosed(error: unknown): Promise<never> {
  console.error(`[isolation] ${error instanceof Error ? error.message : error} ${PRODUCT_NAME}'s API stays closed until this is fixed and ${PRODUCT_NAME} restarts, or until \`${CLI_NAME} isolation off\` turns isolation off.`);
  const closed = http.createServer((_req, res) => {
    res.writeHead(503, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: `${PRODUCT_NAME} can't trust its own files while bots are isolated; the gateway's log says why. Fix it and restart ${PRODUCT_NAME}, or run \`${CLI_NAME} isolation off\` on this machine.` }));
  });
  if (anyPort) listenOnHeld(closed, anyPort, () => {});
  else closed.listen(cfg.port, cfg.host);
  return new Promise<never>(() => {});
}
// fork: the keys live outside every folder a bot can write (fork-app-keys.mts), at a path fixed here, once; made before
// T3 can start a wrapped session, which hides the folder whole.
const isolatedAtStart = isolationEnabled(dataRoot);
const keysDir = await prepareAppKeys({ home: homedir(), threebotHome: dataRoot, appDir, isolated: isolatedAtStart })
  .catch((error) => (isolatedAtStart ? holdClosed(error) : Promise.reject(error)));
/** fork: every key write checks first that the folder is still the real one at that path, no link on the way. */
const checkKeys = () => assertAppKeys(keysDir, { isolated: isolationEnabled(dataRoot) });
// fork: what bots must not read or write (docs/design/ISOLATION.md); the wrapper and Claude's own sandbox both use it.
// The runtime runs the hook that guards T3's routine and queue tools, so it is locked too.
const guardRuntime = (() => { try { return stableRuntime(currentRuntime()); } catch { return process.execPath; } })();
const isolationPaths: IsolationPaths = {
  home: homedir(), configDir: configHome(), threebotHome: dataRoot, botsRoot: cfg.botsRoot, vaultFile: cfg.vaultFile, vaultKeyFile: cfg.vaultKeyFile, t3TokenFile: tokenPath,
  t3Userdata: process.env.T3_STATE_DIR ?? path.join(homedir(), ".t3", "userdata"),
  runtimeDir: process.platform === "linux" ? process.env.XDG_RUNTIME_DIR ?? (process.getuid ? `/run/user/${process.getuid()}` : undefined) : undefined,
  runtime: guardRuntime,
};
// fork: while bots are isolated, `git`, `tailscale`, `t3` and the rest run only from where no bot can change them
guardBinaries({ isolated: () => isolationEnabled(dataRoot), locked: () => lockedOf(isolationPlan(isolationPaths)) });
/**
 * fork: what the wrapper hides must be there and be no link a bot could swap before a wrapped session starts: a file it
 * could make or swap (`.env`, `profiles.json`, the vault key before first use) would be read here as Kinbot's own.
 */
async function prepareHidden() {
  const linked = linkedSecret(isolationPlan(isolationPaths));
  if (linked) throw new Error(linked);
  await makeHiddenPaths(isolationPaths);
  // Only where there is no vault yet: a vault whose key is gone must stay as it is (vault.mts says so when opened).
  if (!existsSync(cfg.vaultFile)) await loadOrCreateKey(cfg.vaultKeyFile);
}
if (isolatedAtStart) await prepareHidden().catch(holdClosed);
// Direct routes to other machines: T3_ENVIRONMENTS_FILE wins over the ones paired in Settings → Machines.
const routeFiles = [process.env.T3_ENVIRONMENTS_FILE, pairedRoutesFile(appDir)];
const environmentRouter = createEnvironmentRouter({ local: { baseUrl: cfg.t3Url, token }, file: routeFiles });
async function resolveEnvironment(environmentId: string | null | undefined) {
  if (!environmentId && checkProfileT3) await checkProfileT3();
  return environmentRouter(environmentId);
}
const pushStore = createPushStore({ file: path.join(keysDir, "push.json"), beforeWrite: checkKeys }); // fork: keysDir
/**
 * fork: a new secret on disk, whole or not at all; the caller swaps the one in memory only once it is there. The rename
 * is safe from bots only because the keys' folder is hidden whole: over a file hidden on its own, it would show again.
 */
async function newSecretFile(file: string) {
  const secret = randomBytes(32).toString("hex");
  checkKeys(); // fork
  await replaceFile(file, secret, 0o600);
  return secret;
}
/**
 * fork: the secret in `file`, as `newSecretFile` writes it (64 hex digits), or a new one: anything else was cut off, or
 * written there by something other than Kinbot, whose content its writer may know.
 */
async function loadSecret(file: string) {
  const secret = (readIfExists(file) ?? "").trim();
  if (/^[0-9a-f]{64}$/.test(secret)) return secret;
  if (secret) console.warn(`[keys] ${file} didn't hold a key Kinbot made; it has a new one, and every device signs in again.`);
  return newSecretFile(file);
}
const secretPath = path.join(keysDir, "session-secret"); // fork: keysDir
let sessionSecret = await loadSecret(secretPath); // fork
// fork: the device cookie's own key (routes/auth.mts). A new password or turning isolation on replaces it, and the
// browser that did it gets a new cookie: a cookie minted with the old password, or forged while a bot could read the
// key, stops counting as known.
const deviceSecretPath = path.join(keysDir, "device-secret");
let deviceSecret = await loadSecret(deviceSecretPath);
/**
 * A new password signs everyone out: sessions from before it stop working. fork: browsers count as new at the login
 * cap until they sign in again (the caller gives the browser that asked a new device cookie).
 */
async function rotateSecrets() {
  sessionSecret = await newSecretFile(secretPath); // fork: memory changes only once the disk has it
  deviceSecret = await newSecretFile(deviceSecretPath); // fork
}
// Bearer for the Bots' tool server: BOT_MCP_TOKEN, or a random one kept next to the vault key.
const botMcpTokenPath = path.join(path.dirname(cfg.vaultKeyFile), ".bot-mcp-token");
let botMcpToken = (process.env.BOT_MCP_TOKEN ?? readIfExists(botMcpTokenPath) ?? "").trim();
if (!botMcpToken) {
  botMcpToken = randomBytes(32).toString("hex");
  await fs.mkdir(path.dirname(botMcpTokenPath), { recursive: true });
  await replaceFile(botMcpTokenPath, botMcpToken + "\n", 0o600); // fork: never through a link
}
const vault = createVault({ file: cfg.vaultFile, keyFile: cfg.vaultKeyFile });
const cloudTranscription = createCloudTranscription({ file: path.join(path.dirname(cfg.vaultKeyFile), "transcription.json"), keyFile: cfg.vaultKeyFile });
const events = createEventStream();
const db = createDatabase(path.join(appDir, "threebot.db"));
db.migrateFromJson(appDir);
const sandbox = sandboxConfig();
// The Projects board, shared by the user and every Bot. APP_URL makes the links Bots share absolute.
const projectsFile = path.join(appDir, "projects.json");
const projects = createProjects({ file: projectsFile, db });
// Rooms: a named conversation with several Bots. Each member answers in its own T3 room thread.
const rooms = createRooms({ file: path.join(appDir, "rooms.json"), onChange: () => events.emit("rooms"), db });
const launchDefaults = async () => {
  const settings = await settingsOrDefaults();
  return { runtimeMode: globalRuntimeMode(settings), model: settings.defaultModel ?? undefined };
};
/** The engine and the routes share one thin adapter over the reconnecting T3 client. */
const roomRpc = {
  call: async (tag: string, payload: object) => (await t3rpc()).call(tag, payload),
  dispatch: async (command: object) => (await t3rpc()).dispatch(command),
};
// fork: a discussion is a child room; its own state (title, resolved, follow level, joins) is one file next to the rooms.
const roomDiscussions = createRoomDiscussions({
  rooms,
  root: appDir,
  file: path.join(appDir, "room-discussions.json"),
  onChange: () => events.emit("rooms"),
  log: (line) => console.log(line),
  hasPending: (room) => roomHasPending(roomRpc, room),
});
const roomEngine = createRoomEngine({
  rooms,
  rpc: roomRpc,
  bots: async () => new Map((await listBots()).filter((bot) => !bot.adopted).map((bot) => [bot.slug, bot])),
  defaults: launchDefaults,
  // One push per turn. It carries the room, so the device that has that room open is skipped the
  // same way a device looking at a Bot's conversation is.
  notify: followNotify(roomDiscussions, async ({ speaker, ...payload }) => { // fork: a muted discussion only reaches the user when it waits for them
    // A room has no avatar of its own: the Bot that is waiting or spoke last is its face here.
    const bot = speaker ? await getBot(speaker).catch(() => null) : null;
    await pushStore.send({
      ...payload,
      tag: payload.url,
      ...await roomIdentity(bot),
      timestamp: Date.now(),
    });
  }),
  log: (line) => console.log(line),
  withAccess: (slug, threadId, send) => accessReconciler.withThreadAccess(slug, threadId, send), // fork: a member thread has its bot's level acknowledged, then the message goes, in one turn of the bot's queue
});
// fork: opening a discussion (the user's "New discussion" and the bots' room_discussion_open) and its routes.
const roomDiscussionFlow = createRoomDiscussionFlow({
  rooms,
  discussions: roomDiscussions,
  engine: roomEngine,
  rpc: roomRpc,
  bots: async () => (await listBots()).filter((bot) => !bot.adopted) as RoomBotView[],
  launch: launchDefaults,
  log: (line) => console.log(line),
});
const roomMcpTools = createRoomMcpTools({
  rooms,
  discussions: roomDiscussions,
  flow: roomDiscussionFlow,
  roster: async () => (await listBots()).filter((bot) => !bot.adopted) as RoomBotView[],
  projection: (threadId) => withTimeout(roomRpc.call("orchestration.getThreadProjection", { threadId }), 15000, "T3 timed out"),
  log: (line) => console.log(line),
});
const appUrl = (process.env.APP_URL ?? "").replace(/\/$/, "");
const routineHistoryRoutes = createRoutineHistoryRoutes({ rpc: t3rpc, file: path.join(appDir, "routine-history.json"), db });
const routinePrefs = createRoutinePrefs({ file: path.join(appDir, "routine-alerts.json") });
const routineAlertRoutes = createRoutineAlertRoutes({
  store: routinePrefs,
  botExists: async (slug) => (await getBot(slug)) !== null,
  readBody,
});
const threadMeta = createThreadMeta({ file: path.join(appDir, "thread-meta.json") });
const threadPreviews = createThreadPreviews({
  projection: async (threadId) => withTimeout((await withTimeout(t3rpc(), 10000, "T3 timed out")).call("orchestration.getThreadProjection", { threadId }), 15000, "T3 timed out"),
  nameFor: async () => {
    const names = new Map((await listBots()).map((bot) => [bot.mainThreadId, bot.name]));
    return (threadId) => names.get(threadId) ?? null;
  },
  roomThreads: async () => new Set(roomThreadIds(await rooms.list())), // fork
});

function readIfExists(p: string): string | null {
  try { return readFileSync(p, "utf8"); } catch { return null; }
}

// ---------- auth ----------
const COOKIE = "bot_session";
function sign(value: string) {
  return createHmac("sha256", sessionSecret).update(value).digest("hex");
}
function signDevice(value: string) { // fork
  return createHmac("sha256", deviceSecret).update(value).digest("hex");
}
function makeSession() {
  const exp = Date.now() + 30 * 24 * 3600 * 1000;
  const v = `v1.${exp}`;
  return `${v}.${sign(v)}`;
}
function validSession(raw: string | undefined) {
  if (!raw) return false;
  const i = raw.lastIndexOf(".");
  const v = raw.slice(0, i), sig = raw.slice(i + 1);
  const expected = sign(v);
  if (!safeEqual(sig, expected)) return false;
  return Number(v.split(".")[1]) > Date.now();
}
function cookies(req: IncomingMessage) {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k) out[k] = decodeURIComponent(rest.join("="));
  }
  return out;
}
function isHttps(req: IncomingMessage) {
  return req.headers["x-forwarded-proto"] === "https";
}

// Requests that came through Cloudflare Access with a valid token for an allowed email skip the password.
const accessEmails = (process.env.CF_ACCESS_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
const verifyAccess = createAccessVerifier({
  teamDomain: process.env.CF_ACCESS_TEAM_DOMAIN,
  aud: process.env.CF_ACCESS_AUD,
  emails: accessEmails,
});

const originPolicy = { allowed: allowedOrigins(), allowLoopback: !verifyAccess && !secondaryProfile };
const exposure = exposureConfig();
const envTailnet = exposure.tailnetPort > 0;
const version = currentVersion();
const checkUpdates = createUpdateChecker({
  version,
  ttlMs: DEFAULT_UPDATE_INTERVAL_MS,
  jitterRatio: DEFAULT_UPDATE_JITTER_RATIO,
});
const selfUpdating = installedRuntime() && process.env.THREEBOT_SERVICE === "1";
let tailnetServer: http.Server | null = null;
// Open WebSockets outlive the cookie or listener that let them in, so access changes close them.
// Upgrade requests arrive on the server's TCP sockets, so these are net.Sockets (closeTailnet reads localPort).
const upgraded = new Set<Socket>();
function dropUpgraded(match: (socket: Socket) => boolean = () => true) {
  for (const socket of upgraded) if (match(socket)) socket.destroy();
}
async function openTailnet(port: number, users: string[]) {
  // This port trusts the Tailscale-User-Login header, so only a local `tailscale serve` may reach it.
  if (!users.length) throw new Error("The Tailscale listener needs at least one allowed user");
  exposure.tailnetUsers = new Set(users.map((user) => String(user).toLowerCase()));
  if (tailnetServer && exposure.tailnetPort === port) return;
  await closeTailnet();
  const listener = http.createServer((req, res) => server.emit("request", req, res));
  listener.on("upgrade", (req, socket, head) => server.emit("upgrade", req, socket, head));
  await new Promise<void>((resolve, reject) => { listener.once("error", reject); listener.listen(port, "127.0.0.1", resolve); });
  tailnetServer = listener;
  exposure.tailnetPort = port;
  console.log(`tailnet listener on 127.0.0.1:${port}`);
}
async function closeTailnet() {
  const listener = tailnetServer, port = exposure.tailnetPort;
  tailnetServer = null;
  exposure.tailnetPort = 0;
  if (!listener) return;
  // closeAllConnections leaves upgraded sockets alone, and close() waits for them.
  dropUpgraded((socket) => socket.localPort === port);
  await new Promise<void>((resolve) => { listener.close(() => resolve()); listener.closeAllConnections?.(); });
}
const remoteAccess = createRemoteAccess({
  store: createAccessStore(path.join(keysDir, "access.json"), { beforeWrite: checkKeys }), // fork: keysDir
  home: dataRoot, localPort: cfg.port, urlFile: path.join(appDir, "tunnel-url"), exposure, envPassword: cfg.password, envTailnet, openTailnet, closeTailnet,
});
const cloudflareAccess = verifyAccess ? { emails: accessEmails, url: exposure.landingOnly ? null : remoteAppOrigin(appUrl) } : null;
const accessStatus = async () => ({ ...(await remoteAccess.status()), cloudflareAccess, landingOnly: exposure.landingOnly, localOnly: secondaryProfile });
let updating: { version: string; startedAt: number } | null = null;
/**
 * Settings → Updates, and the automatic update: hand the update to `threebot update`, which swaps versions
 * and restarts this service. The automatic update passes the `target` it decided on, and `onExit` to hear
 * about an updater that ended while this gateway still runs (macOS: on Linux systemd-run returns at once).
 */
async function startSelfUpdate({ target, onExit }: { target?: string; onExit?: (version: string, code: number | null) => void } = {}) {
  if (!selfUpdating) {
    throw Object.assign(new Error(`This copy can't update itself. Install ${PRODUCT_NAME} with the installer and run it as a service, or update it with \`git pull\` and \`bun run setup\`.`), { status: 409 }); // fork
  }
  const { updateAvailable, latest, error } = target ? { updateAvailable: true, latest: { version: target } } : await checkUpdates({ force: true });
  if (error) throw Object.assign(new Error(error), { status: 502 });
  if (!updateAvailable) return { started: false, version };
  // An available update always names its release.
  if (updating) return { started: true, version: latest!.version };
  const child = startUpdater(latest!.version, { preview: channelFor(version) === "preview" });
  updating = { version: latest!.version, startedAt: Date.now() };
  child.on("exit", (code) => { updating = null; if (process.platform !== "linux") onExit?.(latest!.version, code); });
  return { started: true, version: latest!.version };
}

/** The first item of a T3 subscription (its snapshot), then the subscription ends. */
async function firstOf<T>(tag: string, payload: object, pick: (event: any) => T | undefined): Promise<T> {
  const client = await withTimeout(t3rpc(), 10000, "T3 timed out");
  let stream: ReturnType<T3Client["stream"]> | undefined;
  return withTimeout(new Promise<T>((resolve, reject) => {
    stream = client.stream(tag, payload, (event) => { const value = pick(event); if (value !== undefined) resolve(value); });
    stream!.done.then(() => reject(new Error(`T3 ended ${tag}`)), reject);
  }), 15000, "T3 timed out").finally(() => { try { stream?.cancel(); } catch {} });
}
const shellThreads = (omitIdleSubagents = true) => firstOf<(BotThread & { updatedAt?: string | null })[]>("orchestration.subscribeShell", { omitIdleSubagents }, (event) => event.kind === "snapshot" ? event.snapshot?.threads ?? [] : undefined);
type UsageRoutine = { id?: string; projectId?: string | null; threadId?: string | null; threadMode?: string };
const usageRoutines = () => firstOf<UsageRoutine[]>("scheduledTasks.subscribe", {}, (event) => Array.isArray(event.tasks) ? event.tasks : undefined);

/** The dedicated room and linked routine threads of adopted Bots share the user's project. */
async function usageBotRoster(bots: Bot[], tasks: UsageRoutine[] | null) {
  const roomThreads = new Map<string, string[]>();
  if (bots.some((bot) => bot.adopted)) {
    for (const room of await rooms.list()) {
      for (const { slug, threadId } of [...room.members, ...room.formerMembers]) {
        if (!threadId) continue;
        const owned = roomThreads.get(slug) ?? [];
        owned.push(threadId);
        roomThreads.set(slug, owned);
      }
    }
  }
  const routineThreads = new Map(tasks?.flatMap((task) => task.id && task.threadId ? [[task.id, task.threadId] as const] : []));
  return bots.map((bot) => {
    const ownedThreadIds = roomThreads.get(bot.slug) ?? [];
    const routineThread = typeof bot.memoryTidyRoutineId === "string" ? routineThreads.get(bot.memoryTidyRoutineId) : undefined;
    return { ...bot, ownedThreadIds: routineThread ? [...ownedThreadIds, routineThread] : ownedThreadIds };
  });
}

/** The Bot threads a restart would interrupt, from one look at T3's thread list. */
async function busyThreads() {
  return busyBotThreads(await shellThreads(), await listBots());
}
// fork: T3's server config names its version; the guarded update asks for it before and after a switch.
const t3Config = async () => withTimeout((await withTimeout(t3rpc(), 10_000, "T3 timed out")).call("server.getConfig", {}), 10_000, "T3 timed out");
const t3Version = async (): Promise<string | null> => {
  const served = (await t3Config())?.environment?.serverVersion;
  return typeof served === "string" ? served : null;
};
const readiness = () => checkReadiness({ version, t3Config, threads: () => withTimeout(shellThreads(), 12_000, "T3 timed out"), bots: listBots });
const updateLog = updateLogger(dataRoot, { print: null });
/** fork: the guarded update's last run; a file that can't be trusted is said (once) in gateway.log and update.log, and ignored. */
const ignoredRun = (line: string) => { console.error(line); updateLog(line); };
const lastRun = () => readRun(dataRoot, ignoredRun);
const autoUpdateStore = createAutoUpdateStore(path.join(appDir, "auto-update.json"));
const autoUpdate = createAutoUpdater({
  store: autoUpdateStore,
  // Its lines go to gateway.log and, with the updater's own, to logs/update.log.
  version, isBusy: busyThreads, installed: versionInstalled(runtimePaths(dataRoot).versions), log: (line) => { console.log(line); updateLog(line); },
  outcome: lastRun, t3Version, // fork: why an update didn't stay, and when a release held back for T3 Code is worth another look
  install: async (target) => {
    await startSelfUpdate({ target, onExit: (v, code) => void autoUpdate.failed(v, new Error(`the updater exited (${code}) without switching`)) });
  },
});
/**
 * fork: an update whose updater died (killed, rebooted) is finished by a new one: the version that worked before the switch
 * when it is still there, since it is the one that can be trusted to put things right. It looks once a minute and at start.
 */
let resumingUpdate = false;
function resumeStuckUpdate() {
  if (!selfUpdating || resumingUpdate) return;
  const child = startResume({ home: dataRoot, version, start: startUpdater, log: ignoredRun });
  if (!child) return;
  resumingUpdate = true;
  child.on("exit", () => { resumingUpdate = false; });
}
// Settings → Usage stats: off until the user says yes. One ping a day at most, from here, never the browser.
const telemetry = createTelemetry({ file: path.join(appDir, "telemetry.json"), collect: collectUsageStats, log: (line) => console.log(line) });
/** This install's numbers for a usage-stats ping. Anything T3 can't answer is left out rather than failing the ping. */
async function collectUsageStats({ since, until }: { since: number; until: number }): Promise<PayloadInput> {
  const [settings, bots, auto] = await Promise.all([settingsOrDefaults(), listBots(), autoUpdate.status()]);
  const projectIds = new Set<string | null | undefined>(bots.map((bot) => bot.projectId).filter(Boolean));
  const mainThreads = new Set<string | null | undefined>(bots.map((bot) => bot.mainThreadId).filter(Boolean));
  const quietly = <T,>(promise: Promise<T>): Promise<T | null> => promise.catch(() => null);
  const [config, tasks, threads] = await Promise.all([
    quietly(withTimeout(t3rpc(), 10000, "T3 timed out").then((client) => withTimeout(client.call("server.getConfig", {}), 15000, "T3 timed out"))),
    quietly(usageRoutines()),
    quietly(shellThreads(false)),
  ]);
  const t3code = typeof config?.environment?.serverVersion === "string" ? config.environment.serverVersion : null;
  const routines = tasks?.filter((task) => projectIds.has(task.projectId) || mainThreads.has(task.threadId)) ?? null;
  // Token counts: the provider turns of Bot threads that changed in the window, read one thread at a time.
  let tokens: PayloadInput["tokens"] = null;
  if (threads) {
    const recent = threads.filter((thread) => (Date.parse(thread.updatedAt ?? "") || until) > since);
    const projections: unknown[] = [];
    const deadline = Date.now() + 60_000;
    for (const thread of botThreads(recent, await usageBotRoster(bots, tasks)).slice(0, 200)) {
      if (Date.now() > deadline) break;
      const projection = await quietly(withTimeout(t3rpc(), 10000, "T3 timed out").then((client) => withTimeout(client.call("orchestration.getThreadProjection", { threadId: thread.id }), 15000, "T3 timed out")));
      if (projection) projections.push(projection);
    }
    const usage = aggregateTurnUsage(projections as Parameters<typeof aggregateTurnUsage>[0], { since, until });
    if (usage.seen || versionAtLeast(t3code, MIN_T3_FOR_TOKENS)) tokens = usage.models;
  }
  return {
    installId: (await telemetry.status()).installId, threebot: version, t3code, node: process.versions.node, os: process.platform, arch: process.arch,
    bots: bots.length, routines: routines?.length ?? null,
    features: { projects: settings.beta.projects, autoUpdate: auto.auto, freshSessionRoutines: routines?.some((task) => task.threadMode === "fresh_session") ?? false },
    tokens,
  };
}

// Settings › Usage: Bot token usage from a small ledger (counts only, mode 0600) that reads Bot thread
// projections every 15 minutes, and T3's per-account totals read on demand. Nothing here may fail a pass.
const usageLedger = createUsageLedger({ file: path.join(appDir, "usage", "ledger.json") });
let usagePassAt = 0;
let usageScannedAt = 0;
let usagePassRunning = false;
let includeUsageEntry: ((entry: UsageEntry) => boolean) | undefined;
/** Failed projection reads per thread: after three, the thread stops holding the watermark back (it may be gone). */
const usageReadFailures = new Map<string, number>();
/** Records the finished provider turns of Bot threads changed since the last pass. Never throws. */
async function refreshUsageLedger() {
  if (usagePassRunning) return;
  usagePassRunning = true;
  try {
    // The whole pass, discovery included, gets 60 s: no read may run past it.
    const started = Date.now();
    const deadline = started + 60_000;
    const [bots, threads] = await Promise.all([listBots(), shellThreads(false).catch(() => null)]);
    if (threads) {
      const since = usageScannedAt || started - 7 * 24 * 60 * 60 * 1000;
      const recent = threads.filter((thread) => (Date.parse(thread.updatedAt ?? "") || started) > since);
      const sharedProjects = new Map(bots.flatMap((bot) => bot.adopted && bot.projectId ? [[bot.slug, bot.projectId] as const] : []));
      const needsRoutines = bots.some((bot) => bot.adopted && bot.memoryTidyRoutineId);
      const tasks = needsRoutines ? await usageRoutines().catch(() => null) : [];
      const owner = botThreadOwner(await usageBotRoster(bots, tasks));
      if (tasks) includeUsageEntry = usageEntryFilter(sharedProjects,
        new Map(threads.map((thread) => [thread.id, { projectId: thread.projectId, owner: owner(thread)?.slug }])));
      const { timezone } = await settingsOrDefaults();
      const timeZone = timezone?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone;
      const entries: UsageEntry[] = [];
      // One pass reads at most 200 threads, oldest first, and gives up on the clock, like the usage-stats collector.
      // Threads it doesn't read (failed, over the cap or the clock) hold the watermark back, so the next pass reads them.
      const stamp = (thread: { updatedAt?: string | null }) => Date.parse(thread.updatedAt ?? "") || started;
      const candidates = recent.flatMap((thread) => {
        const bot = owner(thread);
        return bot ? [{ thread, bot: bot.slug }] : [];
      }).sort((a, b) => stamp(a.thread) - stamp(b.thread));
      const results: { updatedAt: number; read: boolean }[] = [];
      for (const [index, { thread, bot }] of candidates.entries()) {
        const updatedAt = stamp(thread);
        const left = deadline - Date.now();
        if (index >= 200 || left <= 0) { results.push({ updatedAt, read: false }); continue; }
        const read = withTimeout(t3rpc(), 10000, "T3 timed out").then((client) => withTimeout(client.call("orchestration.getThreadProjection", { threadId: thread.id }), 15000, "T3 timed out"));
        const projection = await withTimeout(read, left, "usage pass out of time").catch(() => null);
        // A read the pass's clock cut short isn't the thread's failure: it is simply read next pass.
        if (!projection && Date.now() >= deadline) { results.push({ updatedAt, read: false }); continue; }
        if (!projection) {
          const failures = (usageReadFailures.get(thread.id) ?? 0) + 1;
          usageReadFailures.set(thread.id, failures);
          results.push({ updatedAt, read: failures >= 3 });
          if (failures >= 3) usageReadFailures.delete(thread.id);
          continue;
        }
        usageReadFailures.delete(thread.id);
        results.push({ updatedAt, read: true });
        entries.push(...turnsFromProjection(projection as Parameters<typeof turnsFromProjection>[0], { bot, timeZone }));
      }
      if (entries.length) { await usageLedger.add(entries); await usageLedger.save(); }
      usageScannedAt = nextScanWatermark(usageScannedAt, results);
    }
    usagePassAt = Date.now();
  } catch (error) {
    console.log(`usage ledger: ${(error as Error).message ?? "refresh failed"}`.slice(0, 200));
  } finally { usagePassRunning = false; }
}
setTimeout(() => void refreshUsageLedger(), 30_000).unref();
setInterval(() => void refreshUsageLedger(), 15 * 60_000).unref();
const passwordRequired = async () => Boolean(cfg.password) || (await remoteAccess.hasPassword());
async function passwordMatches(password: string) {
  if (cfg.password) return safeEqual(password, cfg.password);
  return remoteAccess.verify(password);
}
const publicPortClosed = (req: IncomingMessage) => exposure.landingOnly && !onTailnet(req, exposure);
// fork: Threebot's rule, moved into `requestAuthed` (server/fork-isolation-control.mts), which closes the open setup and
// the bare Tailscale header while bots are isolated.
async function authed(req: IncomingMessage) {
  const jar = cookies(req);
  return requestAuthed({
    isolated: isolationEnabled(dataRoot),
    tailnet: onTailnet(req, exposure),
    tailnetUser: () => tailnetUserAllowed(req, exposure),
    hasAccess: Boolean(verifyAccess),
    accessToken: async () => {
      const accessToken = accessTokenFrom(req, jar);
      return Boolean(accessToken && verifyAccess && (await verifyAccess(accessToken)));
    },
    passwordSet: passwordRequired,
    session: () => validSession(jar[COOKIE]),
  });
}

// ---------- helpers ----------
function send(res: ServerResponse, status: number, body: unknown, headers: OutgoingHttpHeaders = {}) {
  const isJson = typeof body !== "string" && !Buffer.isBuffer(body);
  res.writeHead(status, { "content-type": isJson ? "application/json" : "text/plain", "x-content-type-options": "nosniff", ...headers });
  res.end(isJson ? JSON.stringify(body) : body);
}

/** A Bot's notification image: its PNG, or 404 when a photo has no monochrome badge. */
async function sendBotImage(res: ServerResponse, image: Promise<Buffer | { png: Buffer; fallback: boolean }>) {
  try {
    const result = await image;
    const fallback = !Buffer.isBuffer(result) && result.fallback;
    return send(res, 200, Buffer.isBuffer(result) ? result : result.png, {
      "content-type": "image/png",
      "content-security-policy": "default-src 'none'",
      // A drawn stand-in for a picture that couldn't be read: nobody should keep it under the picture's URL.
      "cache-control": fallback ? "no-store" : "private, max-age=300",
      ...(fallback ? { "x-threebot-fallback": "drawn" } : {}),
    });
  } catch (error) {
    if ((error as HttpError).status === 404 || (error as NodeJS.ErrnoException).code === "ENOENT") return send(res, 404, { error: "not found" });
    throw error;
  }
}
// A request's JSON body, as the client sent it; each route reads the fields it needs.
async function readBody(req: IncomingMessage, limit = 1 << 20): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error("body too large"), { status: 413 });
    chunks.push(c);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    // JSON.parse errors quote the input, which may hold a password.
    throw Object.assign(new Error("invalid JSON body"), { status: 400 });
  }
}
async function readRaw(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error("body too large"), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}
/** Vault writes only accept JSON, so a cross-site form can't post to them. */
function requireJson(req: IncomingMessage) {
  if (!/^application\/json\b/i.test(String(req.headers["content-type"] ?? ""))) throw Object.assign(new Error("content-type must be application/json"), { status: 415 });
}
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
function slugify(name: string) {
  return name.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").slice(0, 48) || "bot";
}
// The JSON on disk, as it was written; callers read the fields they need.
async function readJson<T>(p: string, fallback: T): Promise<any> {
  try { return JSON.parse(await fs.readFile(p, "utf8")); } catch { return fallback; }
}
async function writeJson(p: string, data: unknown) {
  await fs.mkdir(path.dirname(p), { recursive: true });
  await replaceFile(p, JSON.stringify(data, null, 2) + "\n"); // fork: never through a link a bot put at a fixed name
}

// ---------- bots & settings ----------
const DEFAULT_SETTINGS = {
  userName: "",
  theme: "dark",
  palette: DEFAULT_PALETTE, // fork: was Threebot's AMOLED
  paletteVersion: PALETTE_VERSION, // fork: every save carries the marker, so a later AMOLED choice sticks (palette.mts)
  accent: "bot",
  timezone: "",
  autoReview: true,
  // Requests relayed from the user's other chats and Bots carry their permission (see chat-permissions.mts).
  chatPermissions: true,
  rules: { alwaysAsk: [], allowWithoutAsking: [] },
  sections: [],
  defaultModel: null,
  avatarDrawingModel: null,
  beta: BETA_DEFAULTS,
  codingWork: null,
  desktop: null,
};
const settingsPath = path.join(appDir, "settings.json");
async function readSavedSettings(): Promise<SavedSettings | undefined> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(settingsPath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed as SavedSettings;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`${PRODUCT_NAME} couldn't read ${settingsPath}, so it won't save over it. Fix or remove that file, then try again.`, { cause: error }); // fork
  }
}
// Settings → Beta: decide the Projects board's default once, before anything reads the settings.
// An unreadable settings.json is left alone rather than replaced.
{
  let saved: SavedSettings | undefined;
  let readable = true;
  try { saved = await readSavedSettings(); }
  catch (error) {
    readable = false;
    console.error("settings: leaving unreadable settings.json untouched", error);
  }
  const settled = readable ? await settleBetaDefaults(saved, { projectsFile }) : null;
  if (settled) await writeJson(settingsPath, settled);
  // fork: the palette moves from AMOLED to Kinbot's once (palette.mts)
  const moved = readable ? settlePalette(settled ?? saved) : null;
  if (moved) await writeJson(settingsPath, moved);
}
const siteIcons = createSiteIcons({ dir: path.join(appDir, "site-icons") });
async function getSettings() {
  const saved = await readSavedSettings() ?? {};
  return { ...DEFAULT_SETTINGS, ...saved, beta: betaSettings(saved.beta) };
}
/**
 * For reads that only show or use the settings: an unreadable settings.json falls back to the defaults, so the app
 * still opens and Bots still launch. Anything that saves settings, or writes files from them, uses getSettings and refuses.
 */
async function settingsOrDefaults(): Promise<Awaited<ReturnType<typeof getSettings>>> {
  try { return await getSettings(); }
  catch { return { ...DEFAULT_SETTINGS, beta: betaSettings(undefined) }; }
}
/** Keep the "chats can give permissions" block in each provider's global instructions in step with the switch (only when explicitly opted in via THREEBOT_ALLOW_GLOBAL_CONFIG=1). */
async function syncChatPermissions(enabled: boolean) {
  if (process.env.THREEBOT_ALLOW_GLOBAL_CONFIG !== "1") return;
  for (const result of await applyChatPermissions(enabled !== false)) {
    if (result.error) console.error(`chat permissions: couldn't update ${result.file}: ${result.error}`);
    else if (result.changed) console.log(`chat permissions: ${enabled !== false ? "added to" : "removed from"} ${result.file}`);
  }
}
// On every start (including right after an install or update), so the block matches the saved switch.
let startupSettings: Awaited<ReturnType<typeof getSettings>> | undefined;
try { startupSettings = await getSettings(); }
catch (error) { console.error("settings: couldn't read settings at startup; skipping chat-permission sync", error); }
if (startupSettings) await syncChatPermissions(startupSettings.chatPermissions);
/** The Projects board is a beta feature; off hides its routes, its Bot tools and its AGENTS.md section. */
const projectsOn = async () => (await settingsOrDefaults()).beta.projects;
/**
 * User profiles are a beta feature too. While Settings → Beta → User profiles is off, the default
 * profile never reads profiles.json, starts no other gateway and answers no profile route. The other
 * profiles' gateways only run while it's on, so they don't check it.
 */
const profilesOn = async () => secondaryProfile || (await settingsOrDefaults()).beta.profiles;
let profileSync: Promise<void> = Promise.resolve();
/** One at a time, so a quick off and on can't start a profile twice; the manager waits for stopped ones to exit. */
function syncProfileGateways() {
  profileSync = profileSync.then(syncProfileGatewaysNow, syncProfileGatewaysNow);
  return profileSync;
}
async function syncProfileGatewaysNow() {
  if (secondaryProfile) return;
  let profiles: ReturnType<typeof readProfileList> = [];
  if ((await settingsOrDefaults()).beta.profiles) {
    try { profiles = readProfileList(); }
    catch (error) { console.error(`Could not read ${PRODUCT_NAME} profiles:`, error); } // fork
  } else if (!managedProfiles) return;
  if (managedProfiles) managedProfiles.sync(profiles);
  else managedProfiles = startProfileGateways({ home: dataRoot, profiles, primaryPort: cfg.port, primaryT3Url: cfg.t3Url, primaryT3SecretsDir: cfg.t3SecretsDir, staticDir: cfg.staticDir });
}
function botDir(slug: string) {
  if (!SLUG_RE.test(slug)) throw Object.assign(new Error("bad slug"), { status: 400 });
  return path.join(cfg.botsRoot, slug);
}
const projectsClient = new T3Client({ baseUrl: cfg.t3Url, token, beforeRequest: checkProfileT3 });
let archivedProjectsCache: { ids: ReadonlySet<string>; expiresAt: number } | undefined;
const mainBots = createMainBotRegistry({
  botsRoot: cfg.botsRoot,
  archivedProjects: async () => {
    if (archivedProjectsCache && Date.now() < archivedProjectsCache.expiresAt) return archivedProjectsCache.ids;
    try {
      const projects = await t3Projects(2_000);
      const ids = new Set(projects.filter((project) => project.archivedAt).map((project) => project.id));
      archivedProjectsCache = { ids, expiresAt: Date.now() + 30_000 };
      return ids;
    } catch {
      return new Set<string>();
    }
  },
  onBotChanged: async (bot) => {
    try { await writeAgentsMd(bot, await getSettings()); }
    catch (error) { console.error("refreshing Bot instructions failed", error); }
  },
});
// fork: a bot's access level comes from operator state (access-levels.json), never from its own bot.json.
const accessLevels = createAccessLevelStore({ file: path.join(appDir, "access-levels.json") });
// The bots whose level has not reached T3 yet (the reconciler fills it and keeps retrying); the Bot view says so.
const accessPending = new Set<string>();
const getBot = async (slug: string) => withSavedLevel(await mainBots.get(slug), accessLevels, accessPending);
const listBots = async () => withLevels(await mainBots.list(), accessLevels, accessPending);
const botMapReplay = new WeakMap<T3Client, Promise<boolean>>();
const botMap = createBotMap({
  file: path.join(appDir, "bot-map.json"),
  bots: async () => withRoomThreads(await mainBots.roster(), await rooms.list()), // fork: a Bot's room threads are its own
  threads: () => shellThreads(false),
  readThread: async (threadId, afterSequence) => {
    const client = await withTimeout(t3rpc(), 10_000, "T3 timed out");
    if (afterSequence !== undefined) {
      let supported = botMapReplay.get(client);
      if (!supported) {
        supported = withTimeout(client.call("server.getConfig"), 10_000, "T3 config timed out")
          .then((config) => config?.threadResumeCompletionMarker === true)
          .catch((error) => { botMapReplay.delete(client); throw error; });
        botMapReplay.set(client, supported);
      }
      if (!await supported) afterSequence = undefined;
    }
    return readBotMapThread(client, threadId, afterSequence);
  },
  log: (message, error) => console.warn(message, error instanceof Error ? error.message : error),
});
/** A palette name or any hex spelling, stored as a name or "#rrggbb"; anything else is a 400. */
const colorPatch = <T extends { color?: unknown }>(patch: T): T => patch && patch.color !== undefined ? { ...patch, color: avatarColorPatch(patch.color) } : patch;
const saveBot = async (slug: string, patch: BotPatch) => {
  const bot = await getBot(slug);
  if (!bot) throw Object.assign(new Error("Bot not found"), { status: 404 });
  const saved = await mainBots.save(slug, await avatarImagePatch(bot, objectAvatarPatch(colorPatch(withoutLevel(patch))))); // fork: no level through a save
  events.emit("bots", { action: "updated", slug });
  return (await withSavedLevel(saved, accessLevels, accessPending))!; // fork
};
// Codex only reads a project's .codex/config.toml when the project is trusted in its global config.
const codexGlobalConfig = path.join(process.env.CODEX_HOME ?? path.join(homedir(), ".codex"), "config.toml");
const codexTrustLines = (dir: string) => `[projects.${JSON.stringify(dir)}]\ntrust_level = "trusted"\n`;
/** Trusts a Bot folder in Codex's global config when THREEBOT_ALLOW_GLOBAL_CONFIG=1 is set. */
async function trustInCodex(dir: string) {
  if (process.env.THREEBOT_ALLOW_GLOBAL_CONFIG !== "1") return false;
  const existing = await fs.readFile(codexGlobalConfig, "utf8").catch(() => "");
  const header = `[projects.${JSON.stringify(dir)}]`;
  if (existing.includes(header)) return false;
  const prefix = existing ? (existing.endsWith("\n") ? existing : existing + "\n") + "\n" : "# Bot folders are trusted so Codex loads each Bot's own .codex/config.toml (Executor MCP).\n";
  await fs.mkdir(path.dirname(codexGlobalConfig), { recursive: true });
  await fs.writeFile(codexGlobalConfig, `${prefix}${codexTrustLines(dir)}`, { mode: 0o600 });
  return true;
}
/** Takes back the trust entry adoption added, exactly as it was written. */
async function untrustInCodex(dir: string) {
  const existing = await fs.readFile(codexGlobalConfig, "utf8").catch(() => null);
  const lines = codexTrustLines(dir);
  if (existing === null || !existing.includes(lines)) return;
  await fs.writeFile(codexGlobalConfig, existing.replace(`\n${lines}`, "").replace(lines, ""), { mode: 0o600 });
}

// Harnesses cache workspace MCP headers. Keep them valid across rewrites and restarts until an explicit rotation.
const workspaceTokenKey = (slug: string) => `mcp:workspace_token:${slug}`;
function workspaceToken(slug: string) {
  const generation = db.getMeta(workspaceTokenKey(slug));
  return tokenForBot(botMcpToken, generation === null ? slug : `${slug}:${generation}`);
}

// Antigravity reads MCP servers only from its profile's mcp_config.json, so every T3 Antigravity
// profile gets one token-free stdio bridge that serves the `.mcp.json` of the Bot it runs in.
let antigravityBridge = Promise.resolve();
function syncAntigravityBridge() {
  antigravityBridge = antigravityBridge.then(async () => {
    const { changed, failed } = await syncT3AntigravityBridge({ t3StateDir: process.env.T3_STATE_DIR ?? path.join(homedir(), ".t3", "userdata"),
      bridgePath: path.join(here, "threebot-mcp-bridge.mts"), command: stableRuntime(currentRuntime()) /* fork: the stable path, not Homebrew's versioned folder */ });
    for (const file of changed) console.log(`[antigravity] Bot tools bridge set in ${file}`);
    for (const file of failed) console.warn(`[antigravity] Couldn't set the Bot tools bridge in ${file}`);
  }).catch((error) => console.warn("[antigravity] Bridge sync failed:", error instanceof Error ? error.message : error));
  return antigravityBridge;
}

/** fork: bots the gateway just made, whose `.claude/settings.json` and `settings.local.json` start over at their first write. */
const freshBotDirs = new Set<string>();
/**
 * fork: Claude's own sandbox in a bot's `.claude/settings.local.json` while "Isolate bots from Kinbot's secrets" is
 * on; when it is off, what Kinbot put there comes out and the file is the user's again (docs/design/ISOLATION.md).
 */
async function hardenClaude(dir: string, enabled = isolationEnabled(dataRoot), fresh = false) {
  const result = await syncClaudeHardening({ enabled, fresh, botDir: dir, plan: isolationPlan(isolationPaths), allowWrite: [cfg.botsRoot], guard: guardCommand(guardRuntime, dataRoot), recordFile: hardeningRecordFile(dataRoot, dir) });
  if (result === "not an object") console.warn(`[isolation] ${path.join(dir, CONFIG_FILES.claude)} isn't a JSON object, so Claude's sandbox settings weren't changed in it`);
}

async function writeMcpConfig(dir: string, slug: string, adoption?: AdoptedBot, executorApproval?: Bot['executorApproval']) {
  await syncAntigravityBridge();
  const botToken = workspaceToken(slug);
  const servers: Record<string, McpServer> = { bot: { type: 'http', url: cfg.botMcpUrl, headers: { Authorization: `Bearer ${botToken}` } } };
  try {
    const elicitationMode = executorApproval === 'automatic' ? 'automatic' : executorApproval === 'ask' ? 'model' : undefined;
    const definition = executorMcpDefinition(executorConfig.profile, { elicitationMode });
    if (definition) servers.executor = definition;
  }
  catch { console.error('Executor credential unavailable; managed Executor MCP is disabled.'); }
  if (adoption) return writeAdoptedMcpConfig(adoption, servers);
  const mcpPath = path.join(dir, ".mcp.json");
  // fork: a new bot's settings start over: what a running session planted between the folder and these writes stays out.
  const fresh = freshBotDirs.delete(path.resolve(dir));
  const mcp = (fresh ? {} : await readJson(mcpPath, {})) ?? {};
  mcp.mcpServers = { ...(mcp.mcpServers ?? {}) };
  delete mcp.mcpServers.executor;
  for (const [name, definition] of Object.entries(servers)) mcp.mcpServers[name] = definition;
  // fork: these files are in the Bot's folder, so every write here refuses a link the Bot planted.
  await writeInside(dir, mcpPath, JSON.stringify(mcp, null, 2) + "\n", 0o600);
  const codexConfig = path.join(dir, ".codex", "config.toml");
  let toml = "# Written by the Bot gateway. bot = the Vault and other Bot tools; executor = connected apps.\n";
  for (const [name, s] of Object.entries(servers)) {
    const headers = Object.entries(s.headers).map(([key, value]) => `${JSON.stringify(key)} = ${JSON.stringify(value)}`).join(', ');
    toml += `[mcp_servers.${name}]\nurl = ${JSON.stringify(s.url)}\nhttp_headers = { ${headers} }\n`;
  }
  await writeInside(dir, codexConfig, toml, 0o600); // fork
  await trustInCodex(dir);
  const claudeSettings = path.join(dir, ".claude", "settings.json");
  const cs = (fresh ? {} : await readJson(claudeSettings, {})) ?? {};
  cs.enableAllProjectMcpServers = true;
  await writeInside(dir, claudeSettings, JSON.stringify(cs, null, 2) + "\n"); // fork
  await hardenClaude(dir, undefined, fresh); // fork
  // Pi reads project MCP servers from .pi/mcp.json once the project is trusted.
  // T3 launches a Bot in its own folder, so this keeps the per-Bot bearer local to it.
  const piPath = path.join(dir, ".pi", "mcp.json");
  const pi = (await readJson(piPath, {})) ?? {};
  pi.mcpServers = { ...(pi.mcpServers ?? {}) };
  for (const [name, definition] of Object.entries(servers)) {
    if (!definition.url) continue;
    pi.mcpServers[name] = {
      type: "streamable-http",
      url: definition.url,
      headers: definition.headers,
      description: name === "bot" ? "Threebot Vault and Projects tools." : "The user's connected apps.",
    };
  }
  await writeInside(dir, piPath, JSON.stringify(pi, null, 2) + "\n", 0o600); // fork
  return Boolean(servers.executor);
}

/**
 * The same tool-server configs for a Bot made from a project, written only where adoption's plan
 * allows: never a file git tracks, and only the Bot's own keys in a file the user already had.
 * Claude's switch goes in `.claude/settings.local.json`, the untracked twin of settings.json.
 */
async function writeAdoptedMcpConfig(adoption: AdoptedBot, servers: Record<string, McpServer>) {
  const dir = adoption.path;
  const plan = (file: string) => adoption.files.find((entry) => entry.path === file) ?? { path: file, mode: "skipped" as const };
  const before = JSON.stringify(adoption.files) + adoption.codexTrust;
  const write = async (file: string, values: Record<string, unknown>) => {
    const entry = plan(file);
    if (entry.mode === "skipped") return false;
    await mergeJsonFile(path.join(dir, file), values, entry as AdoptedFile, dir); // fork: refuse links below the project
    return true;
  };
  const named = (prefix: string, map: Record<string, unknown>) => Object.fromEntries(Object.entries(map).map(([name, value]) => [`${prefix}.${name}`, value]));
  await write(CONFIG_FILES.mcp, named("mcpServers", servers));
  await write(CONFIG_FILES.claude, { enableAllProjectMcpServers: true });
  if (plan(CONFIG_FILES.claude).mode !== "skipped") await hardenClaude(dir); // fork: never in a file git tracks
  await write(CONFIG_FILES.pi, named("mcpServers", Object.fromEntries(Object.entries(servers).filter(([, s]) => s.url).map(([name, s]) => [name, {
    type: "streamable-http", url: s.url, headers: s.headers, description: name === "bot" ? "Threebot Vault and Projects tools." : "The user's connected apps.",
  }]))));
  if (plan(CONFIG_FILES.codex).mode === "created") {
    const codexConfig = path.join(dir, CONFIG_FILES.codex);
    let toml = "# Written by the Bot gateway. bot = the Vault and other Bot tools; executor = connected apps.\n";
    for (const [name, s] of Object.entries(servers)) {
      const headers = Object.entries(s.headers).map(([key, value]) => `${JSON.stringify(key)} = ${JSON.stringify(value)}`).join(', ');
      toml += `[mcp_servers.${name}]\nurl = ${JSON.stringify(s.url)}\nhttp_headers = { ${headers} }\n`;
    }
    await writeInside(dir, codexConfig, toml, 0o600); // fork
    if (await trustInCodex(dir)) adoption.codexTrust = true;
  }
  if (JSON.stringify(adoption.files) + adoption.codexTrust !== before) await updateAdopted(cfg.botsRoot, adoption);
  return Boolean(servers.executor);
}

// Adopted Bots being turned back into plain projects: nothing may write their files meanwhile.
const releasing = new Set<string>();
const adoptedLock = (slug: string) => `adopted:${slug}`;
async function writeAgentsMd(bot: Bot, settings: TemplateSettings, snapshot?: MemorySnapshot) {
  // One writer per AGENTS.md: the memory watcher, a settings save and the Instructions tab all
  // read-merge-write this file, and an unlocked stale merge would silently restore old custom text.
  // An adopted Bot's files share one lock with its release, so a rewrite that started before the
  // release can't put CLAUDE.local.md or AGENTS.override.md back after the release removed them.
  if (bot.adopted) return withFileLock(adoptedLock(bot.slug), () => writeAgentsMdInner(bot, settings, snapshot));
  return withFileLock(path.join(bot.workspaceRoot, "AGENTS.md"), () => writeAgentsMdInner(bot, settings, snapshot));
}
async function writeAgentsMdInner(bot: Bot, settings: TemplateSettings, snapshot?: MemorySnapshot) {
  if (releasing.has(bot.slug)) return;
  const adoption = bot.adopted ? (await readAdopted(cfg.botsRoot)).find((entry) => entry.slug === bot.slug) : undefined;
  if (bot.adopted && !adoption) return;
  const dir = bot.workspaceRoot;
  const executorReady = await writeMcpConfig(dir, bot.slug, adoption, bot.executorApproval);
  // Executor is only ready with a profile; skippedApps is only set on a Cloud profile.
  const executor = executorReady ? { kind: executorConfig.profile!.kind, publicUrl: executorConfig.profile!.publicUrl,
    organization: executorConfig.profile!.organization, skippedApps: (executorConfig.profile as ExecutorProfile & { skippedApps?: string[] }).skippedApps ?? [] } : null;
  const memory = snapshot ?? await readSnapshot({ botDir: bot.dataDir, sharedFile: path.join(cfg.botsRoot, ".botapp", "shared-memory.md") });
  const instructions = adoption ? await readAdoptedInstructions(bot.dataDir) : null;
  const block = renderAgentsMd({ bot, settings, botsRoot: cfg.botsRoot, executor, memory, instructions, isolated: isolationEnabled(dataRoot) }); // fork: isolated
  if (adoption) return writeAdoptedInstructions(adoption, block);
  const file = path.join(dir, "AGENTS.md");
  const existing = await readTextIfExists(file);
  const content = mergeManaged(existing, block);
  await writeInside(dir, file, content); // fork
  if (Buffer.byteLength(content, "utf8") > 24_000) console.warn(`[memory] ${bot.slug}'s AGENTS.md is over 24 KB; some harnesses may cut it`);
  const claude = path.join(dir, "CLAUDE.md");
  if (!existsSync(claude)) await fs.symlink("AGENTS.md", claude).catch(() => {});
}

/**
 * A Bot made from a project reads its instructions from files git doesn't track: Claude from
 * CLAUDE.local.md (beside the project's CLAUDE.md), Codex from AGENTS.override.md (instead of the
 * project's AGENTS.md, whose text is copied in when the override is the Bot's own file).
 */
async function writeAdoptedInstructions(adoption: AdoptedBot, block: string) {
  for (const name of [CLAUDE_FILE, CODEX_FILE]) {
    const entry = adoption.files.find((file) => file.path === name);
    if (!entry || entry.mode === "skipped") continue;
    const file = path.join(adoption.path, name);
    const text = name === CODEX_FILE && entry.mode === "created" ? withProjectAgents(block, await projectAgentsMd(adoption.path)) : block;
    const content = mergeManaged(await readTextIfExists(file), text);
    await writeInside(adoption.path, file, content); // fork
    if (Buffer.byteLength(content, "utf8") > 32_000) console.warn(`[memory] ${adoption.slug}'s ${name} is over 32 KB; Codex cuts project instructions there`);
  }
}
/** Where the Instructions tab reads and writes a Bot's standing instructions (see instructions.mts). */
function instructionsTarget(bot: Bot): InstructionsTarget {
  if (!bot.adopted) return { kind: "agents", botDir: bot.dataDir };
  return { kind: "adopted", botDir: bot.dataDir, renderedFiles: [CLAUDE_FILE, CODEX_FILE].map((name) => path.join(bot.workspaceRoot, name)) };
}
/** The tab's view of a Bot's instructions; a free zone without its managed block is repaired first. */
async function loadInstructions(bot: Bot) {
  const target = instructionsTarget(bot);
  const file = await readInstructions(target);
  if (file.managed) return file;
  await writeAgentsMd(bot, await getSettings());
  return readInstructions(target);
}
/**
 * Seeds a Bot's standing instructions when it is created (the dialog, or a helper's bot.json),
 * through the same checked save as the Instructions tab. A rejected text throws with status 400;
 * anything else (a concurrent edit) is worth another try.
 */
async function writeBotInstructions(bot: Bot, text: string) {
  const current = await loadInstructions(bot);
  const result = await saveInstructions(instructionsTarget(bot), { text, expectedRevision: current.revision });
  if (!result.ok) throw Object.assign(new Error(result.message), { status: result.code === "invalid" ? 400 : 409 });
  if (bot.adopted) await writeAgentsMd(bot, await getSettings());
}
/** Rewrites a Bot's instructions when its memory changed, so a fresh session sees the new snapshot. */
function startMemoryWatcher() {
  const seen = new Map<string, string>();
  let busy = false;
  let pending = false;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  const reconcile = async () => {
    if (busy) { pending = true; return; }
    busy = true;
    try {
      const [bots, settings] = await Promise.all([mainBots.roster(), getSettings()]);
      for (const bot of bots) {
        try {
          const snapshot = await readSnapshot({ botDir: bot.dataDir, sharedFile: path.join(cfg.botsRoot, ".botapp", "shared-memory.md") });
          // An adopted Bot's AGENTS.override.md also carries the project's AGENTS.md, so follow that file too.
          // Its standing instructions live in .bot/INSTRUCTIONS.md and are copied into the block, so follow that too.
          const signature = memorySignature(snapshot) + (bot.adopted ? createHash("sha256").update(await projectAgentsMd(bot.workspaceRoot))
            .update(await fs.readFile(path.join(bot.dataDir, ADOPTED_INSTRUCTIONS), "utf8").catch(() => "")).digest("hex") : "");
          if (seen.get(bot.slug) === signature) continue;
          await writeAgentsMd(bot, settings, snapshot);
          seen.set(bot.slug, signature);
        } catch (error) {
          console.error(`refreshing ${bot.slug}'s memory snapshot failed`, error);
        }
      }
    } catch (error) {
      console.error("refreshing memory snapshots failed", error);
    } finally {
      busy = false;
      if (pending) {
        pending = false;
        void reconcile();
      }
    }
  };

  const schedule = () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => { debounceTimer = null; void reconcile(); }, 250);
    debounceTimer.unref?.();
  };

  // On Windows a recursive watch holds directory handles, so moving a Bot to trash can fail.
  if (process.platform !== "win32") {
    try {
      const rootWatcher = watch(cfg.botsRoot, { recursive: true }, (_event, filename) => {
        if (!filename || /(?:memory|AGENTS\.override\.md|AGENTS\.md|INSTRUCTIONS\.md|shared-memory\.md)/i.test(String(filename))) {
          schedule();
        }
      });
      rootWatcher.on("error", () => rootWatcher.close());
      rootWatcher.unref();
    } catch {
      // Recursive notifications are unavailable on some filesystems.
    }
  }

  // Reconcile adopted projects outside botsRoot or missed notifications. Startup already refreshes every Bot.
  const fallback = setInterval(() => void reconcile(), process.platform === "win32" ? 3_000 : 60_000);
  fallback.unref();
}
async function createBot(input: NewBot) {
  input = objectAvatarPatch(colorPatch(input));
  // Validate before the folder exists: a too-long seed must not leave an orphan Bot behind.
  if (typeof input.instructions === "string" && input.instructions.trim()) {
    const textError = instructionTextError(sanitizeInstructions(input.instructions).trim());
    if (textError) throw Object.assign(new Error(textError), { status: 400 });
  }
  // Its AGENTS.md is written from the settings: an unreadable settings.json fails here, before the Bot exists.
  await getSettings();
  const picture = input.avatarImage == null ? null : await decodeAvatarImage(input.avatarImage);
  const slug = await freeSlug(input.name ?? "bot");
  const dir = botDir(slug);
  await fs.mkdir(path.join(dir, "memory"), { recursive: true });
  await fs.mkdir(path.join(dir, "library"), { recursive: true });
  const mem = path.join(dir, "memory", "MEMORY.md");
  // fork: made only where nothing is, a link included (an existence check follows one, and the write would too)
  await createFileOnce(mem, `# ${input.name} memory\n\n`);
  await createFileOnce(path.join(dir, "memory", "log.md"), `# Work log\n\n`);
  await createFileOnce(path.join(appDir, "shared-memory.md"), "# Shared facts (all Bots)\n\n");
  freshBotDirs.add(path.resolve(dir)); // fork: a running session may have written its .claude already
  const bot = await mainBots.save(slug, {
    name: input.name,
    label: input.label ?? "",
    shape: input.shape ?? "sphere",
    color: input.color ?? "teal",
    ...(input.material !== undefined ? { material: input.material } : {}),
    ...(input.avatarDefinition ? { avatarDefinition: input.avatarDefinition } : {}),
    ...(picture ? { avatarImage: await storeAvatarImage({ workspaceRoot: dir, slug }, picture) } : {}),
    section: input.section ?? null,
    pinned: Boolean(input.pinned),
    hidden: false,
    primary: Boolean(input.primary),
    notifications: true,
    projectId: null,
    mainThreadId: null,
    model: input.model ?? null,
    createdAt: new Date().toISOString(),
  }, { create: true });
  // The Bot's folder and managed block exist now; seed the owner's part before T3 starts a session.
  if (typeof input.instructions === "string" && input.instructions.trim()) await writeBotInstructions(bot, input.instructions);
  await provisioner.runNow();
  return (await getBot(slug)) ?? bot;
}
/** A slug no Bot uses yet: not a folder in BOTS_ROOT, and not a Bot made from a project. */
async function freeSlug(name: string) {
  const base = slugify(name);
  const adopted = new Set((await readAdopted(cfg.botsRoot)).map((entry) => entry.slug));
  let slug = base, n = 2;
  while (existsSync(path.join(cfg.botsRoot, slug)) || adopted.has(slug)) slug = `${base}-${n++}`;
  return slug;
}

// ---------- Bots made from existing projects ----------
/** A T3 project as /api/projects lists it; only the fields used here. */
type T3ProjectRow = { id: string; title?: string; workspaceRoot?: string; deletedAt?: string | null; archivedAt?: string | null };
async function t3Projects(timeout = 15_000): Promise<T3ProjectRow[]> {
  const { projects } = await projectsClient.http("/api/projects", { signal: AbortSignal.timeout(timeout) });
  return (projects ?? []).filter((project: T3ProjectRow) => project.id && project.workspaceRoot && !project.deletedAt);
}
// fork: why a project's folder can't become a Bot, or null. A Bot can write its own folder, so a folder that holds
// the Bots folder (and .botapp: access levels, settings, the session secret) or the data folder (tokens, the Vault
// key) never becomes one. Nor does a folder that is itself a link: writeInside refuses every write into it.
// Real paths are compared, so a link above the folder can't hide what it holds.
async function adoptionRefusal(dir: string) {
  // fork: a folder whose real path can't be read can't be judged, so it is refused, alone: macOS answers EPERM for
  // Documents, Desktop or Downloads until Kinbot's runtime has Full Disk Access, and one such project must not fail the list.
  // Only that folder's own access errors: anything else, about the Bots or data folder included, still fails the request.
  const unreadable = await unreadableFolder(dir);
  if (unreadable) return `${PRODUCT_NAME} can't read this project's folder (${unreadable}).${process.platform === "darwin" ? " On a Mac, give the program that runs it Full Disk Access in System Settings › Privacy & Security." : ""}`;
  if (await holdsFolder(cfg.botsRoot, dir)) return "Projects in the Bots folder are Bots already.";
  if ((await holdsFolder(dir, cfg.botsRoot)) || (await holdsFolder(dir, dataRoot))) return "This project's folder holds the Bots folder, which a Bot must not be able to change.";
  if ((await fs.lstat(dir).catch(() => null))?.isSymbolicLink()) return "This project's folder is a link. Add the folder it points to in T3, and make a Bot of that.";
  return null;
}
/** This machine's T3 projects that could become Bots: not already a Bot, and not inside the Bots folder. */
async function adoptableProjects() {
  const [projects, bots] = await Promise.all([t3Projects(), listBots()]);
  const refused = await Promise.all(projects.map((project) => adoptionRefusal(project.workspaceRoot!))); // fork
  const taken = (project: T3ProjectRow, index: number) => bots.some((bot) => bot.projectId === project.id || samePath(bot.workspaceRoot, project.workspaceRoot!))
    || refused[index] !== null; // fork
  return Promise.all(projects.filter((project, index) => !taken(project, index)).map(async (project) => ({
    id: project.id, title: project.title ?? path.basename(project.workspaceRoot!), workspaceRoot: project.workspaceRoot!,
    environmentId: LOCAL_ENVIRONMENT, archived: Boolean(project.archivedAt), exists: existsSync(project.workspaceRoot!),
    git: await gitRepo(project.workspaceRoot!).then((repo) => Boolean(repo), () => false),
  })));
}
type AdoptRequest = NewBot & { projectId?: unknown; threadId?: unknown };
/**
 * Makes a Bot of an existing T3 project, in place: the Bot works in the project's folder and reuses
 * its T3 project, and either one of its threads (history included) or a new one as its main thread.
 */
async function adoptProject(input: AdoptRequest) {
  const projectId = typeof input.projectId === "string" ? input.projectId : "";
  const threadId = typeof input.threadId === "string" && input.threadId ? input.threadId : null;
  const project = (await t3Projects()).find((candidate) => candidate.id === projectId);
  if (!project) throw Object.assign(new Error("That T3 project isn't on this machine."), { status: 404 });
  const dir = project.workspaceRoot!;
  const bots = await listBots();
  if (bots.some((bot) => bot.projectId === project.id || samePath(bot.workspaceRoot, dir))) throw Object.assign(new Error("That project is already a Bot."), { status: 409 });
  const refusal = await adoptionRefusal(dir); // fork
  if (refusal) throw Object.assign(new Error(refusal), { status: 409 });
  if (!(await fs.stat(dir).then((stat) => stat.isDirectory(), () => false))) throw Object.assign(new Error("That project's folder isn't on this machine."), { status: 409 });
  if (threadId) {
    const thread = (await shellThreads(false)).find((candidate) => candidate.id === threadId) as (BotThread & { worktreePath?: string | null }) | undefined;
    if (!thread || thread.projectId !== project.id) throw Object.assign(new Error("That thread isn't in this project."), { status: 400 });
    // The Bot's files are in the project's own folder; a thread in another worktree would never read them.
    if (thread.worktreePath && !samePath(thread.worktreePath, dir)) throw Object.assign(new Error("That thread works in a separate worktree. Pick a thread in the project's own folder, or start a new conversation."), { status: 400 });
  }
  input = objectAvatarPatch(colorPatch(input));
  const picture = input.avatarImage == null ? null : await decodeAvatarImage(input.avatarImage);
  const name = typeof input.name === "string" && input.name.trim() ? input.name.trim() : (project.title ?? path.basename(dir));
  const slug = await freeSlug(name);
  const git = await gitRepo(dir);
  const { files, createdDirs } = await planAdoption(dir, git);
  const entry: AdoptedBot = { slug, path: dir, environmentId: LOCAL_ENVIRONMENT, projectId: project.id, adoptedAt: new Date().toISOString(), git, files, createdDirs, codexTrust: false };
  // Git ignores the Bot's files before the first one exists, so `git status` never shows them.
  if (git) await writeExcludeBlock(dir, slug, excludePatterns(entry)); // fork
  try {
    await createAdoptedData(dir, name); // fork
    await createFileOnce(path.join(appDir, "shared-memory.md"), "# Shared facts (all Bots)\n\n"); // fork
    await registerAdopted(cfg.botsRoot, entry);
    adoptedProjectsChanged(); // fork
    await mainBots.save(slug, {
      name,
      label: input.label ?? "",
      shape: input.shape ?? "sphere",
      color: input.color ?? "teal",
      ...(input.material !== undefined ? { material: input.material } : {}),
      ...(input.avatarDefinition ? { avatarDefinition: input.avatarDefinition } : {}),
      ...(picture ? { avatarImage: await storeAvatarImage({ workspaceRoot: dir, slug }, picture) } : {}),
      section: input.section ?? null,
      pinned: Boolean(input.pinned),
      hidden: false,
      primary: Boolean(input.primary),
      notifications: true,
      projectId: project.id,
      mainThreadId: threadId,
      model: input.model ?? null,
      createdAt: new Date().toISOString(),
    }, { create: true });
  } catch (error) {
    // Leave the project as it was found.
    await undoAdoption(entry).catch((undoError) => console.error(`undoing ${slug}'s adoption failed`, undoError));
    await removeInside(dir, path.join(dir, ".bot"), "tree"); // fork: the project is the Bot's folder
    throw error;
  }
  console.log(`bots: made ${slug} from the project at ${dir}${threadId ? " with its existing thread" : ""}`);
  await provisioner.runNow();
  return (await getBot(slug))!;
}
/** Everything but the archive: the Bot's files and exclude lines, Codex trust, and its registry entry. */
async function undoAdoption(entry: AdoptedBot) {
  await undoAdoptionFiles(entry);
  if (entry.codexTrust) await untrustInCodex(entry.path);
  await unregisterAdopted(cfg.botsRoot, entry.slug);
  adoptedProjectsChanged(); // fork
}
/**
 * "Turn back into a plain project": the project, its T3 project and its threads stay as they are; the
 * Bot's files go, and its profile, memory and library are archived under .botapp/adopted-archive/.
 */
async function releaseAdopted(slug: string) {
  let archive: string | null = null;
  const bots = await mainBots.release(slug, async (bot) => {
    const entry = (await readAdopted(cfg.botsRoot)).find((candidate) => candidate.slug === bot.slug);
    if (!entry) throw Object.assign(new Error("Bot not found"), { status: 404 });
    releasing.add(slug);
    try {
      await withFileLock(adoptedLock(slug), async () => {
        await hardenClaude(entry.path, false); // fork: Kinbot's sandbox settings come out before the merge is undone
        await undoAdoptionFiles(entry);
        if (entry.codexTrust) await untrustInCodex(entry.path);
        archive = await archiveAdoptedData(cfg.botsRoot, entry);
        await unregisterAdopted(cfg.botsRoot, entry.slug);
        adoptedProjectsChanged(); // fork
      });
    } finally { releasing.delete(slug); }
  });
  console.log(`bots: ${slug} is a plain project again${archive ? `; its memory and library are in ${archive}` : ""}`);
  return { bots, archive };
}

async function refreshAllAgentsMd() {
  await mainBots.refreshInstructions();
}

/** fork: the projects bots were made from, whose `.claude` the wrapper and every bot's hardening lock (ISOLATION.md). */
async function syncAdoptedProjects() {
  isolationPaths.adoptedProjects = (await readAdopted(cfg.botsRoot)).map((entry) => entry.path);
}
/** fork: after a bot was made from a project or released. Not awaited: a caller may be in the bots' own queue. */
function adoptedProjectsChanged() {
  void syncAdoptedProjects()
    .then(() => isolation.exclusive(async () => isolation.refresh()))
    .then(() => (isolationEnabled(dataRoot) ? refreshAllAgentsMd() : undefined))
    .catch((error) => console.warn("[isolation] Couldn't lock the projects' .claude:", error instanceof Error ? error.message : error));
}

// ---------- Executor ----------
async function executorStatus() {
  const out: ReturnType<typeof publicExecutorConfiguration> & { connections: unknown[]; error?: string } = { ...publicExecutorConfiguration(executorConfig), connections: [] };
  if (!out.configured) return out;
  if (!out.hasToken) return { ...out, error: 'Executor needs a server access token.' };
  try { out.connections = await executorClient().apps(); }
  catch (error) { out.error = (error as Error).message; }
  return out;
}
function executorClient(backend: string = executorConfig.active) {
  if (backend !== executorConfig.active) throw Object.assign(new Error('This connection belongs to another Executor backend'), { status: 409 });
  return createExecutorClient(executorConfig.profile);
}

// ---------- Vault ----------
// A T3 RPC connection for looking up the Bots' browser tabs, opened on first use.
// fork: one connection at a time. Callers that arrive while it opens share it, a close from a replaced socket is ignored,
// and every real new connection (first start, or after a drop) reapplies every bot's access level (set once the reconciler exists).
let onT3Connected: () => void = () => {};
const t3Link = createSharedConnection<T3Client>({
  open: async () => {
    // The client's own deadline bounds the ticket request and the WebSocket open; it is lifted once connected, so a call keeps its callers' limits.
    const c = new T3Client({ baseUrl: cfg.t3Url, token, clientLabel: "bot-gateway-vault", beforeRequest: checkProfileT3, timeoutMs: T3_CONNECT_TIMEOUT_MS });
    await c.connect();
    c.timeoutMs = undefined;
    return c;
  },
  watchClose: (c, closed) => c.ws.addEventListener("close", closed),
  onConnected: () => onT3Connected(),
  onLost: () => t3Reconnector.soon(),
  onFailed: () => t3Reconnector.soon(), // a failed or timed-out open backs off, whoever asked for it
  close: (c) => c.close(),
});
const t3Reconnector = createReconnector(() => t3rpc());
function t3rpc() { return t3Link.get(); }
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([promise, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(message)), ms)))]).finally(() => clearTimeout(timer));
}
async function listServerTabs(threadId: string) {
  let r;
  try {
    const c = await withTimeout(t3rpc(), 10000, "timeout");
    r = await withTimeout(c.call("preview.list", { threadId }), 10000, "timeout");
  } catch {
    throw new Error("Couldn't reach your browser on T3 right now. Try again in a moment.");
  }
  return (r?.sessions ?? []).filter((s: PreviewSession) => s.runtime === "server").map((s: PreviewSession) => ({ tabId: s.tabId, url: s.navStatus?.url ?? "", title: s.navStatus?.title ?? "" }));
}

/**
 * Types text into the focused element of a Bot's browser tab through T3's preview stream, like a
 * person using Take control: take control, insert the text, wait until it's applied, release.
 * Errors never include the text.
 */
async function typeIntoTab({ threadId, tabId, text }: { threadId: string; tabId: string; text: string }) {
  if (checkProfileT3) await checkProfileT3();
  return new Promise<void>((resolve, reject) => {
    const target = new URL(cfg.t3Url.replace(/^http/, "ws") + "/api/preview-stream/ws");
    for (const [k, v] of Object.entries({ threadId, tabId, interactive: "true", maxWidth: "320", maxHeight: "240", quality: "10" })) target.searchParams.set(k, v);
    const ws = new WebSocket(target, { headers: { authorization: `Bearer ${token}` }, maxPayload: MAX_WS_PAYLOAD });
    let stage = "connecting"; // → taking → typing → releasing
    let settled = false;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      for (const t of timers) clearTimeout(t);
      try { ws.close(); } catch {}
      err ? reject(err) : resolve();
    };
    timers.push(setTimeout(() => finish(new Error(stage === "typing" ? "The browser didn't confirm the input. Take a fresh snapshot to check the field." : "The browser didn't respond in time.")), 15000));
    const sendJson = (m: Record<string, unknown>) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));
    ws.on("open", () => {
      stage = "taking";
      sendJson({ type: "takeControl" });
    });
    ws.on("message", (data, isBinary) => {
      if (isBinary) return sendJson({ type: "ack" }); // frames are paced by acks
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      if (msg.type === "control") {
        if (msg.canOperate === false) return finish(new Error("The gateway's T3 token can't operate the browser (it needs the preview:operate scope)."));
        if (stage === "taking" && msg.controller === "you") {
          stage = "typing";
          sendJson({ type: "text", text });
          // Viewer input runs in order, so the probe's answer means the text is in.
          timers.push(setTimeout(() => sendJson({ type: "probe", x: 1, y: 1 }), 150));
        } else if (stage === "taking" && msg.controller === "another-viewer") {
          finish(new Error("The user is controlling this tab right now (Take over). Try again when they're done."));
        } else if (stage === "releasing" && msg.controller !== "you") {
          finish();
        }
      } else if (msg.type === "probe" && stage === "typing") {
        stage = "releasing";
        sendJson({ type: "releaseControl" });
        timers.push(setTimeout(() => finish(), 1000));
      }
    });
    ws.on("unexpected-response", (_r, res) => finish(new Error(res.statusCode === 404 ? "That browser tab isn't open." : `The browser stream refused the connection (${res.statusCode}).`)));
    ws.on("error", () => finish(new Error("Couldn't connect to the browser.")));
    ws.on("close", (code) => {
      if (stage === "releasing") return finish();
      finish(new Error(code === 4404 ? "That browser tab was closed." : "The browser closed the connection before the text was typed."));
    });
  });
}

const projectTools = {
  tools: PROJECT_TOOLS,
  call: createProjectTools({ projects, appUrl, log: (line) => console.log(line) }),
  instructions: "Also the user's Projects board (projects_* tools): their projects, to-dos, machines, what runs where, repos and links, shown live on their Projects page.",
};

function combineExtras(...sources: (ExtraTools | null)[]): ExtraTools | null {
  const list = sources.filter((source): source is ExtraTools => Boolean(source));
  if (list.length === 0) return null;
  return {
    tools: list.flatMap((source) => source.tools),
    instructions: list.map((source) => source.instructions).filter(Boolean).join(" "),
    call(name, args, context) {
      const source = list.find((candidate) => candidate.tools.some((tool) => tool.name === name));
      if (!source) throw new Error(`Unknown tool ${name}`);
      return source.call(name, args, context);
    },
  };
}

/** Accept a Bot's workspace bearer or the legacy shared bearer. */
async function resolveMcpAuth(raw: string): Promise<McpAuth | null> {
  if (tokenMatches(raw, botMcpToken)) return { botSlug: null, legacy: true };
  for (const bot of await listBots()) {
    if (tokenMatches(raw, workspaceToken(bot.slug))) return { botSlug: bot.slug, legacy: false };
  }
  return null;
}

const botTools = createBotTools({
  vault,
  async findBotByThread(threadId: string) {
    return (await listBots()).find((b) => b.mainThreadId === threadId) ?? null;
  },
  listTabs: listServerTabs,
  typeIntoTab,
  secretsDir: cfg.t3SecretsDir,
  tokenDir: path.join(path.dirname(cfg.vaultKeyFile), "bot-secrets"),
  log: (line) => {
    console.log(line);
    const m = /^(\S+):\s+(\S+)\s*(.*)$/.exec(line);
    try {
      db.recordAudit({
        botSlug: m?.[1] ?? null,
        action: m?.[2] ?? "mcp.tool",
        target: m?.[3] || null,
        status: "ok",
      });
    } catch { /* best-effort audit */ }
  },
  extra: async () => combineExtras((await projectsOn()) ? projectTools : null, roomMcpTools), // fork: the room_discussion_* tools
});
const projectRoutes = createProjectRoutes({ projects, send, readBody, requireJson, enabled: projectsOn, log: (line) => console.log(line), checkOrigin: (req) => sameOriginRequest(req, originPolicy) });
// fork: the access level route and the reconciler that keeps T3's runtime mode on a bot's threads equal to it.
const accessReconciler = createAccessReconciler({
  store: accessLevels,
  bots: listBots,
  settings: settingsOrDefaults,
  threads: () => shellThreads(false),
  thread: async (threadId, options) => (await (await t3rpc()).call("orchestration.getThreadProjection", { threadId }, options))?.thread ?? null, // fork: the client's own per-call deadline drops the pending entry
  rooms,
  dispatch: async (command, options) => (await t3rpc()).dispatch(command, options), // fork: same
  pending: accessPending,
  onPendingChange: (slug) => events.emit("bots", { action: "updated", slug }),
  log: (line) => console.log(line),
});
// fork: at startup (as soon as T3 answers) and after every reconnect, every bot gets its saved mode again.
onT3Connected = () => void accessReconciler.reconcileAll();
t3Reconnector.soon(0);
const accessRoutes = createAccessRoutes({
  reconciler: accessReconciler,
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  changed: (slug) => events.emit("bots", { action: "updated", slug }),
});
// fork: the app's provider list, and the installs and sign-ins behind it (docs/design/ROUND-APP.md, R2)
// fork: a sign-in or install the app started runs in its own process group, which outlives a gateway that is killed.
// Its groups are written down, and the next start stops what is left.
const providerFlows = flowRegistry(path.join(dataRoot, "provider-flows.json"));
void providerFlows.sweep().then((stopped) => stopped && console.log(`providers: stopped ${stopped} sign-in or install left by the last gateway`));
const providers = createProviders({ rpc: t3rpc, cli: (action) => startCli(action, { home: homedir(), registry: providerFlows }), log: (line) => console.log(line) });
const needsDismissedRoutes = createDismissedRoutes({ store: needsDismissed, send, readBody, requireJson, checkOrigin: (req) => sameOriginRequest(req, originPolicy) }); // fork
const onboardingRoutes = createOnboardingRoutes({ store: onboarding, send, readBody, requireJson, checkOrigin: (req) => sameOriginRequest(req, originPolicy) }); // fork
const providerRoutes = createProviderRoutes({ providers, send, readBody, requireJson, checkOrigin: (req) => sameOriginRequest(req, originPolicy), isRemote: (req) => requestIsRemote(req) || onTailnet(req, exposure) });
// fork: spend and caps (issues #55 and #56). Judged after every finished turn; T3 stays the scheduler and the runtime.
type SpendTask = GuardTask & { projectId?: string | null; schedule?: unknown };
const spendTasks = async (): Promise<SpendTask[]> => (await firstOf<SpendTask[]>("scheduledTasks.subscribe", {}, (event) => Array.isArray(event.tasks) ? event.tasks : undefined)).filter((task) => typeof task?.id === "string");
const spendToday = async () => {
  const timeZone = (await settingsOrDefaults()).timezone?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone;
  return { zone: timeZone, day: dayIn(timeZone, Date.now()) };
};
// One read of a thread's projection serves both the ledger refresh and the live look at its running turn (the same snapshot, so no turn is counted twice).
// It is kept for less than the settle delay (1.5 s), so the settle that follows a finished turn never reads a snapshot from before it.
const spendProjection = recently(async (threadId: string) => {
  const client = await withTimeout(t3rpc(), 10000, "T3 timed out");
  return withTimeout(client.call("orchestration.getThreadProjection", { threadId }), 15000, "T3 timed out");
}, 1000);
const spendGuard = createSpendGuard({
  file: path.join(appDir, "spend-caps.json"),
  ledger: usageLedger,
  refresh: async (threadId, bot) => {
    const { zone } = await spendToday();
    const projection = await spendProjection(threadId);
    const entries = turnsFromProjection(projection as Parameters<typeof turnsFromProjection>[0], { bot, timeZone: zone });
    if (entries.length) { await usageLedger.add(entries); await usageLedger.save(); }
  },
  live: async (threadId, runId) => liveRunFromProjection((await spendProjection(threadId)) as LiveProjection, runId),
  prices: createPriceSource({
    call: async (tag, payload) => withTimeout((await withTimeout(t3rpc(), 10000, "T3 timed out")).call(tag, payload), 15000, "T3 timed out"),
    today: spendToday,
  }),
  tasks: spendTasks,
  tasksOfBot: async (slug, tasks) => {
    const bots = await listBots();
    const owned: string[] = [];
    for (const task of tasks) {
      const owner = routineOwner(task, bots, await routinePrefs.get(task.id).catch(() => null));
      if (owner !== "ambiguous" && owner?.slug === slug) owned.push(task.id);
    }
    return owned;
  },
  ownerOf: async (thread) => {
    const bots = await listBots();
    const shown = thread as typeof thread & { projectId?: string | null; lineage?: BotThread["lineage"]; tags?: string[] | null };
    const owner = botThreadOwner(bots)(shown) ?? bots.find((bot) => isTaggedBotChat(bot, shown));
    return owner?.slug ?? null;
  },
  t3: {
    setTaskEnabled: (id, enabled) => t3Adapter.call("scheduledTasks.setEnabled", { id, enabled }),
    interrupt: async (threadId, runId) => (await t3rpc()).dispatch({ commandId: randomUUID(), type: "run.interrupt", threadId, runId }),
  },
  notify: async (notice) => {
    const scope = parseCapKey(notice.key);
    const push = await spendPush(notice, {
      botName: async () => {
        if (scope?.kind === "bot") { const bot = await getBot(scope.bot).catch(() => null); return bot ? { slug: bot.slug, name: bot.name } : null; }
        const task = scope?.kind === "routine" ? (await spendTasks().catch(() => [])).find((entry) => entry.id === scope.task) : undefined;
        const owner = task ? routineOwner(task, await listBots(), await routinePrefs.get(task.id).catch(() => null)) : null;
        return owner && owner !== "ambiguous" ? { slug: owner.slug, name: owner.name } : null;
      },
      taskTitle: async (id) => (await spendTasks().catch(() => [])).find((task) => task.id === id)?.title ?? null,
    });
    if (!push) return;
    const bot = push.bot ? await getBot(push.bot).catch(() => null) : null;
    await pushStore.send({ ...push, ...(bot ? await botIdentity(bot) : {}), timestamp: Date.now() });
  },
  zone: async () => (await spendToday()).zone,
  // A pass older than two minutes may have missed recent turns: start one and wait at most 2 s for it (the app asks again every 20 s).
  beforeView: async () => { if (Date.now() - usagePassAt > 120_000) await Promise.race([refreshUsageLedger(), new Promise((resolve) => setTimeout(resolve, 2000).unref())]); },
  log: (line) => console.log(line),
});
const spendRoutes = createSpendRoutes({
  guard: spendGuard, send, readBody, requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  botExists: async (slug) => (await getBot(slug)) !== null,
});
// The anomaly watch runs every minute, and T3's scheduler is made to agree with the caps every minute and at start.
setInterval(() => void spendGuard.watchAnomalies().catch((error) => console.error("[spend]", (error as Error).message ?? error)), 60_000).unref();
setInterval(() => void spendGuard.reconcile().catch((error) => console.error("[spend]", (error as Error).message ?? error)), 60_000).unref();
setTimeout(() => void spendGuard.reconcile().then(() => spendGuard.judgeAll()).catch((error) => console.error("[spend]", (error as Error).message ?? error)), 20_000).unref();
// fork: Settings → Permissions → "Isolate bots from Kinbot's secrets"; a wrapper left on by an earlier run follows the plan
const isolation = createIsolation({
  paths: isolationPaths, rpc: t3rpc, onChange: refreshAllAgentsMd,
  // fork: a link a bot could swap on the way to the keys or THREEBOT_HOME refuses the switch (fork-app-keys.mts)
  check: async () => {
    const problem = isolationTrustProblem(homedir(), dataRoot);
    if (problem) throw new Error(problem);
    assertAppKeys(keysDir, { isolated: true });
    await prepareHidden(); // fork: a linked `.env` refuses the switch; absent hidden files are made first
  },
  beforeOn: async () => {
    assertAppKeys(keysDir, { isolated: true }); // fork: a link planted while the switch was off fails the change
    await rotateSecrets();
    dropUpgraded();
  },
});
await syncAdoptedProjects().catch((error) => console.warn("[isolation] Couldn't read the projects bots were made from:", error instanceof Error ? error.message : error)); // fork
try { isolation.refresh(); } catch (error) { console.warn("[isolation] Couldn't refresh the wrapper:", error instanceof Error ? error.message : error); }
const isolationRoutes = createIsolationRoutes({
  isolation, send, readBody, requireJson, checkOrigin: (req) => sameOriginRequest(req, originPolicy), passwordSet: passwordRequired,
  freshSession: async (req) => ({ "set-cookie": freshSessionCookies(req) }),
});
const roomDiscussionRoutes = createRoomDiscussionRoutes({
  rooms,
  discussions: roomDiscussions,
  flow: roomDiscussionFlow,
  engine: roomEngine,
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  log: (line) => console.log(line),
}); // fork
const roomRoutes = createRoomRoutes({
  rooms,
  engine: roomEngine,
  rpc: roomRpc,
  // A Bot made from a project works in the user's own folder, so it can't join a room.
  bots: async () => (await listBots()).filter((bot) => !bot.adopted).map((bot) => ({
    slug: bot.slug,
    name: bot.name,
    label: bot.label,
    color: bot.color,
    shape: bot.shape,
    avatarImage: (bot.avatarImage as string | null | undefined) ?? null,
    projectId: bot.projectId,
    mainThreadId: bot.mainThreadId,
    model: bot.model,
    accessLevel: bot.accessLevel, // fork: a room thread follows the bot's own level
  })),
  launch: launchDefaults,
  // Feature-detected: a T3 without fresh sessions gets new threads on Start over instead.
  freshContext: async () => (await localDescriptor().catch(() => null))?.capabilities?.freshContext === true,
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  log: (line) => console.log(line),
  withAccess: (slug, threadId, send) => accessReconciler.withThreadAccess(slug, threadId, send), // fork
  discussions: roomDiscussions, // fork
  discussionFlow: roomDiscussionFlow, // fork
});

async function vaultRoutes(req: IncomingMessage, res: ServerResponse, p: string, url: URL) {
  if (p === "/api/vault" && req.method === "GET") {
    const items = await vault.list();
    return send(res, 200, { items }, { "cache-control": "no-store" });
  }
  if (p === "/api/vault" && req.method === "POST") {
    requireJson(req);
    return send(res, 200, await vault.create(await readBody(req)));
  }
  if (p === "/api/vault/import" && req.method === "POST") {
    requireJson(req);
    const body = await readBody(req, 8 << 20);
    const result = await vault.importItems(body.items);
    console.log(`vault: imported ${result.added} added, ${result.updated} updated, ${result.skipped} skipped`);
    return send(res, 200, result);
  }
  if (p === "/api/vault/export.csv" && req.method === "GET") {
    const type = url.searchParams.get("type") === "contact" ? "contact" : "login";
    console.log(`vault: exported ${type}s as CSV`);
    const name = type === "contact" ? "bot-vault-contacts.csv" : "bot-vault-logins.csv";
    return send(res, 200, await vault.exportCsv(type), { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" });
  }
  const m = p.match(/^\/api\/vault\/([\w-]+)$/);
  if (m && req.method === "GET") {
    const reveal = url.searchParams.get("reveal") === "1";
    const item = await vault.get(m[1], { reveal });
    if (!item) return send(res, 404, { error: "not found" });
    if (reveal) console.log(`vault: revealed item ${m[1]} in the app`);
    return send(res, 200, item, { "cache-control": "no-store" });
  }
  if (m && req.method === "PUT") {
    requireJson(req);
    return send(res, 200, await vault.update(m[1], await readBody(req)));
  }
  if (m && req.method === "DELETE") return send(res, 200, await vault.remove(m[1]));
  return send(res, 404, { error: "not found" });
}

// ---------- T3 HTTP proxy ----------
async function proxyT3(req: IncomingMessage, res: ServerResponse, t3Path: string, target: EnvironmentTarget) {
  const headers = { ...req.headers };
  delete headers.host;
  delete headers.cookie;
  delete headers.connection;
  headers.authorization = `Bearer ${target.token}`;
  delete headers["cf-access-jwt-assertion"];
  // Node's fetch streams a request body from any async iterable (with duplex: "half"), which the DOM's RequestInit doesn't describe.
  const upstream = await fetch(target.baseUrl + t3Path, {
    method: req.method,
    headers: headers as Record<string, string>,
    body: (req.method === "GET" || req.method === "HEAD" ? undefined : req) as unknown as BodyInit | undefined,
    duplex: "half",
    redirect: "manual",
  } as RequestInit);
  const out: Record<string, string> = {};
  upstream.headers.forEach((v, k) => {
    if (!["content-encoding", "content-length", "transfer-encoding", "connection", "set-cookie"].includes(k)) out[k] = v;
  });
  res.writeHead(upstream.status, out);
  if (upstream.body) for await (const chunk of upstream.body) res.write(chunk);
  res.end();
}

// ---------- static ----------
const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".woff2": "font/woff2", ".webp": "image/webp", ".json": "application/json", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json", ".mp4": "video/mp4" };
// Encoded bodies are rebuild-stable: the key carries the mtime and size, so a new build misses.
const staticCompression = createCompressionCache();
async function serveStatic(req: IncomingMessage, res: ServerResponse, urlPath: string) {
  const safe = path.normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, "");
  const safePosix = safe.replace(/\\/g, "/");
  // The public landing page is the one route outside the single-page app.
  let file = path.join(cfg.staticDir, /^\/welcome\/?$/.test(safePosix) ? "welcome/index.html" : safe);
  if (!file.startsWith(cfg.staticDir)) return send(res, 403, "forbidden");
  let stat = await fs.stat(file).catch(() => null);
  if (!stat || stat.isDirectory()) { file = path.join(cfg.staticDir, "index.html"); stat = await fs.stat(file).catch(() => null); }
  if (!stat) return send(res, 404, "web app not built");
  const ext = path.extname(file);
  // Cloudflare only answers Safari's range requests for a video it can cache at a known length.
  const cache = file.includes(`${path.sep}assets${path.sep}`) ? "public, max-age=31536000, immutable" : ext === ".mp4" ? "public, max-age=86400" : "no-cache";
  // The bundle is text, and nothing between Tailscale and the browser compresses it.
  const compressible = isCompressible(ext, stat.size);
  const encoding = pickEncoding(req.headers["accept-encoding"], compressible);
  const headers = { "content-type": MIME[ext] ?? "application/octet-stream", "cache-control": cache, vary: "Accept-Encoding" };
  if (encoding === "unacceptable") {
    res.writeHead(406, { vary: "Accept-Encoding", "cache-control": "no-store" });
    return res.end();
  }
  // Safari won't play a video unless it can ask for pieces of it.
  // With no validator, If-Range cannot match. Other static files only serve full representations.
  const range = ext === ".mp4" && req.method === "GET" && !req.headers["if-range"] && /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
  if (encoding !== "identity") {
    const body = await staticCompression.get(`${file}:${stat.ino}:${stat.ctimeMs}:${stat.mtimeMs}:${stat.size}:${encoding}`, async () => encodeBody(await fs.readFile(file), encoding));
    res.writeHead(200, { ...headers, "content-encoding": encoding, "content-length": body.length });
    return res.end(req.method === "HEAD" ? undefined : body);
  }
  if (range) {
    const start = Number(range[1]), end = Math.min(range[2] ? Number(range[2]) : stat.size - 1, stat.size - 1);
    if (start > end) { res.writeHead(416, { "content-range": `bytes */${stat.size}` }); return res.end(); }
    const body = (await fs.readFile(file)).subarray(start, end + 1);
    res.writeHead(206, { ...headers, "accept-ranges": "bytes", "content-range": `bytes ${start}-${end}/${stat.size}`, "content-length": body.length });
    return res.end(body);
  }
  const body = req.method === "HEAD" ? undefined : await fs.readFile(file);
  res.writeHead(200, { ...headers, ...(ext === ".mp4" ? { "accept-ranges": "bytes" } : {}), "content-length": body?.length ?? stat.size });
  res.end(body);
}

// ---------- router ----------
const authRoutes = createAuthRoutes({
  cookieName: COOKIE,
  makeSession,
  sign: signDevice, // fork: device cookies only, keyed apart from the sessions
  passwordRequired,
  passwordMatches,
  authed,
  hasAccess: Boolean(verifyAccess),
  readBody,
  send,
  isHttps,
  isolated: () => isolationEnabled(dataRoot), // fork: a loopback request can't name its client while bots are isolated
});
/** fork: this browser's new session after the secret changed, and a device cookie so it stays known to the login cap. */
function freshSessionCookies(req: IncomingMessage) {
  return [`${COOKIE}=${makeSession()}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${30 * 24 * 3600}${isHttps(req) ? "; Secure" : ""}`, authRoutes.deviceCookie(req)];
}
// fork: a deleted or released bot takes its saved access level with it, in the bot's own queue, so a save that was
// waiting there finds the bot gone (404) instead of writing its entry back.
async function removeBotWithLevel(slug: string) {
  return withLevels(await accessReconciler.removeBot(slug, () => mainBots.remove(slug)), accessLevels, accessPending);
}
async function releaseAdoptedWithLevel(slug: string) {
  const released = await accessReconciler.removeBot(slug, () => releaseAdopted(slug));
  return { ...released, bots: await withLevels(released.bots, accessLevels, accessPending) };
}
let cachedBotRoutes: ReturnType<typeof createBotRoutes> | null = null;
const botRoutes = () => (cachedBotRoutes ??= createBotRoutes({
  appDir,
  listBots,
  getBot,
  saveBot,
  createBot: createBotOnce({ create: createBot, getBot }), // fork: one bot per form's requestId
  selectMainBot: async (slug: string) => withLevels(await mainBots.select(slug), accessLevels, accessPending), // fork
  removeBot: removeBotWithLevel, // fork
  archivedBotIdentities,
  adoptableProjects,
  adoptProject,
  releaseAdopted: releaseAdoptedWithLevel, // fork
  readAvatarImage,
  sendBotImage,
  botFace,
  botBadgePng,
  avatarBodyLimit: AVATAR_BODY_LIMIT,
  codingWorkPatch,
  readMemoryFiles,
  saveMemoryFile,
  memoryTidyPrompt,
  setMemoryTidy,
  loadInstructions,
  instructionsTarget,
  saveInstructions,
  writeAgentsMd,
  getSettings,
  t3rpc,
  withTimeout,
  botMapRead: () => botMap.read(),
  events,
  send,
  readBody,
  requireJson,
}));
let cachedMachineRoutes: ReturnType<typeof createMachineRoutes> | null = null;
const machineRoutes = () => (cachedMachineRoutes ??= createMachineRoutes({
  machines,
  machineFor,
  readLinkedThread,
  t3McpCall: (tool, args) => t3Mcp.call(tool, args),
  resolveEnvironment,
  resolveThreadLink,
  events,
  send,
  readBody,
  requireJson,
}));
let cachedMcpRoutes: ReturnType<typeof createMcpRoutes> | null = null;
const mcpRoutes = () => (cachedMcpRoutes ??= createMcpRoutes({
  mcp: createMcpServers({
    rpc: async (tag, payload) => withTimeout((await withTimeout(t3rpc(), 10_000, "T3 timed out")).call(tag, payload), 15_000, "T3 timed out"),
    mcpTool: (tool, args) => t3Mcp.call(tool, args),
  }),
  events,
  send,
  readBody,
  requireJson,
}));
let cachedWebhookRoutes: ReturnType<typeof createWebhookRoutes> | null = null;
const webhookRoutes = () => (cachedWebhookRoutes ??= createWebhookRoutes({
  webhookToken: process.env.THREEBOT_WEBHOOK_TOKEN?.trim() || undefined,
  authed,
  runRoutine: (id) => t3Adapter.call("scheduledTasks.runNow", { id }),
  mayRun: (id) => spendGuard.mayRun(id), // fork: a routine a spend cap holds never runs from a webhook (any other reaches T3 as before)
  recordAudit: (entry) => { try { db.recordAudit(entry); } catch { /* best effort */ } },
  send,
}));

// A server request always has its url and method.
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url!, "http://x");
  const p = url.pathname;
  try {
    if (secondaryProfile && !isLocalProfileRequest(req, profileId, cfg.port, { allowLoopbackHost: p === "/mcp/bot" })) return send(res, 403, { error: "This profile is only available on this device" });
    if (secondaryProfile && /^\/api\/access\/(tailscale|tunnel)$/.test(p)) return send(res, 403, { error: "Remote access is only available for the Personal profile" });
    // Access leaves everything under /welcome public, so the landing page must be
    // the only thing that answers there, even for encoded paths that climb out of it.
    const landingAsset = /^\/welcome\/(img|fonts)\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(p);
    if (/^\/welcome(\/|\\|%2f|%5c)/i.test(p) && p !== "/welcome/" && !landingAsset) return send(res, 404, "not found");
    // A missing landing file must not fall through to the app shell.
    if (landingAsset && !existsSync(path.join(cfg.staticDir, p))) return send(res, 404, "not found");
    // Landing-only mode: the app isn't here at all. Bots still reach their local tool server.
    // The updater and `threebot up` wait on this; it only says the gateway is up and its version.
    if (p === "/api/health" && req.method === "GET") return send(res, 200, { ok: true, version, runtime: currentRuntime(), ...(secondaryProfile ? { profile: profileId } : {}) }); // fork: the runtime, so a move to Bun can tell who answered
    // fork: the deep check a guarded update asks for after it switches: T3 Code reached, a Bot's threads listed. This device only, and no login.
    if (p === "/api/health/ready" && req.method === "GET") {
      if (!isLocalProfileRequest(req, profileId, cfg.port)) return send(res, 403, { error: "Only this device can ask" });
      return send(res, 200, await readiness());
    }
    if (publicPortClosed(req)) {
      if (p === "/mcp/bot" && !req.headers["cf-ray"]) return await handleMcpHttp(req, res, { tools: botTools, resolveAuth: resolveMcpAuth, readBody });
      if (!["GET", "HEAD"].includes(req.method!) || !landingPath(p)) return send(res, 404, "not found");
      return await serveStatic(req, res, p === "/" ? "/welcome/" : p);
    }
    // Cookies travel on cross-site requests, so changes must also come from this app's own pages.
    if ((p.startsWith("/api/") || p.startsWith("/t3/")) && !["GET", "HEAD"].includes(req.method!) && !sameOriginRequest(req, originPolicy)) {
      return send(res, 403, { error: "cross-site request refused" });
    }
    if (await authRoutes.handle(req, res, url)) return;
    if (await webhookRoutes().handle(req, res, url)) return;
    // The Bots' own tool server: local callers with its bearer only, never the app's login.
    if (p === "/mcp/bot") return await handleMcpHttp(req, res, { tools: botTools, resolveAuth: resolveMcpAuth, readBody });

    if (p.startsWith("/api/") || p.startsWith("/t3/")) {
      if (!(await authed(req))) return send(res, 401, { error: "login required" });
    }
    if (p === "/api/events" && req.method === "GET") {
      events.handle(req, res);
      return;
    }
    if (p.startsWith("/t3/")) {
      const route = environmentPath(p);
      return await proxyT3(req, res, route.path + url.search, await resolveEnvironment(route.environmentId));
    }

    if (await machineRoutes().handle(req, res, url)) return;
    if (await mcpRoutes().handle(req, res, url)) return;
    const profileRoute = /^\/api\/profiles(?:\/([a-z][a-z0-9-]{0,31})(?:\/(restart))?)?$/.exec(p);
    // Settings → Beta → User profiles: while it's off, the default profile has no profiles at all.
    if ((profileRoute || p === "/api/profile-connections") && !(await profilesOn())) {
      if (p === "/api/profiles" && req.method === "GET") return send(res, 200, null, { "cache-control": "no-store" });
      return send(res, 404, { error: "not found" });
    }
    if (p === "/api/profile-connections" && req.method === "GET") {
      if (!isLocalProfileRequest(req, profileId, cfg.port)) return send(res, 403, { error: "Check connections on the host device" });
      const connections = await profileConnections({
        home: profileRoot, profiles: readProfileList(), current: profileId, t3Url: cfg.t3Url, token,
        gatewayStatus: managedProfiles?.status(),
      });
      return send(res, 200, { connections }, { "cache-control": "no-store" });
    }
    if (profileRoute) {
      const id = profileRoute[1];
      const subAction = profileRoute[2];
      const local = isLocalProfileRequest(req, profileId, cfg.port);
      const directory = () => profileDirectory(readProfileList(), profileRootPort, profileId, profileRoot, {
        includeConnectionDetails: !secondaryProfile && local,
      });
      if (!id && req.method === "GET") return send(res, 200, local ? directory() : null, { "cache-control": "no-store" });
      if (!local || secondaryProfile || !sameOriginRequest(req, { allowed: originPolicy.allowed })) return send(res, 403, { error: "Manage profiles from the default profile on this device" });
      try {
        if (!id && req.method === "POST") {
          requireJson(req);
          const { name, color, avatar, t3Url, token: newToken, t3SecretsDir } = await readBody(req, 8192);
          const created = await addLocalProfile({ home: profileRoot, primaryPort: cfg.port, primaryT3Url: cfg.t3Url, primaryT3SecretsDir: cfg.t3SecretsDir, primaryToken: token,
            reservedPorts: exposure.tailnetPort ? [exposure.tailnetPort] : [], name, color, avatar, t3Url, token: newToken, t3SecretsDir });
          await syncProfileGateways();
          return send(res, 201, { ...directory(), created: created.id }, { "cache-control": "no-store" });
        }
        if (id && subAction === "restart" && req.method === "POST") {
          const target = readProfileList().find(profile => profile.id === id && !profile.archived);
          if (!target) return send(res, 404, { error: "Active additional profile not found" });
          await syncProfileGateways();
          managedProfiles?.restart(id);
          return send(res, 200, directory(), { "cache-control": "no-store" });
        }
        if (id && !subAction && req.method === "PATCH") {
          requireJson(req);
          const { name, color, avatar, archived, t3Token, port, t3Url, t3SecretsDir } = await readBody(req, 8192);
          const isStandaloneTokenRenewal = t3Token !== undefined
            && [name, color, avatar, archived, port, t3Url, t3SecretsDir].every(value => value === undefined);
          if (isStandaloneTokenRenewal) {
            await renewProfileToken(profileRoot, cfg.port, id, t3Token, token);
            managedProfiles?.reload(id);
            return send(res, 200, directory(), { "cache-control": "no-store" });
          }
          if (archived !== undefined && typeof archived !== "boolean") return send(res, 400, { error: "Invalid archive state" });
          await editProfile(profileRoot, cfg.port, id, {
            name, color, avatar, archived, port, t3Url, t3SecretsDir, t3Token,
          }, {
            primaryT3Url: cfg.t3Url,
            primaryT3SecretsDir: cfg.t3SecretsDir,
            primaryToken: token,
            reservedPorts: exposure.tailnetPort ? [exposure.tailnetPort] : [],
          });
          await syncProfileGateways();
          if (t3Token !== undefined) managedProfiles?.reload(id);
          return send(res, 200, directory(), { "cache-control": "no-store" });
        }
        if (id && !subAction && req.method === "DELETE") {
          // Only an archived profile can go, and its gateway is already stopping; never stop a running one here.
          if (!readProfileList().some(profile => profile.id === id && profile.archived)) return send(res, 400, { error: "Archive this profile before deleting it" });
          await managedProfiles?.stopAndWait(id);
          try {
            await removeProfile(profileRoot, cfg.port, id);
          } finally {
            await syncProfileGateways();
          }
          return send(res, 200, directory(), { "cache-control": "no-store" });
        }
        return send(res, 405, { error: "Method not allowed" });
      } catch (error) {
        return send(res, 400, { error: error instanceof Error ? error.message : "Couldn't update profiles" });
      }
    }
    if (p === "/api/config") return send(res, 200, { botsRoot: cfg.botsRoot, accessLogout: Boolean(process.env.CF_ACCESS_TEAM_DOMAIN) && !onTailnet(req, exposure), executorUrl: executorConfig.profile?.credential ? executorConfig.profile.publicUrl : null, sandbox: sandbox.mode });
    if (p === "/api/audit" && req.method === "GET") {
      const botSlug = url.searchParams.get("bot") ?? undefined;
      const limit = Number(url.searchParams.get("limit") ?? 100);
      const beforeId = url.searchParams.get("beforeId");
      return send(res, 200, { entries: db.listAudit({ botSlug, limit, beforeId: beforeId ? Number(beforeId) : undefined }) }, { "cache-control": "no-store" });
    }
    const revokeTokenMatch = /^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/mcp-token\/revoke$/.exec(p);
    if (revokeTokenMatch && req.method === "POST") {
      const bot = await getBot(revokeTokenMatch[1]);
      if (!bot) return send(res, 404, { error: "Bot not found" });
      // Read the settings first: an unreadable settings.json must not leave the workspace holding a revoked token.
      const settings = await getSettings();
      db.setMeta(workspaceTokenKey(bot.slug), randomUUID());
      await writeAgentsMd(bot, settings);
      db.recordAudit({ botSlug: bot.slug, action: "mcp.token.rotate", status: "ok" });
      return send(res, 200, { ok: true, revoked: 1 }, { "cache-control": "no-store" });
    }
    if (p === "/api/executor" && req.method === 'GET') return send(res, 200, await executorStatus());
    if (p === "/api/executor/catalog" && req.method === 'GET') return send(res, 200, await executorClient().catalog(url.searchParams.get('search') ?? ''));
    if (p === "/api/executor/install" && req.method === 'POST') return send(res, 200, await executorClient().install(await readBody(req)));
    if (p === '/api/executor/resolve-link' && req.method === 'POST') return send(res, 200, await executorClient().resolveLink((await readBody(req)).url));
    const executorAppRoute = p.match(/^\/api\/executor\/apps\/([^/]+)(?:\/(accounts|connections))?$/);
    if (executorAppRoute) {
      let id;
      try { id = decodeURIComponent(executorAppRoute[1]); } catch { return send(res, 400, { error: 'Invalid app identifier' }); }
      const client = executorClient();
      if (!executorAppRoute[2] && req.method === 'GET') return send(res, 200, { app: await client.app(id) });
      if (executorAppRoute[2] === 'accounts' && req.method === 'POST') return send(res, 200, await client.link(id, await readBody(req)));
      if (executorAppRoute[2] === 'connections' && req.method === 'POST') return send(res, 200, await client.connect(id, await readBody(req)));
    }
    const executorConnectionRoute = p.match(/^\/api\/executor\/connections\/([^/]+)$/);
    if (executorConnectionRoute && req.method === 'GET') {
      let id;
      try { id = decodeURIComponent(executorConnectionRoute[1]); } catch { return send(res, 400, { error: 'Invalid connection identifier' }); }
      return send(res, 200, await executorClient(url.searchParams.get('backend') ?? executorConfig.active).connection(id));
    }
    if (p === "/api/system" && req.method === "GET") {
      const updates = await checkUpdates({ force: url.searchParams.get("check") === "1" });
      return send(res, 200, { version, installed: installedRuntime(), service: process.env.THREEBOT_SERVICE === "1", runtime: currentRuntime(), runtimeNote: runtimeNote(dataRoot), ...updates, ...(await autoUpdate.status()), lastUpdate: summarize(lastRun()) }); // fork: runtime and runtimeNote (docs/design/BUN.md, slice 7); lastUpdate is the guarded update's last run
    }
    if (p === "/api/system/auto-update" && req.method === "PUT") {
      const { auto } = await readBody(req, 4096);
      if (typeof auto !== "boolean") return send(res, 400, { error: "auto must be true or false" });
      await autoUpdate.setAuto(auto);
      return send(res, 200, await autoUpdate.status());
    }
    if (p === "/api/system/update-notice" && req.method === "DELETE") {
      await autoUpdate.dismiss(url.searchParams.get("at"));
      return send(res, 200, await autoUpdate.status());
    }
    if (p === "/api/system/update" && req.method === "POST") return send(res, 202, await startSelfUpdate());
    if (p === "/api/access" && req.method === "GET") return send(res, 200, await accessStatus());
    if (p === "/api/access/password" && req.method === "PUT") {
      const { password } = await readBody(req, 4096);
      // fork: the password keeps bots out of the API; checked in the switch's queue, so it can't go on meanwhile
      const kept = await isolation.exclusive(async () => {
        if ((password ?? null) === null && isolationEnabled(dataRoot)) return false;
        await remoteAccess.setPassword(password ?? null);
        return true;
      });
      if (!kept) return send(res, 409, { error: PASSWORD_KEEPS_ISOLATION, code: "isolation-on" });
      // Everyone signs in again with the new password, open connections included; this browser gets a fresh session now.
      await rotateSecrets();
      dropUpgraded();
      return send(res, 200, await accessStatus(), password ? { "set-cookie": freshSessionCookies(req) } : {}); // fork: with a device cookie
    }
    if (p === "/api/access/tailscale" && req.method === "POST") {
      const { on } = await readBody(req, 1024);
      if (on) await remoteAccess.tailscaleOn(); else await remoteAccess.tailscaleOff();
      return send(res, 200, await accessStatus());
    }
    if (p === "/api/access/tunnel" && req.method === "POST") {
      const { on } = await readBody(req, 1024);
      if (on) await remoteAccess.tunnelOn(); else await remoteAccess.tunnelOff();
      return send(res, 200, await accessStatus());
    }
    if (p === "/api/telemetry" && req.method === "GET") return send(res, 200, await telemetry.status(), { "cache-control": "no-store" });
    if (p === "/api/telemetry" && req.method === "PUT") return send(res, 200, await telemetry.setEnabled((await readBody(req)).enabled));
    if (p === "/api/telemetry/preview" && req.method === "GET") return send(res, 200, await telemetry.preview(), { "cache-control": "no-store" });
    if (p === "/api/telemetry/reset-id" && req.method === "POST") return send(res, 200, await telemetry.resetId());
    if (p === "/api/usage/bots" || p === "/api/usage/accounts") {
      if (req.method !== "GET") return send(res, 405, { error: "method not allowed" });
      const days = Number(url.searchParams.get("days") ?? 7);
      if (days !== 7 && days !== 30) return send(res, 400, { error: "days must be 7 or 30" });
      const { timezone } = await settingsOrDefaults();
      const timeZone = timezone?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (p === "/api/usage/bots") {
        // A pass older than two minutes may have missed recent turns. A full pass can take over a minute, so
        // wait at most 5 s for it and answer from the ledger as it stands; the pass keeps running and saves.
        if (Date.now() - usagePassAt > 120_000) await Promise.race([refreshUsageLedger(), new Promise((resolve) => setTimeout(resolve, 5000).unref())]);
        return send(res, 200, await usageLedger.rows({ days, timeZone, include: includeUsageEntry }), { "cache-control": "no-store" });
      }
      const { since, until } = usageDays(days, timeZone);
      try {
        const summary = await withTimeout((await withTimeout(t3rpc(), 10000, "T3 timed out")).call("server.getUsageSummary", { sinceDay: since, untilDay: until, timeZone, provisional: true }), 15000, "T3 timed out") as { buckets?: unknown } | null;
        return send(res, 200, { since, until, timeZone, accounts: accountsFromBuckets(summary?.buckets) }, { "cache-control": "no-store" });
      } catch (error) {
        // T3's error text can carry local paths; keep it in the log, not the response.
        console.log(`usage accounts: ${String((error as Error)?.message ?? error)}`.slice(0, 200));
        return send(res, 502, { error: "Usage summary unavailable. Try again in a moment." });
      }
    }
    if (p === "/api/voice/cloud" && req.method === "GET") return send(res, 200, await cloudTranscription.status(), { "cache-control": "no-store" });
    if (p === "/api/voice/cloud" && req.method === "PUT") {
      requireJson(req);
      return send(res, 200, await cloudTranscription.update(await readBody(req, 4096)), { "cache-control": "no-store" });
    }
    if (p === "/api/voice/cloud/transcribe" && req.method === "POST") {
      // A non-form content type means a cross-site page can't send this without a CORS preflight.
      if (!/^audio\/wav\b/i.test(String(req.headers["content-type"] ?? ""))) throw Object.assign(new Error("content-type must be audio/wav"), { status: 415 });
      const text = await cloudTranscription.transcribe(await readRaw(req, MAX_AUDIO_BYTES), url.searchParams.get("lang") ?? "");
      return send(res, 200, { text }, { "cache-control": "no-store" });
    }
    if (p === "/api/settings" && req.method === "GET") return send(res, 200, await settingsOrDefaults());
    if (p === "/api/settings" && req.method === "PUT") {
      const patch = await readBody(req);
      return await withFileLock(settingsPath, async () => {
        const current = await getSettings();
        const next = { ...current, ...patch };
        if ("beta" in patch) next.beta = patchBeta(current.beta, patch.beta);
        if ("codingWork" in patch) next.codingWork = codingWorkPatch(patch.codingWork);
        if ("desktop" in patch) next.desktop = desktopPatch(patch.desktop);
        if ("chatPermissions" in patch && typeof patch.chatPermissions !== "boolean") return send(res, 400, { error: "chatPermissions must be true or false" });
        await writeJson(settingsPath, next);
        if (next.chatPermissions !== current.chatPermissions) await syncChatPermissions(next.chatPermissions);
        // fork: every bot's threads follow the saved level or the default, explicit levels too. Applied on every save, changed
        // or not: a save is also the user's way to retry a reconcile that failed.
        void accessReconciler.reconcileAll();
        if (!next.beta.projects) projectRoutes.closeStreams();
        if (next.beta.settleBotThreads && !current.beta.settleBotThreads) settleBots();
        if (next.beta.profiles !== current.beta.profiles) await syncProfileGateways();
        if ("rules" in patch || "userName" in patch || "timezone" in patch || "codingWork" in patch || "desktop" in patch || next.beta.projects !== current.beta.projects) await refreshAllAgentsMd();
        return send(res, 200, next);
      });
    }
    if (p === "/api/vault" || p.startsWith("/api/vault/")) return await vaultRoutes(req, res, p, url);
    if (p === "/api/push" && req.method === "GET") {
      // With ?endpoint=, also whether the gateway holds this device's subscription (it may have refused it).
      const endpoint = url.searchParams.get("endpoint");
      return send(res, 200, { publicKey: await pushStore.publicKey(), devices: await pushStore.devices(), ...(endpoint ? { registered: await pushStore.has(endpoint) } : {}) }, { "cache-control": "no-store" });
    }
    if (p === APP_BADGE_URL && req.method === "GET") return await sendBotImage(res, appBadgePng());
    if (p === "/api/push/key" && req.method === "GET") {
      return send(res, 200, { publicKey: await pushStore.publicKey() }, { "cache-control": "no-store" });
    }
    if (p === "/api/push/test" && req.method === "POST") {
      // Only the device that asks: the pane sends its own endpoint, and nothing is broadcast.
      requireJson(req);
      const endpoint = (await readBody(req))?.endpoint;
      if (typeof endpoint !== "string" || !endpoint) return send(res, 400, { error: "This device has no push subscription." });
      const result = await pushStore.send({
        title: PRODUCT_NAME,
        body: "Notifications work. This is a test.", // fork
        tag: "test:notification",
        url: "/?page=settings&section=notifications", // fork: a click lands where the step lives
        icon: "/icon-192.png",
        timestamp: Date.now(),
      }, { endpoint });
      return send(res, 200, result, { "cache-control": "no-store" });
    }
    if (p === "/api/push/subscribe" && req.method === "POST") {
      requireJson(req);
      const body = await readBody(req);
      // The worker renewing a rotated subscription names the one it replaces: if that device turned
      // push off (the gateway forgot it), the renewal is refused instead of quietly turning it back on.
      const result = await pushStore.subscribe(body?.subscription, req.headers.origin, typeof body?.replaces === "string" ? body.replaces : undefined);
      if (!result.ok) return send(res, "off" in result ? 409 : 400, { error: result.message });
      return send(res, 200, result, { "cache-control": "no-store" });
    }
    if (p === "/api/push/presence" && req.method === "POST") {
      requireJson(req);
      const body = await readBody(req);
      const result = await pushStore.presence(body?.endpoint, body?.bot, body?.room, body?.thread);
      if (!result.ok) return send(res, 400, { error: result.message });
      return send(res, 200, result, { "cache-control": "no-store" });
    }
    if (p === "/api/push/unsubscribe" && req.method === "POST") {
      requireJson(req);
      return send(res, 200, await pushStore.unsubscribe((await readBody(req))?.endpoint), { "cache-control": "no-store" });
    }
    if (p === "/api/thread-previews" && req.method === "POST") {
      requireJson(req);
      return send(res, 200, { previews: await threadPreviews((await readBody(req))?.stamps) }, { "cache-control": "no-store" });
    }
    if (p === "/api/site-icon" && req.method === "GET") {
      if (!normalizeDomain(url.searchParams.get("domain"))) return send(res, 400, { error: "invalid domain" });
      const icon = await siteIcons.get(url.searchParams.get("domain"));
      if (!icon) return send(res, 404, { error: "no icon" }, { "cache-control": "private, max-age=86400" });
      return send(res, 200, icon.bytes, { "content-type": icon.type, "cache-control": "private, max-age=604800", "content-security-policy": "default-src 'none'", "x-content-type-options": "nosniff" });
    }
    if (await routineHistoryRoutes.handle(req, res, url)) return;
    if (await routineAlertRoutes.handle(req, res, url)) return;
    if (await projectRoutes.handle(req, res, url)) return;
    if (p === "/api/bot-talk" && req.method === "GET") return send(res, 200, await botMap.talk(), { "cache-control": "no-store" }); // fork: the Bot map's timed messages
    if (await roomDiscussionRoutes.handle(req, res, url)) return; // fork
    if (await roomRoutes.handle(req, res, url)) return;
    if (await accessRoutes.handle(req, res, url)) return; // fork
    if (await providerRoutes.handle(req, res, url)) return; // fork
    if (await spendRoutes.handle(req, res, url)) return; // fork
    if (await onboardingRoutes.handle(req, res, url)) return; // fork
    if (await needsDismissedRoutes.handle(req, res, url)) return; // fork
    if (await isolationRoutes.handle(req, res, url)) return; // fork
    if (p === "/api/thread-meta" && req.method === "GET") return send(res, 200, // A missing thread id is refused by threadMeta.get's own check.
      await threadMeta.get(url.searchParams.get("thread") as string), { "cache-control": "no-store" });
    if (p === "/api/thread-meta/reactions" && req.method === "POST") {
      requireJson(req);
      return send(res, 200, await threadMeta.toggleReaction(await readBody(req)));
    }
    if (p === "/api/thread-meta/voice-calls" && req.method === "POST") {
      requireJson(req);
      return send(res, 200, await threadMeta.addVoiceCall(await readBody(req)));
    }
    if (await botRoutes().handle(req, res, url)) return;
    if (p.startsWith("/api/")) return send(res, 404, { error: "not found" });

    return await serveStatic(req, res, p);
  } catch (err) {
    console.error(req.method, p, err);
    if (!res.headersSent) send(res, (err as HttpError).status ?? 500, { error: String((err as HttpError).message ?? err), ...((err as HttpError).status && (err as HttpError).code ? { code: (err as HttpError).code } : {}) });
    else res.end();
  }
});

// ---------- T3 browser stream (the Bots' computer screen) ----------
function proxyPreviewStream(req: IncomingMessage, socket: Duplex, head: Buffer, url: URL, environment: EnvironmentTarget) {
  wss.handleUpgrade(req, socket, head, (client) => {
    const target = new URL(environment.baseUrl.replace(/^http/, "ws") + "/api/preview-stream/ws");
    for (const [k, v] of url.searchParams) target.searchParams.set(k, v);
    const upstream = new WebSocket(target, { headers: { authorization: `Bearer ${environment.token}` } });
    const queue = createPendingQueue<{ data: RawData; binary: boolean }>(MAX_UPSTREAM_BUFFERED_BYTES);
    upstream.on("open", () => { for (const m of queue.drain()) sendWithin(upstream, m.data, MAX_UPSTREAM_BUFFERED_BYTES, { binary: m.binary }); });
    client.on("message", (data, isBinary) => {
      if (upstream.readyState === WebSocket.OPEN) sendWithin(upstream, data, MAX_UPSTREAM_BUFFERED_BYTES, { binary: isBinary });
      else if (upstream.readyState === WebSocket.CONNECTING && !queue.push({ data, binary: isBinary }, messageBytes(data))) client.terminate();
    });
    upstream.on("message", (data, isBinary) => sendWithin(client, data, MAX_CLIENT_BUFFERED_BYTES, { binary: isBinary }));
    const close = (code: number, reason?: unknown) => {
      try { client.close(code >= 1000 && code < 5000 && code !== 1005 && code !== 1006 ? code : 1011, String(reason ?? "")); } catch {}
      try { upstream.close(); } catch {}
    };
    upstream.on("close", (code, reason) => close(code, reason));
    upstream.on("unexpected-response", (_r, res) => close(4000 + (res.statusCode! % 1000), `upstream ${res.statusCode}`));
    upstream.on("error", () => close(1011, "upstream error"));
    client.on("close", () => { try { upstream.close(); } catch {} });
    client.on("error", () => { try { upstream.close(); } catch {} });
  });
}

// ---------- T3 WebSocket proxy ----------
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD });
const liveWss = new WebSocketServer({ noServer: true, maxPayload: MAX_LIVE_FRAME_BYTES, perMessageDeflate: false });
/** Dictation streamed to OpenAI: the browser talks to us, we talk to OpenAI with the saved key. */
async function liveDictationUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, url: URL) {
  if (!(await authed(req).catch(() => false))) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    return socket.destroy();
  }
  let target: { key: string; model: string };
  try { target = await cloudTranscription.liveTarget(); } catch (error) {
    socket.end(`HTTP/1.1 ${(error as HttpError).status ?? 500} Live dictation unavailable\r\nConnection: close\r\n\r\n`); return;
  }
  liveWss.handleUpgrade(req, socket, head, (client) => {
    const upstream = new WebSocket("wss://api.openai.com/v1/realtime?intent=transcription", { headers: { authorization: `Bearer ${target.key}` }, handshakeTimeout: LIVE_CONNECT_MS, maxPayload: MAX_WS_PAYLOAD });
    relayLiveDictation(client, upstream, { model: target.model, lang: url.searchParams.get("lang") ?? "" });
  });
}

server.on("upgrade", async (req, socket, head) => {
  upgraded.add(socket as Socket);
  socket.once("close", () => upgraded.delete(socket as Socket));
  if (publicPortClosed(req) || (secondaryProfile && !isLocalProfileRequest(req, profileId, cfg.port))) {
    socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    return socket.destroy();
  }
  // Browsers let any website open a WebSocket here and attach the Access cookie.
  if (!sameOriginRequest(req, originPolicy)) {
    console.warn(`refused cross-site WebSocket from ${String(req.headers.origin ?? "unknown").slice(0, 120)}`);
    socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    return socket.destroy();
  }
  const url = new URL(req.url!, "http://x");
  if (url.pathname === "/api/voice/cloud/live") return liveDictationUpgrade(req, socket, head, url);
  let route;
  try { route = environmentPath(url.pathname); } catch { socket.end("HTTP/1.1 400 Bad Request\r\n\r\n"); return; }
  const isPreview = route.path === "/api/preview-stream/ws";
  if ((route.path !== "/ws" && !isPreview) || !(await authed(req).catch(() => false))) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    return socket.destroy();
  }
  let environment: EnvironmentTarget;
  try { environment = await resolveEnvironment(route.environmentId); } catch (error) {
    socket.end(`HTTP/1.1 ${(error as HttpError).status ?? 502} Environment unavailable\r\nConnection: close\r\n\r\n`); return;
  }
  if (isPreview) return proxyPreviewStream(req, socket, head, url, environment);
  wss.handleUpgrade(req, socket, head, (client) => {
    const target = new URL(environment.baseUrl.replace(/^http/, "ws") + "/ws");
    target.searchParams.set("orchestrationProtocol", "2");
    target.searchParams.set("clientSurface", "web");
    target.searchParams.set("clientAppVersion", "bot-0.1.0");
    const upstream = new WebSocket(target, { headers: { authorization: `Bearer ${environment.token}` } });
    const queue = createPendingQueue<RawData | string>(MAX_UPSTREAM_BUFFERED_BYTES);
    upstream.on("open", () => { for (const m of queue.drain()) sendWithin(upstream, m, MAX_UPSTREAM_BUFFERED_BYTES); });
    client.on("message", (data, isBinary) => {
      const msg = isBinary ? data : data.toString();
      if (upstream.readyState === WebSocket.OPEN) sendWithin(upstream, msg, MAX_UPSTREAM_BUFFERED_BYTES);
      else if (upstream.readyState === WebSocket.CONNECTING && !queue.push(msg, messageBytes(msg))) client.terminate();
    });
    upstream.on("message", (data, isBinary) => sendWithin(client, isBinary ? data : data.toString(), MAX_CLIENT_BUFFERED_BYTES));
    const closeBoth = () => { try { client.close(); } catch {} try { upstream.close(); } catch {} };
    upstream.on("close", closeBoth);
    upstream.on("error", (e) => { console.error("upstream ws error", e.message); closeBoth(); });
    client.on("close", closeBoth);
    client.on("error", closeBoth);
  });
});

// ---------- machines ----------
// Settings → Machines, remote threads in the app, and offline alerts. See machines.mts.
const localDescriptor = async () => {
  if (checkProfileT3) return checkProfileT3();
  const response = await fetch(cfg.t3Url + "/.well-known/t3/environment", { signal: AbortSignal.timeout(5000) });
  return response.ok ? response.json() : null;
};
const t3Adapter = createT3Adapter({ connect: t3rpc, descriptor: localDescriptor });
const machines = createMachines({
  appDir, t3Url: cfg.t3Url, version, localDescriptor,
  // Feature-detected: T3 older than 0.1.9 has no links, and Threebot keeps only its direct routes.
  async listLinks() {
    return t3Adapter.listPeerLinks<PeerLink>();
  },
  async routeFiles() {
    const merged: Record<string, { baseUrl: string }> = {};
    for (const file of routeFiles.filter((name): name is string => Boolean(name)).reverse()) Object.assign(merged, await readRoutes(file).catch(() => ({})));
    return merged;
  },
});
const t3Mcp = createT3Mcp({ baseUrl: cfg.t3Url, token, file: path.join(appDir, "machines", "t3-mcp.json"),
  fetcher: checkProfileT3 ? async (url, init) => { await checkProfileT3(); return fetch(url, init); } : undefined,
});
async function machineFor(environmentId: string): Promise<Machine> {
  const machine = (await machines.list()).machines.find((candidate) => candidate.environmentId === environmentId && !candidate.local);
  if (!machine) throw Object.assign(new Error("That machine isn't linked to this T3 Code."), { status: 404 });
  return machine;
}
/** A remote thread read through T3's link: its latest messages, or the ones after `after`. */
async function readLinkedThread(environmentId: string, threadId: string, after: number | null) {
  const read = (cursor: { afterPosition?: number; beforePosition?: number } = {}) => t3Mcp.call("t3_thread_read", { environmentId, threadId, view: "messages", limit: 100, maxCharsPerItem: 20000, runLimit: 1, ...cursor });
  if (after !== null) return read({ afterPosition: after });
  // T3 Code that reads backward answers with the newest messages that fit, and says so with `earlierPosition`.
  // Older versions ignore `beforePosition` (or refuse it) and read forward from the oldest.
  const newest = await read({ beforePosition: 2 ** 31 - 1 }).catch(() => null);
  if (newest && typeof newest === "object" && "earlierPosition" in newest) return newest;
  // No position yet: find the end, then read the tail of the conversation.
  const head = newest ?? await read();
  const count = Number(head?.thread?.itemCount) || 0;
  return count > 200 && head?.hasMore ? read({ afterPosition: count - 200 }) : head;
}
const outageAlerts = createOutageAlerts({
  file: path.join(appDir, "machines", "outages.json"), log: (line) => console.log(line),
  // fork: the alert gets the bot's mode first, in the same turn of the bot's queue; a retried alert keeps its message id.
  post: createAlertPost({ connect: () => withTimeout(t3rpc(), 10000, "T3 timed out"), bots: listBots, withThreadAccess: (slug, threadId, send) => accessReconciler.withThreadAccess(slug, threadId, send) }),
});
/** The Bots whose main threads have tasks still running on a machine. Throws after the rest if any couldn't be read, so they're tried again. */
async function botWorkOn(environmentId: string): Promise<BotWork[]> {
  const bots = (await listBots()).filter((bot): bot is Bot & { mainThreadId: string } => Boolean(bot.mainThreadId));
  if (!bots.length) return [];
  const client = await withTimeout(t3rpc(), 10000, "T3 timed out");
  const settled = await Promise.allSettled(bots.map(async (bot) => {
    const projection = await withTimeout(client.call("orchestration.getThreadProjection", { threadId: bot.mainThreadId }), 15000, "T3 timed out");
    return { bot, threads: remoteThreads(projection, environmentId) };
  }));
  const out: BotWork[] = [];
  const unread: string[] = [];
  settled.forEach((result, i) => {
    if (result.status === "fulfilled") {
      if (result.value.threads.length) out.push({ slug: result.value.bot.slug, mainThreadId: result.value.bot.mainThreadId, threads: result.value.threads });
    } else {
      unread.push(bots[i].slug);
    }
  });
  if (unread.length) throw Object.assign(new Error(`couldn't read ${unread.join(", ")}`), { partial: out });
  return out;
}
function startMachineMonitor() {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try { await outageAlerts.observe((await machines.list({ maxAge: 0 })).machines, botWorkOn); }
    catch (error) { console.error("machines: monitor", (error as Error).message); }
    finally { busy = false; }
  };
  // THREEBOT_MACHINE_POLL_MS is for the disposable fixture; a minute is plenty for real outages.
  const every = Math.max(500, Number(process.env.THREEBOT_MACHINE_POLL_MS) || 60_000);
  setInterval(tick, every).unref();
  setTimeout(tick, Math.min(every, 5_000)).unref();
}
/** Settings → Machines → Where coding work runs, as stored: two machines by id, either may be empty. */
function codingWorkPatch(value: unknown): CodingWork | null {
  if (value === null) return null;
  const machine = (raw: unknown) => {
    if (raw === null || raw === undefined) return null;
    const candidate = raw as { environmentId?: unknown; label?: unknown };
    if (typeof candidate.environmentId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(candidate.environmentId)) throw Object.assign(new Error("Pick a linked machine"), { status: 400 });
    return { environmentId: candidate.environmentId, label: String(candidate.label ?? "").replace(/[\r\n`*]/g, " ").trim().slice(0, 80) || "Linked machine" };
  };
  if (!value || typeof value !== "object") throw Object.assign(new Error("codingWork must be an object or null"), { status: 400 });
  const work = value as { preferred?: unknown; fallback?: unknown };
  return { preferred: machine(work.preferred), fallback: machine(work.fallback) };
}

const provisioner = startProvisioner({ t3Url: cfg.t3Url, token, beforeRequest: checkProfileT3, listBots, saveBot, getSettings: async () => ({ ...(await settingsOrDefaults()), isolatedInstances: isolatedInstances(dataRoot) }), writeInstructions: writeBotInstructions, withAccess: (slug, threadId, send) => accessReconciler.withThreadAccess(slug, threadId, send) }); // fork

// T3 settles a thread after a week idle; the threads Threebot owns stay active. A new thread is
// caught within the hour, long before it could settle.
async function keepBotThreadsActive() {
  const bots = await listBots();
  // A Bot made from a project shares it with the user's own threads, so only its main thread counts.
  const projectIds = new Set<string | null | undefined>(bots.filter((bot) => !bot.adopted).map((bot) => bot.projectId).filter(Boolean));
  const tasks = await firstOf<{ projectId?: string | null; threadId?: string | null }[]>("scheduledTasks.subscribe", {}, (event) => Array.isArray(event.tasks) ? event.tasks : undefined).catch(() => []);
  const owned = [
    ...bots.map((bot) => bot.mainThreadId),
    ...(await rooms.list()).flatMap((room) => room.members.map((member) => member.threadId)),
    ...tasks.filter((task) => projectIds.has(task.projectId)).map((task) => task.threadId),
  ];
  const switched = await keepThreadsActive(owned, { threads: () => shellThreads(), dispatch: async (command) => (await t3rpc()).dispatch(command) });
  if (switched.length) console.log(`[auto-settle] kept ${switched.length} Bot thread${switched.length === 1 ? "" : "s"} active`);
}
const keepActive = () => void keepBotThreadsActive().catch((error) => console.error("[auto-settle]", (error as Error).message ?? error));
setTimeout(keepActive, 5_000).unref();
setInterval(keepActive, 3_600_000).unref();

// Settings → Beta → "Settle Bot threads in T3 Code": the user reads Bots in Threebot, so their threads
// stay out of T3's active list. Every minute, quiet Bot threads that a message woke are settled again.
async function settleBotThreads() {
  if (!(await settingsOrDefaults()).beta.settleBotThreads) return;
  const bots = await listBots();
  const settled = await settleQuietThreads({
    threadIds: [...bots.map((bot) => bot.mainThreadId), ...(await rooms.list()).flatMap((room) => room.members.map((member) => member.threadId))],
    // A Bot made from a project shares it with the user's own threads, so only its own threads count there.
    projectIds: bots.filter((bot) => !bot.adopted).map((bot) => bot.projectId),
    rootIds: bots.map((bot) => bot.mainThreadId),
  }, { threads: () => shellThreads(false), dispatch: async (command) => (await t3rpc()).dispatch(command) });
  if (settled.length) console.log(`[settle] settled ${settled.length} Bot thread${settled.length === 1 ? "" : "s"} in T3`);
}
let settling = false;
const settleBots = () => {
  if (settling) return;
  settling = true;
  void settleBotThreads().catch((error) => console.error("[settle]", (error as Error).message ?? error)).finally(() => { settling = false; });
};
setTimeout(settleBots, 5_000).unref();
setInterval(settleBots, 60_000).unref();

// Bot instructions may have changed with this version of the gateway.
refreshAllAgentsMd().catch((e) => console.error("refreshing AGENTS.md failed", e));
startMemoryWatcher();
startMachineMonitor();

// Web Push: one shell subscription, one push per Bot transition. It reconnects if T3 restarts.
const pushNotifier = createPushNotifier({
  connect: t3rpc,
  bots: listBots,
  send: (payload: PushPayload) => pushStore.send(payload),
  preview: async (threadId, stamp) => {
    const previews = await threadPreviews({ [threadId]: stamp ?? new Date().toISOString() }).catch(() => null);
    return previews?.[threadId] ?? null;
  },
  // Per-routine records live beside push.json; without a record, each routine keeps the defaults
  // that matched its old behaviour (the Bot's chat notifies, its own and new threads stay silent).
  routines: { alerts: (taskId) => routinePrefs.get(taskId) },
  onShell: (event) => { accessReconciler.noticeShell(event); spendGuard.noticeShell(event as Parameters<typeof spendGuard.noticeShell>[0]); }, // fork: a Kinbot thread whose mode was changed in T3 Code is put back; a capped bot's runs are watched
});
pushNotifier.start();

if (envTailnet) {
  if (!exposure.tailnetUsers.size) throw new Error("TAILNET_PORT needs TAILNET_USERS");
  await openTailnet(exposure.tailnetPort, [...exposure.tailnetUsers]);
}
// Tailscale and Cloudflare links switched on in Settings come back with the gateway.
if (!secondaryProfile) remoteAccess.boot().catch((e) => console.error("remote access", e));
const pidFile = path.join(dataRoot, "gateway.pid");
function stopGateway() {
  providerRoutes.closeStreams(); // fork: no sign-in or install the app started outlives the gateway
  void providers.close(); // fork
  managedProfiles?.stop();
  events.closeAll();
  remoteAccess.stop();
  try { db.close(); } catch {}
  // Only our own PID: a newer gateway may already have written its own.
  if (!secondaryProfile) { try { if (readFileSync(pidFile, "utf8").trim() === String(process.pid)) unlinkSync(pidFile); } catch {} }
  process.exit(0);
}
for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, stopGateway);
if (!secondaryProfile && process.platform !== "win32") {
  process.on("SIGHUP", () => {
    syncProfileGateways().catch((error) => console.error(`Could not reload ${PRODUCT_NAME} profiles:`, error)); // fork
  });
}
onProfileDisconnect = stopGateway;
if (!secondaryProfile) {
  // An update this gateway's predecessor started either worked or rolled back; record which for the app.
  await autoUpdate.settle().catch((error) => console.error("auto-update: couldn't read its state", error));
  // Copies that can update themselves check on their own, so the sidebar's update button shows without
  // anyone opening Settings, and an automatic update can start. The checker answers from its stored
  // result until a check is due; the automatic update acts once per new answer.
  if (selfUpdating) startUpdateChecks(() => {
    resumeStuckUpdate(); // fork
    // fork: an update that ended without restarting us (held back, rolled back before the switch) is noticed now, not at the next start
    return autoUpdate.settle().then(() => checkUpdates()).then(autoUpdate.consider).catch((error) => console.error("auto-update failed", error));
  });
  telemetry.start();
}
const onListening = () => {
  console.log(`bot gateway on http://${cfg.host}:${cfg.port} → T3 ${cfg.t3Url}, bots in ${cfg.botsRoot}`);
  syncProfileGateways().catch((error) => console.error(`Could not start ${PRODUCT_NAME} profiles:`, error)); // fork
  // Windows restarts the gateway by PID (it has no service manager to ask), and `threebot profile`
  // finds it here to send SIGHUP elsewhere. A read-only home only costs those, so a failed write stays quiet.
  if (!secondaryProfile) {
    // fork: a pid file of a process that is gone means the last run was killed, so say we are back.
    if (stoppedUnexpectedly(pidFile) && restartNoticeDue(path.join(dataRoot, "restart-notice.stamp"))) void pushStore.send(restartNotice()).catch((error) => console.error("push: restart notice failed", (error as Error).message));
    try { replaceFileSync(pidFile, String(process.pid)); } catch { /* best effort */ } // fork: never through a link
  }
};
if (anyPort) listenOnHeld(server, anyPort, onListening); // fork: Bun can't hand a net listener to an HTTP server
else server.listen(cfg.port, cfg.host, onListening);
// A room turn that was running when the gateway stopped does not resume.
void roomEngine.recover().catch((err) => console.error("[rooms]", (err as Error).message));
