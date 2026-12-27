// Serves the Kinbot app, authenticates its clients, and connects Bots to their T3 environments.
import { isPortBusy, portBusyMessage } from "./port-busy.mts";
import { MAX_WS_PAYLOAD } from "./ws-limits.mts";
import { createDevServerScanner, forViewer, viewerReach } from "./dev-servers.mts";
import { QUIET_MS, detectStuckThread, type WatchdogSignal } from "./watchdog.mts";
import { ARCHIVE_MAX_UPLOAD_BYTES, exportBotArchive, validateBotArchive, archiveRename } from "./bot-archive.mts";
import { createRemoteAdoptedData } from "./remote-adoption.mts";
import { exportedRoutines, importRoutines, portableRoutines } from "./bot-archive-routines.mts"; // a Bot's routines travel in its ZIP, and in a profile's move
import { createProfileMove, Waiting } from "./profile-move.mts"; // a profile (beta) moved into an organization
import { createProfileMoveRoutes } from "./profile-move-routes.mts";
import { listScheduledTasks } from "./memory-tidy.mts";
import {
  createCloudTranscription,
  LIVE_CONNECT_MS,
  MAX_AUDIO_BYTES,
  MAX_LIVE_FRAME_BYTES,
  relayLiveDictation,
} from "./cloud-transcription.mts";
import http, { type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from "node:http";
import { createServer as createNetServer, type AddressInfo, type Server as NetServer, type Socket } from "node:net";
import { Readable, type Duplex } from "node:stream";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { inspect } from "node:util";
import { promises as fs, existsSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, WebSocket } from "ws";
import {
  renderAgentsMd,
  memoryIs,
  mergeManaged,
  onlyOwnMemory,
  withoutOwnMemory,
  type BotIsolation,
  type TemplateSettings,
} from "./bot-template.mts";
import {
  listMemoryNotes,
  readMemoryNote,
  memorySignature,
  readMemoryFiles,
  readSnapshot,
  renderMemoryBlock,
  saveMemoryFile,
  type MemorySnapshot,
} from "./memory.mts";
import { MEMORY_TIDY_TITLE, memoryTidyPrompt, setMemoryTidy, type MemoryTidyFrequency } from "./memory-tidy.mts";
import {
  ADOPTED_INSTRUCTIONS,
  instructionTextError,
  readAdoptedInstructions,
  readInstructions,
  pointClaudeAtAgents,
  readTextIfExists,
  sanitizeInstructions,
  saveInstructions,
  type InstructionsTarget,
  instructionsProblem,
} from "./instructions.mts";
import { withFileLock } from "./file-lock.mts";
import { syncT3AntigravityBridge } from "./harness-bridge.mts";
import { SHARED_TOKEN_REFUSED, bearerToken, tokenForBot, tokenMatches } from "./bot-token.mts";
import { createSiteIcons, normalizeDomain } from "./site-icons.mts";
import { createLinkPreviews } from "./link-preview.mts"; // (#302) a reply's link cards, fetched here behind the SSRF guard
import { createLinkPreviewRoutes } from "./link-preview-routes.mts";
import { createCompressionCache, encodeBody, isCompressible, pickEncoding } from "./static-compression.mts";
import { startProvisioner } from "./provisioner.mts";
import { createBotEnvironments } from "./bot-environments.mts";
import { archivedBotIdentities } from "./bot-identities.mts";
import { createMainBotRegistry, type Bot, type BotPatch } from "./main-bot.mts";
import { createBotMap, readBotMapThread } from "./bot-map.mts";
import { withRoomThreads } from "./bot-talk.mts"; // The Bot map knows a Bot's room threads
import {
  BRIDGE_CONFIG,
  CLAUDE_FILE,
  CODEX_FILE,
  CONFIG_FILES,
  LOCAL_ENVIRONMENT,
  archiveAdoptedData,
  createAdoptedData,
  excludePatterns,
  gitRepo,
  mergeJsonFile,
  planAdoption,
  projectAgentsMd,
  readAdopted,
  registerAdopted,
  samePath,
  undoAdoptionFiles,
  unregisterAdopted,
  updateAdopted,
  withProjectAgents,
  writeExcludeBlock,
  type AdoptedBot,
  type AdoptedFile,
} from "./adopted-bots.mts";
import { createHash } from "node:crypto";
import { createEnvironmentRouter, environmentPath } from "./environment-routes.mts";
import { createEnvironmentPool } from "./environment-pool.mts";
import { createThreadLinkResolver } from "./thread-link.mts";
import { createMachines, pairedRoutesFile, readRoutes, type Machine, type PeerLink } from "./machines.mts";
import { createHandoffService } from "./handoff.mts";
import { commitFiles, ensureBotGitRepo, untrackToolFiles } from "./bot-git.mts";
import { useBotGitSandbox } from "./git-sandbox.mts";
import { REPOS_DIR } from "./bot-repos.mts";
import { createRepoNotices } from "./repo-notices.mts";
import {
  activeEnvironmentOf,
  buildContextSnapshot,
  CONTEXT_SNAPSHOT_FILE,
  executeBotFailover,
  pickFailoverTarget,
  writeContextSnapshot,
} from "./bot-placement.mts";
import {
  checkHome,
  createBotHomeStore,
  prepareBotHomes,
  remakeBotHomes,
  threadFromShell,
  twoAtATime,
  type HomeProject,
  type HomeT3,
  type HomeThread,
} from "./bot-homes.mts";
import { createApprovalNotice, createBotSettingsStore, migrateBotSettings } from "./bot-settings.mts";
import { createNodeSync, isAllowedSyncPath } from "./node-sync.mts";
import {
  adoptRemoteProject,
  createRemoteBotOnEnvironment,
  listRemoteAdoptableProjects,
  remotePlacementPatch,
  takenProjects,
} from "./remote-bots.mts";
import {
  clearBotMcpViaT3,
  holdMcpServersToOrg,
  holdProviderInstancesToOrg,
  switchOffMcpServers,
  syncBotMcpViaT3,
} from "./bot-mcp-t3.mts";
import { createOutageAlerts } from "./machine-alerts.mts";
import { createAlertConnect, createAlertPost } from "./alert-post.mts";
import { createT3Mcp, T3ToolError } from "./t3-mcp.mts";
import type { CodingWork } from "./bot-template.mts";
import { accessTokenFrom, createAccessVerifier } from "./access.mts";
import { createVault, firstSealed, loadOrCreateKey, refuseNewKeys } from "./vault.mts"; // loadOrCreateKey
import {
  findMovedVaultKey,
  keyOpensVault,
  keyPlaces,
  moveEnvSecrets,
  oldCopies,
  oldCopiesHeld,
  secretsProblem,
  settleAs,
  settleKeys,
  type OldCopies,
} from "./keys-move.mts";
import { createBotTools, handleMcpHttp, toolAudit, type ExtraTools, type McpAuth } from "./vault-mcp.mts";
import { createExecutorProxy } from "./executor-proxy.mts";
import { createHearsFrom } from "./hears-from.mts";
import { createFineAccess, VAULT_MARK } from "./fine-access.mts";
import { createCallOrigin } from "./call-origin.mts";
import { carryAsks, createVaultAskStore } from "./vault-asks.mts";
import { profilePlaces } from "./profile-move-read.mts";
import { createT3Ownership, type ToolsBot } from "./t3-tools-owner.mts";
import { claudeAccounts, sweepClaudeRooms, sweepThreadViews, type ThreadView } from "./own-files.mts";
import { createT3ToolsProxy } from "./t3-tools-proxy.mts";
import { T3Client } from "./t3rpc.mts";
import {
  executorConfiguration,
  executorCredential,
  executorMcpDefinition,
  publicExecutorConfiguration,
  type ExecutorProfile,
} from "./executor-config.mts";
import { createExecutorClient } from "./executor-client.mts";
import { createExecutorCopies, createExecutorCopiesRoutes, moveExecutorToken } from "./executor-copies.mts";
import { createExecutorSetupRoutes } from "./executor-connect.mts";
import { createSavedExecutorStore, executorConfigurationWith } from "./executor-saved.mts";
import { createRouterStore } from "./router-config.mts";
import { createRoomRouter } from "./room-router.mts";
import { createRouterRoutes } from "./router-routes.mts";
import { createVoiceService } from "./voice-service.mts";
import { createVoiceRoutes } from "./voice-routes.mts";
import {
  createStdioSource,
  effectiveStdio,
  planStdio,
  renderCodexToml,
  stdioInToml,
  type CodexStdio,
  type ListView,
} from "./codex-mcp.mts";
import { createConnectorBotsRoutes, createConnectorBotsStore } from "./connector-bots.mts";
import { createThreadMeta, createThreadPreviews } from "./thread-meta.mts";
import { roomThreadIds } from "./room-preamble.mts";
import { createRoutineHistoryRoutes } from "./routine-history.mts";
import { createAwakeJournal } from "./awake-journal.mts"; // (#299) off, asleep, offline: why a routine was missed
import { createKeepAwake } from "./keep-awake.mts"; // (#299) Keep the computer awake near routines
import { createAppWatch } from "./app-watch.mts"; // what a connected e-mail or calendar has that is new
import {
  clipLines,
  createChatWords,
  createRoutineTriggers,
  lastWritten,
  type TriggerTask,
  type WatchedRoom,
} from "./routine-triggers.mts"; // what starts a routine besides the clock
import { createRoutineGate } from "./routine-gate.mts"; // (#296) a routine's check, before the AI runs
import { ROUTINE_CHECK_TOOLS, createRoutineCheckTools } from "./routine-gate-mcp.mts";
import { runCheck } from "./routine-check-run.mts";
import { createRoutineAlertRoutes, createRoutinePrefs, routineOwner } from "./routine-alerts.mts"; // routineOwner, for spend caps
import {
  createPushNotifier,
  createPushStore,
  testResultFor,
  topicOf,
  type PushPayload,
  type PushThread,
} from "./push.mts";
import { DEFAULT_NOTIFY_RULES, notifyVerdict, patchNotifyRules, readNotifyRules } from "../shared/notify-rules.mts"; // (#289) quiet hours, kinds
import { replyVoicesPatch } from "../shared/reply-voices.mts"; // (#304) the voice that reads the replies, one per bot
import { presenceAllowed } from "./push-quiet.mts";
import { createStuckReporter, stuckQuietMs } from "./never-silent.mts"; // a push when a bot gets stuck (#57)
import { ownerLocale, setOwnerLanguage, tr } from "./owner-language.mts"; // the owner's language for what the gateway writes
import { createPhoneLink, phoneRoutes } from "./phone-link.mts"; // (#288) the first run's phone step
import { createTelegramConfig } from "./channel-config.mts";
import { createChannelHub, stopEach } from "./channels.mts";
import { createChannelPorts } from "./channel-ports.mts";
import { createChannelRoutes } from "./channel-routes.mts";
import { createTelegramService } from "./channel-service.mts";
import { createWhatsAppConfig } from "./channel-whatsapp-config.mts";
import { createWhatsAppService } from "./channel-whatsapp-service.mts";
import { loadBaileys } from "./channel-whatsapp-baileys.mts";
import { createChannelStore } from "./channel-store.mts";
import { localizedError } from "./error-words.mts"; // the refusals, in that language
import { isLanguage, isLocale, resolveLocale, translate, type MessageKey } from "../shared/i18n/index.mts";
import { restartNotice, restartNoticeDue, stoppedUnexpectedly } from "./notices.mts"; // Kinbot says when it came back from a crash
import { objectAvatarPatch } from "./object-avatars.mts";
import { avatarColorPatch } from "../shared/avatar-color.mts";
import { allowedOrigins, sameOriginRequest } from "./request-origin.mts";
import { localName, loopbackPeer } from "./local-names.mts"; // The name a request came through (issue #88)
import { createProfileNames } from "./profile-names.mts";
import {
  checkFoldersBelow,
  createFileOnce,
  finishSaves,
  holdsFolder,
  removeInside,
  unreadableFolder,
  replaceFile,
  replaceFileSync,
  unlinkedDatabase,
  writeInside,
  writeOver,
  writeUserFile,
} from "./safe-write.mts";
import { BOT_SESSIONS_DIR } from "./own-files.mts";
import { createOwnerConversations, filesMark } from "./people-lock.mts";
import { createWriteOver, finishWrites } from "./written-over.mts";
import { safeEqual } from "./safe-equal.mts";
import {
  hashPageKey,
  mintTicket,
  PAGE_KEY_HEADER,
  PAGE_TICKET_HEADER,
  PAGE_TICKET_LIFE_HEADER,
  presentedKey,
  showsSecondSecret,
  type PageTicket,
} from "./page-key.mts";
import { TICKET_PARAM } from "../shared/page-ticket.mts";
import {
  createAccessStore,
  lockedPassword,
  createRemoteAccess,
  createTailscale,
  remoteAppOrigin,
} from "./remote-access.mts";
import {
  DEFAULT_UPDATE_INTERVAL_MS,
  DEFAULT_UPDATE_JITTER_RATIO,
  channelFor,
  createUpdateChecker,
  currentVersion,
  installedRuntime,
  packageRoot,
  runtimePaths,
  startUpdateChecks,
  startUpdater,
  updateLogger,
} from "./release.mts";
import {
  botThreadOwner,
  botThreads,
  busyBotThreads,
  createAutoUpdater,
  versionInstalled,
  type BotThread,
} from "./auto-update.mts"; // (#144) The store is opened by auto-update-file.mts
import { openAutoUpdateStore } from "./auto-update-file.mts";
import { checkReadiness } from "./readiness.mts"; // /api/health/ready, what a guarded update checks after it switches
import { readRun, summarize } from "./update-run.mts"; // The guarded update's saved state
import { startResume } from "./update-resume.mts"; // The updater that finishes an update whose updater died
import { exposureConfig, landingPath, onTailnet, tailnetUserAllowed } from "./exposure.mts";
import { createProjects } from "./projects.mts";
import { createRooms, type Room } from "./rooms.mts";
import { createOrganizationRoutes, serverOwner } from "./organization-routes.mts"; // (#306) the owner's organizations
import { OrganizationError, openOrganizationsStore, peekOrganizations } from "./organizations-store.mts";
import { linkOrganizations } from "./organizations-live.mts";
import { CONNECTIONS_FILE, createConnectionsStore, executorFileOf, heldKey } from "./organization-connections.mts"; // (#306) each organization's AI account, Executor and MCP servers
import { adoptedMayJoin, linkConnections, serverScope } from "./organization-connections-live.mts";
import { isFolderCopy, parseModelSelection } from "../shared/model.mts";
import { createConnectionsRoutes } from "./organization-connections-routes.mts";
import type { McpOrgScope } from "./routes/mcp.mts";
import { requestClass, SUBJECT_PATHS, t3Socket } from "./route-classes.mts";
import {
  createGate,
  askedByOwner,
  gatePrincipalOf,
  gateScopeOf,
  chatsInScope,
  threadBotIn,
  threadBotsOf,
  personRoomEvents,
  listedRoom,
  threadClaimsOf,
  threadOrgIn,
  threadRoomIn,
  threadRoomsOf,
  readsRoom,
  askedByPerson,
  type GateScope,
  type GateVerdict,
  type ThreadClaims,
  type GateWorld,
} from "./gate.mts"; // (#306) the one gatekeeper of every request and upgrade
import type { Principal, PrincipalResolver } from "./principal.mts";
import { createRoomEngine } from "./room-turn.mts";
import { createRoomWork, createRoomWorkRoutes } from "./room-work.mts";
import { createRoomFolders, type FolderRefusal } from "./room-folder.mts";
import { createRoomFolderFiles } from "./room-folder-files.mts";
import { createRoomRoutes, type PersonPresenter, type RoomBotView } from "./rooms-routes.mts"; // The Bot view type
import { createRoomRoutines, type BoundTask } from "./room-routines.mts"; // what answers in a room that is deleted
import { createRoomDiscussions, followNotify, roomHasPending } from "./room-discussions.mts";
import { createRoomDiscussionFlow, createRoomDiscussionRoutes } from "./room-routes.mts";
import { createRoomMcpTools } from "./room-mcp.mts";
import { neverSendsFile } from "../shared/approval-rules.mts";
import { can } from "./permission-check.mts"; // (stage 4) what a role may do
import { createWholeThreads, readWhole, wholeThread } from "./whole-thread.mts";
import { createLateWork, type LateProjection, type LateThread } from "./late-work.mts"; // (custom roles) what a person started that outlives their turn
import type { LogAccess } from "../shared/action-log.mts";
import { createPersonMarks, SOMEBODY } from "./person-marks.mts";
import type { BotWriters } from "./person-words.mts";
import { createRoleBots } from "./role-bots.mts";
import type { ExecutorApp } from "./executor-client.mts";
import { accountRefusal as appAccountRefusal, appForPeople, createRoleConnectors } from "./role-connectors.mts";
import { createRoleVault } from "./role-vault.mts";
import { createRoleReach } from "./role-reach.mts"; // (custom roles) which bots and rooms a role reaches
import { createRoleRoutines, type T3Task } from "./role-routines.mts";
import { changesRoutine, createRoutineAuthors, handleRoutineAuthors } from "./routine-authors.mts"; // (custom roles) whose a routine is
import { createGuestReads, guestReadRefusal, keptSince } from "./guest-reads.mts"; // which conversations a bot reads for a person
import {
  createGuestToolGuard,
  EXECUTOR_NEED,
  OUTSIDE_NEED,
  guestToolNeed,
  managesEveryBot,
  peopleOf,
  type GuestTurn,
} from "./guest-turn-tools.mts";
import { PROJECT_TOOLS, createProjectTools } from "./projects-mcp.mts";
import { ROUTINE_PROGRESS_TOOLS, createRoutineProgressTools } from "./routine-progress-mcp.mts";
import { createHelperBotTools } from "./helper-bot-mcp.mts"; // helper bots are made by the gateway
import { createUiTools } from "./ui-mcp.mts"; // (#204) ui_show: a bot draws a card in the chat
import { createLocationTools, readLocationTurn } from "./location-mcp.mts"; // (#303) location_ask: asked once, only when a request needs it
import { createSelfChanges, type ChangeSubject } from "./self-changes.mts"; // (#297) a bot's changes to itself, with Undo
import { createSelfChangeTools, settingSubject, skillSubject, type SubjectOf } from "./self-change-mcp.mts";
import { createSelfChangeRoutes } from "./routes/self-changes.mts";
import { botFolderWanted, watchFolders, watchWhole } from "./folder-watch.mts";
import { askedUrl, closeOnError, keepServing } from "./keep-serving.mts";
import { watchWorktreeRoots } from "./worktree-watch.mts"; // a new worktree is listed at once
import { createHelperRequests, summarize as summarizeHelperRequest } from "./helper-requests.mts"; // "Ask me first"
import type { SkillOffer } from "../shared/skill-offers.mts";
import { DEFAULT_HELPER_BOTS_MODE, HELPER_BOTS_MODES, parseHelperBotsMode } from "../shared/helper-bots.mts";
import { createProjectRoutes } from "./projects-routes.mts";
import { BETA_DEFAULTS, betaSettings, patchBeta, settleBetaDefaults, type SavedSettings } from "./beta.mts";
import { DEFAULT_PALETTE, PALETTE_VERSION, settlePalette } from "./palette.mts"; // Kinbot's palette is the default
import { createThemeRoutes, createThemeStore, lookProblem } from "./themes.mts"; // Your own themes (#118)
import { applyChatPermissions } from "./chat-permissions.mts";
import {
  aggregateTurnUsage,
  createTelemetry,
  MIN_T3_FOR_TOKENS,
  versionAtLeast,
  type PayloadInput,
} from "./telemetry.mts";
import { withTimeout } from "./timeout.mts";
import { createUsagePass, usageBotRoster } from "./usage-pass.mts";
import { accountsFromBuckets, dayIn, turnsFromProjection, usageDays } from "./bot-usage.mts"; // dayIn and turnsFromProjection for the spend guard
import {
  AVATAR_BODY_LIMIT,
  avatarImagePatch,
  decodeAvatarImage,
  storeAvatarImage,
  readAvatarImage,
} from "./avatar-images.mts";
import { APP_BADGE_URL, appBadgePng, botBadgePng, botFace, botIdentity, roomIdentity } from "./bot-icons.mts"; // botIdentity, for spend pushes
import { desktopPatch } from "./desktop.mts";
import { createEventStream, type EventFilter } from "./routes/events.mts";
import { createPreviewBroker } from "./preview-broker.mts";
import {
  createPreviewGate,
  createStreamRegistry,
  previewHttpRoute,
  previewRequest,
  streamKey,
} from "./preview-gate.mts";
import { createProfileClear } from "./preview-clear.mts";
import { proxyT3, upgradeT3 } from "./t3-proxy.mts";
import { createMasker } from "./secret-mask.mts";
import { createSecretRoutes } from "./secret-routes.mts";
import { createBotSessionRoutes, createBotSessions, type SessionBot, type SessionThread } from "./bot-sessions.mts";
import { createContainerAccess, createContainerAccessRoutes } from "./container-access.mts";
import { type VaultGrant, createVaultAccess, createVaultAccessRoutes, mayUse } from "./vault-access.mts";
import { createAccessViewRoutes } from "./access-view-routes.mts";
import { createVaultRoutes, itemName } from "./routes/vault.mts";
import { createVaultOrganizations, scopedVaultAccess } from "./vault-organizations.mts";
import {
  createOrganizationsGuard,
  organizationsMarkerReader,
  writeOrganizationsMarker,
} from "./organizations-guard.mts";
import { createSharedMemoryPlaces } from "./shared-memory-places.mts";
import { createAuthRoutes } from "./routes/auth.mts";
import { createAccount, profileSetupToken } from "./account.mts"; // the owner's account (#240)
import { createPeopleWire } from "./people-wire.mts";
import { makerOfProvider, toUsd } from "../shared/plan-usage.mts";
import { organizationLabel } from "./organization-routes.mts";
import { createOrgSpend, limitAudience, type OrgSpendNotice } from "./org-spend.mts"; // (stage 3) team usage and limits
import { privateChatAttributions, roomAttributions, routineAttributions } from "./room-author.mts";
import { createPrincipalResolver } from "./people.mts"; // people, roles and invites (organizations stage 2)
import { shareBlockers, shareFacts } from "./invite-reach.mts";
import { authorOf, cleanName, type MessageAuthor } from "./room-author.mts"; // who wrote a room's message (organizations stage 2.4)
import { createRoomRequests, type Viewer } from "./room-requests.mts"; // what a room's bots wait on, per person (stage 2.8, 2.9)
import { createRequestRoutes } from "./room-requests-routes.mts";
import { createRoomReplies, personTurn, PRIVATE_CHAT_ID, type Face } from "./room-replies.mts"; // what each bot answered, for a person (stage 2.5)
import { personRoom, personSummary, type RosterFace } from "./room-person-view.mts";
import { readQuestions } from "./room-questions.mts";
import { createRoomFiles } from "./room-files.mts"; // a person's files in a room, and the bots' (stage 2.7)
import { createRoomFilesRoutes } from "./room-files-routes.mts";
import { createRoomLive, type LiveAccess, type RoomLive } from "./room-live.mts"; // a person's live rooms (stage 2.6)
import { createPrivateChats, mayOpenChat } from "./private-chats.mts"; // a person talking alone with a bot (stage 3)
import { createPrivateChatRules } from "./private-chat-rules.mts";
import { createPrivateMemory, KEEP_MS as PRIVATE_MEMORY_KEEP_MS } from "./private-memory.mts";
import { keepTrying, saidToOwner } from "./first-read.mts";
import { dropSetAside } from "./set-aside.mts";
import { setAsideFiles } from "./health-aside.mts";
import { createDmRoutes } from "./dm-routes.mts";
import { createPrivateNotifier } from "./private-chat-push.mts";
import { createAnswerStore } from "./request-answers.mts";
import { createPersonSeen } from "./person-seen.mts";
import { authorMayPost, mayAddBot, peopleDirectory } from "./room-directory.mts";
import {
  createAccessKeys,
  createKeyPace,
  keyMay,
  keysToConfirm,
  listKeys,
  presentedAccessKey,
  type AdmittedKey,
} from "./access-keys.mts"; // the owner's own programs
import { accountRefusal, createAccountRoutes } from "./routes/account.mts";
import type { Person } from "../shared/account.mts";
import { createBotRoutes } from "./routes/bots.mts";
import { createBotOnce } from "./bot-create.mts";
import { createClusterPeerRoutes, createMachineRoutes } from "./routes/machines.mts";
import { createTailscaleServiceRoutes } from "./routes/tailscale-service.mts";
import { createMcpRoutes } from "./routes/mcp.mts";
import { createMcpServers } from "./mcp-servers.mts";
import { createMcpImportRoutes } from "./mcp-import-routes.mts";
import { createDiscoveredClient, discoverOAuth } from "./mcp-oauth-probe.mts";
import { configuredReturnOrigins, loopbackReturnOrigin, returnAddressFor } from "./oauth-return.mts";
import { createOAuthRoutes } from "./oauth-routes.mts";
import { createOAuthSignIn } from "./oauth-signin.mts";
import { createTokenDelivery } from "./oauth-deliver.mts";
import { createWebhookRoutes } from "./routes/webhooks.mts";
import type { HttpError } from "./routes/router.mts";
import { createDatabase, type AuditInput } from "./db.mts";
import { createT3Adapter } from "./t3-adapter.mts";
import { sandboxConfig } from "./sandbox.mts";
import {
  addLocalProfile,
  createProfileT3Guard,
  editProfile,
  isLocalProfileRequest,
  profileConnections,
  profileDirectory,
  profileHealth,
  profileHome,
  readProfiles,
  removeProfile,
  renewProfileToken,
  startProfileGateways,
} from "./profiles.mts";
import { CLI_NAME, PRODUCT_NAME } from "../shared/brand.mts";
import { globalRuntimeMode } from "../shared/access-level.mts";
import {
  createAccessLevelStore,
  createAccessReconciler,
  migrateAccessLevels,
  ownsThread,
  createReconnector,
  createSharedConnection,
  threadNotFound,
  T3_CONNECT_TIMEOUT_MS,
  withLevels,
  withoutLevel,
  withSavedLevel,
  type WithThreadAccess,
} from "./access-levels.mts";
import { createThreadOwnerFinder } from "./bot-thread-owner.mts";
import { createAccessRoutes } from "./access-routes.mts";
import { createSkillOffers } from "./skill-offers.mts"; // (section 51) A bot offers to learn what it is asked for often
import { createOfferEvidence, ownChats } from "./skill-offer-evidence.mts";
import { createOfferSkills } from "./skill-offer-skills.mts";
import { createSkillOfferTools } from "./skill-offer-mcp.mts";
import { createInstructionsAsk } from "./skill-offer-instructions.mts";
import { createOfferParts } from "./skill-offer-parts.mts";
import { createSkillOfferRoutes } from "./routes/skill-offers.mts";
import { createSkillsRunner } from "./skills-runner.mts"; // (#120) The skills store
import { createSkillsCatalog } from "./skills-catalog.mts";
import { createSkillsStore } from "./skills-store.mts";
import { createSkillsJobs } from "./skills-bots.mts";
import { createSkillsPlacer } from "./skills-placer.mts";
import { createSkillRecords } from "./skills-records.mts";
import { createComputerSkills } from "./skills-computer.mts";
import { createComputerSkillsRoutes } from "./routes/computer-skills.mts";
import { createSkillsRoutes } from "./skills-routes.mts";
import { flowRegistry, startCli } from "./providers-cli.mts";
import { createProviders } from "./providers.mts";
import { createProviderAccounts } from "./provider-accounts.mts";
import { createProviderRoutes, requestIsRemote } from "./providers-routes.mts";
import { createGatewayHealth, t3DirFor } from "./health-wire.mts"; // The Health page (issues #69 and #70)
import { createMemoryWire } from "./memory-wire.mts"; // Bot memory on Kinbot's own ai-memory (issue #112)
import { createMemoryLedger } from "./memory-ledger.mts";
import { createMemoryLines } from "./memory-sync-lines.mts";
import { settleMemory } from "./memory-write.mts";
import { createOwnMemory, type OwnMemory } from "./own-memory.mts";
import { ownRoutineNotes, withOwnMemory } from "./own-memory-tools.mts";
import { createMemorySide, createOwnMemoryWire, routinesFrom } from "./own-memory-wire.mts";
import { createMemoryElsewhere, forOthers } from "./own-memory-elsewhere.mts";
import { CONVERSATION_KEY } from "./people-lock.mts";
import { CONVERSATION_HEADER } from "./t3-tools-relay.mts";
import type { MemoryReader } from "../shared/memory-review.mts";
import { createMemoryReview, type MemoryLimits } from "./memory-review.mts"; // (#66) Reviewing what a bot remembers: settings, the ledger, memory_remember
import { createEvidenceProvider, EVIDENCE_WINDOW_MS, isSaving, recordOf, savedIn } from "./memory-evidence.mts"; // (#66) Where a memory came from, from the turns T3 recorded
import { createEvidenceRoutes } from "./evidence.mts"; // "What I did" checks a turn's files against the disk (issue #64)
import { createAddressSource } from "./address-source.mts"; // https://kinbot.localhost (issue #88)
import { createOnboardingRoutes, createOnboardingStore } from "./onboarding.mts";
import { createDismissedRoutes, createDismissedStore } from "./needs-dismissed.mts"; // Failures dismissed from Needs you
import {
  createWhatsNew,
  createWhatsNewRoutes,
  existingInstallSeen,
  settleWhatsNewSeen,
  startedBefore,
  whatsNewSeenPatch,
} from "./whats-new.mts"; // What's new after an update (#200)
import {
  CHAT_NAME_TOOLS,
  createChatNameTools,
  createChatTitles,
  createChatTitlesRoutes,
  type NameableThread,
} from "./chat-titles.mts"; // (#293) The bot names a chat once; the person's name stays
import { createToRead, createToReadRoutes, resultKeeper } from "./to-read.mts"; // (#292) Home's "To read"
import { createDashboard, createDashboardRoutes, refreshPrompt } from "./dashboard.mts"; // (#307) the dashboard of cards
import { createDashboardTools } from "./dashboard-mcp.mts";
import { actorRef, createActionLog, installActionLog, logEvent } from "./action-log.mts"; // (stage 4) the organizations' action log
import { createActionLogWire } from "./action-log-wire.mts";
import { createSendFileTools } from "./executor-send-file.mts";
import { createChatLinksRoutes, createChatLinksStore } from "./chat-links.mts"; // (#65) Which chat was continued in which
import { createModelGuard, createPinStore, createRoutineModelRoutes } from "./model-guard.mts"; // (#71) The model a routine, a chat and a delegate runs on
import { createApprovalRuleRoutes, createApprovalRuleStore, createDecisionLog } from "./approval-rules.mts"; // Always allow and Never rules (#62)
import { createExpiryWarner } from "./approval-expiry.mts";
import { createApprovalEnforcer, findApproval, type ShellThread as ApprovalShellThread } from "./approval-enforcer.mts";
import { hasNever, hasNeverOnCommands } from "../shared/approval-rules.mts";
import { botsOnDefault, effectiveAccessLevel, parseAccessLevel, raisesDefaultToFull } from "../shared/access-level.mts";
import { isTaggedBotChat as isTaggedChat } from "../shared/bot-chat.mts";
import { openChannelToParent } from "./ipc.mts";
import { currentRuntime, stableRuntime } from "./runtime.mts";
import { runtimeNote } from "./migrate.mts";
import { listenOnHeld } from "./listen.mts";
import { holdTwin, localhostTakenMessage, viaLocalhost, type TwinState } from "./loopback-twin.mts";
import { listenInherited, PORT_FD_ENV } from "./port-hold.mts";
import { createLocalEnvironmentId, isRemoteBot, runtimeModeFor } from "./remote-bot-access.mts";
import {
  configHome,
  findBwrap,
  canonicalPath,
  guardCommand,
  hardeningRecordFile,
  containerSocketsOf,
  SETUP_MARK,
  setupOf,
  isolationPlan,
  linkedSecretError,
  makeHiddenPaths,
  ownerCredentials,
  syncClaudeHardening,
  writeBotWorktrees,
  type IsolationPaths,
  writeContainerBots,
  writeOwnerRepos,
  hardeningActive,
  pathFolders,
} from "./isolation.mts";
import {
  codexServersToTurnOff,
  codexTurnOffs,
  codexUserConfig,
  denyOwnerMemoryInSettings,
  hooksOffInSettings,
  ownerMemoryDirs,
  ownerToolShapes,
} from "./owner-memory.mts";
import { ownerToolShapesNow, writeMemoryOffFiles } from "./owner-memory-files.mts";
import { guardBinaries, lockedOf } from "./binaries.mts";
import { assertAppKeys, isolationTrustError, prepareAppKeys } from "./app-keys.mts";
import { answerClosedPage, ISOLATION_OFF } from "./closed-page.mts";
import { readStartedEmpty } from "./keys-kept.mts";
import { findAbove } from "./above-folders.mts";
import { holdsHome, looksLikeHome } from "./home-folder.mts";
import { findLeftovers } from "./leftovers.mts";
import { databaseLinkFix, fixOf } from "./link-fix.mts";
import { createRoutineEndRoutes, createRoutineEnds, type EndTask } from "./routine-end.mts"; // (section 54) When a routine ends
import { botGone } from "./bot-pause-owner.mts";
import { createBotPauseWire } from "./bot-pause-wire.mts"; // (section 54) Pausing a whole bot
import { createBotPauseRoutes } from "./bot-pause-routes.mts";
import type { PauseTask } from "./bot-pause-types.mts";
import { createSpendGuard, createPriceSource, type GuardTask } from "./spend.mts"; // Spend and caps (#55, #56)
import { liveRunFromProjection, recently, type LiveProjection } from "./spend-live.mts";
import { createReserve } from "./reserve.mts"; // The reserve model (#423)
import { createReserveMeter } from "./reserve-meter.mts";
import { withOrigins } from "./reserve-origins.mts";
import { threadToTell } from "./reserve-read.mts";
import { createReserveRoutes } from "./reserve-routes.mts";
import { createCutAnswerRoutes, createCutAnswers } from "./cut-answer.mts"; // "The answer stopped here" (section 54)
import { paidUseOf, reserveLiveTurns } from "./reserve-spend.mts";
import { reserveWhen } from "../shared/reserve-words.mts";
import { createReserveStore } from "./reserve-store.mts";
import { createSpendRoutes } from "./spend-routes.mts";
import { createPlanUsage, createPlanUsageRoutes, createRateSource } from "./plan-usage.mts"; // Usage and limits (#290)
import { spendPush } from "./spend-notice.mts";
import { isTaggedBotChat } from "../shared/bot-chat.mts";
import { parseCapKey } from "../shared/spend-cap.mts";
import { DEFAULT_BOT_MODEL } from "../shared/default-model.mts";
import { createKeyRotation, type TokenTarget } from "./rotate-keys.mts";
import { blockOf, createRotationRoutes, refusal, type RotationFacts } from "./rotate-keys-routes.mts";
import { t3Sessions, unsandboxedSessions } from "./unsandboxed-sessions.mts";
import { maskKeyFileContent, stableMaskKey } from "./mask-key.mts";
import { createRevealOnce } from "./reveal-once.mts";
import { createRetiredTokens } from "./retired-tokens.mts";
import { parseEnv } from "./env.mts";
import {
  claudeFolders,
  createIsolation,
  createIsolationRoutes,
  isolatedInstances,
  isolationEnabled,
  PASSWORD_KEEPS_ISOLATION,
  requestAuthed,
} from "./isolation-control.mts";
import { helperSandbox } from "./isolation-macos.mts";
import { onCodex, quiet } from "../shared/prompt-words.mts";
import { createLeftThreads, type LeftThread } from "./left-threads.mts";
import { createLeftCleanup, type FoundThread } from "./left-cleanup.mts";

/** A new Bot as the app posts it. objectAvatarPatch and decodeAvatarImage check the avatar fields. */
type NewBot = {
  name?: string;
  label?: string;
  shape?: string;
  color?: string;
  material?: unknown;
  avatarDefinition?: unknown;
  avatarImage?: unknown;
  section?: string | null;
  pinned?: unknown;
  primary?: unknown;
  model?: unknown;
  instructions?: string;
  [key: string]: unknown;
};
type McpServer = { type: string; url: string | undefined; headers: Record<string, string> };

const here = path.dirname(fileURLToPath(import.meta.url));
const resolveThreadLink = createThreadLinkResolver();
const dataRoot = process.env.KINBOT_HOME ?? path.join(homedir(), ".kinbot");
const cfg: {
  port: number;
  host: string;
  t3Url: string;
  botsRoot: string;
  staticDir: string;
  password: string;
  vaultFile: string;
  vaultKeyFile: string;
  t3SecretsDir: string;
  botMcpUrl?: string;
  executorMcpUrl?: string;
} = {
  port: Number(process.env.PORT ?? 3780),
  // `localhost` is either address, as the computer likes: the usual one, and `holdTwin` holds the other (#245).
  host: process.env.HOST === "localhost" ? "127.0.0.1" : (process.env.HOST ?? "127.0.0.1"),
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
// A new profile's gateway gets its port already bound: the default gateway held it since picking it.
const profileId = process.env.KINBOT_PROFILE_ID ?? "personal";
const secondaryProfile = profileId !== "personal";
let onProfileDisconnect: () => void = () => process.exit(0);
if (secondaryProfile) {
  // The lifeline is a pipe on fd 3 (ipc.mts), not Node's IPC, so it also works under Bun
  const parent = openChannelToParent();
  if (!parent) process.exit(0);
  parent.once("disconnect", () => onProfileDisconnect());
}
// a new profile's port was held by its parent (profiles.mts `startOnce`), which passed the listening socket on
// `KINBOT_PROFILE_PORT_FD`; this `net` server listens on it and refuses connections until `listenOnHeld` gives it to
// the HTTP server. See port-hold.mts.
const inheritedPortFd = secondaryProfile && process.env[PORT_FD_ENV] ? Number(process.env[PORT_FD_ENV]) : null;
const anyPort =
  process.env.KINBOT_LISTENER === "parent"
    ? await listenerFromParent()
    : inheritedPortFd !== null
      ? await listenInherited(inheritedPortFd)
      : cfg.port === 0
        ? createNetServer()
        : undefined;
if (anyPort && !anyPort.listening)
  await new Promise<void>((resolve, reject) => {
    anyPort.once("error", reject);
    anyPort.listen(0, cfg.host, resolve);
  });
if (anyPort) cfg.port = (anyPort.address() as AddressInfo).port;
function listenerFromParent() {
  // The default gateway stopping first ends this profile's gateway, as it does later on.
  if (!process.connected) process.exit(0);
  return new Promise<NetServer>((resolve, reject) => {
    const onMessage = (message: { type?: unknown } | null, handle: unknown) => {
      if (message?.type !== "kinbot:listener") return;
      process.off("message", onMessage);
      process.off("disconnect", onGone);
      if (!handle) return reject(new Error("The default gateway sent no listener for this profile's port"));
      const listener = handle as NetServer;
      // Until the HTTP server takes the listener over, refuse connections instead of leaving them hanging.
      listener.on("connection", (socket) => socket.destroy());
      process.send?.({ type: "kinbot:listener!" });
      resolve(listener);
    };
    const onGone = () => process.exit(0);
    process.on("message", onMessage);
    process.once("disconnect", onGone);
    process.send!({ type: "kinbot:listener?" });
  });
}
const profileRoot = secondaryProfile ? process.env.KINBOT_PROFILE_ROOT! : dataRoot;
// (#248) A save of .env or profiles.json a power cut stopped. A profile's own are the default gateway's to finish.
if (!secondaryProfile) await finishSaves(dataRoot);
/** Both texts of a bot's `AGENTS.md` while it is written over, in a folder the wrapper hides from every session. */
const savesDir = path.join(dataRoot, BOT_SESSIONS_DIR, "saves");
await finishWrites(savesDir);
const profileRootPort = secondaryProfile ? Number(process.env.KINBOT_PROFILE_ROOT_PORT) : cfg.port;
function readProfileList() {
  return readProfiles(profileRoot, profileRootPort);
}
let managedProfiles: ReturnType<typeof startProfileGateways> | undefined;
// Each profile's own name under Kinbot's (issue #88); the portless it uses is made when asked, after the address routes exist
const profileNames = createProfileNames({
  home: profileRoot,
  portless: () => addressSource.portless(),
  log: (line) => console.log(line),
});
const checkProfileT3 = secondaryProfile
  ? createProfileT3Guard(cfg.t3Url, process.env.KINBOT_PROFILE_ENVIRONMENT ?? "")
  : undefined;
// `let`: what a person saves in Settings › Connectors replaces it (reassigned below, once the keys' folder exists).
let executorConfig = executorConfiguration();
// Bots reach their own tool server (the Vault) here, from this machine only.
cfg.botMcpUrl = (process.env.BOT_MCP_URL ?? `http://127.0.0.1:${cfg.port}/mcp/bot`).replace(/\/$/, "");
// (#101) And Executor's, served by the gateway too (`server/executor-proxy.mts`): a bot holds its own token for this address and never Executor's.
cfg.executorMcpUrl = (process.env.BOT_EXECUTOR_MCP_URL ?? cfg.botMcpUrl.replace(/\/bot$/, "/executor")).replace(
  /\/$/,
  "",
);
const appDir = path.join(cfg.botsRoot, ".botapp");
const routeFiles = [process.env.T3_ENVIRONMENTS_FILE, pairedRoutesFile(appDir)].filter((file): file is string =>
  Boolean(file),
);
async function configuredRoutes() {
  const sources = await Promise.all(routeFiles.map((file) => readRoutes(file).catch(() => ({}))));
  return sources.reduceRight<Awaited<ReturnType<typeof readRoutes>>>(
    (routes, source) => Object.assign(routes, source),
    {},
  );
}
const firstStart = !existsSync(appDir); // a new install updates itself (auto-update.mts seedNewInstall)
/**
 * With bots isolated and a link a bot could swap on the way to the keys or KINBOT_HOME, nothing the gateway would read can
 * be trusted, a sign-in included (the password and the session keys are among those files): it says why in the log and on
 * every page, with the change that fixes it and `kinbot isolation off` to copy (#162), and answers 503 until it restarts.
 */
async function holdClosed(error: unknown): Promise<never> {
  const found = error instanceof Error ? error.message : String(error);
  const fix = fixOf(error);
  console.error(
    `[isolation] ${found} ${PRODUCT_NAME}'s API stays closed until this is fixed and ${PRODUCT_NAME} restarts, or until \`${ISOLATION_OFF}\` turns isolation off.${fix ? ` The fix: ${fix}` : ""}`,
  );
  const title = translate("en", "closed.untrusted.title");
  return answerClosed((req, res) =>
    answerClosedPage(req, res, {
      title: "closed.untrusted.title",
      text: "closed.untrusted.text",
      how: "closed.untrusted.how",
      found,
      commands: [
        ...(fix ? [{ lead: "closed.untrusted.fix" as const, command: fix }] : []),
        { lead: "closed.untrusted.off", command: ISOLATION_OFF },
      ],
      json: { error: `${title}: ${found}`, code: "isolation-untrusted", found, fix, off: ISOLATION_OFF },
    }),
  );
}
/** (#170) The secrets that moved to the keys' folder can't be read: nothing opens, and every page says so. */
function holdClosedForSecrets(problem: string): Promise<never> {
  console.error(`[keys] ${problem}`);
  const error = translate("en", "account.secrets.title");
  return answerClosed((req, res) =>
    answerClosedPage(req, res, {
      title: "account.secrets.title",
      text: "account.secrets.text",
      how: "account.secrets.how",
      json: { error, code: "account-unreadable", status: "unreadable", reason: "secrets" },
    }),
  );
}
/** Answers everything with `answer`, and goes no further. */
function answerClosed(answer: http.RequestListener): Promise<never> {
  const closed = http.createServer(answer);
  // Nobody else would answer it, nor hear its errors.
  closed.on("upgrade", (_req, socket) => {
    closeOnError(socket);
    socket.destroy();
  });
  if (anyPort) listenOnHeld(closed, anyPort, () => {});
  else closed.listen(cfg.port, cfg.host);
  void holdTwin(closed, { host: cfg.host, port: cfg.port });
  return new Promise<never>(() => {});
}
// The keys live outside every folder a bot can write (app-keys.mts), at a path fixed here, once; made before
// T3 can start a wrapped session, which hides the folder whole.
const isolatedAtStart = isolationEnabled(dataRoot);
// (#175) While bots are isolated, the gateway's fixed-name files below KINBOT_HOME, the bots' folder and `.botapp` never land
// through a link (each may be a link itself: the person's, to another disk).
checkFoldersBelow([dataRoot, cfg.botsRoot, appDir], () => isolationEnabled(dataRoot));
const keysDir = await prepareAppKeys({
  home: homedir(),
  kinbotHome: dataRoot,
  appDir,
  isolated: isolatedAtStart,
  // (#162) A data folder that moved takes the keys of the folder whose vault key opens this vault.
  ownVault: (other) => keyOpensVault(path.join(other, "vault-key"), cfg.vaultFile),
}).catch((error) => (isolatedAtStart ? holdClosed(error) : Promise.reject(error)));
/** Every key write checks first that the folder is still the real one at that path, no link on the way. */
const checkKeys = () => assertAppKeys(keysDir, { isolated: isolationEnabled(dataRoot) });
// (#170) The vault key, the bots' token and the T3 token's copy live in the keys' folder too (keys-move.mts). A replacement
// of the keys that an older version left cut off is finished first, on the files it was writing; then each file is moved
// (copied, read back, recorded), and the old one kept equal while `kinbot rollback` could start a version that reads it.
const keyPlacesNow = keyPlaces({ kinbotHome: dataRoot, keysDir, env: process.env, secondary: secondaryProfile });
cfg.vaultKeyFile = keyPlacesNow.vaultKeyFile;
// (#162) The vault key gone while something sealed with it is there (the vault, the transcription, router or voice keys): a
// new key would lock those for good, so none is made.
const sealedWithVaultKey = () =>
  firstSealed([
    cfg.vaultFile,
    path.join(keyPlacesNow.legacyDir, "transcription.json"),
    path.join(keysDir, "router.json"),
    path.join(keysDir, "voice-service.json"),
    path.join(keysDir, "telegram.json"),
    path.join(keysDir, "whatsapp.json"),
  ]);
refuseNewKeys((keyFile) =>
  path.resolve(keyFile) === path.resolve(cfg.vaultKeyFile) && sealedWithVaultKey()
    ? `The vault key (${cfg.vaultKeyFile}) is missing while ${sealedWithVaultKey()} is there, so ${PRODUCT_NAME} won't make a new one: it would lock that file for good. Put the key back (Health and \`${CLI_NAME} doctor\` say where it was), then restart ${PRODUCT_NAME}.`
    : null,
);
const secretsLost = secondaryProfile ? null : secretsProblem(keyPlacesNow, process.env);
if (secretsLost) await holdClosedForSecrets(secretsLost);
/** Looked at again before each time the files are settled: an update or a rollback may have started since. */
const lookAtOldCopies = () =>
  oldCopies({ keysDir, runtimeHome: profileRoot, packageRoot, osHome: homedir() }).catch((): OldCopies => ({
    state: "kept",
  }));
let oldCopiesNow = await lookAtOldCopies();
let settlingKeys: Promise<void> = Promise.resolve();
let oldLayoutRecovered = null as { old: Record<string, string>; fresh: Record<string, string> } | null;
await recoverOldRotation();
const settledKeys = await settleKeys(keyPlacesNow, { ...settleAs(oldCopiesNow), isolated: isolatedAtStart });
/** No older version can come back, for long enough, and the vault opens with its new key: the secrets leave `.env` too. */
const oldCopiesGo = oldCopiesNow.state === "go" && settledKeys.sure && !secondaryProfile;
if (!settledKeys.use["vault-key"] || !existsSync(settledKeys.use["vault-key"]))
  await findMovedVaultKey(keyPlacesNow).catch(() => false);
/**
 * A replacement of the keys (#165) that a crash cut off while the vault key was still in the data folder (an older version,
 * or this one before its copy): its journal names the old files, so it is finished or undone on those, before they move.
 */
async function recoverOldRotation() {
  let journal: { ops?: { target?: unknown; file?: unknown }[] } | null = null;
  try {
    journal = JSON.parse(readFileSync(path.join(keysDir, "rotation", "journal.json"), "utf8"));
  } catch {
    return;
  }
  const olds = new Set(keyPlacesNow.moves.map((move) => move.from));
  const names = (journal?.ops ?? []).flatMap((op) => [op?.target, op?.file]).filter((v) => typeof v === "string");
  if (!names.some((name) => olds.has(name as string))) return;
  const oldKey = keyPlacesNow.moves.find((move) => move.id === "vault-key")?.from ?? keyPlacesNow.vaultKeyFile;
  const oldRotation = createKeyRotation({
    dir: path.join(keysDir, "rotation"),
    keyFile: oldKey,
    sealed: [
      { id: "vault", label: "The vault", file: cfg.vaultFile },
      {
        id: "transcription",
        label: "The transcription key",
        file: path.join(keyPlacesNow.legacyDir, "transcription.json"),
      },
      { id: "router", label: "The room router's key", file: path.join(keysDir, "router.json"), at: "sealed" },
      { id: "voice", label: "The voice service's key", file: path.join(keysDir, "voice-service.json"), at: "sealed" },
    ],
    files: [
      keyPlacesNow.moves.find((move) => move.id === "bot-mcp-token")?.from ?? keyPlacesNow.botMcpTokenFile,
      path.join(dataRoot, ".env"),
      path.join(keysDir, "mask-key"),
    ],
    maskKey: { file: path.join(keysDir, "mask-key"), content: maskKeyFileContent },
    tokens: () => [],
    isolated: () => isolationEnabled(dataRoot),
    checkKeys,
  });
  const finished = await oldRotation.recover().catch((error) => {
    console.warn(
      "[keys] Couldn't finish replacing the keys a crash cut off:",
      error instanceof Error ? error.message : error,
    );
    return null;
  });
  if (finished?.result === "done") oldLayoutRecovered = oldRotation.takeRecovery();
  if (finished)
    console.warn(
      `[keys] A replacement of the keys from before they moved was cut off; it was ${finished.result === "done" ? "finished" : finished.result === "rolled-back" ? "undone" : "left as it was"}.`,
    );
}
/**
 * Runs the move again after something wrote one of the files, so an older version still finds the same key, and a few times a
 * day, to count the days. Nothing goes while the gateway runs: only a start drops the old copies.
 */
function settleKeysAgain() {
  return (settlingKeys = settlingKeys.then(async () => {
    try {
      const copies = await lookAtOldCopies();
      oldCopiesNow = copies;
      const as = settleAs(copies);
      await settleKeys(keyPlacesNow, {
        ...as,
        ...(as.mirror ? {} : { mirror: true, existingOnly: true }),
        isolated: isolationEnabled(dataRoot),
      });
    } catch (error) {
      console.warn(
        "[keys] Couldn't keep the old copies of the keys equal:",
        error instanceof Error ? error.message : error,
      );
    }
  }));
}
setInterval(settleKeysAgain, 6 * 60 * 60 * 1000).unref();
if (settledKeys.use["vault-key"]) cfg.vaultKeyFile = settledKeys.use["vault-key"];
// Once no older version can come back, the secrets `.env` carries move to the keys' folder too (the CLI reads them there).
if (oldCopiesGo)
  await moveEnvSecrets(keyPlacesNow, {
    write: (file, text) => writeUserFile(file, text, { isolated: isolationEnabled(dataRoot) }),
  }).catch((error) =>
    console.warn("[keys] Couldn't move the secrets out of .env:", error instanceof Error ? error.message : error),
  );
// Where the T3 token lives: what the settings say (Kinbot's own copy, now in the keys' folder), else a token dropped
// beside the server (how installer releases ship it).
const tokenPath = (() => {
  const own = settledKeys.use["t3-token"] ?? keyPlacesNow.t3TokenFile;
  if (!own) return process.env.T3_TOKEN_FILE!;
  if (existsSync(own) || process.env.T3_TOKEN_FILE) return own;
  return path.join(here, ".t3-token");
})();
const token = (process.env.T3_TOKEN?.trim() || readIfExists(tokenPath) || "").trim();
const remoteOnly =
  process.env.KINBOT_REMOTE_ONLY === "1" || (!token && Object.keys(await configuredRoutes()).length > 0);
if (!token && !remoteOnly) {
  console.error("No T3 token: set T3_TOKEN or T3_TOKEN_FILE");
  process.exit(1);
}
// (#240) The owner's account. One that can't be read (made by a newer version, a broken file) opens nothing: every request
// of the app is refused until it can, so going back to an older Kinbot never opens an install that has an account.
// The data folder says it has an account, so data that loses its keys' folder (moved, restored from a backup) asks for a
// setup link instead of opening.
const secretPath = path.join(keysDir, "session-secret"); // keysDir
const hadAccountFile = path.join(dataRoot, ".has-account");
// An install that already ran has both its data and its keys: with either gone it is a new one, or one that lost a half,
// and opens only with a setup link. Recorded here, before `.botapp` or any key is made, so a first start that fails or
// is cut off leaves nothing that looks like an install that already ran.
const ranBefore = !firstStart && existsSync(secretPath);
const account = (() => {
  try {
    return createAccount({
      keysDir,
      beforeWrite: checkKeys,
      firstStart: !ranBefore || existsSync(hadAccountFile),
      // Only while they are set. BOT_PASSWORD already closes the install, unless it is data that lost its account.
      required: process.env.KINBOT_ACCOUNT_SETUP !== "off" && (!cfg.password || existsSync(hadAccountFile)),
      onEnded: (ended) => {
        for (const { pushEndpoint } of ended)
          if (pushEndpoint) void pushStore.unsubscribe(pushEndpoint).catch(() => {});
      },
    });
  } catch (error) {
    if (!ranBefore) throw error; // going on would make the data and keys the next start takes for an install that ran
    console.error(
      `[account] ${error instanceof Error ? error.message : error} ${PRODUCT_NAME} stays closed until this is fixed and it restarts.`,
    );
    return null;
  }
})();
const accessKeys = account && createAccessKeys({ store: account.store, isolated: () => isolationEnabled(dataRoot) });
await fs.mkdir(appDir, { recursive: true });
// The first-run guide (R6): a first start begins it, an install that already ran has it done. Seeded here for the same reason.
// A secondary profile's first start doesn't: its owner already set up T3 and the providers on the default profile. Seeded `done`.
// `events` (below) exists by the time anything changes the state; seeding never emits.
const onboarding = createOnboardingStore({
  file: path.join(appDir, "onboarding.json"),
  onChange: (state) => events.emit("onboarding", state),
});
const chatTitles = createChatTitles({
  file: path.join(appDir, "chat-titles.json"),
  onChange: () => events.emit("chat-titles", {}),
}); // (#293) Whose name a chat carries: its bot's, once, or the person's, for good
const chatLinks = createChatLinksStore({ file: path.join(appDir, "chat-links.json") });
const needsDismissed = createDismissedStore({
  file: path.join(appDir, "needs-dismissed.json"),
  onChange: (dismissed) => events.emit("needs-dismissed", dismissed),
});
await onboarding
  .seed(firstStart && !secondaryProfile)
  .catch((error) => console.error("onboarding: couldn't save its first state", error));
// "Replace the keys a bot could have copied" (docs/design/ISOLATION.md). Its journal is in the keys' folder, and a run
// a crash cut off is finished or undone here, before anything opens the vault or reads the bots' key.
const botMcpTokenPath = settledKeys.use["bot-mcp-token"] ?? keyPlacesNow.botMcpTokenFile;
const envFilePath = path.join(dataRoot, ".env");
const maskKeyPath = path.join(keysDir, "mask-key");
/**
 * The settings file that holds `key` with the value the process runs with: the `.env`, or (#170) `secrets.env` in the keys'
 * folder once the secrets moved there. Only then can Kinbot replace it.
 */
const envFileHolding = (key: string) => {
  for (const file of [envFilePath, keyPlacesNow.secretsEnvFile]) {
    try {
      const value = parseEnv(readFileSync(file, "utf8"))[key];
      if (value !== undefined) return value.trim() === (process.env[key] ?? "").trim() ? file : null;
    } catch {}
  }
  return null;
};
const envHolds = (key: string) => envFileHolding(key) !== null;
/** The keys Kinbot can replace, asked when a run starts. One set outside the `.env` (a service unit) isn't here, and the page says so. */
function replaceableKeys(): TokenTarget[] {
  const keys: TokenTarget[] = [];
  if (!process.env.BOT_MCP_TOKEN?.trim())
    keys.push({ id: "bot-token", label: "Bot keys", where: { file: botMcpTokenPath } });
  else if (envHolds("BOT_MCP_TOKEN"))
    keys.push({
      id: "bot-token",
      label: "Bot keys",
      where: { env: "BOT_MCP_TOKEN", file: envFileHolding("BOT_MCP_TOKEN")! },
    });
  if (process.env.KINBOT_WEBHOOK_TOKEN?.trim() && envHolds("KINBOT_WEBHOOK_TOKEN"))
    keys.push({
      id: "webhook-token",
      label: "Webhook key",
      where: { env: "KINBOT_WEBHOOK_TOKEN", file: envFileHolding("KINBOT_WEBHOOK_TOKEN")! },
    });
  return keys;
}
const keyRotation = createKeyRotation({
  dir: path.join(keysDir, "rotation"),
  keyFile: cfg.vaultKeyFile,
  sealed: [
    { id: "vault", label: "The vault", file: cfg.vaultFile },
    {
      id: "transcription",
      label: "The transcription key",
      file: path.join(keyPlacesNow.legacyDir, "transcription.json"),
    },
    { id: "router", label: "The room router's key", file: path.join(keysDir, "router.json"), at: "sealed" },
    { id: "voice", label: "The voice service's key", file: path.join(keysDir, "voice-service.json"), at: "sealed" },
    { id: "telegram", label: "The Telegram bot's token", file: path.join(keysDir, "telegram.json"), at: "sealed" },
    { id: "whatsapp", label: "The WhatsApp session", file: path.join(keysDir, "whatsapp.json"), at: "sealed" },
  ],
  files: [botMcpTokenPath, envFilePath, keyPlacesNow.secretsEnvFile, maskKeyPath],
  maskKey: { file: maskKeyPath, content: maskKeyFileContent },
  tokens: replaceableKeys,
  // Every writer of what is sealed waits, and each drops what it cached when the files have changed: a router that writes its
  // counts back from a cached copy after the swap would put an envelope of the old key on disk. (Made below, before the first run.)
  hold: (work) =>
    vault.exclusive(() =>
      cloudTranscription.exclusive(() =>
        routerStore.exclusive(() =>
          voiceService.exclusive(() => telegramConfig.exclusive(() => whatsappConfig.exclusive(work))),
        ),
      ),
    ),
  isolated: () => isolationEnabled(dataRoot),
  checkKeys,
});
let startupRecovered: ReturnType<typeof keyRotation.takeRecovery> = null;
{
  const finished = await keyRotation.recover().catch((error) => {
    console.warn(
      "[keys] Couldn't finish replacing the keys a crash cut off:",
      error instanceof Error ? error.message : error,
    );
    return null;
  });
  startupRecovered = finished?.result === "done" ? keyRotation.takeRecovery() : null;
  if (finished) await settleKeysAgain();
  if (finished)
    console.warn(
      `[keys] A replacement of the keys was cut off; it was ${finished.result === "done" ? "finished" : finished.result === "rolled-back" ? "undone" : "left as it was"}${finished.error ? ` (${finished.error})` : ""}.`,
    );
}
{
  // A swap finished at start: the process was started with the .env as it was before, so the keys it holds in its environment are the old ones.
  const fresh = startupRecovered?.fresh ?? oldLayoutRecovered?.fresh ?? {};
  const old = startupRecovered?.old ?? oldLayoutRecovered?.old ?? {};
  for (const [id, name] of [
    ["bot-token", "BOT_MCP_TOKEN"],
    ["webhook-token", "KINBOT_WEBHOOK_TOKEN"],
  ] as const)
    if (fresh[id] && old[id] && process.env[name]?.trim() === old[id]) process.env[name] = fresh[id];
}
// A new webhook key nobody was looking at when it was made: kept until the page has shown it once.
const revealOnce = createRevealOnce({ file: path.join(keysDir, "reveal-once.json"), beforeWrite: checkKeys });
// what Kinbot replaced, so a bot that still holds an old key is told so (a hash of each, never the key).
const retiredKeys = createRetiredTokens({ file: path.join(keysDir, "retired-keys.json"), beforeWrite: checkKeys });
const retiredSeen = new Set<string>();
/** The sentence for a replaced key, else null; the first request of each bot with one is in the audit. */
function explainRetired(raw: string) {
  if (tokenMatches(raw, botMcpToken)) {
    if (!retiredSeen.has(" shared")) {
      retiredSeen.add(" shared");
      try {
        db.recordAudit({ action: "mcp.token.shared", status: "denied" });
      } catch {}
    }
    return SHARED_TOKEN_REFUSED;
  }
  const found = retiredKeys.lookup(raw);
  if (!found) return null;
  const key = found.slug ?? "";
  if (!retiredSeen.has(key)) {
    retiredSeen.add(key);
    try {
      db.recordAudit({ botSlug: found.slug ?? undefined, action: "mcp.token.retired", status: "denied" });
    } catch {}
  }
  return retiredKeys.explain(raw);
}
// (#144) The automatic update's state is in the keys' folder, out of every bot's reach; an older version's copy in
// `.botapp` is copied in once (auto-update-file.mts). Seeded right away: a first start that stops before the rest of
// startup must not leave a new install off.
const autoUpdateStore = await openAutoUpdateStore({
  keysDir,
  appDir,
  beforeWrite: checkKeys,
  warn: (message) => console.warn(message),
});
if (firstStart)
  await autoUpdateStore
    .seedNewInstall()
    .catch((error) => console.error("auto-update: couldn't save its default", error));
// Executor set up in the app: the token lives in the keys' folder (never settings.json, never sent to the browser) and
// wins over the `EXECUTOR_*` variables, which stay the fallback (executor-saved.mts).
const executorSaved = createSavedExecutorStore(path.join(keysDir, "executor.json"), { beforeWrite: checkKeys });
// (#174) Once no older version can come back, `.env` stops carrying the token: it moves to the same file.
if (oldCopiesGo)
  await moveExecutorToken({
    envFile: keyPlacesNow.envFile,
    env: process.env,
    keysDir,
    store: executorSaved,
    beforeWrite: checkKeys,
    write: (file, text) => writeUserFile(file, text, { isolated: isolationEnabled(dataRoot) }),
  });
executorConfig = executorConfigurationWith(executorSaved.read());
// Which bots get Executor (a list of the ones that don't), in the keys' folder too: a bot can't edit its own access
const connectorBots = createConnectorBotsStore(path.join(keysDir, "connectors.json"), { beforeWrite: checkKeys });
// What bots must not read or write (docs/design/ISOLATION.md); the wrapper and Claude's own sandbox both use it.
// The runtime runs the hook that guards T3's routine and queue tools, so it is locked too.
const guardRuntime = (() => {
  try {
    return stableRuntime(currentRuntime());
  } catch {
    return process.execPath;
  }
})();
const isolationPaths: IsolationPaths = {
  home: homedir(),
  configDir: configHome(),
  kinbotHome: dataRoot,
  botsRoot: cfg.botsRoot,
  vaultFile: cfg.vaultFile,
  vaultKeyFile: cfg.vaultKeyFile,
  secretsDir: keyPlacesNow.legacyDir,
  t3TokenFile: tokenPath,
  t3Userdata: process.env.T3_STATE_DIR ?? path.join(homedir(), ".t3", "userdata"),
  runtimeDir:
    process.platform === "linux"
      ? (process.env.XDG_RUNTIME_DIR ?? (process.getuid ? `/run/user/${process.getuid()}` : undefined))
      : undefined,
  runtime: guardRuntime,
  // As they are now: one may be added while the gateway runs.
  get claudeAccounts() {
    return claudeAccounts(homedir(), claudeFolders(dataRoot));
  },
  ownerMemoryDirs: ownerMemoryDirs(homedir()),
  credentials: ownerCredentials(homedir()),
  containers: { sockets: containerSocketsOf(process.env) },
  pathDirs: pathFolders(homedir()),
  t3ToolsInfo: path.join(keysDir, "t3-tools.json"),
};
// While bots are isolated, `git`, `tailscale`, `t3` and the rest run only from where no bot can change them
guardBinaries({ isolated: () => isolationEnabled(dataRoot), locked: () => lockedOf(isolationPlan(isolationPaths)) });
// (#116) With bots isolated, the gateway's git in a bot's repository runs in a sandbox of that bot's own.
useBotGitSandbox({ isolated: () => isolationEnabled(dataRoot), bwrap: () => helperSandbox() });
/**
 * What the wrapper hides must be there and be no link a bot could swap before a wrapped session starts: a file it
 * could make or swap (`.env`, `profiles.json`, the vault key before first use) would be read here as Kinbot's own.
 */
async function prepareHidden() {
  const linked = linkedSecretError(isolationPlan(isolationPaths));
  if (linked) throw linked;
  await makeHiddenPaths(isolationPaths);
  // Only where nothing is sealed yet: a vault (or a sealed key file) whose key is gone must stay as it is (vault.mts says so
  // when opened).
  if (!existsSync(cfg.vaultFile) && !sealedWithVaultKey()) {
    await loadOrCreateKey(cfg.vaultKeyFile);
    await settleKeysAgain();
  }
}
if (isolatedAtStart) await prepareHidden().catch(holdClosed);
function requireLocalT3() {
  if (remoteOnly) throw Object.assign(new Error("The local engine is disabled in remote-only mode."), { status: 503 });
}
// The local T3's environment id, kept a minute: a thread ref may name this machine by its id.
// And the last one it gave while T3 doesn't answer, so a local bot never looks like it is on another machine (remote-bot-access.mts)
const readLocalEnvironmentId = createLocalEnvironmentId({
  read: async () => {
    const descriptor = await localDescriptor().catch(() => null);
    return typeof descriptor?.environmentId === "string" ? descriptor.environmentId : null;
  },
});
async function localEnvironmentId() {
  return readLocalEnvironmentId();
}
const environmentRouter = createEnvironmentRouter({
  local: { baseUrl: cfg.t3Url, token },
  localId: localEnvironmentId,
  file: routeFiles,
});
async function resolveEnvironment(environmentId: string | null | undefined) {
  if (!environmentId || environmentId === readLocalEnvironmentId.last()) {
    requireLocalT3();
    if (checkProfileT3) await checkProfileT3();
  }
  return environmentRouter(environmentId);
}
const localDescriptor = async () => {
  if (remoteOnly) return null;
  if (checkProfileT3) return checkProfileT3();
  const response = await fetch(cfg.t3Url + "/.well-known/t3/environment", { signal: AbortSignal.timeout(5000) });
  return response.ok ? response.json() : null;
};
const t3Adapter = createT3Adapter({ connect: t3rpc, descriptor: localDescriptor });
const environmentPool = createEnvironmentPool({
  localConnect: t3rpc,
  localDescriptor,
  localId: localEnvironmentId,
  resolveEnvironment,
  gate: (...asked) => botPause.guard(...asked), // (section 54) a paused bot starts nothing on another machine either
});
/** (#289, #316) The owner's notification rules, the zone they are read in, and whether `bot` is muted: what the push and the chat channels both ask. */
async function notifyPolicy(bot?: string | null) {
  const muted =
    !!bot &&
    (await listBots().catch(() => [])).some((candidate) => candidate.slug === bot && candidate.notifications === false);
  const settings = await settingsOrDefaults();
  return {
    rules: readNotifyRules(settings.notify),
    timeZone: settings.timezone?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone,
    muted,
  };
}
const pushStore = createPushStore({
  file: path.join(keysDir, "push.json"),
  beforeWrite: checkKeys,
  mask: (text) => masker.maskNotice(text),
  // (#289) Quiet hours and the owner's choices per kind and per bot. A muted bot's notice goes nowhere; its requests still wait in Needs you.
  policy: async (payload) => {
    const { rules, timeZone, muted } = await notifyPolicy(payload.bot);
    if (muted) return "drop";
    return notifyVerdict(
      { topic: topicOf(payload), expiresAt: payload.expiresAt ?? null },
      rules,
      Date.now(),
      timeZone,
    );
  },
}); // keysDir; (#180) a notification's title and body are masked, a token its caller cut included
const phoneLink = createPhoneLink(); // (#288) the first run's phone step: what this computer can tell about the phone
const phoneRoute = phoneRoutes(
  phoneLink,
  pushStore,
  {
    send,
    readBody: (request) => {
      requireJson(request);
      return readBody(request, 4096);
    },
    isOwner: (request) => pushOwner(request) === null,
  },
  () => ({ title: PRODUCT_NAME, body: tr("push.testPhone") }),
);
/**
 * a new secret on disk, whole or not at all; the caller swaps the one in memory only once it is there. The rename
 * is safe from bots only because the keys' folder is hidden whole: over a file hidden on its own, it would show again.
 */
async function newSecretFile(file: string) {
  const secret = randomBytes(32).toString("hex");
  checkKeys();
  await replaceFile(file, secret, 0o600);
  return secret;
}
/**
 * The secret in `file`, as `newSecretFile` writes it (64 hex digits), or a new one: anything else was cut off, or
 * written there by something other than Kinbot, whose content its writer may know.
 */
async function loadSecret(file: string) {
  const secret = (readIfExists(file) ?? "").trim();
  if (/^[0-9a-f]{64}$/.test(secret)) return secret;
  if (secret)
    console.warn(`[keys] ${file} didn't hold a key Kinbot made; it has a new one, and every device signs in again.`);
  return newSecretFile(file);
}
let sessionSecret = await loadSecret(secretPath);
// The device cookie's own key (routes/auth.mts). A new password or turning isolation on replaces it, and the
// browser that did it gets a new cookie: a cookie minted with the old password, or forged while a bot could read the
// key, stops counting as known.
const deviceSecretPath = path.join(keysDir, "device-secret");
let deviceSecret = await loadSecret(deviceSecretPath);
/**
 * A new password signs everyone out: sessions from before it stop working. browsers count as new at the login
 * cap until they sign in again (the caller gives the browser that asked a new device cookie).
 */
async function rotateSecrets() {
  sessionSecret = await newSecretFile(secretPath); // Memory changes only once the disk has it
  deviceSecret = await newSecretFile(deviceSecretPath);
}
// Bearer for the Bots' tool server: BOT_MCP_TOKEN, or a random one kept next to the vault key.
let botMcpToken = (process.env.BOT_MCP_TOKEN ?? readIfExists(botMcpTokenPath) ?? "").trim();
if (!botMcpToken) {
  botMcpToken = randomBytes(32).toString("hex");
  await fs.mkdir(path.dirname(botMcpTokenPath), { recursive: true });
  await replaceFile(botMcpTokenPath, botMcpToken + "\n", 0o600); // Never through a link
  await settleKeysAgain();
}
/** The computers of the cluster that keep a bot's memory to themselves, as they last said. */
const memoryElsewhere = createMemoryElsewhere({
  file: path.join(appDir, "machines", "memory-elsewhere.json"),
  changed: (slug) => events.emit("memory", { slug, action: "synced" }),
});
const nodeSync = createNodeSync({
  lines: createMemoryLines({
    ledger: {
      snapshot: (...of) => memoryReview.ledger.snapshot(...of),
      join: (...of) => memoryReview.ledger.join(...of),
      arrived: (...of) => memoryReview.ledger.arrived(...of),
    },
    settingsOf: (slug) => memoryReview.settings.get(slug),
  }),
  apart: (slug) => ownMemory.kept(slug),
  // In two parts, only as everybody's conversations read it; one again, without what the bot remembers.
  offer: async (slug, text) => {
    const bot = ownMemory.phase(slug) === "separate" ? await getBot(slug) : null;
    const common = bot && !(await ownPartInFile(bot)) ? renderMemoryBlock(await judgedSnapshot(bot)) : null;
    return forOthers(text, common);
  },
  memoryBlock: async (slug) => {
    const bot = await getBot(slug);
    return bot && !bot.adopted ? renderMemoryBlock(await judgedSnapshot(bot)) : null;
  },
  onApart: (peer, slugs) => memoryElsewhere.heard(peer, slugs),
  botsRoot: cfg.botsRoot,
  appDir,
  vaultFile: cfg.vaultFile,
  vaultKeyFile: cfg.vaultKeyFile,
  sessionSecretFile: secretPath,
  onJoined: async () => {
    sessionSecret = (await fs.readFile(secretPath, "utf8")).trim();
    await settleKeysAgain();
    await vault.reload();
  },
  beforeManifest: () => Promise.all([rooms.flushSnapshot(), projects.flushSnapshot()]),
  applyFile: handleClusterApplied,
});
function syncAfter<Args extends unknown[], Result>(change: (...args: Args) => Promise<Result>) {
  return async (...args: Args) => {
    const result = await change(...args);
    nodeSync.scheduleSync();
    return result;
  };
}

const vaultStore = createVault({ file: cfg.vaultFile, keyFile: cfg.vaultKeyFile, onKeyMade: settleKeysAgain });
// (#67) The mask learns a new or changed password before the call that saved it returns, so the next thing a bot prints is masked.
const maskAfter =
  <A extends unknown[], R>(change: (...args: A) => Promise<R>) =>
  async (...args: A): Promise<R> => {
    const result = await change(...args);
    await refreshMaskKnown({ tokens: false });
    return result;
  };
const vault = {
  ...vaultStore,
  create: maskAfter(syncAfter(vaultStore.create)),
  update: maskAfter(syncAfter(vaultStore.update)),
  settleEarlier: maskAfter(syncAfter(vaultStore.settleEarlier)),
  remove: maskAfter(syncAfter(vaultStore.remove)),
  importItems: maskAfter(syncAfter(vaultStore.importItems)),
  adoptItems: maskAfter(syncAfter(vaultStore.adoptItems)),
  saveLogin: maskAfter(syncAfter(vaultStore.saveLogin)),
};
const cloudTranscription = createCloudTranscription({
  file: path.join(keyPlacesNow.legacyDir, "transcription.json"),
  keyFile: cfg.vaultKeyFile,
});
// (#306) The organizations, in the keys' folder (organizations-live.mts): nothing is checked until the first placing went
// through, nor while there is one organization.
const organizationsLink = linkOrganizations({
  open: () => openOrganizationsStore(keysDir, { beforeWrite: checkKeys }),
  unplaced: async () => {
    const [bots, roomList] = await Promise.all([listBots(), rooms.list()]);
    return { bots, rooms: roomList };
  },
  onOpen: () => events.emit("organizations"), // a page that asked before they could be read asks again
});
// (#306) Whether the organizations can be told apart now; with two or more that can't (the store not open yet, another
// machine's), the Vault and the shared memory fail closed (organizations-guard.mts).
const organizationsView = createOrganizationsGuard({
  store: organizationsLink.store,
  peek: () => peekOrganizations(keysDir),
  marker: organizationsMarkerReader(appDir),
  log: (line) => console.warn(line),
});
/** (#306) The cluster's marker: this machine's organizations, written when they change (or, at the start, when none is there). */
function markOrganizations(onlyIfMissing: boolean) {
  const store = organizationsLink.store();
  if (!store || (onlyIfMissing && store.count() < 2)) return;
  void writeOrganizationsMarker(
    appDir,
    store.list().map((organization) => organization.id),
    { onlyIfMissing },
  )
    .then((wrote) => wrote && nodeSync.scheduleSync())
    .catch((error) => console.warn("[organizations] Couldn't write the cluster's marker:", (error as Error).message));
}
// (#306) Each organization's shared memory (shared-memory-places.mts): the first's is `.botapp/shared-memory.md`, as before.
const sharedMemoryPlaces = createSharedMemoryPlaces({
  appDir,
  store: organizationsLink.store,
  view: organizationsView,
});
isolationPaths.sharedMemoryApart = () => sharedMemoryPlaces.separate();
// (#306) Each Vault item is in one organization; a bot sees only its own's (vault-organizations.mts).
const vaultOrganizations = createVaultOrganizations({
  store: organizationsLink.store,
  view: organizationsView,
  itemIds: async () => (await vaultStore.list()).map((item) => item.id),
  log: (line) => console.warn(line),
});
/** (stage 2.6) The people's live channel, made with the rooms' wiring below; a change of the rooms wakes it. */
const liveRooms: { current: RoomLive | null } = { current: null };
const events = createEventStream({
  onEmit: (event) => {
    if (event === "bots") organizationsLink.placeSoon(); // (#306) a bot made or seen again gets its organization
    if (event === "rooms") liveRooms.current?.poke();
  },
});
// (#306) What each organization connects (organization-connections.mts): its AI accounts, Executor and MCP servers. With one
// organization nothing is limited.
const orgConnections = createConnectionsStore(path.join(keysDir, CONNECTIONS_FILE), { beforeWrite: checkKeys });
const connectionsLink = linkConnections({
  organizations: organizationsLink.store,
  connections: orgConnections,
  keysDir,
  beforeWrite: checkKeys,
  mainExecutor: () => executorConfig,
  t3Settings: {
    read: async () => (await t3rpc()).call("server.getSettings", {}, { timeoutMs: 15_000 }),
    update: async (patch) => (await t3rpc()).call("server.updateSettings", { patch }, { timeoutMs: 15_000 }),
  },
});
/** (#306) The organization a request is for: the tab's (`x-kinbot-organization`), else the one the owner last opened. */
function requestOrganization(req: IncomingMessage): string | null {
  const store = organizationsLink.store();
  if (!store) return null;
  try {
    const asked = req.headers["x-kinbot-organization"];
    return (typeof asked === "string" && store.find(asked)?.id) || store.current()?.id || null;
  } catch {
    return null;
  }
}
/**
 * (#306) What an organization may use, or which organization a bot is in, changed: every bot's project is held to its
 * organization's accounts and servers again, the threads already there are checked again (a turn on another's account
 * stops), Executor's open connections are cut and every bot's tools are written again.
 */
function organizationConnectionsChanged() {
  events.emit("organizations");
  executorProxy.revoke();
  void connectionsLink.syncFallback();
  holdToOrganizations();
  void refreshAllAgentsMd().catch((error) =>
    console.warn("[organizations] Rewriting the bots' tools failed:", error instanceof Error ? error.message : error),
  );
}
/** (#306) Every bot's project held to its organization again, then every thread and routine checked again. */
function holdToOrganizations() {
  void holdAllProjects()
    .then(() => (connectionsLink.layout().ids.length >= 2 ? modelGuard.recheckAll() : undefined))
    .catch((error) =>
      console.warn(
        "[organizations] Holding the bots' projects failed:",
        error instanceof Error ? error.message : error,
      ),
    );
}
/** (#306) The bot whose T3 project this is (on that machine), or null for a project that is no bot's. */
async function botOfProject(projectId: string, environmentId: string | undefined) {
  const localId = await localEnvironmentId().catch(() => null);
  const here = (env: string | null | undefined) => !env || env === "local" || env === localId;
  return (
    (await listBots()).find(
      (bot) =>
        bot.projectId === projectId &&
        (environmentId && !here(environmentId)
          ? (bot.activeEnvironmentId ?? bot.environmentId) === environmentId
          : here(bot.activeEnvironmentId ?? bot.environmentId)),
    ) ?? null
  );
}
/**
 * (#306) The MCP servers a request may touch; null when nothing is limited. The organization is the one of the bot whose
 * project it is (a project route), else the tab's. The servers are those of the machine the request is about
 * (`environmentId`), so a server only another machine's T3 has is limited the same way.
 */
async function mcpScopeFor(
  req: IncomingMessage,
  environmentId?: string,
  projectId?: string,
): Promise<McpOrgScope | null> {
  if (connectionsLink.layout().ids.length < 2) return null;
  const bot = projectId ? await botOfProject(projectId, environmentId) : null;
  const org = bot ? connectionsLink.botOrg(bot.slug) : requestOrganization(req);
  // Fails closed: a machine whose servers can't be read limits the request to none of them.
  const list = await mcpServers()
    .list(environmentId)
    .catch(() => null);
  const allows = serverScope(list, (names) => connectionsLink.serversOfOrg(org, names));
  if (!allows) return null;
  return {
    allows,
    claim: async (name) => {
      const layout = connectionsLink.layout();
      if (!org || org === layout.ids[0]) return;
      const choice = orgConnections.read().organizations[org]?.mcp;
      if (choice && "shared" in choice) return;
      await orgConnections.setChoice(layout, org, "mcp", { ids: [...(choice?.ids ?? []), name] });
    },
    holdAll: () => holdAllProjects({ environmentId: environmentId ?? "local", strict: true }),
    changed: (changedProject) => {
      if (!changedProject) return organizationConnectionsChanged();
      // One project's switch changed: that project is held to its bot's organization again, now.
      void botOfProject(changedProject, environmentId).then((owner) =>
        owner && !owner.adopted && owner.projectId
          ? holdToOrganization(owner.slug, owner.activeEnvironmentId ?? owner.environmentId, owner.projectId)
          : undefined,
      );
    },
  };
}
// (#67) a secret a bot prints never reaches the chat, the audit or the log as text. The ids of the marks come from a key derived
// from the vault key, so a mark kept in the audit still means the same Vault value after a restart.
// kept in the keys' folder, so replacing the vault key doesn't change every mark (it is what the vault key gave until now).
const maskKey = await stableMaskKey({
  file: maskKeyPath,
  vaultKeyFile: cfg.vaultKeyFile,
  beforeWrite: checkKeys,
}).catch((error) => {
  console.warn("[mask] Couldn't keep the marks' key:", error instanceof Error ? error.message : error);
  return undefined;
});
const masker = createMasker({ key: maskKey });
let maskRunning = false;
for (const level of ["log", "info", "warn", "error", "debug"] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) =>
    original(
      ...args.map((arg) => {
        if (typeof arg === "string") return masker.mask(arg);
        const text =
          arg instanceof Error
            ? (arg.stack ?? arg.message)
            : arg && typeof arg === "object"
              ? inspect(arg, { depth: 4 })
              : null;
        if (text === null) return arg;
        const masked = masker.mask(text);
        return masked === text ? arg : masked;
      }),
    );
}
// (stage 4) The organizations' action log, in the keys' folder, and what writes to it (action-log-wire.mts).
const actionLog = createActionLog({
  keysDir,
  person: (id) => {
    const user = account?.store.user(id);
    return user ? { name: user.name, color: user.color } : null;
  },
  owner: () => {
    const owner = account?.store.owner();
    return { id: owner?.id ?? null, name: owner?.name ?? "" };
  },
  botName: (slug) => botNames.get(slug) ?? null,
  roleName: (orgId, id) => peopleWire?.people.store.roleNameOf(orgId, id) ?? null, // where a deleted role's people went
  mask: masker.mask,
  beforeWrite: checkKeys,
});
installActionLog(actionLog);
const actionLogWire = createActionLogWire({
  principal: gatePrincipalOf,
  botOrg: (slug) => organizationsLink.store()?.botOrganization(slug) ?? null,
  roomOrg: (id) => organizationsLink.store()?.roomOrganization(id) ?? null,
  vaultItemOrg: (id) => organizationsLink.store()?.vaultItemOrganization(id) ?? null,
  currentOrg: () => organizationsLink.store()?.current()?.id ?? null,
  bots: () => listBots(),
  rooms: () => rooms.list(),
  privateChatOf: async (threadId) => {
    const chat = ((await privateChatsRef.current?.list()) ?? []).find((one) =>
      [...one.members, ...one.formerMembers].some((member) => member.threadId === threadId),
    );
    const mark = chat?.privateChat;
    return chat ? { slug: mark?.slug ?? "", orgId: mark?.orgId ?? "" } : null; // a private chat, even unmarked, is never a room's
  },
  threadBot: async (threadId) => (await findThreadOwner(threadId))?.bot.slug ?? null,
  waitingKind: async (environmentId, threadId, requestId) => {
    const threads = (await shellThreads(false, environmentId ?? "local")) as ApprovalShellThread[];
    const request = threads.find((thread) => thread.id === threadId)?.pendingRuntimeRequest;
    return request?.id === requestId && typeof request.kind === "string" ? request.kind : null;
  },
  routine: (taskId) => routineTasks.find((task) => task.id === taskId) as { projectId: string } | undefined,
  // (custom roles) The owner changing what a routine does makes it theirs; a new name or the switch alone doesn't.
  ownerRoutine: (action, id, asked) => {
    const now = routineTasks.find((task) => task.id === id) as Record<string, unknown> | undefined;
    const changes = changesRoutine(asked, now);
    return () =>
      void routineAuthors
        .ownerDid(action, id, changes)
        .catch((error) => console.error("routine authors:", (error as Error).message));
  },
});
/** (custom roles) An app of the organization's got an account to work with, or lost one. */
const noteApp = (req: IncomingMessage, app: { id: string; name: string }, connected: boolean) =>
  actionLogWire.note(req, requestOrganization(req), {
    kind: connected ? "connection.connected" : "connection.disconnected",
    subject: { id: app.id, name: app.name },
    details: { connection: "app" },
  });
/** (custom roles) What a person, not the owner, wrote or set on what every conversation of a bot uses. */
const personMarks = createPersonMarks({ file: path.join(appDir, "person-marks.json"), alone: onlyOwner });
/** Whose the words of a bot being made are, before they are there: the owner's, or whoever's an import says. */
async function bornWith(slug: string, { name, label }: { name?: string; label?: string }, writers?: BotWriters) {
  await personMarks.made(`bot:${slug}:name`, name ?? "", writers?.name ?? null);
  await personMarks.made(`bot:${slug}:label`, label ?? "", writers?.label ?? null);
}
const writersOfBot = ({ slug, name, label }: Pick<Bot, "slug" | "name" | "label">): BotWriters => ({
  name: personMarks.writer(`bot:${slug}:name`, name),
  label: personMarks.writer(`bot:${slug}:label`, label ?? ""),
});
/** (custom roles) What somebody changed of a bot, in its organization's log. */
function noteBot(
  req: IncomingMessage,
  slug: string,
  kind: "bot.level" | "bot.rules",
  details: { access?: LogAccess } = {},
) {
  actionLogWire.note(req, organizationsLink.store()?.botOrganization(slug), {
    kind,
    details: { bot: botNames.get(slug) ?? slug, ...details },
  });
}
// (#175) SQLite follows a link at its files' names: while bots are isolated, none is opened through one.
if (isolatedAtStart) await unlinkedDatabase(path.join(appDir, "kinbot.db"), { fix: databaseLinkFix }).catch(holdClosed);
const db = createDatabase(path.join(appDir, "kinbot.db"), { auditMask: masker });
db.migrateFromJson(appDir);
function recordAudit(entry: AuditInput) {
  try {
    db.recordAudit(entry);
  } catch (error) {
    console.error("audit log", (error as Error).message);
  }
}
const sandbox = sandboxConfig();
// The Projects board, shared by the user and every Bot. APP_URL makes the links Bots share absolute.
const projectsFile = path.join(appDir, "projects.json");
const projects = createProjects({ file: projectsFile, db, onChange: nodeSync.scheduleSync });
const roomOutsiders = (room: { id: string; parentId?: string | null }, members: ReadonlyArray<{ slug: string }>) =>
  organizationsLink.roomProblem(room, members);
// Rooms: a named conversation with several Bots. Each member answers in its own T3 room thread.
const rooms = createRooms({
  file: path.join(appDir, "rooms.json"),
  onChange: () => {
    events.emit("rooms");
    nodeSync.scheduleSync();
    void organizationsLink
      .placeRooms((match) => rooms.find(match))
      .catch((error) => console.warn("[organizations]", (error as Error).message));
  },
  db,
  // (#306) every member is in the room's organization (with one organization, always)
  checkMembers: roomOutsiders,
  homeOf: (room) => organizationsLink.roomHome(room),
});
/**
 * (stage 3) Every conversation of the bots that is a room's or a person's private chat: what decides which threads are a bot's own
 * (its level, its approvals, its tools, its evidence). The rooms' list, never this one, is what lists, searches and serves rooms.
 */
const privateChatsRef: { current: ReturnType<typeof createPrivateChats> | null } = { current: null };
async function threadRooms() {
  return [...(await rooms.list()), ...((await privateChatsRef.current?.list()) ?? [])];
}
const threadRoomsStore = {
  list: () => threadRooms(),
  // The level a member's thread was put at is kept on its own record: a room's, or a private chat's.
  setMember: (roomId: string, slug: string, patch: { runtimeMode: string }) =>
    PRIVATE_CHAT_ID.test(roomId) && privateChatsRef.current
      ? privateChatsRef.current.store.setMember(roomId, slug, patch)
      : rooms.setMember(roomId, slug, patch),
};
const launchDefaults = async () => {
  const settings = await settingsOrDefaults();
  return {
    runtimeMode: globalRuntimeMode(settings),
    model: settings.defaultModel ?? undefined,
    leftBy: async (threadId: string) => (await reserve.standIn({ threadId }))?.from ?? null, // (#423)
  };
};
const {
  botsByEnvironment,
  shellThreads,
  usageRoutines,
  environmentForRoomPayload,
  previewProjection,
  botWorkOn,
  keepBotThreadsActive,
  settleBotThreads,
} = createBotEnvironments({
  pool: environmentPool,
  listBots: () => listBots(),
  rooms: threadRoomsStore,
  localEnvironmentId,
  remoteOnly,
  settleEnabled: async () => (await settingsOrDefaults()).beta.settleBotThreads,
});
/** The room engine and routes share one adapter over the multi-environment T3 pool. */
const roomRpc = {
  call: async (tag: string, payload: object) => {
    const envId = await environmentForRoomPayload(payload as Record<string, unknown>);
    return environmentPool.call(envId, tag, payload);
  },
  dispatch: async (command: object) => {
    const envId = await environmentForRoomPayload(command as Record<string, unknown>);
    return environmentPool.dispatch(envId, command);
  },
};
// a discussion is a child room; its own state (title, resolved, follow level, joins) is one file next to the rooms.
const roomDiscussions = createRoomDiscussions({
  rooms,
  root: appDir,
  file: path.join(appDir, "room-discussions.json"),
  onChange: () => events.emit("rooms"),
  log: (line) => console.log(line),
  hasPending: (room) => roomHasPending(roomRpc, room),
});
// (#125) The room router. Its setup is sealed with the vault's key in the keys' folder, which the isolation wrapper hides whole.
const routerStore = createRouterStore({
  file: path.join(keysDir, "router.json"),
  keyFile: cfg.vaultKeyFile,
  beforeWrite: checkKeys,
});
// (#75) The optional OpenAI-compatible transcription service. Sealed with the vault's key in the keys' folder, like the router's.
const voiceService = createVoiceService({
  file: path.join(keysDir, "voice-service.json"),
  keyFile: cfg.vaultKeyFile,
  beforeWrite: checkKeys,
});
// (#74) The Telegram channel's setup: its bot token sealed with the vault's key, in the keys' folder like the voice service's.
const telegramConfig = createTelegramConfig({
  file: path.join(keysDir, "telegram.json"),
  keyFile: cfg.vaultKeyFile,
  beforeWrite: checkKeys,
});
// (#74) The WhatsApp channel's linked-device session, sealed with the vault's key in the keys' folder too.
const whatsappConfig = createWhatsAppConfig({
  file: path.join(keysDir, "whatsapp.json"),
  keyFile: cfg.vaultKeyFile,
  beforeWrite: checkKeys,
});
// (stage 3) Team spend limits, asked before a person's turn runs (rooms, the bots' routine tools, private chats). `orgSpend` is made
// below, once the usage ledger and the people are; a request reaches these only after it exists.
const teamSpend = {
  check: (attribution: Parameters<typeof orgSpend.gate.check>[0]) => orgSpend.gate.check(attribution),
  live: (...args: Parameters<typeof orgSpend.gate.live>) => orgSpend.gate.live(...args),
  orgOf: (roomId: string) => organizationsLink.store()?.roomOrganization(roomId) ?? null,
};
// (section 54) Pausing a whole bot: every way of starting its work asks this first.
const {
  pause: botPause,
  pageGate,
  ...pauseLinks
} = createBotPauseWire({
  file: path.join(appDir, "bot-pauses.json"),
  gone: (slug) => botGone(cfg.botsRoot, slug),
  owner: {
    bots: () => listBots(),
    rooms: () => threadRooms(),
    threadsOn: (machine) => shellThreads(false, machine ?? "local"),
    tasksOn: async (machine) => (await usageRoutines(machine ?? "local")) as unknown as PauseTask[],
    taskOwner: async (task, bots) =>
      routineOwner(task, bots as Bot[], await routinePrefs.get(task.id).catch(() => null)),
    environmentOf: (slug) => environmentOfBot(slug),
  },
  call: (machine, tag, payload) => environmentPool.call(machine, tag, payload),
  dispatch: (machine, command) => environmentPool.dispatch(machine, command),
  withThreadAccess: (slug, threadId, send) => accessReconciler.withThreadAccess(slug, threadId, send),
  engineOf: (roomId) => (PRIVATE_CHAT_ID.test(roomId) ? privateEngine : roomEngine),
  runTask: (id) => runRoutine(id),
  // One that ended meanwhile stays off, and isn't asked about again.
  mayResume: async (id) =>
    (await routineEnds.holds(id)) ? "never" : routineAuthors.mayRun(id) && (await spendGuard.mayRun(id)).ok,
  endOf: (id) => routineEnds.endOf(id),
  before: (threadId) => reserve.beforeKept(threadId),
  owing: (threadId) => reserve.owing(threadId),
  zone: async () => routineZoneNow ?? (await spendToday()).zone,
  locale: () => ownerLocale(),
  t: (key, params) => tr(key, params),
  onChange: () => {
    events.emit("bot-pauses");
    void reserve.botsBack().catch((error) => console.error("[reserve]", (error as Error).message));
  },
  log: (line) => console.log(line),
});
/** Whether nothing holds a routine: its bot's pause, a spend limit, or its own end. */
const routineFree = async (id: string) =>
  (await botPause.mayRun(id)) && (await spendGuard.mayRun(id)).ok && !(await routineEnds.holds(id));
const runRoutine = async (id: string) =>
  routineTriggers.has(id) ? routineTriggers.runNow(id) : t3Adapter.call("scheduledTasks.runNow", { id });
// (section 54) When a routine ends: T3 runs it for ever, so Kinbot counts and switches it off.
const routineEnds = createRoutineEnds({
  file: path.join(appDir, "routine-ends.json"),
  zone: () => routineZoneNow,
  setEnabled: (id, enabled) => t3Adapter.call("scheduledTasks.setEnabled", { id, enabled }),
  free: async (id) => routineAuthors.mayRun(id) && (await botPause.mayRun(id)) && (await spendGuard.mayRun(id)).ok,
  runTask: async (id) => {
    await routineAuthors.start(id, null); // the owner pressed it
    return runRoutine(id);
  },
  told: async (task, end) => {
    const bot = await routineOwnerOf(routineTasks.find((one) => one.id === task.id) ?? ({ id: task.id } as never));
    await pushStore.send({
      title: tr(end.phase === "over" ? "end.push.over" : "end.push.failed", { title: task.title }),
      body: tr(end.phase === "over" ? "end.push.overBody" : "end.push.failedBody", { count: end.done }),
      tag: `routine-end:${task.id}`,
      url: `/?page=routines&routine=${encodeURIComponent(task.id)}`,
      kind: end.phase === "over" ? ("finished" as const) : ("failed" as const),
      ...(bot ? await botIdentity(bot) : {}),
      timestamp: Date.now(),
    });
  },
  onChange: () => events.emit("routine-health"),
  log: (line) => console.log(line),
});
const routineEndRoutes = createRoutineEndRoutes({
  ends: routineEnds,
  known: (id) => routineTasks.some((task) => task.id === id && task.schedule?.type !== "once"),
  send,
  readBody,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
});
const roomRouter = createRoomRouter({ store: routerStore, log: (line) => console.log(line) });
/** The room's requests and who hears them: made with the people (below), after the engine that pushes through it. */
let roomRequests: ReturnType<typeof createRoomRequests>;
/** (stage 3) The private chats' requests (what an admin is told: an approval, never the chat). Made below, with the chats. */
let privateRequests: ReturnType<typeof createRoomRequests> | null = null;
/** (stage 3) The admins' switches for private chats and for who approves in a room; read by the rooms' requests too. */
const privateRules = createPrivateChatRules({
  file: path.join(appDir, "private-chat-rules.json"),
  onChange: ({ rooms: ids }) => {
    for (const id of ids) liveRooms.current?.poke(id); // a card open on a room's request follows the switch
    liveRooms.current?.poke();
  },
});
/** The bots' names as they last were (`listBots`), for what can't wait to read them. */
const botNames = new Map<string, string>();
/** (stage 2.11) Why a bot can't run for a person in a room (`shareBlockers`); a bot that can't be read can't. */
async function botGuestBlockers(slug: string): Promise<string[]> {
  const bot = await getBot(slug).catch(() => null);
  return bot ? blockersOf(bot) : ["not-checked"];
}
/** The same of a bot already read: whoever holds the bots' queue can't ask for one. */
const blockersOf = async (bot: Bot) =>
  shareBlockers(shareFacts(bot), { platform: process.platform, isolated: await isolatedBot(bot) });
/** The people who may read a room now, the server owner not among them; null when that can't be told. */
async function roomReaders(room: { id: string; parentId?: string | null }) {
  const org = organizationsLink.store()?.roomOrganization(room.parentId ?? room.id);
  if (!org || !peopleWire) return null;
  return peopleWire.people.store
    .roster(org)
    .filter((row) => [room.id, room.parentId].some((id) => id && can(row, "rooms.read", id)))
    .map(({ personId, role }) => ({ personId, name: "", serverOwner: false, role }));
}
/** Nobody else ever had an account here. An account is never deleted, only taken out of an organization; none at all is only believed where there never was one. */
function onlyOwner() {
  const accounts = account?.store.users().length;
  return accounts === 1 || (accounts === 0 && !existsSync(hadAccountFile));
}
/**
 * With bots isolated, a message to a conversation people read or write waits until its session holds the bot's instructions read-only
 * (`people-lock.mts`): one that was already open may be from before they joined.
 */
const ownerConversations = createOwnerConversations(isolationPlan(isolationPaths).ownerConversations, onlyOwner);
const withInstructionsHeld = () => process.platform === "linux" && isolationEnabled(dataRoot) && !onlyOwner();
async function whoseConversations(slug: string, threadIds: readonly string[]) {
  const whose = await lateWork.whoseAre(slug, threadIds);
  // What the list last said of one nobody can tell about now stays.
  await ownerConversations.tell(whose);
  return whose;
}
const whoseConversation = async (slug: string, threadId: string) =>
  (await whoseConversations(slug, [threadId])).get(threadId);
const withThreadAccess: WithThreadAccess = (slug, threadId, send) =>
  accessReconciler.withThreadAccess(slug, threadId, async (mode) => {
    const environmentId = withInstructionsHeld() ? (await getBot(slug))?.activeEnvironmentId : null;
    const here = !environmentId || environmentId === "local" || environmentId === readLocalEnvironmentId.last();
    if (withInstructionsHeld() && here) {
      // One T3 couldn't answer for is asked about again: as people's, it would lose what its session has running.
      let whose = await whoseConversation(slug, threadId);
      if (whose === "unknown") whose = await whoseConversation(slug, threadId);
      // The wrapper keeps the memory out of a session that opens before this is done.
      if (whose !== "owner")
        await ownMemoryWire
          .ensure(slug)
          .catch((error: Error) => console.warn(`[memory] ${slug}'s isn't in two parts yet: ${error.message}`));
      if (whose !== "owner") await botSessions.settle(slug, threadId, whose !== "people");
    }
    return send(mode);
  });
// What a session has mounted is written over, never replaced: a rename would undo the mount in every session that is open.
writeOver(
  createWriteOver({
    which: (file) =>
      withInstructionsHeld() &&
      ["AGENTS.md", CONTEXT_SNAPSHOT_FILE].includes(
        path.relative(path.resolve(cfg.botsRoot), file).split(path.sep).slice(1).join(path.sep),
      ),
    keep: savesDir,
  }),
);
/** (custom roles) Who wrote a room's own words, where it wasn't the server's owner. */
const roomWriters = (room: Room) =>
  Object.fromEntries(
    (["name", "description", "guidance"] as const).map((what) => [
      what,
      personMarks.writer(`room:${room.id}:${what}`, room[what] ?? ""),
    ]),
  );
const botIsHere = async (slug: string) => {
  const bot = await getBot(slug);
  return !!bot && !isRemoteBot(bot, await localEnvironmentId().catch(() => null));
};
/** (beta) The project folder a room's bots work in together. */
const roomFolders = createRoomFolders({
  rooms,
  enabled: async () => (await settingsOrDefaults()).beta.roomFolder,
  isolated: () => isolationEnabled(dataRoot),
  alone: async (room) => onlyOwner() || (await roomReaders(room))?.length === 0,
  refuse: folderRefusal,
  here: botIsHere,
  modelOf: async (slug) => (await getBot(slug))?.model ?? (await settingsOrDefaults()).defaultModel,
  projectOf: async (slug) => (await getBot(slug))?.projectId ?? null,
  rpc: t3rpc,
  exclusive: (change) => isolation.exclusive(change),
  made: holdToOrganizations,
  forget: (id) => isolation.forget(id),
  threads: async () =>
    (await Promise.all([t3Adapter.getShellSnapshot(), t3Adapter.getShellSnapshot(true)])).flatMap(
      (shell) => (shell.threads ?? []) as Awaited<ReturnType<Parameters<typeof createRoomFolders>[0]["threads"]>>,
    ),
  tasks: async () => (await usageRoutines("local")) as unknown as BoundTask[],
  startsFresh: async () => (await localDescriptor())?.capabilities?.freshContext === true,
  log: (line) => console.warn(line),
});
/** The copies of the Claude accounts no room uses any more go. One that a conversation is still busy on goes the next time. */
const tidyRoomFolders = () =>
  void isolation
    .exclusive(roomFolders.tidy)
    .catch((error: Error) => console.warn("[rooms] Couldn't look at the rooms' folders:", error.message));
if (!remoteOnly) {
  setTimeout(tidyRoomFolders, 20_000).unref();
  setInterval(tidyRoomFolders, 5 * 60_000).unref();
}
const roomEngine = createRoomEngine({
  spoke: (threadId) => void roomWork.look(threadId),
  stopWork: (room) => roomWork.stopAll(room),
  looser: (slug, threadId) => accessReconciler.looser(slug, threadId),
  folders: roomFolders,
  writersOf: roomWriters,
  ownerOnly: async (room) => onlyOwner() || (await roomReaders(room))?.length === 0,
  router: roomRouter,
  mayRun: (room) => roomOutsiders(room, room.members), // (#306) and again on run: a room an older version wrote might hold anyone
  // (stage 4) and that whoever wrote it may still talk there: a role taken away while the message waited stops it, as said in the room
  mayStart: async (room, turn) => {
    const org = organizationsLink.store()?.roomOrganization(room.id) ?? null;
    const rights = (personId: string) => (org ? (peopleWire?.people.store.rights(personId, org) ?? null) : null);
    return authorMayPost(turn, room, rights)
      ? null
      : { why: "its author can't write there any more", skipped: "no-access" };
  },
  // (stage 2.11) A person's message runs only the bots that can be shared with people; the server owner's own run them all.
  guestBlockers: botGuestBlockers,
  startsOver: {
    needs: (...of) => startsOver.needs(...of),
    can: () => startsOver.can(),
    done: (...of) => startsOver.done(...of),
  },
  spend: teamSpend, // (stage 3) a person's message runs no bot past a limit
  paused: pauseLinks.inRoom,
  goOn: (...stopped) => reserve.goOn(...stopped), // (#423)
  carry: (threadId) => reserve.carry(threadId),
  rooms,
  rpc: roomRpc,
  bots: async () => new Map((await listBots()).filter((bot) => !bot.adopted).map((bot) => [bot.slug, bot])),
  defaults: launchDefaults,
  // One push per turn. It carries the room, so the device that has that room open is skipped the
  // same way a device looking at a Bot's conversation is.
  notify: followNotify(roomDiscussions, async ({ speaker, author, ask, ...payload }) => {
    // a muted discussion only reaches the user when it waits for them
    // A room has no avatar of its own: the Bot that is waiting or spoke last is its face here.
    const bot = speaker ? await getBot(speaker).catch(() => null) : null;
    await pushStore.send(
      {
        ...payload,
        ...(payload.kind === "finished" ? { topic: "botTalk" as const } : {}), // (#289) a room's reply is the bots' conversation
        tag: payload.tag ?? payload.url, // a room's request has its own tag, so its "resolved" can close it
        ...(await roomIdentity(bot)),
        timestamp: Date.now(),
      },
      // (stage 2.8) Who hears it: the person whose message it was, or whom a request falls to; the server owner as before.
      {
        audience: roomRequests.pushAudience({
          roomId: payload.room,
          kind: payload.kind,
          author: author ?? null,
          ...(ask ? { ask } : {}),
          parentId: (await rooms.get(payload.room).catch(() => null))?.parentId ?? null, // (stage 4) a discussion's channel
        }),
      },
    );
  }),
  log: (line) => console.log(line),
  withAccess: withThreadAccess, // a member thread has its bot's level acknowledged, then the message goes, in one turn of the bot's queue
  userName: async () => (await settingsOrDefaults().catch(() => null))?.userName, // a bot that @mentions the person speaks to them even in a chat between bots
});
/** The commands the rooms' bots leave running, and their coming back when one ends. */
const roomWork = createRoomWork({
  rooms,
  rpc: roomRpc,
  engine: {
    takeBack: () => roomEngine.takeBack(),
    async wake(roomId, woken) {
      await roomDiscussions.reopenFor(roomId).catch((error: Error) => console.warn("[rooms]", error.message));
      await roomEngine.wake(roomId, woken);
    },
  },
  here: botIsHere,
  mask: (text) => masker.mask(text),
  log: (line) => console.log(line),
});
const roomWorkRoutes = createRoomWorkRoutes({
  work: roomWork,
  engine: roomEngine,
  send,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  log: (line) => console.log(line),
});
setInterval(() => void roomWork.sweep(), 60_000).unref();
// Opening a discussion (the user's "New discussion" and the bots' room_discussion_open) and its routes.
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
  projection: (threadId) =>
    withTimeout(roomRpc.call("orchestration.getThreadProjection", { threadId }), 15000, "T3 timed out"),
  guestBlockers: botGuestBlockers, // (stage 2.11) a person's turn opens a discussion only with bots that can work for them
  guestMayAdd: (author, slug, channel) => guestMayAdd(author.personId, slug, channel.id),
  // (stage 3, security) never while a private chat of the bot runs: the call can't be told apart from that chat's
  privateRunning: async (slug) =>
    ((await privateChatsRef.current?.list()) ?? []).some(
      (chat) => chat.privateChat?.slug === slug && chat.turns.some((turn) => turn.status === "running"),
    ),
  workingFor: async (auth) => peopleOf(await turnsOf(auth)),
  log: (line) => console.log(line),
});
const appUrl = (process.env.APP_URL ?? "").replace(/\/$/, "");
// a run whose time passed without T3 running it is found from T3's timestamps when the gateway starts, and pushed (#58)
let notifyMissed:
  ((task: Parameters<ReturnType<typeof createPushNotifier>["missed"]>[0], slot: string) => Promise<void>) | null = null;
// (#71) Kinbot's own record of the model each routine was given, and the guard that keeps it where T3 drops it
const routineModelPins = createPinStore({ file: path.join(appDir, "routine-models.json") });
const modelGuard = createModelGuard({
  pins: routineModelPins,
  ownsProject: async (projectId) => {
    const bot = (await listBots()).find((candidate) => candidate.projectId === projectId);
    return bot ? { slug: bot.slug, adopted: !!bot.adopted, mainThreadId: bot.mainThreadId ?? null } : null;
  },
  catalog: async () => {
    const config = await t3Config();
    return { providers: config?.providers ?? [], preferences: config?.settings?.providerModelPreferences ?? {} };
  },
  dispatch: async (command) => (await t3rpc()).dispatch(command, { timeoutMs: 15_000 }),
  upsert: async (input) => (await t3rpc()).call("scheduledTasks.upsert", input, { timeoutMs: 15_000 }),
  projection: async (threadId) =>
    (await t3rpc()).call("orchestration.getThreadProjection", { threadId }, { timeoutMs: 15_000 }),
  log: (line) => console.log(line),
  orgInstances: (slug, instances) => connectionsLink.instancesFor(slug, instances), // (#306) only its organization's accounts
  orgsLimited: () => connectionsLink.layout().ids.length >= 2,
  standIn: (id) => reserve.standIn(id), // (#423) a conversation on its reserve model is where it should be
});
// (#423) The reserve model: a bot goes on in another model while its AI plan is running out, and comes back by itself.
const reserveStore = createReserveStore({ dir: appDir, log: (line) => console.log(line) });
// Read before anybody is answered: what is written as Kinbot starts goes after what was said before it (`owing`).
await reserveStore.state().catch((error) => console.error("[reserve]", (error as Error).message));
const reserveMeter = createReserveMeter({
  file: path.join(appDir, "reserve-meter.json"),
  day: () => dayIn(Intl.DateTimeFormat().resolvedOptions().timeZone, Date.now()),
  stream: async (threadId, onFrame) =>
    (await t3rpc()).stream("orchestration.subscribeThread", { threadId }, (item) => onFrame(item)),
  onUse: () => reserveSpent(),
  log: (line) => console.log(line),
});
/** The limit is looked at as soon as something was used, one look at a time. */
let reserveLook: Promise<void> | null = null;
function reserveSpent() {
  reserveLook ??= new Promise((resolve) => setTimeout(resolve, 250))
    .then(() => {
      reserveLook = null;
      return reserve.watch();
    })
    .catch((error) => console.error("[reserve]", (error as Error).message));
}
const reserve = createReserve({
  store: reserveStore,
  providers: async () => (await t3Config())?.providers ?? [],
  refreshLimits: async (instanceId) =>
    (await t3rpc()).call("server.refreshProviders", { instanceId, limitsOnly: true }, { timeoutMs: 30_000 }),
  ownerOf: async (projectId) => {
    const bot = (await listBots()).find((candidate) => candidate.projectId === projectId);
    return bot ? { slug: bot.slug, adopted: !!bot.adopted, mainThreadId: bot.mainThreadId ?? null } : null;
  },
  verdict: (slug, selection) => modelGuard.verdictFor(slug, selection),
  covered: () => isolatedInstances(dataRoot),
  withPeople: async (slug, threadId) => (await whoseConversation(slug, threadId)) !== "owner",
  startsOver: (slug, threadId) => startsOver.needs(slug, threadId), // what a room or a chat may not hear never goes on in it
  dispatch: async (command) => (await t3rpc()).dispatch(command, { timeoutMs: 15_000 }),
  projection: async (threadId) =>
    (await t3rpc()).call("orchestration.getThreadProjection", { threadId }, { timeoutMs: 15_000 }),
  whole: async (threadId) => threadToTell(await t3rpc(), threadId),
  turnItem: async (threadId, itemId) => {
    const seen = await (await t3rpc()).call("orchestration.getTurnItem", { threadId, itemId }, { timeoutMs: 10_000 });
    return seen?.item ?? null;
  },
  undone: (slug, ...what) => fineAccess.undone(slug, ...what),
  modelNow: async (threadId) =>
    parseModelSelection(
      (
        await (
          await t3rpc()
        ).call("orchestration.getThreadProjection", { threadId, fields: ["runs"] }, { timeoutMs: 10_000 })
      )?.thread?.modelSelection,
    ),
  withAccess: (slug, threadId, send) => withThreadAccess(slug, threadId, send),
  paused: async (slug) => !!(await botPause.paused(slug)),
  setTaskModel: (taskId, model) => modelGuard.setTaskModel(taskId, model),
  pins: {
    get: async (taskId) => (await routineModelPins.get())[taskId]?.modelSelection ?? null,
    hold: (taskId, model) => routineModelPins.hold(taskId, model),
    adopted: async (taskId) => (await routineModelPins.get())[taskId]?.by !== "app",
    release: (taskId, model) => routineModelPins.release(taskId, model),
  },
  meter: reserveMeter,
  paidUse: async (instanceId, model, price) => {
    const { zone, day } = await spendToday();
    const ids = await reserve.recentOn(instanceId);
    const metered = await reserveMeter.on(instanceId);
    const running = await Promise.all(
      ids.map(async (id) => {
        const projection = await spendProjection(id).catch((error) => {
          if (metered.some((turn) => turn.key.startsWith(`${id}:`))) return null; // the meter has what it used
          throw error;
        });
        return {
          finished: turnsFromProjection(projection as Parameters<typeof turnsFromProjection>[0], {
            bot: "-",
            timeZone: zone,
          }),
          live: reserveLiveTurns(projection as LiveProjection),
        };
      }),
    );
    return paidUseOf({
      entries: await usagePass.ledger.entries(),
      running,
      metered,
      prices: await spendPrices(),
      ...(price ? { price } : {}),
      instanceId,
      model,
      today: day,
    });
  },
  usd: async (choice) => (choice.limit ? toUsd(choice.limit, await planRate.get()) : 0),
  inRoom: async (threadId) =>
    (await threadRooms()).some((room) => room.members.some((member) => member.threadId === threadId)),
  hidden: async (threadId) =>
    ((await privateChatsRef.current?.list()) ?? []).some((chat) =>
      chat.members.some((member) => member.threadId === threadId),
    ),
  personsRoutine: (taskId) => routineAuthors.authorOf(taskId) !== null,
  quiet,
  changed: () => events.emit("reserve", {}),
  log: (line) => console.log(line),
});
// (#292) The results of routine runs nobody has opened, for Home's "To read". The chat keeps the history.
const toRead = createToRead({
  file: path.join(appDir, "to-read.json"),
  mask: masker.maskValue,
  onChange: () => events.emit("to-read", {}),
});
const keepResult = resultKeeper({
  bots: () => listBots(),
  record: (taskId) => routinePrefs.get(taskId),
  store: toRead,
});
// (#307) The dashboard: cards pinned from chats, each kept fresh by a routine of its bot's that draws it again.
const dashboard = createDashboard({
  file: path.join(appDir, "dashboard.json"),
  mask: masker.maskValue,
  defaultTab: () => tr("dash.firstTab"),
  onChange: () => events.emit("dashboard", {}),
  log: (line) => console.log(line),
  routines: {
    async save(card, timeOfDay) {
      const bot = await getBot(card.bot);
      if (!bot) throw new Error(tr("dash.noBot"));
      if (bot.environmentId && bot.environmentId !== "local") throw new Error(tr("dash.remoteBot"));
      const settings = await settingsOrDefaults();
      const existing = card.routine ? routineTasks.find((task) => task.id === card.routine!.taskId) : undefined;
      const response = (await (
        await t3rpc()
      ).call(
        "scheduledTasks.upsert",
        {
          ...(existing ? { id: existing.id, requireExisting: true } : {}),
          commandId: randomUUID(),
          title: tr("dash.routineTitle", { title: card.title }),
          prompt: refreshPrompt(card),
          enabled: true,
          schedule: { type: "fixed_time", timeOfDay },
          projectId: bot.projectId,
          // A conversation of its own, a fresh session each run: a refresh never reads or grows the bot's chat.
          threadId: existing?.threadId ?? null,
          threadMode: "fresh_session",
          workspaceStrategy: { type: "root" },
          modelSelection: await modelGuard.launchModelOf(bot.slug, bot.model ?? settings.defaultModel), // (#306)
          runtimeMode: runtimeModeFor(bot, settings),
          interactionMode: "default",
          createdBy: "user",
          creationSource: "web",
        },
        { timeoutMs: 15_000 },
      )) as { task?: { id?: unknown } } | null;
      const id = response?.task?.id;
      if (typeof id !== "string") throw new Error(tr("dash.noRoutine"));
      // Whose routine it is, for sure; and a card that updated is no news to be told about.
      await routinePrefs.set(id, { bot: bot.slug, alerts: { finished: false } }).catch(() => {});
      await actionLogWire.cardRoutine(bot.slug, existing ? "changed" : "created", null).catch(() => {});
      return id;
    },
    setEnabled: async (id, enabled) => {
      await (await t3rpc()).call("scheduledTasks.setEnabled", { id, enabled }, { timeoutMs: 15_000 });
      const bot = (await routinePrefs.get(id).catch(() => null))?.bot;
      await actionLogWire.cardRoutine(bot, "changed", enabled).catch(() => {});
    },
    remove: async (id) => {
      const bot = (await routinePrefs.get(id).catch(() => null))?.bot;
      await (await t3rpc()).call("scheduledTasks.delete", { id }, { timeoutMs: 15_000 });
      await actionLogWire.cardRoutine(bot, "deleted", null).catch(() => {});
    },
    runNow: async (id) => {
      await reserve.beforeRoutine(id); // (#423)
      await (await t3rpc()).call("scheduledTasks.runNow", { id }, { timeoutMs: 15_000 });
    },
  },
});
// (#296, #299) A routine's check before its run, why a run was missed, and keeping the computer awake near routines.
const awakeJournal = createAwakeJournal({ file: path.join(appDir, "awake-journal.json"), log: (l) => console.log(l) });
const keepAwake = createKeepAwake({
  file: path.join(appDir, "keep-awake.json"),
  why: () => tr("gate.inhibitWhy"),
  // The fixture's: a computer that can be kept awake, with nothing really held (the developer's own computer sleeps as usual).
  dry: process.env.KINBOT_KEEP_AWAKE_DRY === "1",
});
let routineZoneNow: string | null = null;
let routineTasks: Parameters<typeof routineGate.noticeTasks>[0] = [];
/** Whether T3 sent the list yet: until then, none in it is no word on there being none. */
let routinesListed = false;
const routineOwnerOf = async (task: (typeof routineTasks)[number]) => {
  const found = routineOwner(task, await listBots(), await routinePrefs.get(task.id).catch(() => null));
  return found && found !== "ambiguous" ? found : null;
};
const routineGate = createRoutineGate({
  file: path.join(appDir, "routine-checks.json"),
  rpc: t3rpc,
  owner: async (task) => {
    const bot = await routineOwnerOf(task);
    return bot ? { slug: bot.slug, dir: bot.workspaceRoot } : null;
  },
  run: (input) =>
    runCheck({ ...input, sandbox: { isolated: () => isolationEnabled(dataRoot), sandbox: () => helperSandbox() } }),
  journal: awakeJournal,
  keepAwake,
  onChange: () => events.emit("routine-health"),
  log: (line) => console.log(line),
});
// (custom roles) Whose each routine is, and what a person started that is still going: a bot's tools ask before each call.
const botProject = async (slug: string) => (await getBot(slug))?.projectId ?? null;
/** The private chats' conversations, each with the person whose it is. */
const privateThreads = async () =>
  new Map(
    ((await privateChatsRef.current?.list()) ?? []).flatMap((chat) =>
      [...chat.members, ...chat.formerMembers].flatMap(({ threadId }) =>
        threadId && chat.privateChat ? [[threadId, chat.privateChat.personId] as const] : [],
      ),
    ),
  );
const routineAuthors = createRoutineAuthors({
  privateThreads,
  file: path.join(appDir, "routine-authors.json"),
  rights: (personId, slug) => botRights(personId, slug),
  orgOf: (slug) => organizationsLink.store()?.botOrganization(slug) ?? null,
  tasks: () => routineTasks,
  freshTasks: async () => listScheduledTasks(await t3rpc()),
  projectOf: botProject,
  setEnabled: (id, enabled) => t3Adapter.call("scheduledTasks.setEnabled", { id, enabled }),
  // At the start, before the organizations and the people are open, nobody holds anything: that isn't having left.
  ready: () => organizationsLink.store() !== null && Boolean(peopleWire),
  onMissed: (task, at) => {
    void dashboard.noticeMissed(task.id, at).catch(() => {});
    const { title } = task as { title?: string };
    void notifyMissed?.({ ...task, title: title ?? "A routine" } as Parameters<typeof notifyMissed>[0], at).catch(
      (error: Error) => console.error("push: missed run", error.message),
    );
  },
  mayResume: routineFree,
  stopRuns: async (ids) => {
    const projects = new Set(routineTasks.filter((task) => ids.has(task.id)).map((task) => String(task.projectId)));
    const client = await t3rpc();
    for (const run of await lateWork.runsOf(ids, projects))
      await client
        .dispatch({ commandId: randomUUID(), type: "run.interrupt", ...run })
        .catch((error: Error) => console.error("routine authors: couldn't stop a run:", error.message));
  },
  onChange: () => {
    events.emit("routine-health");
    sweepSoon();
  },
});
/** A routine changed hands: a conversation of the owner's may be a person's now (`peopleLock`, made below). */
let sweepSoon = () => {};
const leftThreads = createLeftThreads(path.join(appDir, "left-threads.json"), (line) => console.warn(line));
/** Writes them down with the machine each is on, while the room is there to say it, and has them deleted. */
async function keepLeft(threads: LeftThread[]) {
  if (!threads.length) return;
  const all = await listBots().catch(() => []);
  const machineOf = (slug: string) => {
    const bot = all.find((one) => one.slug === slug);
    return bot && (bot.activeEnvironmentId ?? bot.environmentId ?? "local");
  };
  await leftThreads.add(threads.map((one) => ({ ...one, machine: machineOf(one.slug) })));
  leftCleanup.soon();
}
const leftCleanup = createLeftCleanup({
  left: leftThreads,
  machines: async () => [...new Set([...(remoteOnly ? [] : ["local"]), ...(await botsByEnvironment()).keys()])],
  threads: async (machine) => {
    const [now, archived] = await Promise.all([
      shellThreads(false, machine),
      environmentPool.call<{ threads?: FoundThread[] }>(machine, "orchestration.getArchivedShellSnapshot", {}),
    ]);
    return [...(now as FoundThread[]), ...(archived?.threads ?? [])];
  },
  projection: (machine, threadId) =>
    readWhole<LateProjection>(
      (id) =>
        withTimeout(
          environmentPool.call(machine, "orchestration.getThreadProjection", { threadId: id }),
          15_000,
          "T3 timed out",
        ),
      (id) => wholeThread({ stream: (...asked) => environmentPool.stream(machine, ...asked) }, id),
    )(threadId),
  rooms: async () => {
    if (!privateChatsRef.current) throw new Error("the private chats aren't open yet");
    const all = (await threadRooms()).flatMap((room) => [...room.members, ...room.formerMembers]);
    return new Set(all.flatMap(({ threadId }) => (threadId ? [threadId] : [])));
  },
  bots: async () =>
    new Set(
      [...(await listBots()), ...(await archivedBotIdentities(path.join(appDir, "trash")))].flatMap(
        ({ mainThreadId }) => (mainThreadId ? [mainThreadId] : []),
      ),
    ),
  routines: async (machine) => (await usageRoutines(machine)).map((task) => task.threadId),
  moveRoutines: (threads, personal) => roomRoutines.moveOut(threads, { personal }),
  dispatch: (machine, command) => environmentPool.dispatch(machine, { commandId: randomUUID(), ...command }),
});
/** What T3 gives of a conversation when asked: the newest of it only. Whose it is, or what it holds, is never decided by this alone. */
const threadWindow = async (threadId: string) =>
  (await t3rpc()).call("orchestration.getThreadProjection", { threadId }, { timeoutMs: 15_000 });
const {
  all: wholeConversation,
  picked: savesIn,
  writtenIn,
} = createWholeThreads({
  window: threadWindow,
  whole: async (threadId) => wholeThread(await t3rpc(), threadId, 60_000),
  alone: onlyOwner,
  pick: isSaving,
});
const lateWork = createLateWork({
  left: leftThreads,
  mainOf: async (slug) => (await getBot(slug))?.mainThreadId ?? null,
  rooms: () => threadRooms(),
  routines: routineAuthors,
  checking: () => routineGate.checking(),
  threads: async () => ((await t3Adapter.getShellSnapshot()).threads ?? []) as LateThread[],
  projectOf: botProject,
  projection: threadWindow,
  whole: wholeConversation,
  writtenIn,
  readers: roomReaders,
  roleOf: (personId, slug) => botRights(personId, slug)?.role ?? null,
  onlyOwner,
});
/**
 * The people's turns a call to the bots' own server is for, asked once for each request (`McpAuth` is one's own): what it may do, what it
 * reaches and whose what it writes is are decided for the same people.
 */
const askedTurns = new WeakMap<McpAuth, Promise<GuestTurn[]>>();
function turnsOf(auth: McpAuth): Promise<GuestTurn[]> {
  const asked = askedTurns.get(auth) ?? guestToolGuard.working(auth.botSlug);
  askedTurns.set(auth, asked);
  return asked;
}
/** The person a bot's tool call is for, null for the server owner's. Throws when that can't be told, or is more than one person. */
function callingPerson(slug: string, turns: readonly GuestTurn[]) {
  const people = peopleOf(turns);
  if (people.length > 1) throw new Error("more than one person is being answered");
  if (!people[0]) return null;
  if (!people[0].personId) throw new Error("who is being answered can't be told");
  const author = routineAuthors.author(people[0].personId, people[0].name, slug);
  if (!author) throw new Error("the bot is in no organization");
  return author;
}
// Routines that start when something happens: T3 has them as webhook routines, and this calls them.
const watchedRoom = async (room: Room): Promise<WatchedRoom> => {
  return {
    id: room.id,
    name: room.name,
    people: 1 + ((await roomReaders(room))?.length ?? 0),
    members: room.members.filter((member) => member.status !== "unavailable"),
    last: lastWritten(room.turns),
  };
};
const chatWords = createChatWords({
  shell: () => t3Adapter.getShellSnapshot(),
  projection: async (threadId) =>
    (await t3rpc()).call("orchestration.getThreadProjection", { threadId }, { timeoutMs: 15_000 }),
});
const routineTriggers = createRoutineTriggers({
  file: path.join(appDir, "routine-triggers.json"),
  room: async (id) => {
    const room = await rooms.get(id);
    return room ? watchedRoom(room) : null;
  },
  rooms: async () => Promise.all((await rooms.list()).filter((room) => !room.parentId).map(watchedRoom)),
  chat: async (slug) => {
    const threadId = (await getBot(slug))?.mainThreadId ?? null;
    return { threadId, last: threadId ? await chatWords(threadId) : null };
  },
  said: async (roomId, since) => clipLines(await roomEngine.saidSince(roomId, since)),
  roomThread: (roomId, slug) => roomEngine.threadOf(roomId, slug),
  quiet: async (slug, text) => quiet(text, onCodex((await getBot(slug))?.model)),
  knowsBot: async (slug) => (await getBot(slug)) !== null,
  freshTasks: async () => (await listScheduledTasks(await t3rpc())) as unknown as TriggerTask[],
  upsert: async (task) => (await t3rpc()).call("scheduledTasks.upsert", task, { timeoutMs: 15_000 }),
  call: async (task, slug, body) => {
    const hook = task.webhook?.path;
    if (typeof hook !== "string" || !hook.startsWith("/")) throw new Error("T3 gave the routine no address");
    const send = async () => {
      const answer = await fetch(cfg.t3Url + hook, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
      await answer.body?.cancel();
      return { status: answer.status, outcome: answer.headers.get("x-t3-hook-outcome") };
    };
    // The bot's level on that conversation, and its instructions held, as before any message of Kinbot's.
    return task.threadId ? withThreadAccess(slug, task.threadId, send) : send();
  },
  mayRun: async (id) => {
    if (!routineAuthors.mayRun(id) || !(await routineFree(id))) return false;
    await reserve.beforeRoutine(id); // (#423) it starts right after this
    return true;
  },
  owned: (id) => routineAuthors.ownerDid("upsert", id, true),
  author: (id) => routineAuthors.authorOf(id),
  mayRead: async (personId, roomId) => {
    const readers = await roomReaders({ id: roomId });
    if (!readers) throw new Error("who may read the room can't be told");
    return readers.some((reader) => reader.personId === personId);
  },
  publish: async (roomId, { slug, taskId, title, runId, at }) => {
    await rooms.appendTurn(roomId, {
      id: randomUUID(),
      at,
      text: "",
      mentions: [],
      replyTo: null,
      status: "done",
      fromKey: title,
      routine: { taskId },
      runs: [{ slug, runId, replyRunId: runId, status: "replied", at: new Date().toISOString() }],
    });
    events.emit("rooms");
  },
  watch: createAppWatch({
    executor: (slug) => {
      const { profile } = connectionsLink.executorFor(slug);
      if (!profile || !connectorBots.executorFor(slug)) return null;
      const client = createExecutorClient(profile);
      return {
        key: `${profile.apiUrl} ${profile.organization}`,
        apps: () => client.apps(),
        tools: (id) => client.tools(id),
      };
    },
    // By itself: a tool that asks a person first can't be used every five minutes.
    mayRead: async (slug, app, tool) => {
      if (neverSendsFile(await approvalRules.get(slug))) return "no";
      const found = await fineAccess.access.check(slug, app, tool);
      if (!found.ok) return found.why === "unreadable" ? "no" : "unknown";
      return found.level === "yes" ? "yes" : "no";
    },
    request: (slug, init) => executorProxy.request(slug, { ...init, asBot: false }), // Kinbot looks, not the bot
  }),
  mayUseApps: (personId, slug) => can(botRights(personId, slug), "org.connectors"),
  mask: (text) => masker.maskValue(text),
  onChange: () => events.emit("routine-health"),
  log: (line) => console.log(line),
});
/** An app was connected or a bot's access to one changed: a routine that waits for that looks again now. */
function appsChanged(slug?: string) {
  void routineTriggers.changed(slug).catch((error: Error) => console.error("routine triggers:", error.message));
}
const routineCheckTools = {
  tools: ROUTINE_CHECK_TOOLS,
  call: createRoutineCheckTools({
    gate: routineGate,
    wrote: async (taskId, slug, auth) =>
      routineAuthors.changed(taskId, callingPerson(slug, await turnsOf(auth ?? { botSlug: slug }))),
    tasks: () => routineTasks,
    ownerOf: async (task) => (await routineOwnerOf(task))?.slug ?? null,
    log: (line) => console.log(line),
  }),
  instructions:
    "A routine that only matters when something is new can run a small check first (routine_check_* tools): with nothing new, no model runs and nobody is told.",
};
const routineHistoryRoutes = createRoutineHistoryRoutes({
  rpc: t3rpc,
  file: path.join(appDir, "routine-history.json"),
  db,
  mask: masker.maskValue, // (#180) a run's result, as the routine's history shows it
  extraRows: (taskId) => routineGate.rows(taskId),
  annotate: (row, task) => routineTriggers.annotate(routineGate.annotate(row, task)),
  onLink: (up) => awakeJournal.link(up),
  onTasks: (tasks, zone) => {
    routineTasks = tasks;
    routinesListed = true;
    routineZoneNow = zone ?? null;
    routineGate.noticeTasks(tasks, zone);
    routineTriggers.noticeTasks(tasks as TriggerTask[]);
    void routineAuthors.enforce();
    botPause.noticeTasks(tasks as PauseTask[]);
    routineEnds.noticeTasks(tasks as EndTask[]);
    keepAwake.noticeTasks(tasks);
    void dashboard.noticeTasks(tasks).catch(() => {});
    reserve.noticeTasks(tasks);
    return modelGuard.noticeTasks(tasks);
  },
  onMissed: (row, task) => {
    void dashboard.noticeMissed(task.id, row.at).catch(() => {});
    void notifyMissed?.({ ...task, title: task.title ?? "A routine" }, row.at).catch((error: Error) =>
      console.error("push: missed run", error.message),
    );
  },
  onChange: () => events.emit("routine-health"),
  onRun: (run) => void routineEnds.noticeRun(run),
  // A dashboard card's refresh is the card itself, not a result to read on Home.
  onEnded: (run) =>
    void routineTriggers.ended(run).catch((error: Error) => console.error("routine triggers:", error.message)),
  onResult: (result, task) => {
    void routineTriggers
      .answered(result)
      .catch((error: Error) => console.error("routine triggers: couldn't show an answer", error.message));
    void dashboard
      .owns(task.id)
      .then((own) => (own ? false : keepResult(result, task)))
      .catch((error) => console.error("to-read: couldn't keep a result", (error as Error).message));
  },
});
const routinePrefs = createRoutinePrefs({ file: path.join(appDir, "routine-alerts.json") });
const routineAlertRoutes = createRoutineAlertRoutes({
  store: routinePrefs,
  botExists: async (slug) => (await getBot(slug)) !== null,
  readBody,
});
const threadMeta = createThreadMeta({ file: path.join(appDir, "thread-meta.json") });
const threadPreviews = createThreadPreviews({
  projection: previewProjection,
  nameFor: async () => {
    const names = new Map((await listBots()).map((bot) => [bot.mainThreadId, bot.name]));
    return (threadId) => names.get(threadId) ?? null;
  },
  roomThreads: async () => new Set(roomThreadIds(await threadRooms())),
  mask: masker.maskValue,
  hold: masker.holdTail, // (#179) a reply still streaming is held like on the socket
});

function readIfExists(p: string): string | null {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
}

// ---------- auth ----------
const COOKIE = "bot_session";
function sign(value: string) {
  return createHmac("sha256", sessionSecret).update(value).digest("hex");
}
function signDevice(value: string) {
  return createHmac("sha256", deviceSecret).update(value).digest("hex");
}
function makeSession() {
  const exp = Date.now() + 30 * 24 * 3600 * 1000;
  const v = `v1.${exp}`;
  return `${v}.${sign(v)}`;
}
/** (#245) The key a page keeps for a session from before accounts: derived from it, so nothing is stored. */
const pageKeyOf = (raw: string) => sign(`page-key.${raw}`);
/** A session from before accounts, with its page's key (or a read ticket): the cookie alone, copied by another port, isn't one. */
function keyedSession(req: IncomingMessage, raw: string | undefined) {
  return (
    validSession(raw) &&
    showsSecondSecret(req, {
      keyHashes: () => [hashPageKey(pageKeyOf(raw!))],
      ticketSecret: sessionSecret,
    })
  );
}
/** A read ticket for this request's session, only when it showed the key (a ticket never makes another). */
async function pageTicket(req: IncomingMessage): Promise<PageTicket | null> {
  if (account?.status() === "ready") return account.ticket(req);
  const raw = cookies(req)[COOKIE];
  if (!validSession(raw) || !safeEqual(presentedKey(req), pageKeyOf(raw!))) return null;
  return mintTicket(sessionSecret, hashPageKey(pageKeyOf(raw!)));
}
/** The password the app asked for before there was an account: whether this browser's session cookie is one of its. */
function validSession(raw: string | undefined) {
  if (!raw) return false;
  const i = raw.lastIndexOf(".");
  const v = raw.slice(0, i),
    sig = raw.slice(i + 1);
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

/** A browser that signed in, with the account or with the password from before it. */
const hasSession = (req: IncomingMessage) =>
  account?.status() === "none" ? keyedSession(req, cookies(req)[COOKIE]) : Boolean(account?.who(req));

// Requests that came through Cloudflare Access with a valid token for an allowed email skip the password.
const accessEmails = (process.env.CF_ACCESS_EMAILS ?? "")
  .split(",")
  .map((e) => e.trim().toLowerCase())
  .filter(Boolean);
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
const selfUpdating = installedRuntime() && process.env.KINBOT_SERVICE === "1";
let twinState: TwinState = "absent"; // (#245) the other address `localhost` means (loopback-twin.mts)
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
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(port, "127.0.0.1", resolve);
  });
  keepServing(listener, (line) => console.warn(`[tailnet] ${line}`));
  tailnetServer = listener;
  exposure.tailnetPort = port;
  console.log(`tailnet listener on 127.0.0.1:${port}`);
}
async function closeTailnet() {
  const listener = tailnetServer,
    port = exposure.tailnetPort;
  tailnetServer = null;
  exposure.tailnetPort = 0;
  if (!listener) return;
  // closeAllConnections leaves upgraded sockets alone, and close() waits for them.
  dropUpgraded((socket) => socket.localPort === port);
  await new Promise<void>((resolve) => {
    listener.close(() => resolve());
    listener.closeAllConnections?.();
  });
}
const tailscale = createTailscale();
const privateMemoryFile = path.join(appDir, "private-chat-memory.json");
const accessStore = createAccessStore(path.join(keysDir, "access.json"), { beforeWrite: checkKeys }); // keysDir
const remoteAccess = createRemoteAccess({
  store: accessStore,
  closed: () => account?.status() !== "none", // an account (or waiting for one) closes the app better than a password
  home: dataRoot,
  localPort: cfg.port,
  urlFile: path.join(appDir, "tunnel-url"),
  exposure,
  envPassword: cfg.password,
  envTailnet,
  openTailnet,
  closeTailnet,
  tailscale,
});
const cloudflareAccess = verifyAccess
  ? { emails: accessEmails, url: exposure.landingOnly ? null : remoteAppOrigin(appUrl) }
  : null;
const accessStatus = async () => ({
  ...(await remoteAccess.status()),
  cloudflareAccess,
  landingOnly: exposure.landingOnly,
  localOnly: secondaryProfile,
});
let updating: { version: string; startedAt: number } | null = null;
/**
 * Settings → Updates, and the automatic update: hand the update to `kinbot update`, which swaps versions
 * and restarts this service. The automatic update passes the `target` it decided on, and `onExit` to hear
 * about an updater that ended while this gateway still runs (macOS: on Linux systemd-run returns at once).
 */
async function startSelfUpdate({
  target,
  onExit,
}: { target?: string; onExit?: (version: string, code: number | null) => void } = {}) {
  if (!selfUpdating) {
    throw Object.assign(
      new Error(
        `This copy can't update itself. Install ${PRODUCT_NAME} with the installer and run it as a service, or update it with \`git pull\` and \`bun run setup\`.`,
      ),
      { status: 409 },
    );
  }
  const { updateAvailable, latest, error } = target
    ? { updateAvailable: true, latest: { version: target } }
    : await checkUpdates({ force: true });
  if (error) throw Object.assign(new Error(error), { status: 502 });
  if (!updateAvailable) return { started: false, version };
  // An available update always names its release.
  if (updating) return { started: true, version: latest!.version };
  const child = startUpdater(latest!.version, { preview: channelFor(version) === "preview" });
  updating = { version: latest!.version, startedAt: Date.now() };
  child.on("exit", (code) => {
    updating = null;
    if (process.platform !== "linux") onExit?.(latest!.version, code);
  });
  child.on("error", () => {
    updating = null; // it never started
    onExit?.(latest!.version, null);
  });
  return { started: true, version: latest!.version };
}

// Stuck-thread notices for this machine's active threads, read once a minute (see watchdog.mts).
const watchdogNotices = new Map<string, WatchdogSignal>();
const stuckAfterMs = stuckQuietMs(process.env.KINBOT_STUCK_MINUTES, QUIET_MS); // How long a run may be silent (#57)
let watchdogScanning = false;
// What the scan found is also said to the person, once, off-screen (a push), and closed when it clears (#57).
const stuckReporter = createStuckReporter<PushThread>(
  { stuck: (thread, signal) => pushNotifier.stuck(thread, signal) },
  { file: path.join(appDir, "stuck-notified.json"), log: (line) => console.error(line) },
); // a restart does not tell again about what is still stuck
async function scanWatchdog() {
  if (watchdogScanning || remoteOnly) return;
  watchdogScanning = true;
  // Threads this scan could not read (T3 timed out): a blip is not "no longer stuck".
  const unread = new Set<string>();
  let shells = new Map<string, PushThread>();
  let scanned = false;
  try {
    const threads = await shellThreads(false);
    const active = threads.filter(
      (thread) =>
        !thread.archivedAt &&
        (thread.pendingRuntimeRequest ||
          ["running", "waiting", "starting", "preparing"].includes(thread.activityRunStatus ?? thread.status)),
    );
    shells = new Map(threads.map((thread) => [thread.id, thread as PushThread]));
    scanned = true;
    const ids = new Set(active.map((thread) => thread.id));
    for (const id of watchdogNotices.keys()) if (!ids.has(id)) watchdogNotices.delete(id);
    for (const thread of active) {
      try {
        const client = await withTimeout(t3rpc(), 10_000, "T3 timed out");
        const projection = await withTimeout(
          client.call("orchestration.getThreadProjection", { threadId: thread.id }),
          15_000,
          "T3 timed out",
        );
        const notice = detectStuckThread(
          projection as Parameters<typeof detectStuckThread>[0],
          Date.now(),
          stuckAfterMs,
        );
        if (notice) watchdogNotices.set(thread.id, notice);
        else watchdogNotices.delete(thread.id);
      } catch {
        watchdogNotices.delete(thread.id);
        unread.add(thread.id);
      }
    }
  } catch {
    watchdogNotices.clear();
  } finally {
    watchdogScanning = false;
  }
  // A list T3 would not give says nothing about any thread: no notice is said or closed on it.
  if (scanned) await stuckReporter(watchdogNotices, shells, unread);
}
setTimeout(() => void scanWatchdog(), 5_000).unref();
setInterval(() => void scanWatchdog(), 60_000).unref();

/** The Bot threads a restart would interrupt, from one look at T3's thread list. */
async function busyThreads() {
  return busyBotThreads(await shellThreads(), await listBots());
}
// T3's server config names its version; the guarded update asks for it before and after a switch.
const t3Config = async () => {
  const config = await withTimeout(
    (await withTimeout(t3rpc(), 10_000, "T3 timed out")).call("server.getConfig", {}),
    10_000,
    "T3 timed out",
  );
  // An account with a room's folder is the same account: it is listed once, under its own name.
  return Array.isArray(config?.providers)
    ? { ...config, providers: config.providers.filter((one: any) => !isFolderCopy(one?.instanceId)) }
    : config;
};
const t3Version = async (): Promise<string | null> => {
  const served = (await t3Config())?.environment?.serverVersion;
  return typeof served === "string" ? served : null;
};
const readiness = () =>
  checkReadiness({
    version,
    t3Config,
    threads: () => withTimeout(shellThreads(), 12_000, "T3 timed out"),
    bots: listBots,
  });
const updateLog = updateLogger(dataRoot, { print: null });
/** The guarded update's last run; a file that can't be trusted is said (once) in gateway.log and update.log, and ignored. */
const ignoredRun = (line: string) => {
  console.error(line);
  updateLog(line);
};
const lastRun = () => readRun(dataRoot, ignoredRun);
const autoUpdate = createAutoUpdater({
  store: autoUpdateStore,
  // Its lines go to gateway.log and, with the updater's own, to logs/update.log.
  version,
  isBusy: busyThreads,
  installed: versionInstalled(runtimePaths(dataRoot).versions),
  log: (line) => {
    console.log(line);
    updateLog(line);
  },
  outcome: lastRun,
  t3Version, // Why an update didn't stay, and when a release held back for T3 Code is worth another look
  install: async (target) => {
    await startSelfUpdate({
      target,
      onExit: (v, code) => void autoUpdate.failed(v, new Error(`the updater exited (${code}) without switching`)),
    });
  },
});
/**
 * An update whose updater died (killed, rebooted) is finished by a new one: the version that worked before the switch
 * when it is still there, since it is the one that can be trusted to put things right. It looks once a minute and at start.
 */
let resumingUpdate = false;
function resumeStuckUpdate() {
  if (!selfUpdating || resumingUpdate) return;
  const child = startResume({ home: dataRoot, version, start: startUpdater, log: ignoredRun });
  if (!child) return;
  resumingUpdate = true;
  for (const over of ["exit", "error"])
    child.on(over, () => {
      resumingUpdate = false;
    });
}
// Settings → Usage stats: off until the user says yes. One ping a day at most, from here, never the browser.
const telemetry = createTelemetry({
  file: path.join(appDir, "telemetry.json"),
  collect: collectUsageStats,
  log: (line) => console.log(line),
});
/** This install's numbers for a usage-stats ping. Anything T3 can't answer is left out rather than failing the ping. */
async function collectUsageStats({ since, until }: { since: number; until: number }): Promise<PayloadInput> {
  const [settings, bots, auto] = await Promise.all([settingsOrDefaults(), listBots(), autoUpdate.status()]);
  const projectIds = new Set<string | null | undefined>(bots.map((bot) => bot.projectId).filter(Boolean));
  const mainThreads = new Set<string | null | undefined>(bots.map((bot) => bot.mainThreadId).filter(Boolean));
  const quietly = <T,>(promise: Promise<T>): Promise<T | null> => promise.catch(() => null);
  const [config, tasks, threads] = await Promise.all([
    quietly(
      withTimeout(t3rpc(), 10000, "T3 timed out").then((client) =>
        withTimeout(client.call("server.getConfig", {}), 15000, "T3 timed out"),
      ),
    ),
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
    for (const thread of botThreads(recent, await usageBotRoster(bots, tasks, rooms)).slice(0, 200)) {
      if (Date.now() > deadline) break;
      const projection = await quietly(
        withTimeout(t3rpc(), 10000, "T3 timed out").then((client) =>
          withTimeout(client.call("orchestration.getThreadProjection", { threadId: thread.id }), 15000, "T3 timed out"),
        ),
      );
      if (projection) projections.push(projection);
    }
    const usage = aggregateTurnUsage(projections as Parameters<typeof aggregateTurnUsage>[0], { since, until });
    if (usage.seen || versionAtLeast(t3code, MIN_T3_FOR_TOKENS)) tokens = usage.models;
  }
  return {
    installId: (await telemetry.status()).installId,
    kinbot: version,
    t3code,
    node: process.versions.node,
    os: process.platform,
    arch: process.arch,
    bots: bots.length,
    routines: routines?.length ?? null,
    features: {
      projects: settings.beta.projects,
      autoUpdate: auto.auto,
      freshSessionRoutines: routines?.some((task) => task.threadMode === "fresh_session") ?? false,
    },
    tokens,
  };
}

// Settings › Usage: Bot token usage from a small ledger (counts only, mode 0600) that reads Bot thread
// projections every 15 minutes, and T3's per-account totals read on demand. Nothing here may fail a pass.
const usagePass = createUsagePass({
  file: path.join(appDir, "usage", "ledger.json"),
  botsByEnvironment,
  shellThreads,
  usageRoutines,
  rooms: threadRoomsStore,
  timeZone: async () =>
    (await settingsOrDefaults()).timezone?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone,
  projection: (env, threadId) => environmentPool.call(env, "orchestration.getThreadProjection", { threadId }),
});
setTimeout(() => void usagePass.refresh(), 30_000).unref();
setInterval(() => void usagePass.refresh(), 15 * 60_000).unref();
const passwordRequired = async () =>
  account?.status() !== "none" || Boolean(cfg.password) || (await remoteAccess.hasPassword());
async function passwordMatches(password: string) {
  if (account?.status() !== "none") return false; // the account's password is checked by its own routes
  if (cfg.password) return safeEqual(password, cfg.password);
  return remoteAccess.verify(password);
}
const publicPortClosed = (req: IncomingMessage) => exposure.landingOnly && !onTailnet(req, exposure);
// Kinbot's rule, moved into `requestAuthed` (server/isolation-control.mts), which closes the open setup and
// the bare Tailscale header while bots are isolated.
async function signedInBefore(req: IncomingMessage) {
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
    session: () => keyedSession(req, jar[COOKIE]),
  });
}
/** Whoever is in on an install with no account: the owner, whose name nobody asked yet. */
const OPEN_OWNER: Person = { id: "owner", name: "", email: "", color: null, role: "owner" };
/**
 * (#240) Who a request is, or null. With an account, only its session says so, on this computer too (bots run here);
 * Tailscale and Cloudflare stay outside doors. Without one, the rules from before.
 */
async function who(req: IncomingMessage): Promise<Person | null> {
  const status = account?.status();
  if (status === "ready")
    return onTailnet(req, exposure) && !tailnetUserAllowed(req, exposure) ? null : account!.who(req);
  return status === "none" && (await signedInBefore(req)) ? OPEN_OWNER : null;
}
const authed = async (req: IncomingMessage) => (await who(req)) !== null;
/** What a request that isn't in is told. */
const refusedEntry = () =>
  account?.status() === "ready"
    ? accountRefusal("signed-out")
    : account?.status() === "setup"
      ? accountRefusal("not-set-up")
      : account
        ? { error: "login required" }
        : accountRefusal("account-unreadable");
/**
 * With an account, the app password from before becomes one nobody knows. An older Kinbot doesn't know accounts, and with
 * this it asks for a password instead of opening. `kinbot password` of that older version sets a new one.
 */
async function lockAppPassword() {
  await accessStore.update({ password: await lockedPassword() });
  account!.store.setMeta("app-password", "locked");
  await replaceFile(hadAccountFile, "This Kinbot's account is in ~/.config/kinbot/keys.\n");
}
// The file can't always be read at the start: nothing is written over it then, and this is tried again.
await keepTrying(
  async () => {
    if (await accessStore.repair())
      console.warn(
        `[access] ${PRODUCT_NAME} is locked: set a password with \`kinbot password\`, or sign in to your account`,
      );
    // A stop between making the account and this, or an older version that took it off.
    if (
      account?.status() === "ready" &&
      (account.store.meta("app-password") !== "locked" ||
        !existsSync(hadAccountFile) ||
        !(await accessStore.read()).password)
    )
      await lockAppPassword();
  },
  (error) => console.warn("[access] The app password couldn't be looked at:", saidToOwner(error)),
);

// ---------- helpers ----------
function send(res: ServerResponse, status: number, body: unknown, headers: OutgoingHttpHeaders = {}) {
  if (status >= 400 && body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string")
    body = { ...body, ...localizedError((body as { error: string }).error) };
  const isJson = typeof body !== "string" && !Buffer.isBuffer(body);
  res.writeHead(status, {
    "content-type": isJson ? "application/json" : "text/plain",
    "x-content-type-options": "nosniff",
    ...headers,
  });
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
      ...(fallback ? { "x-kinbot-fallback": "drawn" } : {}),
    });
  } catch (error) {
    if ((error as HttpError).status === 404 || (error as NodeJS.ErrnoException).code === "ENOENT")
      return send(res, 404, { error: "not found" });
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
  if (!/^application\/json\b/i.test(String(req.headers["content-type"] ?? "")))
    throw Object.assign(new Error("content-type must be application/json"), { status: 415 });
}
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
function slugify(name: string) {
  // never a leading or trailing "-" (SLUG_RE wants a letter or digit first; "-x" made a folder the registry then refused).
  return (
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^\w\s-]/g, "")
      .trim()
      .replace(/[\s_]+/g, "-")
      .replace(/-+/g, "-")
      .slice(0, 48)
      .replace(/^-+|-+$/g, "") || "bot"
  );
}
// The JSON on disk, as it was written; callers read the fields they need.
async function readJson<T>(p: string, fallback: T): Promise<any> {
  try {
    return JSON.parse(await fs.readFile(p, "utf8"));
  } catch {
    return fallback;
  }
}
async function writeJson(p: string, data: unknown) {
  await fs.mkdir(path.dirname(p), { recursive: true });
  await replaceFile(p, JSON.stringify(data, null, 2) + "\n"); // Never through a link a bot put at a fixed name
}

// ---------- bots & settings ----------
const DEFAULT_SETTINGS = {
  userName: "",
  language: "auto", // "auto" follows what the browser says (detectedLanguage); the owner can pick English or Portuguese
  detectedLanguage: "",
  theme: "dark",
  palette: DEFAULT_PALETTE, // Was AMOLED, pure black
  paletteVersion: PALETTE_VERSION, // Every save carries the marker, so a later AMOLED choice sticks (palette.mts)
  accent: "bot",
  themeId: "", // One of your own themes (themes/<id>.json), or "" for the preset in `palette` (#118)
  corners: "soft", // Sharp, Soft or Round, for every device
  messageSides: "split", // Your messages on the right and the bots' on the left, or everyone's on one side ("left", "right")
  font: "geist", // Geist, Inter or the system font
  uiScale: 100, // Interface size as a zoom: 90, 100, 110 or 125
  timezone: "",
  autoReview: true,
  // whether bots may make helper bots: always, ask (the default) or never. Only the owner's settings route writes it.
  helperBots: DEFAULT_HELPER_BOTS_MODE,
  // Requests relayed from the user's other chats and Bots carry their permission (see chat-permissions.mts).
  chatPermissions: true,
  rules: { alwaysAsk: [], allowWithoutAsking: [] },
  sections: [],
  defaultModel: null,
  avatarDrawingModel: null,
  beta: BETA_DEFAULTS,
  codingWork: null,
  desktop: null,
  // The web app's one-time "Star Kinbot on GitHub" reminder, once starred or closed.
  starReminderDismissed: false,
  // The newest version whose "What's new" the owner has read, for every device; the first start sets the baseline (whats-new.mts).
  whatsNewSeen: null as string | null,
  // (#289) Settings › Notifications: quiet hours and the choice per kind (shared/notify-rules.mts reads it leniently).
  notify: DEFAULT_NOTIFY_RULES,
  // (#302) Settings › Appearance › Link previews: off, the gateway fetches no page for a reply's links.
  linkPreviews: true,
};
const settingsPath = path.join(appDir, "settings.json");
async function readSavedSettings(): Promise<SavedSettings | undefined> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(settingsPath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed as SavedSettings;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(
      `${PRODUCT_NAME} couldn't read ${settingsPath}, so it won't save over it. Fix or remove that file, then try again.`,
      { cause: error },
    );
  }
}
// Settings → Beta: decide the Projects board's default once, before anything reads the settings.
// An unreadable settings.json is left alone rather than replaced.
{
  let saved: SavedSettings | undefined;
  let readable = true;
  try {
    saved = await readSavedSettings();
  } catch (error) {
    readable = false;
    console.error("settings: leaving unreadable settings.json untouched", error);
  }
  const settled = readable ? await settleBetaDefaults(saved, { projectsFile }) : null;
  if (settled) await writeJson(settingsPath, settled);
  // The palette moves from AMOLED to Kinbot's once (palette.mts)
  const moved = readable ? settlePalette(settled ?? saved) : null;
  if (moved) await writeJson(settingsPath, moved);
  // The "What's new" baseline: a fresh install shows nothing, an update shows what came since (#200)
  const baseline = readable
    ? settleWhatsNewSeen(moved ?? settled ?? saved, { version, existing: startedBefore(saved) })
    : null;
  if (baseline) await writeJson(settingsPath, baseline);
}
const siteIcons = createSiteIcons({ dir: path.join(appDir, "site-icons") });
const linkPreviewRoutes = createLinkPreviewRoutes({
  previews: createLinkPreviews(),
  enabled: async () => (await settingsOrDefaults()).linkPreviews !== false,
  send: (res, status, body, headers) => send(res, status, body, headers),
});
async function getSettings() {
  const saved = (await readSavedSettings()) ?? {};
  return { ...DEFAULT_SETTINGS, ...saved, beta: betaSettings(saved.beta), notify: readNotifyRules(saved.notify) };
}
/**
 * For reads that only show or use the settings: an unreadable settings.json falls back to the defaults, so the app
 * still opens and Bots still launch. Anything that saves settings, or writes files from them, uses getSettings and refuses.
 */
async function settingsOrDefaults(): Promise<Awaited<ReturnType<typeof getSettings>>> {
  try {
    return await getSettings();
  } catch {
    // The notes show rather than stay hidden: what was read is in the file that can't be read (#200)
    return { ...DEFAULT_SETTINGS, beta: betaSettings(undefined), whatsNewSeen: existingInstallSeen(version) };
  }
}
/** Keep the "chats can give permissions" block in each provider's global instructions in step with the switch (only when explicitly opted in via KINBOT_ALLOW_GLOBAL_CONFIG=1). */
async function syncChatPermissions(enabled: boolean) {
  if (process.env.KINBOT_ALLOW_GLOBAL_CONFIG !== "1") return;
  for (const result of await applyChatPermissions(enabled !== false)) {
    if (result.error) console.error(`chat permissions: couldn't update ${result.file}: ${result.error}`);
    else if (result.changed)
      console.log(`chat permissions: ${enabled !== false ? "added to" : "removed from"} ${result.file}`);
  }
}
// On every start (including right after an install or update), so the block matches the saved switch.
let startupSettings: Awaited<ReturnType<typeof getSettings>> | undefined;
try {
  startupSettings = await getSettings();
} catch (error) {
  console.error("settings: couldn't read settings at startup; skipping chat-permission sync", error);
}
if (startupSettings) await syncChatPermissions(startupSettings.chatPermissions);
setOwnerLanguage(startupSettings ?? DEFAULT_SETTINGS); // what the gateway writes (push, approval cards) is in the owner's language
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
    try {
      profiles = readProfileList();
    } catch (error) {
      console.error(`Could not read ${PRODUCT_NAME} profiles:`, error);
    }
  } else if (!managedProfiles) return;
  if (managedProfiles) managedProfiles.sync(profiles);
  else
    managedProfiles = startProfileGateways({
      home: dataRoot,
      profiles,
      primaryPort: cfg.port,
      primaryT3Url: cfg.t3Url,
      primaryT3SecretsDir: cfg.t3SecretsDir,
      staticDir: cfg.staticDir,
      names: profileNames,
    });
}
function botDir(slug: string) {
  if (!SLUG_RE.test(slug)) throw Object.assign(new Error("bad slug"), { status: 400 });
  return path.join(cfg.botsRoot, slug);
}
const projectsClient = new T3Client({ baseUrl: cfg.t3Url, token, beforeRequest: checkProfileT3 });
let archivedProjectsCache: { ids: ReadonlySet<string>; expiresAt: number } | undefined;
// The model and app approval of each bot are the gateway's, in the keys' folder, never the bot's own bot.json's (#197). What an older
// version kept there is taken in once, before anything reads a bot.
/** Every bot there is, by its folder, whatever its metadata says. */
async function botFolders() {
  const adopted = await readAdopted(cfg.botsRoot);
  const folders = await fs
    .readdir(cfg.botsRoot, { withFileTypes: true })
    .catch((error: NodeJS.ErrnoException) => (error.code === "ENOENT" ? [] : Promise.reject(error)));
  return [
    ...folders
      .filter(
        (entry) => entry.isDirectory() && SLUG_RE.test(entry.name) && !adopted.some((bot) => bot.slug === entry.name),
      )
      .map((entry) => ({ slug: entry.name, dir: path.join(cfg.botsRoot, entry.name) })),
    ...adopted.map((bot) => ({ slug: bot.slug, dir: bot.path })),
  ];
}
const botSettingsFile = path.join(keysDir, "bot-settings.json");
const approvalNoticeFile = path.join(keysDir, "bot-approval-notice.json");
const approvalNotice = createApprovalNotice({ file: approvalNoticeFile, beforeWrite: checkKeys });
await migrateBotSettings({
  file: botSettingsFile,
  notice: approvalNoticeFile,
  mark: path.join(appDir, ".bot-settings-moved"),
  beforeWrite: checkKeys,
  warn: (message) => console.warn(message),
  bots: botFolders,
}).catch((error) =>
  console.warn(
    "[bots] Couldn't move the bots' models and app approvals; every bot's connected apps ask:",
    error instanceof Error ? error.message : error,
  ),
);
// And where each bot lives in T3, which says what its level, rules and connectors reach (#237, bot-homes.mts).
const botHomesFile = path.join(keysDir, "bot-homes.json");
const botHomesOptions = {
  file: botHomesFile,
  mark: path.join(appDir, ".bot-homes-moved"),
  slugs: async () => (await botFolders()).map(({ slug }) => slug),
  beforeWrite: checkKeys,
  warn: (message: string) => console.warn(message),
};
await prepareBotHomes(botHomesOptions).catch((error) =>
  console.warn(
    "[bots] Couldn't make the list of which conversation is each bot's:",
    error instanceof Error ? error.message : error,
  ),
);
const mainBotHomes = createBotHomeStore({ file: botHomesFile, beforeWrite: checkKeys });
const mainBots = createMainBotRegistry({
  botsRoot: cfg.botsRoot,
  homes: mainBotHomes,
  settings: createBotSettingsStore({ file: botSettingsFile, beforeWrite: checkKeys }),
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
    nodeSync.scheduleSync();
    try {
      await writeAgentsMd(bot, await getSettings());
    } catch (error) {
      console.error("refreshing Bot instructions failed", error);
    }
  },
});
// a bot's access level comes from operator state (access-levels.json), never from its own bot.json.
// In the keys' folder, outside every folder a bot can write (a bot that could write `full-access` for itself would unlock everything); the
// copy an older version kept in `.botapp` is moved there once, never read again after that (`migrateAccessLevels`).
const accessLevels = createAccessLevelStore({ file: path.join(keysDir, "access-levels.json"), beforeWrite: checkKeys });
await migrateAccessLevels({
  oldFile: path.join(appDir, "access-levels.json"),
  newFile: path.join(keysDir, "access-levels.json"),
  beforeWrite: checkKeys,
  // A bot exists if its folder does, whatever its metadata says at this moment (an unreadable bot.json must not cost it its level), and
  // an adopted bot is in the registry of adopted projects.
  knownSlugs: async () => {
    const folders = (await fs.readdir(cfg.botsRoot, { withFileTypes: true }).catch(() => []))
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name);
    return new Set([
      ...folders,
      ...(await readAdopted(cfg.botsRoot).then(
        (entries) => entries.map((entry) => entry.slug),
        () => [],
      )),
      ...(await mainBots.roster().then(
        (bots) => bots.map((bot) => bot.slug),
        () => [],
      )),
    ]);
  },
  defaultLevel: await settingsOrDefaults().then(
    (settings) => effectiveAccessLevel(null, globalRuntimeMode(settings)),
    () => "auto-review" as const,
  ),
  warn: (message) => console.warn(message),
}).catch((error) =>
  console.warn("[access] Couldn't move the access levels:", error instanceof Error ? error.message : error),
);
// The bots whose level has not reached T3 yet (the reconciler fills it and keeps retrying); the Bot view says so.
const accessPending = new Set<string>();
// "Always allow" and "Never allow" rules (#62): operator state like the level. A change moves the bot to or from T3's
// `approval-required` mode (a Never rule needs T3 to ask) and judges what is waiting now again. Both are defined below.
// The files are in the keys' folder, outside every folder a bot can write (a rule kept in `.botapp` could be removed by the bot it limits).
const approvalRules = createApprovalRuleStore({
  file: path.join(keysDir, "approval-rules.json"),
  beforeWrite: checkKeys,
  onChange: (slug) => events.emit("approval-rules", { slug }),
});
const approvalDecisions = createDecisionLog({
  file: path.join(keysDir, "approval-decisions.json"),
  beforeWrite: checkKeys,
});
// (#168) The bots that may use Podman and Docker: in the keys' folder too.
const containerAccess = createContainerAccess({
  file: path.join(keysDir, "container-access.json"),
  beforeWrite: checkKeys,
  bots: async () => (await mainBots.roster()).map(({ slug, workspaceRoot }) => ({ slug, workspaceRoot })),
  publish: (folders) => writeContainerBots(isolationPlan(isolationPaths), folders),
  log: (line) => console.warn(line),
});
// (#279) What the owner accepted of the repositories in the bots' folders: in the keys' folder too.
const repoNotices = createRepoNotices({
  file: path.join(keysDir, "accepted-repo-runs.json"),
  beforeWrite: checkKeys,
  folders: async () =>
    process.platform === "linux" && isolationEnabled(dataRoot)
      ? (await listBots()).map(({ slug, name, workspaceRoot, adopted }) => ({
          slug,
          name,
          dir: workspaceRoot,
          own: !adopted,
        }))
      : [],
});
// (#306) The Vault items each bot may use: in the keys' folder too.
// Every bot there is, by its folder (an unreadable bot.json, an adopted project on a disk that isn't mounted, and the ones in the
// list of homes included), keeps every item at the first start; a bot first seen later whose folder is older than that does too.
const vaultAccess = createVaultAccess({
  file: path.join(keysDir, "vault-access.json"),
  existingBots: async () => {
    const homes = await mainBotHomes.all().catch(() => new Map<string, unknown>());
    return [...new Set([...(await botFolders()).map(({ slug }) => slug), ...homes.keys()])];
  },
  createdAt: async (slug) => {
    const folder = (await botFolders()).find((entry) => entry.slug === slug);
    // The folder's birth time: a bot can't set it back (bot.json's createdAt is the bot's to write).
    return folder ? (await fs.stat(folder.dir)).birthtimeMs || null : null;
  },
  everyItem: async () => (await vaultStore.list()).map((item) => item.id),
  beforeWrite: checkKeys,
  log: (line) => console.warn(line),
});
/** (#306) A bot being made starts with no Vault item and no Executor, and in a folder of its own with every MCP server off. */
async function startsWithNothing(slug: string, { project = false }: { project?: boolean } = {}) {
  // ("Acesso fino") Nor with a "No limits" left by one that had its name: when that can't be taken away, no bot is made.
  await fineAccess.startsLimited(slug);
  await personMarks.forgetBot(slug); // nor whose words one that had its name had
  // Written down, so it is never taken for a bot from before the lists. A list that can't be written never stops a bot being made:
  // an unreadable one gives no bot anything, and with none at all every bot still has every item, as before.
  await vaultAccess
    .set(slug, [])
    .catch((error) =>
      console.warn(
        `[vault] Couldn't write ${slug}'s empty Vault list:`,
        error instanceof Error ? error.message : error,
      ),
    );
  await connectorBots.newBot(slug, { mcp: !project });
}
/**
 * (#306) Once a new bot has its T3 project, every MCP server there is switched off. Only T3's answer takes the bot off the list
 * (`startedOff`): while T3 is slow, down or on a machine that's offline it stays on it, and is tried again at the next write of its
 * tool settings and before its first conversation is opened (`requireStartedOff`). Returns whether it is done.
 */
async function switchOffForNewBot(slug: string, environmentId: string | null | undefined, projectId: string) {
  if (!connectorBots.startsOff(slug)) return true;
  try {
    await switchOffMcpServers({ pool: environmentPool, environmentId: environmentId ?? "local", projectId });
    await connectorBots.startedOff(slug);
    return true;
  } catch (error) {
    console.warn(
      `[connectors] Couldn't switch ${slug}'s MCP servers off yet; its first conversation waits, and it is tried again:`,
      error instanceof Error ? error.message : error,
    );
    return false;
  }
}
/**
 * (#306) The bot's project runs only on its organization's AI accounts (T3's per-project switch: T3 refuses a turn on any
 * other before it starts) and has no MCP server of another organization on. Tried again at every write of its tools and
 * whenever the organizations or what they connect change. With one organization, only what Kinbot switched off before is
 * switched back; T3 isn't asked otherwise. `strict`: a failure rejects (a launch waits for it) instead of being logged.
 */
async function holdToOrganization(
  slug: string,
  environmentId: string | null | undefined,
  projectId: string,
  { strict = false }: { strict?: boolean } = {},
) {
  const limited = connectionsLink.layout().ids.length >= 2;
  const key = heldKey(environmentId, projectId);
  const held = orgConnections.read().held?.[key] ?? null;
  if (!limited && !held) return; // one organization: T3 isn't even asked
  const env = environmentId ?? "local";
  const failed = (what: string) => (error: unknown) => {
    const message = `[organizations] Couldn't ${what} for ${slug}: ${error instanceof Error ? error.message : error}`;
    if (strict) throw Object.assign(new Error(message), { status: 503 });
    console.warn(message);
  };
  const instances = ((await t3Config().catch(() => null))?.providers ?? [])
    .map((provider: { instanceId?: unknown }) => provider.instanceId)
    .filter((id: unknown): id is string => typeof id === "string");
  // T3's text writing (titles) in the project goes on one of its organization's accounts too.
  const textModel = limited ? parseModelSelection(await modelGuard.launchModelOf(slug, null).catch(() => null)) : null;
  await holdProviderInstancesToOrg({
    pool: environmentPool,
    environmentId: env,
    projectId,
    instances,
    allowed: (ids) => (limited ? connectionsLink.instancesFor(slug, ids) : null),
    held,
    textModel: textModel && { instanceId: textModel.instanceId, model: textModel.model },
  })
    .then(async (now) => {
      if (now === false) return; // an older T3 Code: the model guard is the only line there
      const empty = now.instances.length === 0 && !now.text;
      if (JSON.stringify(empty ? null : now) !== JSON.stringify(held))
        await orgConnections.setHeld(key, empty ? null : now);
    })
    .catch(failed("switch other organizations' AI accounts off"));
  if (!limited) return;
  await holdMcpServersToOrg({
    pool: environmentPool,
    environmentId: env,
    projectId,
    allowed: (names) => connectionsLink.serversFor(slug, names),
  }).catch(failed("switch other organizations' MCP servers off"));
}
/**
 * (#306) Every bot's project held to its organization (`holdToOrganization`), one after the other; bots made from a
 * project are left alone (ISOLATION.md). `environmentId`: only the bots on that machine. True when every one was held.
 */
async function holdAllProjects({ environmentId, strict = false }: { environmentId?: string; strict?: boolean } = {}) {
  // One organization and nothing switched off before: nothing to hold, and the roster (which reads T3's projects) isn't read.
  if (connectionsLink.layout().ids.length < 2 && !Object.keys(orgConnections.read().held ?? {}).length) return true;
  const localId = await localEnvironmentId().catch(() => null);
  const here = (env: string | null | undefined) => !env || env === "local" || env === localId;
  let all = true;
  for (const bot of await listBots()) {
    const env = bot.activeEnvironmentId ?? bot.environmentId;
    if (bot.adopted || !bot.projectId) continue;
    if (environmentId !== undefined && (here(environmentId) ? !here(env) : env !== environmentId)) continue;
    await holdToOrganization(bot.slug, env, bot.projectId, { strict }).catch((error) => {
      all = false;
      console.warn(error instanceof Error ? error.message : error);
    });
  }
  return all;
}
/** (#306) A new bot's first conversation isn't opened while its project could still give it the owner's MCP servers. */
async function requireStartedOff(
  slug: string,
  environmentId: string | null | undefined,
  projectId: string,
  { hold = true }: { hold?: boolean } = {},
) {
  // (#306) Nor while it could still run on another organization's AI account or MCP servers (a project a bot was made
  // from is the owner's own: left alone, ISOLATION.md).
  if (await switchOffForNewBot(slug, environmentId, projectId))
    return hold ? holdToOrganization(slug, environmentId, projectId, { strict: true }) : undefined;
  throw new Error(
    `${slug}'s first conversation waits until T3 Code switches the owner's MCP servers off in its project; trying again.`,
  );
}
const getBot = async (slug: string) => withSavedLevel(await mainBots.get(slug), accessLevels, accessPending);
const listBots = async () => {
  const bots = await mainBots.list();
  for (const bot of bots) botNames.set(bot.slug, bot.name);
  return withLevels(bots, accessLevels, accessPending);
};
// Before anything happens: the action log writes a bot's name down with what it did.
await listBots().catch((error: Error) => console.error("bots' names:", error.message));
// Running dev servers in this machine's Bot workspaces: one shared, short-lived scan for every open chat.
const devServers = createDevServerScanner(listBots);
const botMapReplay = new WeakMap<T3Client, Promise<boolean>>();
const botMap = createBotMap({
  file: path.join(appDir, "bot-map.json"),
  bots: async () => withRoomThreads(await mainBots.roster(), await threadRooms()), // a Bot's room threads (and private chats') are its own
  threads: () => shellThreads(false),
  readThread: async (threadId, afterSequence) => {
    const client = await withTimeout(t3rpc(), 10_000, "T3 timed out");
    if (afterSequence !== undefined) {
      let supported = botMapReplay.get(client);
      if (!supported) {
        supported = withTimeout(client.call("server.getConfig"), 10_000, "T3 config timed out")
          .then((config) => config?.threadResumeCompletionMarker === true)
          .catch((error) => {
            botMapReplay.delete(client);
            throw error;
          });
        botMapReplay.set(client, supported);
      }
      if (!(await supported)) afterSequence = undefined;
    }
    return readBotMapThread(client, threadId, afterSequence);
  },
  log: (message, error) => console.warn(message, error instanceof Error ? error.message : error),
});
/** A palette name or any hex spelling, stored as a name or "#rrggbb"; anything else is a 400. */
const colorPatch = <T extends { color?: unknown }>(patch: T): T =>
  patch && patch.color !== undefined ? { ...patch, color: avatarColorPatch(patch.color) } : patch;
const saveBot = async (slug: string, patch: BotPatch) => {
  const bot = await getBot(slug);
  if (!bot) throw Object.assign(new Error("Bot not found"), { status: 404 });
  const saved = await mainBots.save(
    slug,
    await avatarImagePatch(bot, objectAvatarPatch(colorPatch(withoutLevel(patch)))),
  ); // No level through a save
  if ("executorApproval" in patch)
    await approvalNotice.settled(slug).catch((error) => console.error("[bots] the approval notice stayed:", error));
  // The provisioner saves a new bot's project here before it starts the bot's first session.
  if (typeof patch.projectId === "string" && patch.projectId)
    await switchOffForNewBot(slug, saved.activeEnvironmentId ?? saved.environmentId, patch.projectId);
  events.emit("bots", { action: "updated", slug });
  return (await withSavedLevel(saved, accessLevels, accessPending))!;
};
// Codex only reads a project's .codex/config.toml when the project is trusted in its global config.
const codexGlobalConfig = path.join(process.env.CODEX_HOME ?? path.join(homedir(), ".codex"), "config.toml");
const codexTrustLines = (dir: string) => `[projects.${JSON.stringify(dir)}]\ntrust_level = "trusted"\n`;
/** Trusts a Bot folder in Codex's global config when KINBOT_ALLOW_GLOBAL_CONFIG=1 is set. */
async function trustInCodex(dir: string) {
  if (process.env.KINBOT_ALLOW_GLOBAL_CONFIG !== "1") return false;
  const existing = await fs.readFile(codexGlobalConfig, "utf8").catch(() => "");
  const header = `[projects.${JSON.stringify(dir)}]`;
  if (existing.includes(header)) return false;
  const prefix = existing
    ? (existing.endsWith("\n") ? existing : existing + "\n") + "\n"
    : "# Bot folders are trusted so Codex loads each Bot's own .codex/config.toml (Executor MCP).\n";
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
function workspaceTokenFrom(secret: string, slug: string) {
  const generation = db.getMeta(workspaceTokenKey(slug));
  return tokenForBot(secret, generation === null ? slug : `${slug}:${generation}`);
}
const workspaceToken = (slug: string) => workspaceTokenFrom(botMcpToken, slug);

// Antigravity reads MCP servers only from its profile's mcp_config.json, so every T3 Antigravity
// profile gets one token-free stdio bridge that serves the `.mcp.json` of the Bot it runs in.
let antigravityBridge = Promise.resolve();
function syncAntigravityBridge() {
  antigravityBridge = antigravityBridge
    .then(async () => {
      const { changed, failed } = await syncT3AntigravityBridge({
        t3StateDir: process.env.T3_STATE_DIR ?? path.join(homedir(), ".t3", "userdata"),
        bridgePath: path.join(here, "kinbot-mcp-bridge.mts"),
        command: stableRuntime(currentRuntime()) /* The stable path, not Homebrew's versioned folder */,
      });
      for (const file of changed) console.log(`[antigravity] Bot tools bridge set in ${file}`);
      for (const file of failed) console.warn(`[antigravity] Couldn't set the Bot tools bridge in ${file}`);
    })
    .catch((error) =>
      console.warn("[antigravity] Bridge sync failed:", error instanceof Error ? error.message : error),
    );
  return antigravityBridge;
}

/** Bots the gateway just made, whose `.claude/settings.json` and `settings.local.json` start over at their first write. */
const freshBotDirs = new Set<string>();
/**
 * Claude's own sandbox in a bot's `.claude/settings.local.json` while "Isolate bots from Kinbot's secrets" is
 * on; when it is off, only the part that keeps the owner's ai-memory out stays (#111; none in a project's own file).
 */
async function hardenClaude(
  dir: string,
  enabled = isolationEnabled(dataRoot),
  fresh = false,
  slug?: string,
  adopted = false,
) {
  // (#62) Claude runs a sandboxed Bash command without asking, and a command it allows by itself never reaches T3's approval, so the
  // gateway would never see it. A bot with a Never rule on commands has that off. A rules file that can't be read counts as one.
  const autoAllowBash = !slug || !(await approvalRules.get(slug).then(hasNeverOnCommands, () => true));
  // (#111) a bot in the bots' folder never loads the owner's ai-memory; a project's own file stays the owner's (docs/internals.md).
  const result = await syncClaudeHardening({
    enabled,
    privacy: !adopted,
    repair: !adopted,
    fresh,
    botDir: dir,
    plan: isolationPlan(isolationPaths),
    allowWrite: [],
    guard: guardCommand(guardRuntime, dataRoot),
    outsideGuard: guardCommand(guardRuntime, dataRoot, dir),
    recordFile: hardeningRecordFile(dataRoot, dir),
    autoAllowBash,
    containers: !!slug && (await containerAccess.allowed(slug)),
  });
  if (result === "not an object")
    console.warn(
      `[isolation] ${path.join(dir, CONFIG_FILES.claude)} isn't a JSON object, so Claude's sandbox settings weren't changed in it`,
    );
  // (#116) a bot's own file that wasn't one is rewritten, and what was there kept beside it.
  if (result === "repaired")
    console.warn(
      `[isolation] ${path.join(dir, CONFIG_FILES.claude)} wasn't a JSON object: rewritten, and the old text kept beside it as .invalid`,
    );
}

// The command (stdio) MCP servers that are on for a bot's project, for its Codex config. T3's list is read once for a burst of bot
// rewrites; a T3 that doesn't answer in time keeps what the bot's file already holds (never "no servers"); and a change made in T3
// itself is found by a look every 45 s, since it doesn't pass through the gateway's routes. A running Codex session keeps its config.
const stdioSource = createStdioSource({
  list: () =>
    Promise.race([
      mcpServers()
        .list()
        .then((value) => (value.supported ? (value as unknown as ListView) : null)),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 4_000)),
    ]),
});
async function codexStdioFor(
  projectId: string | null | undefined,
  environmentId: string | null | undefined,
  folder: string,
): Promise<CodexStdio[]> {
  if (!projectId) return [];
  if (environmentId && environmentId !== "local") return []; // another machine's T3 writes its own bots' files
  const servers = await stdioSource.for(projectId);
  if (servers === null)
    return stdioInToml(await fs.readFile(path.join(folder, CONFIG_FILES.codex), "utf8").catch(() => ""));
  return planStdio(servers).stdio;
}
/** a change to the MCP servers writes every bot's config again, once things have settled. */
let codexRefresh: ReturnType<typeof setTimeout> | undefined;
function scheduleCodexRefresh() {
  stdioSource.forget();
  clearTimeout(codexRefresh);
  codexRefresh = setTimeout(
    () =>
      void refreshAllAgentsMd().catch((error) =>
        console.warn(
          "Connectors: refreshing the bots' tool config failed:",
          error instanceof Error ? error.message : error,
        ),
      ),
    1_500,
  );
  codexRefresh.unref?.();
}
// The fixture asks for a short interval (KINBOT_MCP_POLL_MS) so a test needn't wait 45 s.
const mcpPollMs = Math.max(200, Number(process.env.KINBOT_MCP_POLL_MS) || 45_000);
setInterval(
  () =>
    void stdioSource.changed().then(
      (changed) => changed && scheduleCodexRefresh(),
      () => {},
    ),
  mcpPollMs,
).unref();
// (#111) And the owner's own Codex config: the bots' files switch its ai-memory server off with a table of the same transport,
// and one that no longer matches (the owner removed the server, or changed its kind) would stop a Codex bot from starting.
setInterval(
  () =>
    void fs
      .readFile(codexUserConfig(homedir()), "utf8")
      .catch(() => null)
      .then(
        (text) => codexTurnOffs.changed(codexServersToTurnOff(text)) && scheduleCodexRefresh(),
        () => {},
      ),
  mcpPollMs,
).unref();
// (#116) And the owner's OpenCode and Kiro files, whose form the bots' `opencode.json` and `.kiro/settings/mcp.json` follow.
setInterval(
  () =>
    void ownerToolShapesNow(homedir()).then(
      (now) => ownerToolShapes.changed([now.openCode, now.kiro]) && scheduleCodexRefresh(),
      () => {},
    ),
  mcpPollMs,
).unref();

/**
 * (#116) The owner's ai-memory stays out of a bot's OpenCode and Kiro sessions, and out of a git worktree of its repository
 * (T3 puts those outside `botsRoot`, where `.claude/settings.local.json` isn't). The files git tracks are committed, since a
 * worktree starts from the last commit; once per start, and again whenever one changed.
 */
const memoryCommitted = new Set<string>();
/** (#101) The bots whose tool config was taken out of their index since this start (`untrackToolFiles`). */
const toolFilesUntracked = new Set<string>();
async function stopVersioningToolFiles(dir: string, slug: string) {
  const key = path.resolve(dir);
  if (toolFilesUntracked.has(key)) return;
  try {
    if (await untrackToolFiles(dir)) console.log(`[isolation] ${slug}: its tool config is no longer versioned`);
    toolFilesUntracked.add(key);
  } catch (error) {
    console.warn(
      `[isolation] couldn't stop versioning ${slug}'s tool config:`,
      error instanceof Error ? error.message : error,
    );
  }
}
async function keepOwnerMemoryOut(dir: string, settingsChanged: boolean) {
  const { changed, problems, shapes } = await writeMemoryOffFiles(dir, homedir());
  ownerToolShapes.wrote(shapes);
  for (const file of problems)
    console.warn(
      `[isolation] ${path.join(dir, file)} isn't a JSON object, so the owner's ai-memory wasn't switched off in it`,
    );
  const key = path.resolve(dir);
  if (!changed.length && !settingsChanged && memoryCommitted.has(key)) return;
  memoryCommitted.add(key);
  // Not `.codex/config.toml` (#101 review): it holds the bot's token, so it isn't versioned (`untrackToolFiles`); a Codex worktree
  // thread gets no project config of the bot's (docs/internals.md).
  const files = [
    path.join(".claude", "settings.json"),
    "opencode.json",
    path.join(".kiro", "settings", "mcp.json"),
  ].filter((file) => !problems.includes(file) && existsSync(path.join(dir, file)));
  if (await commitFiles(dir, files, "Keep the owner's ai-memory out of this bot"))
    console.log(`[isolation] ${path.basename(dir)}: committed what keeps the owner's ai-memory out of its worktrees`);
}

/**
 * (#116) The git worktrees of the bots' repositories, for the isolation wrapper, which counts a session in one as a
 * bot's (`writeBotWorktrees`). Only from T3's own record, which no bot writes: a worktree thread of a bot's project (round 3: not
 * from the bot's `git worktree list` or a worktree's `.git`, which a bot can rewrite to claim a sibling's worktree or one of the
 * owner's). Rebuilt whole each time, so an entry T3 no longer backs is dropped; when T3 doesn't answer, the last list stays. Every
 * entry must pass `botWorktreeAllowed` (round 2: a bot had `$HOME` listed, which made every owner session a bot's).
 */
let botWorktreesRun = Promise.resolve();
/** worktree → the bot's folder, as T3 last said; the key replacement looks for sessions there too. */
let botWorktrees = new Map<string, string>();
function refreshBotWorktrees() {
  botWorktreesRun = botWorktreesRun
    .then(async () => {
      const plan = isolationPlan(isolationPaths);
      const bots = await listBots(); // one made from a project too (#166)
      // worktree → the bot's folder (#101 review: the wrapper keeps that bot's files and hides its siblings').
      const projects = new Map(bots.filter((bot) => bot.projectId).map((bot) => [bot.projectId!, bot.workspaceRoot]));
      const threads = (await withTimeout(shellThreads(false), 12_000, "T3 timed out")) as {
        projectId?: string | null;
        worktreePath?: string | null;
      }[];
      const known = new Map<string, string>();
      for (const thread of threads)
        if (thread.worktreePath && thread.projectId && projects.has(thread.projectId))
          known.set(thread.worktreePath, projects.get(thread.projectId)!);
      botWorktrees = known;
      await writeBotWorktrees(plan, new Map([...known].filter(([dir]) => existsSync(dir))));
    })
    .catch((error) =>
      console.warn("[isolation] couldn't list the bots' worktrees:", error instanceof Error ? error.message : error),
    );
  return botWorktreesRun;
}
/**
 * (#167) Your T3 projects' folders, for the wrapper: a bot's session can't write their `.git` (`writeOwnerRepos`). From T3's own list,
 * which no bot writes; when T3 doesn't answer, the last list stays.
 */
function refreshOwnerRepos() {
  if (remoteOnly) return Promise.resolve();
  return t3Projects(12_000)
    .then((projects) =>
      writeOwnerRepos(
        isolationPlan(isolationPaths),
        projects.map((project) => project.workspaceRoot!),
      ),
    )
    .catch((error) =>
      console.warn("[isolation] couldn't list your T3 projects:", error instanceof Error ? error.message : error),
    );
}
setTimeout(() => void refreshOwnerRepos(), 2_000).unref();
setInterval(() => void refreshOwnerRepos(), mcpPollMs).unref();
setTimeout(() => void refreshBotWorktrees(), 2_000).unref();
setInterval(() => void refreshBotWorktrees(), mcpPollMs).unref();
// T3 makes a bot's worktrees, never the gateway, so the list is refreshed as soon as one appears (and again while T3 records its thread)
// instead of waiting for the round above: a new worktree is not a bot session with no bot folder for up to 45 s.
watchWorktreeRoots({
  roots: isolationPlan(isolationPaths).botWorktreeRoots.filter(
    (root) => path.resolve(root) !== path.resolve(cfg.botsRoot),
  ),
  refresh: () => void refreshBotWorktrees(),
  log: (line) => console.warn(`[isolation] ${line}`),
});

const botMcpFingerprints = new Map<string, string>();
/** bots whose tool settings T3 Code didn't take the last time they were written, by name of the bot. */
const mcpSyncFailures = new Set<string>();
async function writeMcpConfig(
  dir: string,
  slug: string,
  adoption?: AdoptedBot,
  executorApproval?: Bot["executorApproval"],
  t3Target?: { environmentId?: string | null; projectId?: string | null },
) {
  await syncAntigravityBridge();
  const botToken = workspaceToken(slug);
  const servers: Record<string, McpServer> = {
    bot: { type: "http", url: cfg.botMcpUrl, headers: { Authorization: `Bearer ${botToken}` } },
  };
  try {
    // (#101) The bot gets the gateway's address and its own token; the gateway adds Executor's, and the bot's approval mode (`executorProxy`).
    // The credential is still read here, so a profile whose token file can't be read leaves Executor out of the bot's tools, as before.
    const definition = executorMcpDefinition(connectionsLink.executorFor(slug).profile); // (#306) its organization's
    if (definition && connectorBots.executorFor(slug))
      servers.executor = { type: "http", url: cfg.executorMcpUrl!, headers: { Authorization: `Bearer ${botToken}` } }; // Only the bots that get Executor
  } catch {
    console.error("Executor credential unavailable; managed Executor MCP is disabled.");
  }
  if (t3Target?.projectId) await switchOffForNewBot(slug, t3Target.environmentId, t3Target.projectId);
  if (t3Target?.projectId && !adoption) await holdToOrganization(slug, t3Target.environmentId, t3Target.projectId);
  // Sync into T3 Code's own projectSettingsOverrides when a projectId is known (works locally & remotely).
  if (t3Target?.projectId && cfg.botMcpUrl) {
    const key = `${t3Target.environmentId ?? "local"}:${t3Target.projectId}`;
    const execDef = servers.executor?.url
      ? { type: servers.executor.type, url: servers.executor.url, headers: servers.executor.headers }
      : null;
    const synced = await syncBotMcpViaT3({
      pool: environmentPool,
      environmentId: t3Target.environmentId ?? "local",
      projectId: t3Target.projectId,
      botMcpUrl: cfg.botMcpUrl,
      botToken,
      executor: execDef,
      previousFingerprint: botMcpFingerprints.get(key),
    }).catch(() => {
      mcpSyncFailures.add(slug); // the key replacement names the bots that didn't get theirs
      // Never T3's message (it could repeat the token). Without Executor this is where a stale token would stay.
      if (!execDef)
        console.warn(
          `Executor: couldn't take Executor out of T3's settings for ${slug}; it keeps the old entry until the next sync.`,
        );
      return { managedByT3: false as const };
    });
    if (synced.managedByT3) {
      mcpSyncFailures.delete(slug);
      botMcpFingerprints.set(key, synced.fingerprint);
      if (process.env.KINBOT_T3_ONLY_MCP === "1" || (t3Target.environmentId && t3Target.environmentId !== "local")) {
        return Boolean(servers.executor);
      }
    }
  }
  if (adoption)
    return writeAdoptedMcpConfig(
      adoption,
      servers,
      await codexStdioFor(t3Target?.projectId, t3Target?.environmentId, adoption.path),
    );
  const mcpPath = path.join(dir, ".mcp.json");
  // a new bot's settings start over: what a running session planted between the folder and these writes stays out.
  const fresh = freshBotDirs.delete(path.resolve(dir));
  const mcp = (fresh ? {} : await readJson(mcpPath, {})) ?? {};
  mcp.mcpServers = { ...(mcp.mcpServers ?? {}) };
  delete mcp.mcpServers.executor;
  for (const [name, definition] of Object.entries(servers)) mcp.mcpServers[name] = definition;
  // Claude fills it in: only a conversation of the owner's has one (people-lock.mts `ownStep`).
  if (ownMemory.apart(slug))
    mcp.mcpServers.bot = {
      ...servers.bot,
      headers: { ...servers.bot!.headers, [CONVERSATION_HEADER]: `\${${CONVERSATION_KEY}:-}` },
    };
  // These files are in the Bot's folder, so every write here refuses a link the Bot planted.
  await writeInside(dir, mcpPath, JSON.stringify(mcp, null, 2) + "\n", 0o600);
  const codexConfig = path.join(dir, ".codex", "config.toml");
  // (#111) And the owner's ai-memory server switched off, when their own Codex config has it.
  const turnOff = codexServersToTurnOff(await fs.readFile(codexUserConfig(homedir()), "utf8").catch(() => null));
  await writeInside(
    dir,
    codexConfig,
    renderCodexToml(servers, await codexStdioFor(t3Target?.projectId, t3Target?.environmentId, dir), turnOff),
    0o600,
  ); // Stdio servers too
  codexTurnOffs.wrote(turnOff);
  await trustInCodex(dir);
  const claudeSettings = path.join(dir, ".claude", "settings.json");
  const cs = (fresh ? {} : await readJson(claudeSettings, {})) ?? {};
  cs.enableAllProjectMcpServers = true;
  // (#116) Versioned, so a git worktree of the bot's repo has them too: the deny, and with isolation off the owner's hooks off
  const settingsChanged = [denyOwnerMemoryInSettings(cs), hooksOffInSettings(cs, !isolationEnabled(dataRoot))].some(
    Boolean,
  );
  await writeInside(dir, claudeSettings, JSON.stringify(cs, null, 2) + "\n");
  await hardenClaude(dir, undefined, fresh, slug);
  // (#101) The tool files (the bot's token, and Executor's before #101) leave the index of a repository that had them.
  await stopVersioningToolFiles(dir, slug);
  await keepOwnerMemoryOut(dir, settingsChanged).catch((error) =>
    console.warn(
      `[isolation] couldn't keep the owner's ai-memory out of ${slug}'s OpenCode and Kiro files:`,
      error instanceof Error ? error.message : error,
    ),
  );
  // Pi reads project MCP servers from .pi/mcp.json once the project is trusted.
  // T3 launches a Bot in its own folder, so this keeps the per-Bot bearer local to it.
  const piPath = path.join(dir, ".pi", "mcp.json");
  const pi = (await readJson(piPath, {})) ?? {};
  pi.mcpServers = { ...(pi.mcpServers ?? {}) };
  delete pi.mcpServers.executor; // Executor going away (Disconnect) must take its token out of this file too
  for (const [name, definition] of Object.entries(servers)) {
    if (!definition.url) continue;
    pi.mcpServers[name] = {
      type: "streamable-http",
      url: definition.url,
      headers: definition.headers,
      description: name === "bot" ? "Kinbot Vault and Projects tools." : "The user's connected apps.",
    };
  }
  await writeInside(dir, piPath, JSON.stringify(pi, null, 2) + "\n", 0o600);
  return Boolean(servers.executor);
}

/**
 * The same tool-server configs for a Bot made from a project, written only where adoption's plan
 * allows: never a file git tracks, and only the Bot's own keys in a file the user already had.
 * Claude's switch goes in `.claude/settings.local.json`, the untracked twin of settings.json.
 */
async function writeAdoptedMcpConfig(
  adoption: AdoptedBot,
  servers: Record<string, McpServer>,
  stdio: CodexStdio[] = [],
) {
  const dir = adoption.path;
  const plan = (file: string) =>
    adoption.files.find((entry) => entry.path === file) ?? { path: file, mode: "skipped" as const };
  const before = JSON.stringify(adoption.files) + adoption.codexTrust;
  const write = async (file: string, values: Record<string, unknown>) => {
    const entry = plan(file);
    if (entry.mode === "skipped") return false;
    await mergeJsonFile(path.join(dir, file), values, entry as AdoptedFile, dir); // Refuse links below the project
    return true;
  };
  const named = (prefix: string, map: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(map).map(([name, value]) => [`${prefix}.${name}`, value]));
  const bridgeConfig = path.join(dir, BRIDGE_CONFIG);
  await fs.mkdir(path.dirname(bridgeConfig), { recursive: true });
  await fs.writeFile(`${bridgeConfig}.tmp`, JSON.stringify({ mcpServers: servers }, null, 2) + "\n", { mode: 0o600 });
  await fs.rename(`${bridgeConfig}.tmp`, bridgeConfig);
  // An Executor that is no longer configured is taken out of the files adoption wrote it in (an undefined value removes
  // the key, and gives back the user's own `executor` server if the project had one), never left holding the old token.
  const gone = servers.executor ? {} : { executor: undefined };
  await write(CONFIG_FILES.mcp, named("mcpServers", { ...servers, ...gone }));
  await write(CONFIG_FILES.claude, { enableAllProjectMcpServers: true });
  if (plan(CONFIG_FILES.claude).mode !== "skipped") await hardenClaude(dir, undefined, false, adoption.slug, true); // Never in a file git tracks
  await write(
    CONFIG_FILES.pi,
    named("mcpServers", {
      ...Object.fromEntries(
        Object.entries(servers)
          .filter(([, s]) => s.url)
          .map(([name, s]) => [
            name,
            {
              type: "streamable-http",
              url: s.url,
              headers: s.headers,
              description: name === "bot" ? "Kinbot Vault and Projects tools." : "The user's connected apps.",
            },
          ]),
      ),
      ...gone,
    }),
  );
  if (plan(CONFIG_FILES.codex).mode === "created") {
    const codexConfig = path.join(dir, CONFIG_FILES.codex);
    await writeInside(dir, codexConfig, renderCodexToml(servers, stdio), 0o600); // Stdio servers too
    if (await trustInCodex(dir)) adoption.codexTrust = true;
  }
  if (JSON.stringify(adoption.files) + adoption.codexTrust !== before) await updateAdopted(cfg.botsRoot, adoption);
  return Boolean(servers.executor);
}

// Adopted Bots being turned back into plain projects: nothing may write their files meanwhile.
const releasing = new Set<string>();
const adoptedLock = (slug: string) => `adopted:${slug}`;
/** What the isolation switch does to a bot's T3 tools, for its instructions. */
async function botIsolation(bot: Bot): Promise<BotIsolation> {
  if (!isolationEnabled(dataRoot)) return "off";
  if (await uncoveredInstance(bot)) return "uncovered";
  return bot.adopted ? "project" : "own";
}
/** What a bot's chat runs on (T3's word, then the bot's own file), when it isn't a Claude the wrapper is around (#163). */
async function uncoveredInstance(bot: object): Promise<string | null> {
  const covered = isolatedInstances(dataRoot);
  if (!covered) return null;
  type Runs = { id?: string; modelSelection?: { instanceId?: unknown } | null };
  const { mainThreadId, model } = bot as { mainThreadId?: string | null; model?: Runs["modelSelection"] };
  const threads = (await withTimeout(shellThreads(false), 4_000, "T3 timed out").catch(() => [])) as Runs[];
  const runs = threads.find((thread) => thread.id === mainThreadId)?.modelSelection ?? model;
  return typeof runs?.instanceId === "string" && !covered.includes(runs.instanceId) ? runs.instanceId : null;
}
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
  const executorReady = await writeMcpConfig(dir, bot.slug, adoption, bot.executorApproval, {
    environmentId: bot.activeEnvironmentId ?? bot.environmentId,
    projectId: bot.projectId,
  });
  // Executor is only ready with a profile; skippedApps is only set on a Cloud profile. (#306) The bot's organization's.
  const botExecutor = connectionsLink.executorFor(bot.slug).profile;
  const executor =
    executorReady && botExecutor
      ? {
          kind: botExecutor.kind,
          publicUrl: botExecutor.publicUrl,
          organization: botExecutor.organization,
          skippedApps: (botExecutor as ExecutorProfile & { skippedApps?: string[] }).skippedApps ?? [],
          limited: await fineAccess.access.limitedNow(bot.slug).catch(() => false), // ("Acesso fino") no programs, only its apps' tools
        }
      : null;
  // A snapshot from before the memory was split has all of it.
  const memory = (ownMemory.apart(bot.slug) ? null : snapshot) ?? (await judgedSnapshot(bot)); // (#66) Only what the review ledger judged
  const commonOnly = ownMemory.apart(bot.slug) && !(await ownPartInFile(bot));
  const instructions = adoption ? await readAdoptedInstructions(bot.dataDir) : null;
  const isolation = await botIsolation(bot);
  const block = renderAgentsMd({
    bot,
    settings,
    botsRoot: cfg.botsRoot,
    executor,
    memory,
    instructions,
    isolation,
    reposDir: isolation === "own" && process.platform === "linux" ? REPOS_DIR : null, // (#279)
    heldWithPeople: withInstructionsHeld(),
    writers: writersOfBot(bot),
    sharedMemory:
      sharedMemoryPlaces.pathFor(bot.slug) === sharedMemoryPlaces.first ? null : sharedMemoryPlaces.pathFor(bot.slug),
  }); // isolated
  if (adoption) return writeAdoptedInstructions(adoption, block);
  const file = path.join(dir, "AGENTS.md");
  const existing = await readTextIfExists(file);
  const merged = mergeManaged(existing, block);
  // Everybody's conversations read it: what it says of the memory is what is common, and nothing another hand left in it.
  const content = commonOnly ? onlyOwnMemory(merged) : merged;
  if (commonOnly && !memoryIs(content, renderMemoryBlock(memory)))
    throw new Error(
      `${bot.slug}'s instructions would have more of its memory than what is common, so they weren't written`,
    );
  // The owner's own words may have been beside what came out: the file as it was is kept with their part.
  if (content !== merged) await ownMemory.keepAside(bot.slug, "AGENTS.md", existing);
  if (!commonOnly) await ownMemory.fileIsCommon(dir, false);
  // Where only what the bot remembers changed, the file is as old as it was: the other computers have their own of that (node-sync.mts).
  const since = withoutOwnMemory(content) === withoutOwnMemory(existing) ? await fs.stat(file).catch(() => null) : null;
  await writeInside(dir, file, content);
  if (since) await fs.utimes(file, since.atime, since.mtime);
  if (commonOnly) await ownMemory.fileIsCommon(dir, true);
  if (Buffer.byteLength(content, "utf8") > 24_000)
    console.warn(`[memory] ${bot.slug}'s AGENTS.md is over 24 KB; some harnesses may cut it`);
  await pointClaudeAtAgents(dir);
}

/**
 * A Bot made from a project reads its instructions from files git doesn't track: Claude from
 * CLAUDE.local.md (beside the project's CLAUDE.md), Codex from AGENTS.override.md (instead of the
 * project's AGENTS.md, whose text is copied in when the override is the Bot's own file).
 */
async function writeAdoptedInstructions(adoption: AdoptedBot, block: string) {
  // A project from before a line was added to what git doesn't look at gets it too.
  if (adoption.git) await writeExcludeBlock(adoption.path, adoption.slug, excludePatterns(adoption), { only: true });
  for (const name of [CLAUDE_FILE, CODEX_FILE]) {
    const entry = adoption.files.find((file) => file.path === name);
    if (!entry || entry.mode === "skipped") continue;
    const file = path.join(adoption.path, name);
    const text =
      name === CODEX_FILE && entry.mode === "created"
        ? withProjectAgents(block, await projectAgentsMd(adoption.path))
        : block;
    const content = mergeManaged(await readTextIfExists(file), text);
    await writeInside(adoption.path, file, content);
    if (Buffer.byteLength(content, "utf8") > 32_000)
      console.warn(`[memory] ${adoption.slug}'s ${name} is over 32 KB; Codex cuts project instructions there`);
  }
}
/** Where the Instructions tab reads and writes a Bot's standing instructions (see instructions.mts). */
function instructionsTarget(bot: Bot): InstructionsTarget {
  if (!bot.adopted) return { kind: "agents", botDir: bot.dataDir };
  return {
    kind: "adopted",
    botDir: bot.dataDir,
    renderedFiles: [CLAUDE_FILE, CODEX_FILE].map((name) => path.join(bot.workspaceRoot, name)),
  };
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
/** (#66) The memory snapshot a fresh session reads, with only what the review ledger judged (a bot's heading, comment or unjudged shared line left out). */
async function judgedSnapshot(bot: Bot): Promise<MemorySnapshot> {
  const judge = await memoryReview.judge({ slug: bot.slug, botDir: bot.dataDir });
  const phase = ownMemory.phase(bot.slug);
  const snapshot = await readSnapshot({
    botDir: bot.dataDir,
    sharedFile: sharedMemoryPlaces.pathFor(bot.slug), // (#306) its organization's
    // Until the memory is in two parts, or one again, nobody's conversation has any of it.
    judge: { bot: phase === null || phase === "separate" ? judge.main : () => "", shared: judge.shared },
  });
  if (!(await ownPartInFile(bot))) return snapshot;
  const own = await ownMemory.snapshot(bot.slug);
  return { ...snapshot, bot: [snapshot.bot, own].filter(Boolean).join("\n"), revision: `${snapshot.revision}+${own}` };
}
/** Whether a split bot's `AGENTS.md` has of its memory exactly what is common, whoever wrote it last. True for any other bot's. */
async function saysOnlyCommon(bot: Bot, snapshot?: MemorySnapshot): Promise<boolean> {
  if (!ownMemory.apart(bot.slug) || bot.adopted || (await ownPartInFile(bot))) return true;
  const block = renderMemoryBlock(snapshot ?? (await judgedSnapshot(bot)));
  return memoryIs(await readTextIfExists(path.join(bot.workspaceRoot, "AGENTS.md")), block);
}
/** A bot that can't work for people any more (another AI account, isolation off) and that nobody else reaches has both parts in its file: there is no hook to bring the owner's. */
async function ownPartInFile(bot: Bot): Promise<boolean> {
  if (ownMemory.phase(bot.slug) !== "separate" || (await blockersOf(bot)).length === 0) return false;
  return (await memoryReaders(bot.slug).catch(() => null))?.length === 0;
}
/**
 * Runs the memory watcher's next round soon. A save from the Memory tab calls it: an adopted Bot's memory is in its project,
 * outside the watched `botsRoot`, so no notification would bring the save to its instructions before the minute's fallback.
 */
let memorySnapshotsSoon = () => {};
/** Rewrites a Bot's instructions when its memory changed, so a fresh session sees the new snapshot. */
function startMemoryWatcher() {
  const seen = new Map<string, string>();
  let busy = false;
  let pending = false;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  const reconcile = async () => {
    if (busy) {
      pending = true;
      return;
    }
    busy = true;
    try {
      const [bots, settings] = await Promise.all([mainBots.roster(), getSettings()]);
      for (const bot of bots) {
        try {
          await memoryReview.reconcile({ slug: bot.slug, botDir: bot.dataDir }); // (#66) a line of the person's is put back; a new line is judged before it is read
          const snapshot = await judgedSnapshot(bot);
          // An adopted Bot's AGENTS.override.md also carries the project's AGENTS.md, so follow that file too.
          // Its standing instructions live in .bot/INSTRUCTIONS.md and are copied into the block, so follow that too.
          const signature =
            memorySignature(snapshot) +
            (bot.adopted
              ? createHash("sha256")
                  .update(await projectAgentsMd(bot.workspaceRoot))
                  .update(await fs.readFile(path.join(bot.dataDir, ADOPTED_INSTRUCTIONS), "utf8").catch(() => ""))
                  .digest("hex")
              : "");
          if (seen.get(bot.slug) === signature && (await saysOnlyCommon(bot, snapshot))) continue;
          await writeAgentsMd(bot, settings, snapshot);
          seen.set(bot.slug, signature);
        } catch (error) {
          console.error(`refreshing ${bot.slug}'s memory snapshot failed`, error);
        }
      }
      void memoryWire.sync(bots.map((bot) => ({ slug: bot.slug, dataDir: bot.dataDir }))); // (#112) The same files, copied into memory search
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
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void reconcile();
    }, 250);
    debounceTimer.unref?.();
  };
  memorySnapshotsSoon = schedule;

  const changed = (filename: string | null) => {
    if (
      filename &&
      (filename === ".botapp/shared-memory.md" || (!filename.startsWith(".botapp/") && isAllowedSyncPath(filename)))
    )
      nodeSync.scheduleSync();
    if (!filename || /(?:memory|AGENTS\.override\.md|AGENTS\.md|INSTRUCTIONS\.md|shared-memory\.md)/i.test(filename))
      schedule();
  };
  // On Windows a watch holds the folder's handle, so moving a Bot to trash can fail. What isn't watched is read by the look below.
  if (process.platform === "darwin") watchWhole(cfg.botsRoot, changed, console.warn);
  else if (process.platform !== "win32")
    watchFolders({ root: cfg.botsRoot, wanted: botFolderWanted, onChange: changed, log: console.warn });

  // Reconcile adopted projects outside botsRoot or missed notifications. Startup already refreshes every Bot.
  const fallback = setInterval(() => void reconcile(), process.platform === "win32" ? 3_000 : 60_000);
  fallback.unref();
}
const importingSlugs = new Set<string>();
let botCreateQueue: Promise<unknown> = Promise.resolve();
function withBotCreateLock<T>(fn: () => Promise<T>): Promise<T> {
  const result = botCreateQueue.then(fn);
  botCreateQueue = result.catch(() => {});
  return result;
}
async function createBot(input: NewBot) {
  return withBotCreateLock(() => createBotUnlocked(input));
}
async function createBotUnlocked(
  input: NewBot,
  /** What it comes with. Its memory is in its place before anybody can see the bot: it is what its ledger begins with. */
  seed?: { memory: string; install: (bot: Bot) => Promise<void> },
  origin?: { createdBy: string; brief?: string },
  writers: BotWriters = { name: null, label: null },
) {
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
  if (await holdsHome(dir)) throw Object.assign(new Error(tr("adoptUi.homeFolder")), { status: 409 }); // (#280)
  await startsWithNothing(slug);
  if (seed) {
    await fs.mkdir(dir);
    importingSlugs.add(slug);
  } // Reserve the destination before exposing metadata.
  try {
    await fs.mkdir(path.join(dir, "memory"), { recursive: true });
    await fs.mkdir(path.join(dir, "library"), { recursive: true });
    const mem = path.join(dir, "memory", "MEMORY.md");
    // Made only where nothing is, a link included (an existence check follows one, and the write would too)
    await createFileOnce(mem, seed ? seed.memory : `# ${input.name} memory\n\n`, seed ? 0o600 : 0o644);
    await createFileOnce(path.join(dir, "memory", "log.md"), `# Work log\n\n`);
    await createFileOnce(path.join(appDir, "shared-memory.md"), "# Shared facts (all Bots)\n\n");
    await bornWith(slug, input, writers);
    freshBotDirs.add(path.resolve(dir)); // a running session may have written its .claude already
    const bot = await mainBots.save(
      slug,
      {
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
        // a helper bot made by a bot (`bot_create`): the provisioner delivers `brief` as "From <createdBy>: …".
        ...(origin ? { createdBy: origin.createdBy, ...(origin.brief ? { brief: origin.brief } : {}) } : {}),
        createdAt: new Date().toISOString(),
      },
      { create: true },
    );
    organizationsLink.placeNewBot(slug, origin?.createdBy); // (#306) in the organization it was made in
    // The Bot's folder and managed block exist now; seed the owner's part before T3 starts a session.
    if (typeof input.instructions === "string" && input.instructions.trim())
      await writeBotInstructions(bot, input.instructions);
    // Make the Bot folder a Git repo with an initial commit so T3's native ThreadHandoff works out of the box.
    await ensureBotGitRepo(dir).catch(() => {});
    const targetEnv =
      typeof (input as { environmentId?: unknown }).environmentId === "string"
        ? String((input as { environmentId?: unknown }).environmentId).trim()
        : "";
    const localId = await localEnvironmentId().catch(() => null);
    if (targetEnv && targetEnv !== "local" && targetEnv !== localId) {
      const { machines: list } = await machines.list({ maxAge: 5_000 });
      const settings = await settingsOrDefaults();
      const runtimeMode = runtimeModeFor({}, settings); // a new bot has no level yet: the default's mode
      const remote = await createRemoteBotOnEnvironment({
        pool: environmentPool,
        targetEnvironmentId: targetEnv,
        bot: { name: bot.name },
        // (#306) One of its organization's AI accounts (refused when it has none yet).
        modelSelection: await modelGuard.launchModelOf(slug, bot.model ?? settings.defaultModel),
        runtimeMode,
        workspaceRoot: dir,
        machines: list,
        // (#306) Its MCP servers are off on that machine before its main conversation is opened there (a second try for a slow T3).
        beforeThread: async (projectId) => {
          if (!(await switchOffForNewBot(slug, targetEnv, projectId)))
            await requireStartedOff(slug, targetEnv, projectId);
          else await holdToOrganization(slug, targetEnv, projectId, { strict: true }); // (#306) its organization's only
        },
      });
      const updated = await saveBot(
        slug,
        remotePlacementPatch({
          environmentId: targetEnv,
          projectId: remote.projectId,
          mainThreadId: remote.mainThreadId,
          policy: "portable",
        }),
      );
      await writeMcpConfig(dir, slug, undefined, updated.executorApproval, {
        environmentId: targetEnv,
        projectId: remote.projectId,
      }).catch(() => {});
      return updated;
    }
    // Skills land before the provisioner sees the Bot, so T3 never starts on a half-copied skill.
    if (seed) {
      await seed.install(bot);
      importingSlugs.delete(slug);
    }
    await provisioner?.runNow();
    return (await getBot(slug)) ?? bot;
  } catch (error) {
    // The reservation holds until the folder is gone, so nothing picks up a half-removed Bot.
    if (seed) {
      await fs.rm(dir, { recursive: true, force: true }).finally(() => importingSlugs.delete(slug));
    }
    throw error;
  }
}
/** A slug no Bot uses yet: not a folder in BOTS_ROOT, and not a Bot made from a project. */
async function freeSlug(name: string) {
  const base = slugify(name);
  const adopted = new Set((await readAdopted(cfg.botsRoot)).map((entry) => entry.slug));
  let slug = base,
    n = 2;
  while (existsSync(path.join(cfg.botsRoot, slug)) || adopted.has(slug)) slug = `${base}-${n++}`;
  // checked before any folder is made, so a name that can't be a slug leaves nothing behind.
  if (!SLUG_RE.test(slug))
    throw Object.assign(
      new Error("That name can't be made into a Bot's folder name. Start it with a letter or a digit."),
      { status: 400 },
    );
  return slug;
}

// ---------- Bots made from existing projects ----------
/** A T3 project as /api/projects lists it; only the fields used here. */
type T3ProjectRow = {
  id: string;
  title?: string;
  workspaceRoot?: string;
  deletedAt?: string | null;
  archivedAt?: string | null;
};
async function t3Projects(timeout = 15_000): Promise<T3ProjectRow[]> {
  requireLocalT3();
  const { projects } = await projectsClient.http("/api/projects", { signal: AbortSignal.timeout(timeout) });
  return (projects ?? []).filter((project: T3ProjectRow) => project.id && project.workspaceRoot && !project.deletedAt);
}
// Why a project's folder can't become a Bot, or null. A Bot can write its own folder, so a folder that holds
// the Bots folder (and .botapp: access levels, settings, the session secret) or the data folder (tokens, the Vault
// key) never becomes one. Nor does a folder that is itself a link: writeInside refuses every write into it.
// Real paths are compared, so a link above the folder can't hide what it holds.
async function adoptionProblem(
  dir: string,
): Promise<{ why: Exclude<FolderRefusal["why"], "bot">; text: string } | null> {
  // a folder whose real path can't be read can't be judged, so it is refused, alone: macOS answers EPERM for
  // Documents, Desktop or Downloads until Kinbot's runtime has Full Disk Access, and one such project must not fail the list.
  // Only that folder's own access errors: anything else, about the Bots or data folder included, still fails the request.
  const unreadable = await unreadableFolder(dir);
  if (unreadable)
    return {
      why: "unreadable",
      text: `${PRODUCT_NAME} can't read this project's folder (${unreadable}).${process.platform === "darwin" ? " On a Mac, give the program that runs it Full Disk Access in System Settings › Privacy & Security." : ""}`,
    };
  if (await holdsHome(dir)) return { why: "home", text: tr("adoptUi.homeFolder") }; // (#280)
  if (await holdsFolder(cfg.botsRoot, dir))
    return { why: "bots", text: "Projects in the Bots folder are Bots already." };
  if ((await holdsFolder(dir, cfg.botsRoot)) || (await holdsFolder(dir, dataRoot)))
    return {
      why: "holds-bots",
      text: "This project's folder holds the Bots folder, which a Bot must not be able to change.",
    };
  if ((await fs.lstat(dir).catch(() => null))?.isSymbolicLink())
    return {
      why: "link",
      text: "This project's folder is a link. Add the folder it points to in T3, and make a Bot of that.",
    };
  return null;
}
const adoptionRefusal = async (dir: string) => (await adoptionProblem(dir))?.text ?? null;
/** Why a room's bots can't work in a folder: the same, and the folder of a bot made from a project, whose own instructions are in it. */
async function folderRefusal(dir: string): Promise<FolderRefusal | null> {
  const problem = await adoptionProblem(dir);
  if (problem) return { why: problem.why };
  const local = await localEnvironmentId().catch(() => null);
  for (const bot of await listBots())
    if (
      bot.adopted &&
      !isRemoteBot(bot, local) &&
      (await holdsFolder(bot.workspaceRoot, dir)) &&
      (await holdsFolder(dir, bot.workspaceRoot))
    )
      return { why: "bot", bot: bot.name };
  return null;
}
/**
 * This machine's T3 projects that could become Bots: not already a Bot, and not inside the Bots folder. `forRoom`: those a room could
 * work in (room-folder.mts), with those that are a Bot already, which `roomProjects` says why not of.
 */
async function adoptableProjects(forRoom = false) {
  const [projects, bots] = await Promise.all([t3Projects(), listBots()]);
  const refused = await Promise.all(projects.map((project) => adoptionRefusal(project.workspaceRoot!)));
  // (#84) a folder Kinbot can't read (macOS without Full Disk Access) is listed with why, so it doesn't just vanish, and so is the
  // home folder (#280); the rest refused stays out.
  const explained = await Promise.all(
    projects.map(
      async (project, index) =>
        refused[index] !== null &&
        ((await unreadableFolder(project.workspaceRoot!).then(Boolean, () => false)) ||
          (await holdsHome(project.workspaceRoot!))),
    ),
  );
  const taken = (project: T3ProjectRow, index: number) =>
    (!forRoom &&
      bots.some((bot) => bot.projectId === project.id || samePath(bot.workspaceRoot, project.workspaceRoot!))) ||
    (refused[index] !== null && !explained[index]);
  return Promise.all(
    projects
      .flatMap((project, index) =>
        taken(project, index) ? [] : [{ project, blocked: explained[index] ? refused[index]! : undefined }],
      )
      .map(async ({ project, blocked }) => ({
        id: project.id,
        title: project.title ?? path.basename(project.workspaceRoot!),
        workspaceRoot: project.workspaceRoot!,
        environmentId: LOCAL_ENVIRONMENT,
        archived: Boolean(project.archivedAt),
        exists: existsSync(project.workspaceRoot!),
        git: blocked
          ? false
          : await gitRepo(project.workspaceRoot!).then(
              (repo) => Boolean(repo),
              () => false,
            ),
        ...(blocked ? { blocked } : {}),
      })),
  );
}
/** (beta) The projects of this computer a room could work in, and why not for those it can't. */
async function roomProjects() {
  return Promise.all(
    (await adoptableProjects(true)).map(async (project) => {
      const refused = project.exists ? await folderRefusal(project.workspaceRoot) : null;
      if (refused?.why === "bot") return { ...project, blocked: tr("roomFolder.why.bot", { bot: refused.bot }) };
      const why = !project.exists ? "missing" : refused && (refused.why === "home" ? "home" : "unreadable");
      if (!why) return project;
      const title = why === "home" ? tr("roomFolder.homeName") : project.title;
      return { ...project, title, blocked: tr(`roomFolder.why.${why}`) };
    }),
  );
}
type AdoptRequest = NewBot & { projectId?: unknown; threadId?: unknown; environmentId?: unknown };
/**
 * Makes a Bot of an existing T3 project, in place: the Bot works in the project's folder and reuses
 * its T3 project, and either one of its threads (history included) or a new one as its main thread.
 */
async function adoptProject(input: AdoptRequest) {
  const projectId = typeof input.projectId === "string" ? input.projectId : "";
  const threadId = typeof input.threadId === "string" && input.threadId ? input.threadId : null;
  const requestedEnv = typeof input.environmentId === "string" ? input.environmentId.trim() : "";
  const localId = await localEnvironmentId().catch(() => null);
  if (requestedEnv && requestedEnv !== "local" && requestedEnv !== localId) {
    input = objectAvatarPatch(colorPatch(input));
    const picture = input.avatarImage == null ? null : await decodeAvatarImage(input.avatarImage);
    const [{ machines: list }, bots, settings] = await Promise.all([
      machines.list({ maxAge: 5_000 }),
      listBots(),
      settingsOrDefaults(),
    ]);
    const runtimeMode = runtimeModeFor({}, settings);
    return adoptRemoteProject({
      pool: environmentPool,
      environmentId: requestedEnv,
      projectId,
      threadId,
      name: typeof input.name === "string" ? input.name : undefined,
      machines: list,
      existingAdopted: takenProjects(bots, localId),
      modelSelection: input.model ?? settings.defaultModel,
      runtimeMode,
      // (#89) The same refusal a project on this machine gets, and (#280) one by the path alone: its disk can't be looked at from here.
      refuse: async (dir) => (looksLikeHome(dir) ? tr("adoptUi.homeFolderAway") : adoptionRefusal(dir)),
      register: async (adoption) => {
        const slug = await freeSlug(adoption.project.title);
        const dir = botDir(slug);
        await startsWithNothing(slug, { project: true }); // the project's MCP servers are the owner's own
        await createRemoteAdoptedData(cfg.botsRoot, dir, adoption.project.title); // (#89) The guarded write a local adoption makes
        await bornWith(slug, { name: String(adoption.patch.name ?? ""), label: input.label });
        const saved = await mainBots.save(
          slug,
          {
            ...adoption.patch,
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
            model: input.model ?? null,
            createdAt: new Date().toISOString(),
          },
          { create: true },
        );
        await writeMcpConfig(dir, slug, undefined, saved.executorApproval, {
          environmentId: requestedEnv,
          projectId: adoption.project.id,
        }).catch(() => {});
        nodeSync.scheduleSync();
        return saved;
      },
    });
  }
  const project = (await t3Projects()).find((candidate) => candidate.id === projectId);
  if (!project) throw Object.assign(new Error("That project isn't on this machine."), { status: 404 });
  const dir = project.workspaceRoot!;
  const bots = await listBots();
  if (bots.some((bot) => bot.projectId === project.id || samePath(bot.workspaceRoot, dir)))
    throw Object.assign(new Error("That project is already a Bot."), { status: 409 });
  const refusal = await adoptionRefusal(dir);
  if (refusal) throw Object.assign(new Error(refusal), { status: 409 });
  if (
    !(await fs.stat(dir).then(
      (stat) => stat.isDirectory(),
      () => false,
    ))
  )
    throw Object.assign(new Error("That project's folder isn't on this machine."), { status: 409 });
  if (threadId) {
    const thread = (await shellThreads(false)).find((candidate) => candidate.id === threadId) as
      (BotThread & { worktreePath?: string | null }) | undefined;
    if (!thread || thread.projectId !== project.id)
      throw Object.assign(new Error("That thread isn't in this project."), { status: 400 });
    // The Bot's files are in the project's own folder; a thread in another worktree would never read them.
    if (thread.worktreePath && !samePath(thread.worktreePath, dir))
      throw Object.assign(
        new Error(
          "That thread works in a separate worktree. Pick a thread in the project's own folder, or start a new conversation.",
        ),
        { status: 400 },
      );
  }
  input = objectAvatarPatch(colorPatch(input));
  const picture = input.avatarImage == null ? null : await decodeAvatarImage(input.avatarImage);
  const name =
    typeof input.name === "string" && input.name.trim() ? input.name.trim() : (project.title ?? path.basename(dir));
  const slug = await freeSlug(name);
  await startsWithNothing(slug, { project: true }); // the project's MCP servers are the owner's own
  const git = await gitRepo(dir);
  const { files, createdDirs } = await planAdoption(dir, git);
  const entry: AdoptedBot = {
    slug,
    path: dir,
    environmentId: LOCAL_ENVIRONMENT,
    projectId: project.id,
    adoptedAt: new Date().toISOString(),
    git,
    files,
    createdDirs,
    codexTrust: false,
  };
  // Git ignores the Bot's files before the first one exists, so `git status` never shows them.
  if (git) await writeExcludeBlock(dir, slug, excludePatterns(entry));
  try {
    await createAdoptedData(dir, name);
    await createFileOnce(path.join(appDir, "shared-memory.md"), "# Shared facts (all Bots)\n\n");
    await registerAdopted(cfg.botsRoot, entry);
    adoptedProjectsChanged();
    await bornWith(slug, { name, label: input.label });
    await mainBots.save(
      slug,
      {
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
      },
      { create: true },
    );
  } catch (error) {
    // Leave the project as it was found.
    await undoAdoption(entry).catch((undoError) => console.error(`undoing ${slug}'s adoption failed`, undoError));
    await removeInside(dir, path.join(dir, ".bot"), "tree"); // The project is the Bot's folder
    throw error;
  }
  console.log(`bots: made ${slug} from the project at ${dir}${threadId ? " with its existing thread" : ""}`);
  await provisioner?.runNow();
  return (await getBot(slug))!;
}
/** Everything but the archive: the Bot's files and exclude lines, Codex trust, and its registry entry. */
async function undoAdoption(entry: AdoptedBot) {
  await undoAdoptionFiles(entry);
  if (entry.codexTrust) await untrustInCodex(entry.path);
  await unregisterAdopted(cfg.botsRoot, entry.slug);
  adoptedProjectsChanged();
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
        await hardenClaude(entry.path, false, false, undefined, true); // Kinbot's sandbox settings come out before the merge is undone
        await undoAdoptionFiles(entry);
        if (entry.codexTrust) await untrustInCodex(entry.path);
        archive = await archiveAdoptedData(cfg.botsRoot, entry);
        await unregisterAdopted(cfg.botsRoot, entry.slug);
        adoptedProjectsChanged();
      });
    } finally {
      releasing.delete(slug);
    }
  });
  console.log(`bots: ${slug} is a plain project again${archive ? `; its memory and library are in ${archive}` : ""}`);
  return { bots, archive };
}

async function refreshAllAgentsMd() {
  await mainBots.refreshInstructions();
}

/** The projects bots were made from, whose `.claude` the wrapper and every bot's hardening lock (ISOLATION.md). */
async function syncAdoptedProjects() {
  isolationPaths.adoptedProjects = (await readAdopted(cfg.botsRoot)).map((entry) => entry.path);
}
/** What is above the bots' folders that Kinbot didn't put there, which their sessions read or run. Health says it; nothing is deleted. */
function filesAbove() {
  return findAbove(isolationPlan(isolationPaths).above);
}
/** (#280) The bots here whose folder is the home folder or holds it, from before that was refused. Health says it; they keep working. */
async function homeBots() {
  const [bots, projects] = await Promise.all([listBots().catch(() => []), t3Projects(3_000).catch(() => [])]);
  const found = await Promise.all(
    bots.map(async ({ name, workspaceRoot, projectId }) => {
      // T3 can give the project another folder later, and the bot's conversations start in that one.
      const now = projects.find((project) => project.id === projectId)?.workspaceRoot;
      for (const folder of [workspaceRoot, now]) if (folder && (await holdsHome(folder))) return { name, folder };
      return null;
    }),
  );
  return found.filter((bot) => bot !== null);
}
/** After a bot was made from a project or released. Not awaited: a caller may be in the bots' own queue. */
function adoptedProjectsChanged() {
  void syncAdoptedProjects()
    .then(() => containerAccess.sync())
    .then(() => isolation.exclusive(async () => isolation.refresh()))
    .then(() => (isolationEnabled(dataRoot) ? refreshAllAgentsMd() : undefined))
    .catch((error) =>
      console.warn("[isolation] Couldn't lock the projects' .claude:", error instanceof Error ? error.message : error),
    );
}
/**
 * (#306) With a second organization, a bot's session stops finding the first one's shared memory in `.botapp`
 * (isolation.mts `sharedMemoryApart`): the wrapper is written again when that changes, as for an adopted project.
 */
let sharedMemoryWasApart = false;
function sharedMemoryMaybeMoved() {
  const apart = sharedMemoryPlaces.separate();
  if (apart === sharedMemoryWasApart) return;
  sharedMemoryWasApart = apart;
  void isolation
    .exclusive(async () => isolation.refresh())
    .then(() => (isolationEnabled(dataRoot) ? refreshAllAgentsMd() : undefined))
    .catch((error) =>
      console.warn(
        "[isolation] Couldn't write the wrapper for the organizations' shared memory:",
        error instanceof Error ? error.message : error,
      ),
    );
}
setInterval(sharedMemoryMaybeMoved, 60_000).unref();

// ---------- Executor ----------
async function executorStatus(config = executorConfig) {
  const out: ReturnType<typeof publicExecutorConfiguration> & { connections: unknown[]; error?: string } = {
    ...publicExecutorConfiguration(config),
    connections: [],
  };
  if (!out.configured) return out;
  if (!out.hasToken) return { ...out, error: "Executor needs a server access token." };
  try {
    out.connections = await executorClient(config.active, config).apps();
  } catch (error) {
    out.error = (error as Error).message;
  }
  return out;
}
function executorClient(backend: string = executorConfig.active, config = executorConfig) {
  if (backend !== config.active)
    throw Object.assign(new Error("This connection belongs to another Executor backend"), { status: 409 });
  return createExecutorClient(config.profile);
}

// ---------- Vault ----------
// A T3 RPC connection for looking up the Bots' browser tabs, opened on first use.
// One connection at a time. Callers that arrive while it opens share it, a close from a replaced socket is ignored,
// and every real new connection (first start, or after a drop) reapplies every bot's access level (set once the reconciler exists).
let onT3Connected: () => void = () => {};
const t3Link = createSharedConnection<T3Client>({
  open: async () => {
    // The client's own deadline bounds the ticket request and the WebSocket open; it is lifted once connected, so a call keeps its callers' limits.
    const c = new T3Client({
      baseUrl: cfg.t3Url,
      token,
      clientLabel: "bot-gateway-vault",
      beforeRequest: checkProfileT3,
      timeoutMs: T3_CONNECT_TIMEOUT_MS,
    });
    c.gate = (tag, payload) => botPause.guard(null, tag, payload);
    await c.connect();
    c.timeoutMs = undefined;
    return withOrigins(c); // (#423) an answer that went on keeps the run it began with in every read of its conversation
  },
  watchClose: (c, closed) => c.ws.addEventListener("close", closed),
  onConnected: () => onT3Connected(),
  onLost: () => t3Reconnector.soon(),
  onFailed: () => t3Reconnector.soon(), // a failed or timed-out open backs off, whoever asked for it
  close: (c) => c.close(),
});
const t3Reconnector = createReconnector(() => t3rpc());
async function t3rpc() {
  requireLocalT3(); // upstream: a remote-only gateway has no local T3
  return t3Link.get();
}
/** A conversation as T3 has it on record: null when it has none, and an error when it doesn't answer. */
const t3RecordOf = (threadId: string) =>
  recordOf(async () => (await t3rpc()).call("orchestration.getThreadProjection", { threadId }, { timeoutMs: 15_000 }));
async function environmentForThread(threadId: string): Promise<string | null> {
  return environmentForRoomPayload({ threadId });
}
const { listServerTabs, typeIntoTab } = createPreviewBroker({
  environmentForThread,
  environmentPool,
  resolveEnvironment,
});
// T3's browser stream shows a Bot's own tabs only (#119): the thread is one of a Bot's, and T3 lists the tab for it.
/** The most a stream download may carry through the gateway: a page, a PDF or a spreadsheet, not a disk image. */
const PREVIEW_DOWNLOAD_MAX_BYTES = 256 * 1024 * 1024;
/** Who a request is, for what must stay with one session (control of a tab, a clear token): a hash of its login, never the login. */
function sessionKeyOf(req: IncomingMessage): string {
  const jar = cookies(req);
  return createHash("sha256")
    .update(account?.live(req)?.device.id ?? jar[COOKIE] ?? accessTokenFrom(req, jar) ?? "none")
    .digest("hex")
    .slice(0, 32);
}
const previewStreams = createStreamRegistry();
const profileClear = createProfileClear({
  gate: (...args) => previewGate(...args),
  tabProfile: async (environmentId, threadId, tabId) => {
    const listed = await environmentPool.call<{ sessions?: { runtime?: string; tabId: string; profileId?: string }[] }>(
      environmentId === readLocalEnvironmentId.last() ? null : environmentId,
      "preview.list",
      { threadId },
      10_000,
    );
    return (
      (listed?.sessions ?? []).find((session) => session.runtime === "server" && session.tabId === tabId)?.profileId ??
      null
    );
  },
  clear: async (environmentId, profileId) => {
    await environmentPool.call(
      environmentId === readLocalEnvironmentId.last() ? null : environmentId,
      "preview.clearProfile",
      { profileId },
      30_000,
    );
  },
});
const previewGate = createPreviewGate({
  ownsThread: async (environmentId, threadId) => {
    const key = !environmentId || environmentId === readLocalEnvironmentId.last() ? "local" : environmentId;
    const bots = (await botsByEnvironment()).get(key) ?? [];
    const thread = (await shellThreads(false, key)).find((candidate) => candidate.id === threadId);
    return !!thread && !!botThreadOwner(bots)(thread);
  },
  serverTabs: async (environmentId, threadId) => {
    const listed = await environmentPool.call<{ sessions?: { runtime?: string; tabId: string }[] }>(
      environmentId === readLocalEnvironmentId.last() ? null : environmentId,
      "preview.list",
      { threadId },
      10_000,
    );
    return (listed?.sessions ?? []).filter((session) => session.runtime === "server").map((session) => session.tabId);
  },
});

const projectTools = {
  tools: PROJECT_TOOLS,
  call: createProjectTools({ projects, appUrl, log: (line) => console.log(line) }),
  instructions:
    "Also the user's Projects board (projects_* tools): their projects, to-dos, machines, what runs where, repos and links, shown live on their Projects page.",
};

// a helper bot is made here, by the same code as the owner's New bot, not by a bot writing a folder in the bots' folder.
const createHelperBot = async (
  input: Parameters<typeof createBotUnlocked>[0],
  origin: { createdBy: string; brief?: string },
) => {
  const created = await withBotCreateLock(() => createBotUnlocked(input, undefined, origin));
  events.emit("bots", { action: "created", slug: created.slug });
  return created;
};
const auditHelper = ({
  botSlug,
  action = "bot_create",
  target,
  status,
  details,
}: {
  botSlug: string;
  action?: string;
  target: string | null;
  status: "ok" | "denied";
  details: Record<string, unknown>;
}) => {
  try {
    db.recordAudit({ botSlug, action, target, status, details });
  } catch {
    /* best-effort audit, as for every tool */
  }
};
// A bot's request while the setting is "Ask me first": it waits in `.botapp/helper-requests.json` for the owner (Needs you), and the owner's answer
// is told to the bot in its own conversation, through the same post the machine alerts use (made when first needed: it reads what is set up later).
let botPoster: ReturnType<typeof makeAlertPost> | undefined;
const helperRequests = createHelperRequests({
  file: path.join(appDir, "helper-requests.json"),
  getBot: async (slug) => getBot(slug),
  create: createHelperBot,
  audit: auditHelper,
  notify: async (slug, text) => {
    const bot = await getBot(slug);
    if (!bot?.mainThreadId) return console.log(`helper bots: ${slug} has no conversation to tell yet`);
    await (botPoster ??= makeAlertPost())(bot.mainThreadId, text);
  },
  onChange: () => events.emit("helper-requests", {}),
  log: (line) => console.log(line),
});
const helperBotTools = createHelperBotTools({
  getBot: async (slug) => getBot(slug),
  mode: async () => parseHelperBotsMode((await settingsOrDefaults()).helperBots),
  ask: (creator, input, brief) => helperRequests.ask(creator, input, brief),
  used: (botSlug, since) => helperRequests.used(botSlug, () => db.countAudit({ botSlug, action: "bot_create", since })),
  audit: auditHelper,
  create: createHelperBot,
  log: (line) => console.log(line),
});

const routineProgressTools = {
  tools: ROUTINE_PROGRESS_TOOLS,
  call: createRoutineProgressTools({
    log: (line) => console.log(line),
    mayWrite: async (routineId, auth) => {
      if (!auth) return false;
      const people = peopleOf(await turnsOf(auth));
      return people.every(({ personId }) => personId === routineAuthors.authorOf(routineId)?.personId);
    },
    ownDir: async (auth) =>
      auth && (await ownMemory.conversation(auth.botSlug, auth.conversation)) ? ownMemory.ownDir(auth.botSlug) : null,
    // In the bot's folder a note stays only where Kinbot knows it saved it for a conversation people read, on T3's own record of the call.
    saving: async (_auth, { slug, routineId, content }, save) => {
      if (!ownMemory.apart(slug)) return save();
      const from = (await memoryEvidence(slug, { note: { routineId, content } }).catch(() => null))?.origin?.threadId;
      const side = from ? await memorySideOf(slug, from).catch(() => null) : null;
      if (side === "mine") return save();
      return (side ? ownMemory.commonNote : ownMemory.noteLater)(slug, { routineId, content }, save);
    },
    place: (slug, routineId) => ownMemory.placeNote(slug, routineId),
  }),
  instructions:
    "Also one progress note per routine you run (routine_progress_* tools), kept in your own folder: where a routine's work stands between fresh runs.",
};

const chatNameTools = {
  tools: CHAT_NAME_TOOLS,
  call: createChatNameTools({
    titles: chatTitles,
    getBot: async (slug) => getBot(slug),
    threads: async () => ((await t3Adapter.getShellSnapshot()).threads ?? []) as NameableThread[],
    rename: async (threadId, title) => {
      await (
        await t3rpc()
      ).dispatch({ commandId: randomUUID(), type: "thread.metadata.update", threadId, title }, { timeoutMs: 15_000 });
    },
    theirs: async (auth) => {
      const turns = await turnsOf(auth);
      const person = await guestReads(auth.botSlug, null, turns);
      return (
        person &&
        (async (threadId) =>
          turns.some((turn) => turn.threadId === threadId) && (await person.conversation(threadId)) !== null)
      );
    },
    log: (line) => console.log(line),
  }),
  instructions:
    "After your first reply in a new chat, name it once with chat_name_set (two to six words, in the chat's language, never mentioned in your reply); a name the person gave is never changed.",
};

const uiTools = createUiTools({ log: (line) => console.log(line) });
const locationTools = createLocationTools({
  log: (line) => console.log(line),
  // (#303) The one chat of the bot that is running now (none or several: unknown, so refused), and what its history says.
  turnFor: async (slug) => {
    const bot = await getBot(slug);
    if (!bot) return null;
    const roomList = await rooms.list();
    // Its room threads count too, whatever project they sit in: an ask from one must be found, to be refused.
    const inRooms = roomList
      .flatMap((room) => room.members)
      .filter((member) => member.slug === slug && member.threadId);
    const running = busyBotThreads(await shellThreads(), [
      bot,
      ...inRooms.map((member) => ({ mainThreadId: member.threadId })),
    ]).filter((thread) => !thread.lineage?.parentThreadId);
    if (running.length !== 1) return null;
    const threadId = running[0]!.id;
    const room = roomThreadIds(roomList).includes(threadId);
    return { threadId, room, ...readLocationTurn(await previewProjection(threadId), room) };
  },
});

// (#297) A bot's changes to itself go through here, kept in the keys' folder so Undo can put back what was there. (#300) app_connect too.
const selfChanges = createSelfChanges({ dir: path.join(keysDir, "self-changes"), beforeWrite: checkKeys });
/** A bot whose folder is on this machine; one on another machine changes itself there. */
const changingBot = async (slug: string) => {
  const bot = await getBot(slug).catch(() => null);
  return bot && bot.workspaceRoot && (!bot.environmentId || bot.environmentId === "local")
    ? { slug: bot.slug, workspaceRoot: bot.workspaceRoot }
    : null;
};
const instructionsSubject = (slug: string): ChangeSubject => {
  const bot = async () => {
    const found = await getBot(slug);
    if (!found) throw new Error("Bot not found");
    return found;
  };
  return {
    read: async () => String((await loadInstructions(await bot())).text ?? ""),
    async write(value) {
      const found = await bot();
      const current = await loadInstructions(found);
      const settings = found.adopted ? await getSettings() : null;
      const result = await saveInstructions(instructionsTarget(found), {
        text: value ?? "",
        expectedRevision: current.revision,
      });
      if (!result.ok) throw Object.assign(new Error(result.message), { status: 400 });
      if (settings) await writeAgentsMd(found, settings);
      nodeSync.scheduleSync();
    },
    problem: async (value) => instructionsProblem(instructionsTarget(await bot()), value),
  };
};
const selfChangeSubject: SubjectOf = (bot, change) =>
  change.kind === "instructions"
    ? instructionsSubject(bot.slug)
    : change.kind === "skill"
      ? skillSubject(bot.workspaceRoot, change.target)
      : settingSubject(bot.workspaceRoot, change.target);
const selfChangeUpdated = (slug: string) => events.emit("bots", { action: "updated", slug });
const selfChangeTools = createSelfChangeTools({
  changes: selfChanges,
  bot: (found) => changingBot(found.slug),
  subjectOf: selfChangeSubject,
  onChange: selfChangeUpdated,
  log: (line) => console.log(line),
  asksFirst: (slug) => offerParts.heardBy(slug),
  instruct: (slug, wanted, auth) => askInstructions(slug, wanted, auth),
});
const dashboardToolSet = createDashboardTools({ dashboard, log: (line) => console.log(line) });
const dashboardTools: typeof dashboardToolSet = {
  ...dashboardToolSet,
  // (stage 4) a routine a tool call makes is the bot's doing in the action log
  call: (name, args, context) =>
    actionLogWire.asBot(context.auth.botSlug, () => dashboardToolSet.call(name, args, context)),
};
const selfChangeRoutes = createSelfChangeRoutes({
  changes: selfChanges,
  bot: changingBot,
  subjectOf: selfChangeSubject,
  mask: masker.maskValue,
  onChange: selfChangeUpdated,
  send,
  readBody,
  requireJson,
});

// (section 51) What a bot offers to learn. Only the server's owner sees it and says yes, and the skill is written as the bot's own
// change to itself, with Undo. The push is the owner's alone too; to the chat apps it goes as an approval's note does, with a link.
const offerSkills = createOfferSkills({
  bot: changingBot,
  changes: selfChanges,
  subjectOf: selfChangeSubject,
  // What came from the store or from the owner's own skills has an original elsewhere: it isn't improved here.
  records: {
    get: async (slug) => ({ ...(await skillsRecords.get(slug)), ...(await computerSkills.records.get(slug)) }),
  },
  onChange: selfChangeUpdated,
});
const offerPush = (offer: SkillOffer, kind: "waiting" | "resolved") => {
  const payload = {
    title: tr(offer.instructions ? "offer.push.instructions" : "offer.push.title", { bot: offer.bot.name }),
    body: kind === "waiting" ? masker.maskNotice(offer.text.title) : "",
    url: "/?page=needs",
    tag: `skill-offer:${offer.id}`,
    kind,
    bot: offer.bot.slug,
    timestamp: Date.now(),
  };
  void channelHub.needsYou(payload).catch(() => {});
  void pushStore
    .send(payload as Parameters<typeof pushStore.send>[0], { audience: { people: new Set(), owner: true } })
    .catch((error: Error) => console.warn(`[skill offers] push: ${error.message}`));
};
const offerParts = createOfferParts({
  own: () => ownMemory,
  common: () => memoryReview.ledger,
  botOf: async (slug) => {
    const bot = await getBot(slug);
    return bot && { slug, botDir: bot.dataDir };
  },
  peopleTalk: async (slug) => (await hearsFrom(slug)).people,
});
const skillOffers = createSkillOffers({
  file: path.join(keysDir, "skill-offers.json"),
  beforeWrite: checkKeys,
  skills: offerSkills,
  async botsFor(slug) {
    const store = organizationsLink.store();
    const [all, here] = await Promise.all([listBots(), localEnvironmentId().catch(() => null)]);
    const org = store?.botOrganization(slug) ?? null;
    return all
      .filter((bot) => bot.slug === slug || (store?.botOrganization(bot.slug) ?? null) === org)
      .toSorted((a, b) => Number(b.slug === slug) - Number(a.slug === slug))
      .map((bot) => ({ slug: bot.slug, name: bot.name, remote: isRemoteBot(bot, here) }));
  },
  heardBy: offerParts.heardBy,
  mask: masker.mask,
  words: (_offer, title, improved) => ({
    summary: tr(improved ? "offer.change.improved" : "offer.change.learned", { title }),
    detail: tr("offer.change.detail"),
  }),
  onChange: () => events.emit("skill-offers"),
  onAsked: (offer) => offerPush(offer, "waiting"),
  onSettled: (offer) => offerPush(offer, "resolved"),
  log: (line) => console.log(line),
});
const offerLook = createOfferEvidence({
  threadsNow: botThreadsNow,
  projection: async (threadId) => (await wholeConversation(threadId)) ?? null,
  ownerOf: async (threadId) => (await findThreadOwner(threadId))?.bot.slug ?? null,
  rooms: () => threadRooms(),
  readers: async (room) => (onlyOwner() ? [] : roomReaders(room)),
  whose: whoseConversations,
  flags: offerParts.flags,
  memory: offerParts.memory,
  botDirOf: async (slug) => (await getBot(slug).catch(() => null))?.dataDir ?? null,
});
const offerAsks = {
  look: offerLook,
  bot: async (slug: string) => ((await changingBot(slug)) ? { slug, name: (await getBot(slug))?.name ?? slug } : null),
  answersPeople: async (auth: { botSlug: string }) => peopleOf(await turnsOf(auth)).length > 0,
  commonOnly: offerParts.commonOnly,
};
const askInstructions = createInstructionsAsk({ offers: skillOffers, ...offerAsks });
const skillOfferTools = createSkillOfferTools({
  offers: skillOffers,
  ...offerAsks,
  similar: offerSkills.similar,
  chats: async (slug) =>
    (
      await ownChats(slug, {
        threads: await shellThreads(false),
        projectId: await botProject(slug),
        inRooms: new Set(roomThreadIds(await threadRooms())),
        whose: whoseConversations,
      })
    ).map((one) => ({ ...one, title: masker.maskNotice(one.title) })),
  mask: masker.mask,
  log: (line) => console.log(line),
});
const skillOfferRoutes = createSkillOfferRoutes({
  offers: skillOffers,
  isOwner: (req) => gatePrincipalOf(req)?.kind !== "person",
  knowsBot: async (slug) => Boolean(await getBot(slug).catch(() => null)),
  send: (res, status, body, headers) => send(res, status, body, headers),
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
});

function combineExtras(...sources: (ExtraTools | null)[]): ExtraTools | null {
  const list = sources.filter((source): source is ExtraTools => Boolean(source));
  if (list.length === 0) return null;
  return {
    tools: list.flatMap((source) => source.tools),
    instructions: list
      .map((source) => source.instructions)
      .filter(Boolean)
      .join(" "),
    call(name, args, context) {
      const source = list.find((candidate) => candidate.tools.some((tool) => tool.name === name));
      if (!source) throw new Error(`Unknown tool ${name}`);
      return source.call(name, args, context);
    },
  };
}

/** Accept a Bot's own workspace bearer; the shared secret itself is no bot (#306) and is refused (`explainRetired`). */
async function resolveMcpAuth(raw: string): Promise<McpAuth | null> {
  for (const bot of await listBots()) {
    if (tokenMatches(raw, workspaceToken(bot.slug))) {
      retiredKeys.forgive(bot.slug);
      return { botSlug: bot.slug };
    }
  }
  return null;
}

// (#101) Executor's MCP for the bots, with Executor's token added here and the bot's approval mode applied on every request.
const executorElicitation = (approval: Bot["executorApproval"]) =>
  approval === "automatic" ? ("automatic" as const) : approval === "ask" ? ("model" as const) : undefined;
// (stage 2.11) What a bot's own tools may do while it answers a person in a room: their role's, read from the rooms file.
// (stage 3) Rooms and private chats: a person's turn in either is checked, also against the team's spend limits.
const guestToolGuard = createGuestToolGuard(() => threadRooms(), teamSpend);
// ("Acesso fino") What each bot may do in each app, the calls that wait for a person, and who may answer them.
const hearsFrom = createHearsFrom({
  onlyOwner,
  rooms: () => threadRooms(),
  readers: (room) => roomReaders(room),
  reaches: (channel, slug) => channelHub.reaches(channel, slug),
});
const fineAccess = createFineAccess({
  accessChanged: (slug) => appsChanged(slug),
  executorRequest: (slug, init) => executorProxy.request(slug, init),
  executorGeneration: (slug) => executorProxy.generation(slug),
  executorNever: async (slug) => Boolean(neverSendsFile(await approvalRules.get(slug))),
  keysDir,
  dataDir: appDir,
  baselineMs: Number(process.env.KINBOT_BASELINE_MS) || undefined, // for tests; 3 s otherwise
  checkKeys,
  // Every bot there is, one whose bot.json can't be read or whose disk isn't mounted included (as the Vault's lists do).
  existingBots: async () => {
    const homes = await mainBotHomes.all().catch(() => new Map<string, unknown>());
    return [...new Set([...(await botFolders()).map(({ slug }) => slug), ...homes.keys()])];
  },
  executorProfile: (slug) => connectionsLink.executorFor(slug).profile,
  executorOn: (slug) => connectorBots.executorFor(slug),
  mcpServers: async (slug) => {
    const list = await mcpServers().list();
    const own =
      (list.projects as Record<string, Record<string, { enabled?: boolean }>>)[(await botProject(slug)) ?? ""] ?? {};
    const all = list.servers as Record<string, { enabled?: boolean }>;
    return [...new Set([...Object.keys(all), ...Object.keys(own)])]
      .filter((name) => (own[name] ?? all[name])?.enabled === true)
      .toSorted()
      .map((name) => ({ name }));
  },
  allServers: async () => {
    const list = await mcpServers().list();
    // A T3 that can't say has not said "none".
    if (!list.supported) throw Object.assign(new Error("This T3 Code can't list MCP servers."), { unsupported: true });
    return [
      ...new Set([
        ...Object.keys(list.servers),
        ...Object.values(list.projects as Record<string, object>).flatMap((own) => Object.keys(own)),
      ]),
    ];
  },
  bot: async (slug) => getBot(slug),
  origin: createCallOrigin({
    rooms: () => threadRooms(),
    // A bot on another machine talks there; what it had here before it moved may still be going on.
    threads: async (slug) => {
      const here = ((await t3Adapter.getShellSnapshot()).threads ?? []) as LateThread[];
      const at = [...(await botsByEnvironment())].find(([, bots]) => bots.some((bot) => bot.slug === slug))?.[0];
      return !at || at === "local" ? here : [...((await shellThreads(false, at)) as LateThread[]), ...here];
    },
    projectOf: botProject,
    mainOf: async (slug) => (await getBot(slug))?.mainThreadId ?? null,
  }),
  rights: (personId, slug) => botRights(personId, slug),
  hearsFrom,
  organizationPeople: (slug) => {
    const org = organizationsLink.store()?.botOrganization(slug);
    return org ? (peopleWire?.people.store.roster(org).map((one) => one.personId) ?? []) : [];
  },
  personName: (personId) => peopleWire?.people.store.nameOf(personId) ?? "",
  ownerName: async () => (await settingsOrDefaults()).userName ?? "",
  mask: (text) => masker.maskNotice(text),
  push: (payload, audience) => {
    // To the chat apps where the owner turned it on, as a T3 approval is: a note with a link, never a button.
    void channelHub.needsYou(payload as Parameters<typeof channelHub.needsYou>[0]).catch(() => {});
    return pushStore.send(payload as Parameters<typeof pushStore.send>[0], { audience });
  },
  tellBot: async (slug, text, threadId) => {
    const at = threadId ?? (await getBot(slug))?.mainThreadId;
    if (!at) return console.log(`[approvals] ${slug} has no conversation to tell`);
    await (botPoster ??= makeAlertPost())(at, text, undefined, slug);
  },
  revoke: (slug) => void executorProxy.revoke(slug),
  instructions: (slug) =>
    void (async () => {
      const bot = await getBot(slug);
      if (bot) await writeAgentsMd(bot, await getSettings());
    })().catch((error: Error) => console.warn(`[tool-access] ${slug}'s instructions weren't written:`, error.message)),
  emit: (event, data) => events.emit(event, data),
  record(req, slug, kind, details, subject) {
    const principal = gatePrincipalOf(req);
    const orgId = organizationsLink.store()?.botOrganization(slug) ?? organizationsLink.store()?.current()?.id;
    if (!orgId) return;
    logEvent({
      orgId,
      actor: principal && principal.kind !== "anonymous" ? actorRef(principal) : { personId: null, serverOwner: true },
      kind,
      details: { ...details, bot: botNames.get(slug) ?? slug },
      ...(subject ? { subject } : {}),
    });
  },
  loginIds: async () => (await vault.list()).flatMap((item) => (item.type === "login" ? [item.id] : [])),
  dropTokens: (id) => botTools.dropTokens(id),
  recordVault: async (req, id, on) => {
    const item = await vault.get(id).catch(() => null);
    actionLogWire.note(req, organizationsLink.store()?.vaultItemOrganization(id), {
      kind: "vault.ask",
      subject: { id, ...(itemName(item) ? { name: itemName(item) } : {}) },
      details: { on },
    });
  },
  recordReset: (req, kind) => {
    for (const { id } of organizationsLink.store()?.list() ?? []) actionLogWire.note(req, id, { kind });
  },
  vaultVisible: async (req) => {
    const inScope = vaultOrganizations.inScope(
      vaultOrganizations.ownerScope(new URL(req.url ?? "/", "http://gateway").searchParams.get("org")),
    );
    // (custom roles) Of what a person isn't told of, nor whether it asks.
    const theirs = await roleVault.forRequest(req)?.only((await vault.list()).filter((item) => inScope(item.id)));
    return theirs ? (id) => theirs.some((item) => item.id === id) : inScope;
  },
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
});
const executorProxy = createExecutorProxy({
  gate: fineAccess.gate,
  receipts: fineAccess.receipts,
  resolveAuth: resolveMcpAuth,
  retired: explainRetired,
  profile: (slug) => connectionsLink.executorFor(slug).profile, // (#306) the bot's organization's
  allowed: (slug) => connectorBots.executorFor(slug),
  // A bot that can't be read asks: never the URL's default, which may be automatic.
  approval: async (slug) => {
    const bot = await getBot(slug).catch(() => null);
    return executorElicitation(bot ? bot.executorApproval : "ask");
  },
  guard: (slug) => guestToolGuard(slug, EXECUTOR_NEED),
});
// T3's own tools for the bots in the sandbox: only their own conversations (`t3-tools-rules.mts`). The relay outside the sandbox finds
// this gateway, and the key only it has, in the keys' folder.
const t3ToolsSecret = randomBytes(32).toString("hex");
const t3Ownership = createT3Ownership({
  bots: async () => (await listBots()) as ToolsBot[],
  shell: () => t3Adapter.getShellSnapshot(),
  routines: () => usageRoutines(),
  instances: () => isolatedInstances(dataRoot) ?? [],
  resolve: canonicalPath,
});
const guestReads = createGuestReads({
  rooms: () => threadRooms(),
  roomOrg: (id) => organizationsLink.store()?.roomOrganization(id) ?? null,
  botOrg: (slug) => organizationsLink.store()?.botOrganization(slug) ?? null,
  rights: (personId, slug) => botRights(personId, slug),
  chain: (threadId) => t3Ownership.chain(threadId),
  projection: wholeConversation,
  routines: routineAuthors,
});
/** The conversation a routine posts to, null when it posts to none, undefined when T3 has no such routine. */
async function routineBoundTo(id: string): Promise<string | null | undefined> {
  const routine = ((await usageRoutines()) as { id?: string; threadId?: string | null }[]).find((one) => one.id === id);
  return routine && (routine.threadId ?? null);
}
const t3Tools = createT3ToolsProxy({
  secret: t3ToolsSecret,
  ownership: t3Ownership,
  working: (slug, threadId) => guestToolGuard.working(slug, threadId),
  guard: (slug, name, turns, args) =>
    guestToolGuard(slug, guestToolNeed(name), name, undefined, undefined, async () => turns, args),
  upGuard: (slug) => guestToolGuard(slug, EXECUTOR_NEED),
  upGate: fineAccess.upGate,
  receipts: fineAccess.receipts,
  reader: guestReads,
  boundTo: routineBoundTo,
  ownersAlone: async (slug, threadId, key) => {
    const owner = (await whoseConversation(slug, threadId)) === "owner";
    const side = key && owner ? await memorySideOf(slug, threadId) : null;
    if (side === "common") return "common";
    if (key && side === "mine")
      // Without its key the session starts with what is common, and the owner's page says so.
      await ownMemory
        .open(key, slug, threadId)
        .catch((error: Error) => console.warn(`[memory] ${slug}: a conversation's key: ${error.message}`));
    return owner;
  },
  routineCall: async (slug, name, args, turns) =>
    routineAuthors.calling(name, args, callingPerson(slug, turns), {
      alone: turns.some(({ privateChat }) => privateChat),
    }),
  routineChanged: actionLogWire.botRoutine, // (stage 4)
  files: {
    botSessions: canonicalPath(isolationPlan(isolationPaths).botSessions),
    secrets: path.join(isolationPaths.t3Userdata!, "secrets", "files"),
    attachments: path.join(isolationPaths.t3Userdata!, "attachments"),
  },
});
// (#338) executor_send_file: a file of the bot's folder, or of its own conversation, to a connected app, through the proxy above.
const sendFileTools = createSendFileTools({
  bot: async (slug) => {
    const bot = await getBot(slug).catch(() => null);
    return bot?.workspaceRoot && (!bot.environmentId || bot.environmentId === "local")
      ? { slug: bot.slug, workspaceRoot: bot.workspaceRoot, mainThreadId: bot.mainThreadId ?? null }
      : null;
  },
  ownsThread: async (bot, threadId) =>
    (await t3Ownership.context(bot as ToolsBot, () => ({ refused: "" }))).ownsThread(threadId),
  attachments: path.join(isolationPaths.t3Userdata!, "attachments"),
  request: executorProxy.request,
  generation: executorProxy.generation,
  rules: (slug) => approvalRules.get(slug), // (#62) a Never on Executor stops it too
  log: (line) => console.log(line),
});
// Every revoke (Disconnect, Replace token, a bot's token rotated, a bot removed or left out) forgets its approvals waiting too.
executorProxy.onRevoke((slug) => sendFileTools.forget(slug));
// (#178) What T3 deletes (a secret's file, after a day) goes from the threads' own views too.
const sweepViews = () => {
  const { botSessions, botKeepDirs } = isolationPlan(isolationPaths);
  const of = (view: ThreadView) => botKeepDirs.find((keep) => keep.view === view)!.dir;
  sweepThreadViews(botSessions, { attachments: of("attachments"), secrets: of("secrets") });
  sweepClaudeRooms(botSessions);
};
rmSync(path.join(isolationPlan(isolationPaths).botSessions, "pages"), { recursive: true, force: true });
setTimeout(sweepViews, 20_000).unref();
setInterval(sweepViews, 15 * 60_000).unref();
async function tellT3ToolsRelay() {
  checkKeys();
  const url = `http://127.0.0.1:${cfg.port}/mcp/t3`;
  await replaceFile(isolationPaths.t3ToolsInfo!, JSON.stringify({ url, secret: t3ToolsSecret }) + "\n", 0o600);
}
await tellT3ToolsRelay().catch((error) =>
  console.warn("[t3-tools] Isolated bots won't have T3's tools:", error instanceof Error ? error.message : error),
);
const t3ToolsPath = (p: string) => p === "/mcp/t3" || p.startsWith("/mcp/t3/");
// (#112) Memory search and read for the bots, on Kinbot's own ai-memory. The Markdown files stay the source of truth.
const memoryWire = createMemoryWire({
  home: dataRoot,
  keysDir,
  sharedFile: path.join(appDir, "shared-memory.md"),
  roster: async () => (await mainBots.roster()).map((bot) => ({ slug: bot.slug, dataDir: bot.dataDir })),
  botExists: async (slug) => Boolean(await getBot(slug).catch(() => null)),
  send,
  mask: masker.maskValue, // (#180) the Memory tab's search hits and pages
  maskSnippet: masker.maskSnippet,
  sharedFor: sharedMemoryPlaces.searchable, // (#306) the searchable copy is the first organization's
  beforeKeysWrite: checkKeys,
  guest: async (slug) => {
    // With the memory in two parts, what is common is for everybody; and nothing the copy still has from before is.
    if (ownMemory.apart(slug)) {
      // While the parts aren't made, which of them a line is in can't be told: that isn't finding none.
      if (ownMemory.phase(slug) !== "separate") throw new Error(`${slug}'s memory isn't in two parts yet`);
      const bot = await getBot(slug);
      const judged = bot && (await memoryReview.judge({ slug, botDir: bot.dataDir }));
      return (text) => judged?.main?.(text) ?? "";
    }
    const reader = await guestReads(slug, null, await guestToolGuard.working(slug));
    return (
      reader &&
      memoryReview.forPerson(slug, async (threadId) => {
        if ((await reader.conversation(threadId)) === null) return null;
        const found = await t3RecordOf(threadId);
        return found && savedIn(found, reader.since(threadId)).lines;
      })
    );
  },
  judge: {
    // (#66) The search copy holds only what the review ledger judged
    bot: async (bot) => {
      const judged = await memoryReview.judge({ slug: bot.slug, botDir: bot.dataDir });
      return { main: judged.main, note: judged.note };
    },
    shared: () => memoryReview.judgeShared(),
  },
});
// (#66) What a bot remembers, reviewed. The bot saves on its own through `memory_remember`; only what came from outside waits for the
// person. Where a memory came from is read from T3's own record of the bot's running threads, never from the bot's words.
/** (stage 3) What a bot asks to remember in a private chat waits for that person's yes (private-memory.mts); made below, with the chats. */
const privateMemoryRef: { current: ReturnType<typeof createPrivateMemory> | null } = { current: null };
/** A bot's own threads that are running or finished a moment ago, running ones first (the memory's evidence; a private chat's memory). */
async function botThreadsNow(slug: string) {
  const bot = (await mainBots.roster()).find((candidate) => candidate.slug === slug);
  if (!bot?.projectId) return [];
  const all = (await shellThreads(false)) as (ApprovalShellThread & {
    id: string;
    title?: string | null;
    updatedAt?: string | null;
    status?: string;
    activityRunStatus?: string | null;
    tags?: string[];
  })[];
  const byId = new Map(all.map((candidate) => [candidate.id, candidate]));
  const roomThreads = new Set(
    (await threadRooms()).flatMap((room) =>
      room.members.flatMap((member) => (member.slug === slug && member.threadId ? [member.threadId] : [])),
    ),
  );
  const recent = Date.now() - EVIDENCE_WINDOW_MS;
  return all
    .filter(
      (thread) =>
        !thread.archivedAt &&
        ownsThread(bot, thread as Parameters<typeof ownsThread>[1], {
          roomThreads,
          byId: (id) => byId.get(id) as never,
          underRules: true,
        }),
    )
    .map((thread) => ({
      id: thread.id,
      title: thread.title ?? null,
      live: ["running", "waiting", "starting", "preparing"].includes(thread.activityRunStatus ?? thread.status ?? ""),
      at: Date.parse(thread.updatedAt ?? "") || 0,
    }))
    .filter((thread) => thread.live || thread.at > recent)
    .toSorted((a, b) => Number(b.live) - Number(a.live) || b.at - a.at);
}
/** A bot's places in the rooms and the private chats (whoever is in them now), for its memory in two parts: never the owner's own. */
const memoryRooms = async (slug?: string) =>
  roomThreadIds(
    (await threadRooms()).map((room) => ({
      members: [...room.members, ...room.formerMembers].filter((member) => !slug || member.slug === slug),
    })),
  );
/** (docs/design/MEMORY-ORIGIN.md) Which part of a bot's memory a conversation hears and saves to: only the owner's own have the owner's. */
const memorySideOf = createMemorySide({
  threads: async () => ((await t3Adapter.getShellSnapshot()).threads ?? []) as LateThread[],
  rooms: () => memoryRooms(),
  whose: whoseConversation,
  mainOf: async (slug) => (await getBot(slug))?.mainThreadId ?? null,
  tidies: async (slug) => {
    const bot = await getBot(slug);
    const byTitle = routineTasks.filter(
      (task) => task.title === MEMORY_TIDY_TITLE && task.projectId === bot?.projectId,
    );
    return [bot?.memoryTidyRoutineId, ...byTitle.map((task) => task.id)].filter((id) => typeof id === "string");
  },
  writtenIn,
});
/** Who besides the owner reaches a bot, its rooms and its memory's page; null when that can't be told now. */
async function memoryReaders(slug: string): Promise<MemoryReader[] | null> {
  if (onlyOwner()) return [];
  const store = organizationsLink.store();
  if (!store || !peopleWire || !account) return null;
  const org = store.botOrganization(slug);
  if (!org) return [];
  const places = (await rooms.list()).filter((room) => room.members.some((member) => member.slug === slug));
  return peopleWire.people.store.roster(org).flatMap((row) => {
    const read = places.filter((room) => [room.id, room.parentId].some((id) => id && can(row, "rooms.read", id)));
    // A member talks alone only with the bots of the rooms they have (private-chats.mts).
    const alone = can(row, "bots.private", slug) && (Boolean(row.custom) || row.role !== "member" || read.length > 0);
    const manages = can(row, "bots.manage", slug);
    const user = account.store.user(row.personId);
    if (!user || !(read.length || alone || manages)) return [];
    return [
      {
        id: row.personId,
        name: user.name,
        color: user.color ?? null,
        rooms: read.filter((room) => !room.parentId).map((room) => room.name),
        alone,
        manages,
      },
    ];
  });
}
const memoryEvidence = createEvidenceProvider({
  threadsOf: botThreadsNow,
  projection: async (threadId) => (await wholeConversation(threadId)) ?? null,
  botDirOf: async (slug) => (await getBot(slug).catch(() => null))?.dataDir ?? null, // a script the bot ran is read from its folder
});
const memoryReview = createMemoryReview({
  own: {
    memory: () => ownMemory,
    place: memorySideOf,
    alone: async (slug, threadId) => (await whoseConversation(slug, threadId)) === "owner",
    // Other people's conversations hear what every bot of the organization reads.
    sharedAsks: async (slug) => {
      const org = organizationsLink.store()?.botOrganization(slug);
      return !onlyOwner() && (!org || !peopleWire || peopleWire.people.store.roster(org).length > 0);
    },
    asks: askedByOwner,
    split: (slug) => ownMemoryWire.split(slug),
    elsewhere: async (slug) => memoryElsewhere.of(slug, (await nodeSync.status()).peers),
    onlyHere: async (slug) =>
      ownMemory.wasInTwo(slug) && !ownMemory.apart(slug) && (await nodeSync.status()).peers.length > 0,
  },
  keysDir,
  privateHold: async (slug, args) => (await privateMemoryRef.current?.hold(slug, args)) ?? { held: false },
  // (security) Not held for a chat: the guard again without the private chat's exception, every person's running turn counted.
  guestCheck: (slug, everyBot) =>
    guestToolGuard(slug, guestToolNeed("memory_remember"), undefined, "bots.manage", everyBot),
  limitsOf: memoryLimitsOf, // (stage 4) what a custom role is told of where a memory came from
  sharedFile: path.join(appDir, "shared-memory.md"),
  sharedFileFor: (slug) => sharedMemoryPlaces.fileFor(slug), // (#306) everyBot goes in the bot's organization's
  beforeWrite: checkKeys,
  botOf: async (slug) => {
    const bot = await getBot(slug).catch(() => null);
    return bot ? { slug: bot.slug, botDir: bot.dataDir } : null;
  },
  evidence: memoryEvidence,
  emit: (event) => events.emit("memory", event),
  mask: masker.maskValue, // (#180) the review, its answers and its live event; an edit puts the value back where its mark was
  restore: masker.restore,
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  log: (line) => console.log(line),
});
const splitRoutines = routinesFrom(
  () => (routinesListed ? routineTasks : null),
  async () => listScheduledTasks(await t3rpc()),
);
/** The part of a bot's memory only the owner's own conversations hear, once somebody else reaches the bot (own-memory.mts). */
const ownMemory: OwnMemory = createOwnMemory({
  dir: path.join(keysDir, "bot-memory"),
  apartFile: isolationPlan(isolationPaths).memoryApart,
  beforeWrite: checkKeys,
  common: memoryReview.ledger,
  mine: createMemoryLedger({
    dir: path.join(keysDir, "bot-memory-ledger"),
    sharedFile: path.join(appDir, "shared-memory.md"),
    sharedFileFor: (slug) => sharedMemoryPlaces.fileFor(slug),
    beforeWrite: checkKeys,
    onChange: ({ slug, action, entry }) =>
      events.emit("memory", { slug, action, id: entry?.id ?? null, text: masker.maskValue(entry?.text ?? null) }),
  }),
  botOf: async (slug) => {
    const bot = await getBot(slug).catch(() => null);
    return bot && !bot.adopted
      ? { slug: bot.slug, botDir: bot.dataDir, name: bot.name, folder: bot.workspaceRoot }
      : null;
  },
  isOwners: async (slug, threadId) => (await memorySideOf(slug, threadId)) === "mine",
  isCommon: async (slug, threadId) =>
    (await whoseConversation(slug, threadId)) === "owner" && (await memorySideOf(slug, threadId)) === "common",
  heard: async (slug, threadId) => {
    const room = (await threadRooms()).find((one) =>
      [...one.members, ...one.formerMembers].some((member) => member.threadId === threadId),
    );
    if (!room) return null;
    const found = await savesIn(threadId); // what was saved long ago too, as a routine's note that waited for T3
    if (!found) return null;
    const whose = await whoseConversation(slug, threadId);
    if (whose !== "people" && whose !== "owner") throw new Error("Kinbot can't tell now whose a conversation is.");
    return whose === "people" ? savedIn(found, keptSince(room)) : null;
  },
  routinesOf: async (slug) => splitRoutines(await botProject(slug)),
  answers: async () => Boolean(await t3Adapter.getShellSnapshot()),
  rewrite: async (slug) => {
    const bot = await getBot(slug);
    if (bot) await writeAgentsMd(bot, await getSettings());
  },
  talks: async (slug) => {
    const people = await memoryRooms(slug); // a room only the owner reads now too: somebody may join it later
    const open = await botSessions.open(slug).catch(() => [] as string[]);
    return { people, owners: open.filter((id) => !people.includes(id)) };
  },
  routines: ownRoutineNotes,
  separated: async (slug) => {
    await memoryWire.forget(slug); // the search's copy of the memory as it was goes, and is made again of what is common
    memorySnapshotsSoon();
    void ownMemoryWire.sweep();
  },
  changed: (slug) => events.emit("memory", { slug, action: "synced" }),
  log: (line) => console.log(line),
});
const ownMemoryWire = createOwnMemoryWire({
  own: ownMemory,
  world: {
    bots: async () => (await listBots()).filter((bot) => !bot.adopted),
    readers: memoryReaders,
    serves: async (slug) => (await botGuestBlockers(slug)).length === 0,
    place: memorySideOf,
    sessions: { open: (slug) => botSessions.open(slug), rest: (slug, threadId) => botSessions.rest(slug, threadId) },
    tasks: async (slug) => (await usageRoutines((await environmentOfBot(slug)) ?? "local")) as unknown as BoundTask[],
    upsert: async (slug, task) =>
      environmentPool.call(await environmentOfBot(slug), "scheduledTasks.upsert", {
        ...task,
        threadId: task.threadId ?? null,
      }),
  },
  // The rooms only: a private chat has nobody of the owner's in it.
  exchange: (roomId) => roomEngine.lastExchange(roomId),
  commonOf: async (slug) => {
    const bot = await getBot(slug);
    return bot ? (await memoryReview.ledger.snapshot({ slug, botDir: bot.dataDir })).entries : [];
  },
  mask: masker.maskValue,
  changed: () => memorySnapshotsSoon(),
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  log: (line) => console.log(line),
});
/** For the rooms and the private chats: a bot's place there that holds its memory as it was before the split starts over. */
const startsOver = {
  // The split comes first, or the conversation would go on with what it had loaded. One that can't be made leaves it nothing to go on with.
  needs: async (slug: string, threadId: string) => {
    if (!withInstructionsHeld() || (await whoseConversation(slug, threadId)) === "owner")
      return ownMemoryWire.startsOver.needs(slug, threadId);
    return ownMemoryWire
      .ensure(slug)
      .then(async () => {
        const bot = await getBot(slug);
        if (bot && !(await saysOnlyCommon(bot))) await writeAgentsMd(bot, await getSettings());
      })
      .then(
        () => ownMemoryWire.startsOver.needs(slug, threadId),
        () => true,
      );
  },
  done: ownMemoryWire.startsOver.done,
  can: async () => (await localDescriptor())?.capabilities?.freshContext === true,
};
// (#64) The file half of "What I did": stat the files a turn touched or claimed, inside the bot's own folder.
const evidenceRoutes = createEvidenceRoutes({
  workspaceOf: async (slug) => (await getBot(slug).catch(() => null))?.workspaceRoot ?? null,
  send,
  readBody,
  requireJson,
});
const findThreadOwner = createThreadOwnerFinder({
  botsByEnvironment,
  threadsOn: (environmentId) => shellThreads(false, environmentId),
  rooms: () => threadRooms(),
});
const botTools = createBotTools({
  // (stage 3) a private chat may ask to remember
  guard: async (name, auth, args) =>
    (await guestToolGuard(auth.botSlug, guestToolNeed(name), name, undefined, undefined, () => turnsOf(auth))) ??
    (await guestReadRefusal(args, {
      reader: async () => guestReads(auth.botSlug, null, await turnsOf(auth)),
      boundTo: routineBoundTo,
      main: async () => (await getBot(auth.botSlug))?.mainThreadId ?? "",
    })),
  // The owner's MCP servers that don't go through this gateway: nothing here says what one gives, so only in the owner's turns.
  outside: async (slug, server, threadId) =>
    t3Tools.serves(slug, threadId, server) ? null : guestToolGuard(slug, OUTSIDE_NEED),
  ownMemory: (slug, conversation, threadId) => ownMemory.atStart(slug, conversation, threadId),
  saved: (slug, item, updated) => actionLogWire.botSaved(slug, item, updated), // (stage 4)
  savingFor: async (auth) => {
    const people = peopleOf(await turnsOf(auth));
    if (people.length > 1) throw new Error("more than one person is being answered");
    return people[0]?.personId ?? null;
  },
  askUse: fineAccess.askUse, // ("Acesso fino") a login that asks before each use
  vault,
  access: scopedVaultAccess(vaultAccess, vaultOrganizations), // (#306) its list, inside its organization
  // Any of the bot's conversations, not only its main one: a second chat signs in and fills on its own browser tab.
  async findBotByThread(threadId: string) {
    const found = await findThreadOwner(threadId);
    if (!found) return null;
    return { ...found.bot, threadEnvironmentId: found.environmentId === "local" ? null : found.environmentId };
  },
  listTabs: listServerTabs,
  typeIntoTab,
  secretsDir: cfg.t3SecretsDir,
  tokenDir: path.join(keyPlacesNow.legacyDir, "bot-secrets"),
  log: (line, botSlug) => {
    console.log(line);
    try {
      db.recordAudit(toolAudit(line, botSlug));
    } catch {
      /* best-effort audit */
    }
  },
  extra: async () =>
    combineExtras(
      (await projectsOn()) ? projectTools : null,
      roomMcpTools,
      routineProgressTools,
      routineCheckTools,
      chatNameTools,
      uiTools,
      locationTools,
      selfChangeTools,
      skillOfferTools,
      dashboardTools,
      // (#306) Any organization's Executor: the proxy sends a bot's file to its own organization's.
      connectionsLink.executors().some((config) => config.profile) ? sendFileTools : null,
      helperBotTools,
      // The owner's part of a split memory is searched here, whether or not memory search is on.
      memoryWire.enabled() || ownMemory.slugs().length > 0 ? withOwnMemory(memoryWire.tools, () => ownMemory) : null,
      memoryReview.tools,
    ), // the room_discussion_* tools, memory_search and memory_read while memory search is on this machine, and memory_remember (#66)
});
const vaultRoutes = createVaultRoutes({
  vault,
  send,
  readBody,
  requireJson,
  organizations: vaultOrganizations,
  note: actionLogWire.vaultNote, // (stage 4)
  people: (req) => roleVault.forRequest(req), // (custom roles) what somebody whose role has the Vault may do of each item
  ownersAlone: () => roleVault.ownersAlone(),
  nameOf: (personId) => peopleWire?.people.store.nameOf(personId) ?? "",
});
const organizationRoutes = createOrganizationRoutes({
  mayLook: (req, id) => {
    const who = gatePrincipalOf(req);
    return who?.kind !== "person" || can(peopleWire?.people.store.rights(who.personId, id) ?? null, "org.settings");
  },
  store: organizationsLink.store,
  opening: organizationsLink.opening,
  send,
  readBody,
  requireJson,
  // what has no organization goes in the first while it is the only one; when that fails, no second one is made
  beforeCreate: async () => {
    if (!(await organizationsLink.place()))
      throw new OrganizationError("The bots and rooms couldn't be placed in the first organization. Try again.", 503);
  },
  contents: async () => ({
    bots: await listBots(),
    rooms: await rooms.list(),
    // (#306) No Vault file, no items (and no key made just to count them); one that can't be read counts its rows instead.
    vaultItems: existsSync(cfg.vaultFile) ? await vaultStore.list().catch(() => undefined) : [],
  }),
  logoDir: path.join(keysDir, "organization-logos"), // bots can't read or write the keys' folder
  // (#306) A deleted organization's choices go back to the first, and its Executor's file (with its token) is removed.
  onDelete: async (id) => {
    peopleWire?.people.forgetOrganization(id); // its people go, and those with no organization left are signed out
    await orgSpend.forgetOrganization(id).catch(() => {}); // (stage 3) its limits and marks go
    actionLog.forget(id); // (stage 4) its action log goes
    await forgetOrganizationFiles(id);
  },
  onChange: () => organizationsChanged(),
});
async function forgetOrganizationFiles(id: string) {
  await orgConnections.forget(id);
  await fs.rm(path.join(keysDir, executorFileOf(id)), { force: true });
}
function organizationsChanged() {
  events.emit("organizations");
  void connectionsLink.syncFallback(); // (#306) T3's fallback model is off while there are two or more
  holdToOrganizations(); // (#306) a new or deleted organization changes what each bot may use
  sharedMemoryMaybeMoved(); // (#306) a second organization keeps its shared memory apart
  markOrganizations(false); // (#306) the other machines of a cluster learn they can't tell them apart
}
// (#306) "Move to an organization" for a profile (beta): its bots, rooms, Vault and routines come in as a new organization's.
const profileContext = () => ({
  primaryT3Url: cfg.t3Url,
  primaryT3SecretsDir: cfg.t3SecretsDir,
  primaryToken: token,
  reservedPorts: exposure.tailnetPort ? [exposure.tailnetPort] : [],
});
const profileMove = createProfileMove({
  // ("Acesso fino") The profile's logins that asked before each use ask here too.
  carryVaultAsks: (id, ids) =>
    carryAsks(
      ((places) =>
        createVaultAskStore({
          file: path.join(places.keysDir, "vault-ask.json"),
          markFile: path.join(places.appDir, VAULT_MARK),
        }))(profilePlaces(profileRoot, homedir(), id)),
      fineAccess.vaultAsks,
      ids,
    ),
  // (custom roles) Whose the profile's words were, they still are.
  carryWords: async (id, words) => {
    const theirs = createPersonMarks({
      file: path.join(profilePlaces(profileRoot, homedir(), id).appDir, "person-marks.json"),
    });
    for (const { from, to, was, now } of words) await personMarks.made(to, now, theirs.writer(from, was));
  },
  // What the profile's bots read of its shared memory, the organization's read here; a line nobody had checked there waits here too.
  carryShared: async (id, file, body) => {
    const theirs = profilePlaces(profileRoot, homedir(), id);
    const dir = path.join(theirs.keysDir, "memory-ledger");
    const shared = path.join(theirs.appDir, "shared-memory.md");
    const judge = existsSync(path.join(dir, "_shared.json"))
      ? await createMemoryLedger({ dir, sharedFile: shared }).judgeShared()
      : (text: string) => text;
    await memoryReview.ledger.adoptSharedLocked(judge(body), "", file);
  },
  // ("Acesso fino") The levels of the profile's bots hold for the ones they become here.
  carryToolLevels: async (id, from, to) => {
    const { keysDir: theirKeys, appDir: theirData } = profilePlaces(profileRoot, homedir(), id);
    await fineAccess.adopt({ keysDir: theirKeys, appDir: theirData, slug: from }, to);
  },
  home: profileRoot,
  osHome: homedir(),
  primaryPort: cfg.port,
  botsRoot: cfg.botsRoot,
  appDir,
  journalDir: path.join(keysDir, "profile-moves"), // bots can't read or write the keys' folder
  beforeWrite: checkKeys,
  profiles: readProfileList,
  store: organizationsLink.store,
  beforeCreate: async () => {
    if (!(await organizationsLink.place()))
      throw new OrganizationError("The bots and rooms couldn't be placed in the first organization. Try again.", 503);
  },
  stopProfile: async (id) => {
    await editProfile(profileRoot, cfg.port, id, { archived: true }, profileContext());
    await syncProfileGateways();
    await managedProfiles?.stopAndWait(id);
  },
  startProfile: async (id) => {
    await editProfile(profileRoot, cfg.port, id, { archived: false }, profileContext());
    await syncProfileGateways();
  },
  profileRunning: async (profile) => (await profileHealth(profile)) !== null,
  bots: {
    taken: async () => new Set((await botFolders()).map((entry) => entry.slug)),
    prepare: async (slug) => {
      await startsWithNothing(slug);
      freshBotDirs.add(path.resolve(botDir(slug))); // its agent's settings start over, as a new bot's (#306)
    },
    remove: (slug) => removeBotWithLevel(slug),
    refresh: async () => {
      await refreshAllAgentsMd();
      events.emit("bots", { action: "created" });
      void provisioner?.runNow().catch(() => {}); // each new bot's project and conversation: the provisioner waits where an organization has no AI account yet
    },
    get: async (slug) => (await getBot(slug)) ?? null,
  },
  vault: {
    ids: async () => (existsSync(cfg.vaultFile) ? (await vaultStore.list()).map((item) => item.id) : []),
    adopt: (items, place) => vault.adoptItems(items, { place }),
    remove: (id) => vault.remove(id),
  },
  access: { set: (slug, grant) => vaultAccess.set(slug, grant) },
  rooms: {
    list: () => rooms.list(),
    get: (id) => rooms.get(id),
    create: (input) => rooms.create(input),
    delete: (id) => roomRoutes.remove(id), // as the Delete button: its engine, member threads and discussions too
  },
  routines: {
    read: async (profile, profileBots) => {
      const credential = await fs.readFile(path.join(profileHome(profileRoot, profile.id), "t3-token"), "utf8").then(
        (text) => text.trim(),
        () => "",
      );
      if (!credential) return null;
      const client = new T3Client({
        baseUrl: profile.t3Url,
        token: credential,
        clientLabel: `${CLI_NAME} profile move`,
        beforeRequest: createProfileT3Guard(profile.t3Url, profile.environmentId), // only that environment ever gets its token
        timeoutMs: 5_000,
      });
      try {
        // A T3 Code that is slow to answer is one that didn't (the preview waits for this).
        await Promise.race([
          client.connect(),
          new Promise((_, reject) => setTimeout(() => reject(new Error("T3 Code didn't answer")), 6_000).unref()),
        ]);
        const tasks = await listScheduledTasks(client);
        const byBot = new Map<string, ReturnType<typeof portableRoutines>["routines"]>();
        const skipped: string[] = [];
        for (const bot of profileBots) {
          const found = portableRoutines(tasks, bot);
          if (found.routines.length) byBot.set(bot.slug, found.routines);
          skipped.push(...found.skipped);
        }
        return { byBot, skipped };
      } catch {
        return null;
      } finally {
        client.close();
      }
    },
    import: async (slug, routine) => {
      const bot = await getBot(slug);
      if (!bot?.projectId || !bot.mainThreadId) throw new Waiting("the bot's conversation has not started yet");
      // (#306) On one of its organization's AI accounts; with none, the routine waits for one.
      const picked = await modelGuard.launchModelOf(slug, bot.model ?? (await settingsOrDefaults()).defaultModel).then(
        (model) => ({ model }),
        () => null,
      );
      if (!picked) throw new Waiting("its organization has no AI account yet");
      const outcome = await importRoutines({
        client: await t3rpc(),
        bot,
        routines: [routine],
        modelSelection: picked.model,
        runtimeMode: "approval-required",
      });
      if (outcome.failed.length) throw new Error(outcome.failed[0]);
    },
  },
  changed: () => organizationsChanged(),
  forgetOrganization: (id) => forgetOrganizationFiles(id),
  log: (line) => console.warn(line),
});
const profileMoveRoutes = createProfileMoveRoutes({
  move: profileMove,
  send,
  readBody,
  requireJson,
  owner: () => {
    const store = organizationsLink.store();
    return store ? serverOwner(store) : null;
  },
  allowed: async (req, writes) => {
    if (secondaryProfile || !isLocalProfileRequest(req, profileId, cfg.port))
      return "Move profiles from the default profile on this device";
    if (!(await profilesOn())) return "Profiles are off";
    if (writes && !sameOriginRequest(req, { allowed: originPolicy.allowed }))
      return "Move profiles from the default profile on this device";
    return null;
  },
});
const connectionsRoutes = createConnectionsRoutes({
  organizations: organizationsLink.store,
  connections: orgConnections,
  link: connectionsLink,
  known: async () => {
    const [config, list] = await Promise.all([
      t3Config().catch(() => null),
      mcpServers()
        .list()
        .catch(() => null),
    ]);
    const instances: unknown[] = (config?.providers ?? []).map(
      (provider: { instanceId?: unknown }) => provider.instanceId,
    );
    return {
      instances: instances.filter((id): id is string => typeof id === "string"),
      servers: Object.keys(list?.servers ?? {}),
    };
  },
  changed: organizationConnectionsChanged,
  send,
  readBody,
  requireJson,
});
const projectRoutes = createProjectRoutes({
  projects,
  send,
  readBody,
  requireJson,
  enabled: projectsOn,
  log: (line) => console.log(line),
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  mask: masker.maskValue, // (#180) items a Bot wrote; a save puts the values back where the page sent their marks
  restore: masker.restore,
});
// This machine's T3 client, or the one of another machine from the environment pool (its connection is bounded, like the local one)
const accessClient = (environmentId?: string) => (environmentId ? environmentPool.connect(environmentId) : t3rpc());
/** T3 as the bots' homes are checked against it (bot-homes.mts), for one pass: each machine's projects are read once. */
function homeT3(): HomeT3 {
  const lists = new Map<string, ReturnType<HomeT3["projects"]>>();
  const read: HomeT3["projects"] = async (environmentId) => {
    if (!environmentId) return remoteOnly ? [] : t3Projects();
    const shell = environmentPool.adapter(environmentId).getShellSnapshot(false);
    return ((await withTimeout(shell, 15_000, "T3 timed out")).projects ?? []) as HomeProject[];
  };
  return {
    localId: () => localEnvironmentId().catch(() => null),
    projects: (environmentId = "") => {
      let list = lists.get(environmentId);
      if (!list) lists.set(environmentId, (list = read(environmentId)));
      return list;
    },
    // (#244) The shell list has what the check needs; a whole conversation could take longer than the limit every time.
    thread: threadFromShell(
      // T3's shell threads carry their whole lineage, side chat and workflow step included; BotThread names only what it reads.
      (environmentId) =>
        withTimeout(shellThreads(false, environmentId ?? "local"), 15_000, "T3 timed out") as Promise<HomeThread[]>,
      async (threadId, environmentId) => {
        const client = await withTimeout(accessClient(environmentId), 15_000, "T3 timed out");
        const projection = await client
          .call("orchestration.getThreadProjection", { threadId }, { timeoutMs: 15_000 })
          .catch((error: unknown) => {
            if (threadNotFound(error)) return null;
            throw error;
          });
        return projection?.thread ?? null;
      },
    ),
  };
}
let settlingHomes: Promise<void> | null = null;
/** Asks T3 about every bot whose home isn't known yet. Never throws: one T3 doesn't answer for is asked about again. */
function settleHomes(): Promise<void> {
  return (settlingHomes ??= (async () => {
    const t3 = homeT3();
    const reapplied: Promise<unknown>[] = [];
    await twoAtATime(await mainBots.claims(), async ({ slug, workspaceRoot, claim, lost, taken }) => {
      const verdict = await checkHome({ claim, workspaceRoot, lost, taken }, t3).catch(() => null);
      const bot = await mainBots.settle(slug, claim, verdict);
      if (!bot) return;
      if (!verdict) console.warn(`[bots] T3 hasn't answered about ${slug}'s conversation yet.`);
      events.emit("bots", { action: "updated", slug });
      // Its level reaches the right conversation now. (A bot still in question stays pending, and says so.)
      if (verdict) reapplied.push(reapplyLevel(slug));
    });
    // A request that came while nobody knew whose conversation it was in is judged by that bot's rules now.
    if (reapplied.length) void Promise.all(reapplied).then(rejudgeApprovals);
  })()
    .catch((error) => console.error("[bots] checking the bots' conversations failed:", error))
    .finally(() => (settlingHomes = null)));
}
const reapplyLevel = (slug: string) =>
  accessReconciler.reapply(slug).catch((error) => console.log(`[access] ${slug}: ${error?.message ?? error}`));
// The access level route and the reconciler that keeps T3's runtime mode on a bot's threads equal to it.
const accessReconciler = createAccessReconciler({
  store: accessLevels,
  bots: listBots,
  settings: settingsOrDefaults,
  // a bot's threads are read and written on the machine it runs on, through the environment pool; no id means this machine's T3
  threads: (environmentId) => shellThreads(false, environmentId ?? "local"),
  thread: async (threadId, options) =>
    (await (await accessClient(options.environmentId)).call("orchestration.getThreadProjection", { threadId }, options))
      ?.thread ?? null, // The client's own per-call deadline drops the pending entry
  rooms: threadRoomsStore, // a private chat's thread is the bot's too: its level is the bot's
  dispatch: async (command, options) => (await accessClient(options.environmentId)).dispatch(command, options), // same
  pending: accessPending,
  onPendingChange: (slug) => events.emit("bots", { action: "updated", slug }),
  log: (line) => console.log(line),
  environmentOf: async (slug) => {
    // The other machine a bot runs on, or undefined for this one
    const bot = await getBot(slug).catch(() => null);
    const localId = await localEnvironmentId().catch(() => null);
    return bot && isRemoteBot(bot, localId) ? activeEnvironmentOf(bot, localId) : undefined;
  },
  rules: (slug) => approvalRules.get(slug), // a Never rule keeps the bot's threads where T3 asks (#62)
  beforeWork: (threadId) => reserve.beforeWork(threadId), // (#423) a model that took over is told what was done before
  beforeSend: (threadId) => reserve.beforeAnswer(threadId), // (#423) on its reserve model, or back, before the message
  chatModel: (projectId, requested) => modelGuard.chatModel(projectId, requested), // (#71) a new chat starts on the bot's default model
});
// The gateway answers T3's approvals with the bot's rules (approval-enforcer.mts). A thread is the bot's when `ownsThread` says so: its
// main thread, a chat, a room thread, whatever one of them started, and in a bot's own project every other thread; not the person's own
// conversations in an adopted project. A thread that isn't the bot's is never answered: its request goes to the person.
const approvalEnforcer = createApprovalEnforcer({
  rules: (slug) => approvalRules.get(slug),
  owner: async (thread) => {
    const shell = thread as ApprovalShellThread & { tags?: string[] };
    const bot = (await mainBots.roster()).find(
      (candidate) => !!candidate.projectId && candidate.projectId === shell.projectId,
    );
    if (!bot) return null;
    const roomThreads = new Set(
      (await threadRooms()).flatMap((room) =>
        room.members.flatMap((member) => (member.slug === bot.slug && member.threadId ? [member.threadId] : [])),
      ),
    );
    const all = new Map((await shellThreads(false)).map((candidate) => [candidate.id, candidate]));
    if (
      !ownsThread(bot, shell as Parameters<typeof ownsThread>[1], {
        roomThreads,
        byId: (id) => all.get(id) as never,
        underRules: hasNever(await approvalRules.get(bot.slug)),
      })
    )
      return null;
    return {
      slug: bot.slug,
      level: effectiveAccessLevel(await accessLevels.get(bot.slug), globalRuntimeMode(await settingsOrDefaults())),
    };
  },
  // The item for exactly this request (findApproval): the same id, never one that only ends the same way.
  approval: async (threadId, requestId) => {
    if (!requestId) return undefined;
    const projection = await (
      await t3rpc()
    ).call("orchestration.getThreadProjection", { threadId }, { timeoutMs: 15_000 });
    return findApproval(projection?.turnItems ?? projection?.visibleTurnItems ?? [], requestId);
  },
  respond: async (threadId, requestId, decision) =>
    (await t3rpc()).dispatch({ type: "runtime-request.respond", threadId, requestId, decision }, { timeoutMs: 15_000 }),
  record: (requestId, effect, scope) => approvalDecisions.record(requestId, effect, scope),
  log: (line) => console.log(line),
});
/** One bot's Claude settings written again, while bots are isolated. */
async function hardenBot(slug: string) {
  if (!isolationEnabled(dataRoot)) return;
  const adoption = (await readAdopted(cfg.botsRoot)).find((entry) => entry.slug === slug);
  if (!adoption || adoption.files.find((file) => file.path === CONFIG_FILES.claude)?.mode !== "skipped")
    await hardenClaude(adoption?.path ?? botDir(slug), undefined, false, slug, Boolean(adoption));
}
/**
 * A bot's rules changed: its threads go to (or back from) the mode where T3 asks, Claude's sandbox stops (or starts) letting a Bash command
 * through without asking, and what waits is judged again. Rejects when the first two didn't happen: the rule is then saved and not active.
 */
async function applyApprovalRules(slug: string) {
  await accessReconciler.reapply(slug);
  await hardenBot(slug);
  await rejudgeApprovals();
}
/** Every request waiting now is judged again: a bot's rules, or which bot a conversation is, changed. */
async function rejudgeApprovals() {
  approvalEnforcer.rulesChanged((await shellThreads(false).catch(() => [])) as ApprovalShellThread[]);
}
const approvalRuleRoutes = createApprovalRuleRoutes({
  told: (req, slug) => noteBot(req, slug, "bot.rules"),
  store: approvalRules,
  decisions: approvalDecisions,
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  knowsBot: async (slug) => (await mainBots.roster()).some((bot) => bot.slug === slug),
  apply: applyApprovalRules,
  isRemote: async (slug) => {
    const bot = await getBot(slug).catch(() => null);
    return !!bot && isRemoteBot(bot, await localEnvironmentId().catch(() => null));
  },
});
// At startup (as soon as T3 answers) and after every reconnect, every bot gets its saved mode again.
onT3Connected = () => {
  void settleHomes();
  void accessReconciler.reconcileAll();
};
// A bot the gateway doesn't know yet (the first start with bot-homes.json, a folder made by hand, one a cluster peer sent).
if (remoteOnly) void settleHomes(); // No T3 here to connect to, so nothing else starts it
setInterval(() => {
  if (mainBots.unsettled()) void settleHomes();
}, 5_000).unref();
t3Reconnector.soon(0);
const executorCopiesRoutes = createExecutorCopiesRoutes({
  copies: createExecutorCopies({
    file: path.join(keysDir, "executor-copies.json"),
    beforeWrite: checkKeys,
    envFile: keyPlacesNow.envFile,
    bots: async () => {
      const adopted = new Set((await readAdopted(cfg.botsRoot)).map((bot) => bot.slug));
      return (await botFolders()).filter((bot) => !adopted.has(bot.slug));
    },
    worktrees: () =>
      [...botWorktrees].flatMap(([dir, bot]) => (path.dirname(bot) === path.resolve(cfg.botsRoot) ? [dir] : [])),
    // (#306) Each organization's Executor token in use: a copy of any of them is not "revoked".
    inUse: () =>
      connectionsLink.executors().map((config) => {
        try {
          return executorCredential(config.profile);
        } catch {
          return "";
        }
      }),
  }),
  send,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
});
const executorSetupRoutes = createExecutorSetupRoutes({
  store: executorSaved,
  configuration: () => executorConfig,
  // Every bot's tool config carries the Executor address and token, so each is written again with the new setup.
  changed: () => {
    executorConfig = executorConfigurationWith(executorSaved.read());
    executorProxy.revoke(); // (#101) a chat that is running loses (Disconnect) or changes (Replace token) its Executor at once, with no restart
    appsChanged();
    void refreshAllAgentsMd().catch((error) =>
      console.warn(
        "Executor: refreshing the bots' tool config failed:",
        error instanceof Error ? error.message : error,
      ),
    );
  },
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  options: { cloudApi: process.env.EXECUTOR_CLOUD_API_URL }, // the same Cloud address the environment setup would use
});
// (#306) An organization with an Executor of its own sets it up in its own file (`executor-<id>.json`); the first, or one that
// shares the first's, uses the routes above.
const orgExecutorSetups = new Map<string, ReturnType<typeof createExecutorSetupRoutes>>();
function executorSetupFor(req: IncomingMessage) {
  const org = requestOrganization(req);
  if (!org || !connectionsLink.ownsExecutor(org)) return executorSetupRoutes;
  let routes = orgExecutorSetups.get(org);
  if (!routes) {
    routes = createExecutorSetupRoutes({
      store: connectionsLink.savedExecutor(org),
      configuration: () => connectionsLink.executorOfOrg(org),
      changed: organizationConnectionsChanged,
      send,
      readBody,
      requireJson,
      checkOrigin: (request) => sameOriginRequest(request, originPolicy),
      options: { cloudApi: process.env.EXECUTOR_CLOUD_API_URL },
    });
    orgExecutorSetups.set(org, routes);
  }
  return routes;
}
const routerRoutes = createRouterRoutes({
  store: routerStore,
  router: roomRouter,
  rooms,
  changed: () => events.emit("router"),
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
});
const voiceRoutes = createVoiceRoutes({
  service: voiceService,
  send,
  readBody,
  readRaw,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
});
const connectorBotsRoutes = createConnectorBotsRoutes({
  store: connectorBots,
  codexUnresolved: async () => {
    const list = await mcpServers().list();
    if (!list.supported) return [];
    // Every command server, on or off: the page says why one can't reach Codex whichever bot has it.
    const all = Object.fromEntries(
      Object.entries(list.servers).map(([name, server]) => [name, { ...server, enabled: true }]),
    );
    return planStdio(effectiveStdio({ servers: all, projects: {} } as unknown as ListView, null)).unresolved;
  },
  changed: () => {
    executorProxy.revokeDenied(); // (#101) a bot left out of Executor loses it in the chats that are running too; the others keep theirs
    appsChanged();
    void refreshAllAgentsMd().catch((error) =>
      console.warn(
        "Connectors: refreshing the bots' tool config failed:",
        error instanceof Error ? error.message : error,
      ),
    );
  },
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
});
const accessRoutes = createAccessRoutes({
  reconciler: accessReconciler,
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  changed: (slug) => events.emit("bots", { action: "updated", slug }),
  told: (req, slug, level) => noteBot(req, slug, "bot.level", { access: level ?? "default" }),
  marks: personMarks,
  levelOf: async (slug) => parseAccessLevel((await getBot(slug))?.accessLevel) ?? null,
  defaultLevel: async () => effectiveAccessLevel(null, globalRuntimeMode(await settingsOrDefaults())),
  // (stage 3, security) a private chat's thread is its engine's alone: an admin's chat.manage never ensures or reopens one
  privateThread: async (threadId) =>
    ((await privateChatsRef.current?.list()) ?? []).some((chat) =>
      [...chat.members, ...chat.formerMembers].some((member) => member.threadId === threadId),
    ),
});
// (#120) The skills store. The `skills` package runs in a worker of its own with a clean environment (skills-runner.mts).
const skillsRunner = createSkillsRunner({ dataRoot });
const skillsCatalog = createSkillsCatalog({ dataRoot, runner: skillsRunner });
// What Kinbot recorded for each bot lives under skills-cache, read-only to an isolated bot (isolation.mts); so do the reviewed copies an add comes from.
const skillsRecords = createSkillRecords(path.join(dataRoot, "skills-cache", "records"));
// A copy into a bot (and a removal) runs inside that bot's own sandbox while bots are isolated (skills-placer.mts).
const skillsPlacer = createSkillsPlacer({
  dataRoot,
  isolated: () => isolationEnabled(dataRoot),
  bwrap: () => helperSandbox(),
});
const skillsStore = createSkillsStore({
  dataRoot,
  runner: skillsRunner,
  catalog: skillsCatalog,
  records: skillsRecords,
  placer: skillsPlacer,
});
// Tell T3 to look at the bot's folder again (the same call the Skills dialog's refresh makes). A T3 that can't be reached
// doesn't undo the add: the skill is in the folder, and T3 finds it on the bot's next message.
const skillsChanged = async (slug: string) => {
  const bot = await getBot(slug).catch(() => null);
  const instanceId = (bot?.model as { instanceId?: unknown } | undefined)?.instanceId;
  if (bot && typeof instanceId === "string")
    await withTimeout(
      (await t3rpc()).call("server.refreshProviders", {
        instanceId,
        cwd: bot.workspaceRoot,
        refreshModels: false,
        workspaceSnapshotsOnDemand: true,
      }),
      8000,
      "T3 timed out",
    ).catch(() => {});
  events.emit("bots", { action: "updated", slug });
};
// (section 51) The owner's own skills of Claude Code and Codex on this computer, to copy into a bot the store's way.
const computerSkills = createComputerSkills({
  home: homedir(),
  dataRoot,
  placer: skillsPlacer,
  storeRecords: skillsRecords,
  hasNeverRule: async (slug) => hasNever(await approvalRules.get(slug)),
  told: skillsChanged,
});
const computerSkillsRoutes = createComputerSkillsRoutes({
  store: computerSkills,
  isOwner: (req) => gatePrincipalOf(req)?.kind !== "person",
  getBot,
  isRemote: async (bot) => isRemoteBot(bot, await localEnvironmentId().catch(() => null)),
  hasNeverRule: async (slug) => hasNever(await approvalRules.get(slug)),
  heardBy: offerParts.heardBy,
  send: (res, status, body, headers) => send(res, status, masker.maskValue(body), headers), // (#180) a description is somebody's text
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
});
const skillsRoutes = createSkillsRoutes({
  computer: computerSkills,
  store: skillsStore,
  catalog: skillsCatalog,
  jobs: createSkillsJobs({
    // An add copies the copy the person reviewed, checked against its hash: never a second clone.
    review: skillsStore.reviewed,
    placer: skillsPlacer,
    records: skillsRecords,
    tellT3: skillsChanged,
  }),
  getBot,
  listBots,
  isRemote: async (bot) => isRemoteBot(bot, await localEnvironmentId().catch(() => null)),
  hasNeverRule: async (slug) => hasNever(await approvalRules.get(slug)),
  send: (res, status, body, headers) => send(res, status, masker.maskValue(body), headers), // (#180) a skill's files, a diff of them
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  changed: (slug) => events.emit("bots", { action: "updated", slug }),
});
// The app's provider list, and the installs and sign-ins behind it (docs/design/ROUND-APP.md, R2)
// a sign-in or install the app started runs in its own process group, which outlives a gateway that is killed.
// Its groups are written down, and the next start stops what is left.
const providerFlows = flowRegistry(path.join(dataRoot, "provider-flows.json"));
void providerFlows
  .sweep()
  .then(
    (stopped) => stopped && console.log(`providers: stopped ${stopped} sign-in or install left by the last gateway`),
  );
const t3Here = () => t3DirFor({ stateDir: process.env.T3_STATE_DIR, t3Url: cfg.t3Url, userHome: homedir() }) !== null;
const providers = createProviders({
  rpc: t3rpc,
  cli: (action) => startCli(action, { home: homedir(), registry: providerFlows }),
  t3Here,
  log: (line) => console.log(line),
});
const routineModelRoutes = createRoutineModelRoutes({
  pins: routineModelPins,
  guard: modelGuard,
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
});
const toReadRoutes = createToReadRoutes({
  store: toRead,
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
});
const dashboardRoutes = createDashboardRoutes({
  dashboard,
  botExists: async (slug) => (await getBot(slug).catch(() => null)) !== null,
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
});
const chatTitlesRoutes = createChatTitlesRoutes({
  store: chatTitles,
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  visible: visibleChats, // (#306) a person sees only their organizations' chats
});
const chatLinksRoutes = createChatLinksRoutes({
  store: chatLinks,
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  visible: visibleChats, // (#306) a person sees only their organizations' chats
});
/** The push device's owner in a request: a person's id, or null for the server's owner. */
function pushOwner(req: IncomingMessage): string | null {
  const principal = gatePrincipalOf(req);
  return principal?.kind === "person" ? principal.personId : null;
}
const personDismissedRoutes = new Map<object, ReturnType<typeof createDismissedRoutes>>();
function makePersonDismissedRoutes(store: ReturnType<typeof createDismissedStore>) {
  const routes = createDismissedRoutes({
    store,
    send,
    readBody,
    requireJson,
    checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  });
  personDismissedRoutes.set(store, routes);
  return routes;
}
const needsDismissedRoutes = createDismissedRoutes({
  store: needsDismissed,
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
});
const whatsNewRoutes = createWhatsNewRoutes({
  whatsNew: createWhatsNew({ version, releases: checkUpdates.releases, reached: checkUpdates.reached }),
  send,
});
const onboardingRoutes = createOnboardingRoutes({
  store: onboarding,
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
});
const providerRoutes = createProviderRoutes({
  providers,
  accounts: createProviderAccounts({
    rpc: t3rpc,
    providers,
    home: homedir(),
    here: t3Here,
    isolation: {
      exclusive: (change) => isolation.exclusive(change),
      cover: (id, folder) => isolation.cover(id, folder),
      forget: (id) => isolation.forget(id),
    },
  }),
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  isRemote: (req) => requestIsRemote(req) || onTailnet(req, exposure),
});
const addressSource = createAddressSource({ dataRoot, port: cfg.port, serverDir: here }); // https://kinbot.localhost (issue #88)
// The Health page's checks, the data and memory watch and its WAL checkpoint schedule (issues #69 and #70).
const gatewayHealth = createGatewayHealth({
  dataRoot,
  appDir,
  releaseDir: path.join(here, ".."),
  version,
  userHome: homedir(),
  t3Dir: t3DirFor({ stateDir: process.env.T3_STATE_DIR, t3Url: cfg.t3Url, userHome: homedir() }), // Null while T3 is on another computer
  t3Config,
  providers: () => providers.list(),
  push: async () => {
    await pushStore.publicKey();
    return { devices: await pushStore.devices() };
  },
  access: accessStatus,
  address: addressSource.report,
  localhost: () => ({ state: twinState, port: cfg.port, host: cfg.host, profile: secondaryProfile ? profileId : null }),
  memorySearch: () => memoryWire.status(),
  // (#170) A backup of the data folder alone stops being enough when the old copies of the keys go.
  backup: () =>
    secondaryProfile || oldCopiesNow.state === "always"
      ? null
      : {
          folders: [dataRoot, keysDir],
          soon: oldCopiesNow.state === "waiting" && oldCopiesHeld(keyPlacesNow) ? oldCopiesNow.until : null,
        },
  // (#162) What the keys' folder lost when it started again; (#175) copies of hidden folders a bot can read.
  // (#299) This computer usually sleeps when routines are due.
  routineSleep: async () =>
    routineGate.sleepChecks(
      await routineHistoryRoutes.history.missedSince(Date.now() - 7 * 86_400_000),
      (await settingsOrDefaults()).timezone?.trim() || undefined,
    ),
  leftChats: leftCleanup,
  repos: repoNotices,
  folders: async () => ({
    homeBots: await homeBots(),
    keysDir,
    lost: readStartedEmpty(keysDir),
    setAside: setAsideFiles([keysDir, appDir]),
    leftovers: isolationEnabled(dataRoot) ? findLeftovers(isolationPlan(isolationPaths)) : [],
    above: filesAbove(),
  }),
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  isRemote: (req) => requestIsRemote(req) || onTailnet(req, exposure),
});
// Spend and caps (issues #55 and #56). Judged after every finished turn; T3 stays the scheduler and the runtime.
type SpendTask = GuardTask & { projectId?: string | null; schedule?: unknown };
// (this machine's scheduled tasks; the usage pass's reader gives the whole task, which the guard narrows to what it needs)
const spendTasks = async (): Promise<SpendTask[]> =>
  ((await usageRoutines()) as unknown as SpendTask[]).filter((task) => typeof task?.id === "string");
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
const spendPrices = createPriceSource({
  call: async (tag, payload) =>
    withTimeout((await withTimeout(t3rpc(), 10000, "T3 timed out")).call(tag, payload), 15000, "T3 timed out"),
  today: spendToday,
});
// Settings › Usage and limits (#290): the unit, the plans' prices and where a limit warns and pauses; the guard reads the last two.
const planUsage = createPlanUsage({
  file: path.join(appDir, "plan-usage.json"),
  entries: () => usagePass.ledger.entries(),
  prices: spendPrices,
  zone: async () => (await spendToday()).zone,
  beforeFacts: async () => {
    if (Date.now() - usagePass.lastPassAt > 120_000)
      await Promise.race([usagePass.refresh(), new Promise((resolve) => setTimeout(resolve, 2000).unref())]);
  },
  rate: () => planRate.get(),
  changed: () => spendGuard.judgeAll(),
});
const planRate = createRateSource({ file: path.join(appDir, "fx-rate.json"), needed: () => planUsage.wantsReais() });
const spendGuard = createSpendGuard({
  file: path.join(appDir, "spend-caps.json"),
  thresholds: () => planUsage.thresholds(),
  display: () => planUsage.display(),
  ledger: usagePass.ledger, // The usage pass's own ledger, so a finished turn is counted once
  refresh: async (threadId, bot) => {
    const { zone } = await spendToday();
    const projection = await spendProjection(threadId);
    const entries = turnsFromProjection(projection as Parameters<typeof turnsFromProjection>[0], {
      bot,
      timeZone: zone,
    });
    if (entries.length) {
      await usagePass.ledger.add(entries);
      await usagePass.ledger.save();
      void orgSpend.refresh({ fresh: true }).catch(() => {}); // (stage 3) a finished turn moves the team's sums too, never an older read
    }
  },
  live: async (threadId, runId) => liveRunFromProjection((await spendProjection(threadId)) as LiveProjection, runId),
  prices: spendPrices,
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
    const shown = thread as typeof thread & {
      projectId?: string | null;
      lineage?: BotThread["lineage"];
      tags?: string[] | null;
    };
    const owner = botThreadOwner(bots)(shown) ?? bots.find((bot) => isTaggedBotChat(bot, shown));
    return owner?.slug ?? null;
  },
  t3: {
    setTaskEnabled: (id, enabled) => t3Adapter.call("scheduledTasks.setEnabled", { id, enabled }),
    interrupt: async (threadId, runId) =>
      (await t3rpc()).dispatch({ commandId: randomUUID(), type: "run.interrupt", threadId, runId }),
  },
  notify: async (notice) => {
    const scope = parseCapKey(notice.key);
    const push = await spendPush(notice, {
      botName: async () => {
        if (scope?.kind === "bot") {
          const bot = await getBot(scope.bot).catch(() => null);
          return bot ? { slug: bot.slug, name: bot.name } : null;
        }
        const task =
          scope?.kind === "routine"
            ? (await spendTasks().catch(() => [])).find((entry) => entry.id === scope.task)
            : undefined;
        const owner = task
          ? routineOwner(task, await listBots(), await routinePrefs.get(task.id).catch(() => null))
          : null;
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
  beforeView: async () => {
    if (Date.now() - usagePass.lastPassAt > 120_000)
      await Promise.race([usagePass.refresh(), new Promise((resolve) => setTimeout(resolve, 2000).unref())]);
  },
  log: (line) => console.log(line),
});
// (stage 3) Team usage and limits: whose each turn was (the rooms' authors; private chats add their own source), the month's
// spend per organization, room and person, and the limits the admins set. Judged on the same ledger the bot caps use.
const orgSpend = createOrgSpend({
  file: path.join(appDir, "org-spend.json"),
  entries: () => usagePass.ledger.entries(),
  prices: spendPrices,
  zone: async () => (await spendToday()).zone,
  sources: async () => {
    const talks = [
      roomAttributions(await rooms.list(), (id) => organizationsLink.store()?.roomOrganization(id) ?? null),
      // A person's private chats: their person's spend in their organization, with no room (never a word or a chat id of them).
      privateChatAttributions((await privateChatsRef.current?.list()) ?? []),
    ];
    return [routineAttributions(routineAuthors.spender, talks), ...talks]; // a routine's runs are its author's
  },
  ownersRoutine: routineAuthors.isOwners,
  // A plan with a price is a subscription: what a turn on it "cost" is what the same use would cost by the API, so an estimate.
  subscriptionMakers: async () =>
    new Set(Object.keys((await planUsage.settings()).plans).map((id) => makerOfProvider(id, ""))),
  warnAt: async () => (await planUsage.thresholds()).warn,
  display: () => planUsage.display(),
  // A discussion's spend is its channel's: only channels are lines of their own.
  rooms: async (orgId) =>
    (await rooms.list()).filter(
      (room) => !room.parentId && organizationsLink.store()?.roomOrganization(room.id) === orgId,
    ),
  // A damaged file holds back only the organizations there are when it is found (null: not known yet, so all of them).
  organizations: () =>
    organizationsLink
      .store()
      ?.list()
      .map((org) => org.id) ?? null,
  broken: (file) =>
    void pushStore
      .send(
        {
          title: tr("push.orgSpend.broken"),
          body: tr("push.orgSpend.brokenBody", { file }),
          tag: "org-spend:broken",
          url: "/?page=settings&section=team-usage",
          kind: "waiting" as const,
          timestamp: Date.now(),
        },
        { audience: { people: new Set<string>(), owner: true } },
      )
      .catch(() => {}),
  people: (orgId) =>
    (peopleWire?.people.store.roster(orgId) ?? []).map(({ personId, role, roleName }) => ({
      personId,
      role,
      ...(roleName ? { roleName } : {}),
      name: peopleWire?.people.store.nameOf(personId) ?? "",
    })),
  personName: (personId) => peopleWire?.people.store.nameOf(personId) ?? "",
  notify: async (notice: OrgSpendNotice) => {
    const store = organizationsLink.store();
    const row = store?.find(notice.orgId);
    if (!row) return;
    const label = organizationLabel(row);
    const what =
      notice.scope === "org"
        ? label
        : notice.scope === "room"
          ? `#${(await rooms.get(notice.id!))?.name ?? ""}`
          : (peopleWire?.people.store.nameOf(notice.id!) ?? "");
    // Who sees the organization's usage (its admins, or a role with it), and the server's owner: nobody else hears what a limit says.
    const admins = limitAudience(peopleWire?.people.store.roster(notice.orgId) ?? [], notice);
    const percent = Math.min(100, Math.round((notice.usd / notice.limitUsd) * 100));
    await pushStore.send(
      {
        title: tr(notice.level === "limit" ? "push.orgSpend.limit" : "push.orgSpend.warn", {
          what,
          percent: String(percent),
        }),
        body: tr(notice.level === "limit" ? "push.orgSpend.limitBody" : "push.orgSpend.warnBody", { org: label }),
        tag: `org-spend:${notice.orgId}:${notice.scope}:${notice.id ?? ""}:${notice.level}`,
        url: "/?page=settings&section=team-usage",
        ...(notice.level === "limit" ? { kind: "waiting" as const } : {}),
        timestamp: Date.now(),
      },
      { audience: { people: new Set(admins), owner: true } },
    );
  },
  log: (line) => console.log(line),
});
// A turn that finished moves the sums: read the ledger now and then, and when the gateway starts.
setInterval(() => void orgSpend.refresh().catch(() => {}), 2 * 60_000).unref();
setTimeout(() => void orgSpend.refresh().catch(() => {}), 5_000).unref();
// Your own themes are files in the keys' folder, out of a bot's reach (#118); a theme that is removed while in use falls back to its preset
const themeStore = createThemeStore({ dir: path.join(keysDir, "themes"), beforeWrite: checkKeys });
const themeRoutes = createThemeRoutes({
  store: themeStore,
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  afterRemove: (id) =>
    withFileLock(settingsPath, async () => {
      const current = await getSettings();
      if (current.themeId === id) await writeJson(settingsPath, { ...current, themeId: "" });
    }),
});
const botPauseRoutes = createBotPauseRoutes({
  pause: botPause,
  send,
  readBody,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  botExists: async (slug) => (await getBot(slug)) !== null,
  personSees: async (req) => {
    const scope = gateScopeOf(req);
    if (!scope) return askedByPerson(req) ? () => false : null;
    const { personId } = scope.principal;
    const seen = new Set<string>();
    for (const room of await rooms.list())
      if (await scope.mayOpenRoom(listedRoom(room))) for (const { slug } of room.members) seen.add(slug);
    for (const chat of (await privateChatsRef.current?.list()) ?? [])
      if (chat.privateChat?.personId === personId) seen.add(chat.privateChat.slug);
    return (slug) => seen.has(slug) || can(botRights(personId, slug), "bots.manage", slug);
  },
});
const spendRoutes = createSpendRoutes({
  guard: spendGuard,
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  botExists: async (slug) => (await getBot(slug)) !== null,
});
const planUsageRoutes = createPlanUsageRoutes({
  plan: planUsage,
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
});
const cutAnswerRoutes = createCutAnswerRoutes({
  cuts: createCutAnswers({
    reserve,
    file: path.join(appDir, "cut-answers.json"),
  }),
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
});
const reserveRoutes = createReserveRoutes({
  reserve,
  store: reserveStore,
  botInstance: async (slug) => {
    const bot = await getBot(slug);
    return bot ? (parseModelSelection(bot.model ?? (await settingsOrDefaults()).defaultModel)?.instanceId ?? "") : null;
  },
  priceOf: async (model) => (await spendPrices())[model] ?? null,
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
});
if (!remoteOnly) {
  setInterval(() => void reserve.tick().catch((error) => console.error("[reserve]", error.message)), 30_000).unref();
  setInterval(() => void reserve.watch().catch((error) => console.error("[reserve]", error.message)), 5_000).unref();
}
// The anomaly watch runs every minute, and T3's scheduler is made to agree with the caps every minute and at start.
setInterval(
  () => void spendGuard.watchAnomalies().catch((error) => console.error("[spend]", (error as Error).message ?? error)),
  60_000,
).unref();
setInterval(
  () => void spendGuard.reconcile().catch((error) => console.error("[spend]", (error as Error).message ?? error)),
  60_000,
).unref();
setTimeout(
  () =>
    void spendGuard
      .reconcile()
      .then(() => spendGuard.judgeAll())
      .catch((error) => console.error("[spend]", (error as Error).message ?? error)),
  20_000,
).unref();
// Settings → Permissions → "Isolate bots from Kinbot's secrets"; a wrapper left on by an earlier run follows the plan
const isolation = createIsolation({
  paths: isolationPaths,
  rpc: t3rpc,
  onChange: async () => {
    await refreshAllAgentsMd();
    // Already in the isolation's queue. An isolated bot has no room's folder.
    if (isolationEnabled(dataRoot))
      await roomFolders
        .tidy()
        .catch((error: Error) => console.warn("[rooms] Couldn't look at the rooms' folders:", error.message));
  },
  // a link a bot could swap on the way to the keys or KINBOT_HOME refuses the switch (app-keys.mts)
  check: async () => {
    const problem = isolationTrustError(homedir(), dataRoot);
    if (problem) throw problem;
    assertAppKeys(keysDir, { isolated: true });
    await prepareHidden(); // a linked `.env` refuses the switch; absent hidden files are made first
  },
  beforeOn: async () => {
    assertAppKeys(keysDir, { isolated: true }); // a link planted while the switch was off fails the change
    await rotateSecrets();
    dropUpgraded();
  },
});
await syncAdoptedProjects().catch((error) =>
  console.warn(
    "[isolation] Couldn't read the projects bots were made from:",
    error instanceof Error ? error.message : error,
  ),
);
await containerAccess
  .sync()
  .catch((error) =>
    console.warn("[containers] Couldn't write the allowed bots:", error instanceof Error ? error.message : error),
  );
// (#306) The first start with per-bot Vault lists: the bots here keep every item, and a bot made from now on starts with none.
await vaultAccess
  .seed()
  .then((seeded) => seeded && console.log("[vault] The bots here keep every Vault item; new bots start with none."))
  .catch((error) =>
    console.warn(
      "[vault] Couldn't write the per-bot Vault lists, so every bot still uses every item:",
      error instanceof Error ? error.message : error,
    ),
  );
await ownerConversations
  .tell()
  .catch((error) =>
    console.warn("[isolation] Couldn't write whose the conversations are:", (error as Error).message ?? error),
  );
for (const { file, does } of filesAbove().planted)
  console.warn(
    `[isolation] ${file} isn't Kinbot's, and every bot's session ${does === "runs" ? "may run what it says" : "obeys it"}. If you didn't put it there, delete it.`,
  );
try {
  isolation.refresh();
} catch (error) {
  console.warn("[isolation] Couldn't refresh the wrapper:", error instanceof Error ? error.message : error);
}
// (#178) The folders of the Claude accounts T3 knows, which an upgrade or a change there may have brought.
const learnClaudeFolders = () =>
  void isolation
    .exclusive(isolation.learnFolders)
    .catch((error) =>
      console.warn("[isolation] Couldn't read T3's Claude accounts:", (error as Error).message ?? error),
    );
setTimeout(learnClaudeFolders, 10_000).unref();
setInterval(learnClaudeFolders, 15 * 60_000).unref();
const isolationRoutes = createIsolationRoutes({
  isolation,
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  passwordSet: passwordRequired,
  unseenKeys: (seen) => account !== null && keysToConfirm(account.store, seen) !== null,
  freshSession: async (req) => freshSessionHeaders(req),
});
// one run of "Replace the keys a bot could have copied": the files change under the journal (`rotate-keys.mts`), then
// this process takes the new keys, and every bot's tool settings are written again with its new one.
async function replaceKeys() {
  const bots = await listBots();
  const before = [
    { token: botMcpToken, slug: null as string | null },
    ...bots.map((bot) => ({ token: workspaceToken(bot.slug), slug: bot.slug as string | null })),
  ];
  const { outcome, fresh } = await keyRotation.run();
  await settleKeysAgain(); // an older version must find the new vault key too (#170)
  if (outcome.result !== "done") return { outcome };
  // The disk has the new keys: this process switches to them, and the old ones are remembered (their hash) to tell a bot that holds one.
  if (fresh["bot-token"]) {
    botMcpToken = fresh["bot-token"];
    if (process.env.BOT_MCP_TOKEN) process.env.BOT_MCP_TOKEN = fresh["bot-token"];
    await retiredKeys
      .remember(before)
      .catch((error) =>
        console.warn("[keys] Couldn't remember the old bot keys:", error instanceof Error ? error.message : error),
      );
    retiredSeen.clear();
  }
  if (fresh["webhook-token"]) {
    process.env.KINBOT_WEBHOOK_TOKEN = fresh["webhook-token"];
    cachedWebhookRoutes = null;
  }
  for (const bot of bots) executorProxy.revoke(bot.slug); // its Executor connections open under the old key are cut
  const note = (id: string, state: "done" | "partial" | "failed", detail: string) => {
    outcome.steps = outcome.steps.map((step) => (step.id === id ? { ...step, state, detail } : step));
  };
  if (fresh["bot-token"]) {
    try {
      mcpSyncFailures.clear();
      await refreshAllAgentsMd();
      // A bot whose settings T3 Code didn't take keeps the old key there (T3 holds its own copy): it is named, and the step is partial.
      const missed = bots.filter((bot) => mcpSyncFailures.has(bot.slug)).map((bot) => bot.name);
      if (missed.length) {
        note(
          "bots",
          "partial",
          `${missed.join(", ")} didn't get the new key: T3 Code didn't take it. Their files carry it, but T3 still holds the old one. Kinbot tries again in a minute; until then those bots are refused with a note to restart.`,
        );
        setTimeout(() => void refreshAllAgentsMd().catch(() => {}), 60_000).unref();
      } else
        note(
          "bots",
          "done",
          "Every bot's tool settings carry the new key. A bot that is running gets it when its chat thread restarts.",
        );
    } catch (error) {
      note(
        "bots",
        "failed",
        `The new key is set, but Kinbot couldn't write it into every bot's tool settings (${error instanceof Error ? error.message : error}). It tries again in a minute; a bot that still has the old key is named below.`,
      );
      setTimeout(
        () =>
          void refreshAllAgentsMd().catch((again) =>
            console.warn(
              "[keys] Still couldn't write the new key into the bots' tool settings:",
              again instanceof Error ? again.message : again,
            ),
          ),
        60_000,
      ).unref();
    }
  }
  await keyRotation.save(outcome);
  await refreshMaskKnown().catch(() => {});
  return { outcome, ...(fresh["webhook-token"] ? { reveal: { webhookToken: fresh["webhook-token"] } } : {}) };
}
/** The programs the wrappers run, the bubblewrap they run them in, and the setup they start a session with. */
function wrapperPrograms() {
  const setups: string[] = [];
  const known: Record<string, string> = {};
  const bwrap = new Set<string>();
  const real = (file: string) => {
    try {
      return realpathSync(file);
    } catch {
      return file;
    }
  };
  try {
    const state = JSON.parse(readFileSync(path.join(dataRoot, "bin", "isolation-state.json"), "utf8")) as {
      wrappers?: Record<string, { claude?: string; wrapper?: string }>;
    };
    for (const entry of Object.values(state.wrappers ?? {})) {
      if (entry.claude) known.claude = real(entry.claude);
      // The bubblewrap the wrapper itself runs: a parent called `bwrap` that is another program (Flatpak's) doesn't make a session sandboxed.
      try {
        const wrapper = readFileSync(entry.wrapper ?? "", "utf8");
        const setup = setupOf(wrapper);
        if (setup) setups.push(setup);
        const shown = /^BWRAP=(?:'([^']*)'|"([^"]*)"|(\S+))/m.exec(wrapper);
        const file = shown?.[1] ?? shown?.[2] ?? shown?.[3];
        if (file) bwrap.add(real(file));
      } catch {}
    }
  } catch {}
  const found = findBwrap();
  if (found) bwrap.add(real(found));
  return { known, bwrap: [...bwrap], setups };
}
/** The bots with a Claude Code session outside the sandbox, from the process table (Linux), by the programs the wrappers run. */
async function sessionsOutsideSandbox() {
  const { known, bwrap } = wrapperPrograms();
  const listed = await listBots();
  // The bot's folder, and the git worktrees T3 made for it: a session there is the bot's too.
  const bots = listed.flatMap((bot) =>
    bot.workspaceRoot
      ? [
          bot.workspaceRoot,
          ...[...botWorktrees].filter(([, folder]) => folder === bot.workspaceRoot).map(([dir]) => dir),
        ].map((root) => ({ slug: bot.slug, name: bot.name, root }))
      : [],
  );
  const sessions = await unsandboxedSessions({ known, bwrap, bots });
  const rows = new Map<string, { slug: string; name: string; program: string; cwd: string; own: boolean }>();
  for (const { slug, name, program, cwd, own } of sessions)
    if (!rows.has(`${slug}:${own}`)) rows.set(`${slug}:${own}`, { slug, name, program, cwd, own });
  return [...rows.values()];
}
// (#160) The bot sessions still running with an isolation setup that isn't the one now, and restarting them.
const procRoot = process.env.KINBOT_PROC_ROOT || "/proc"; // the fixture's made-up one
const botSessions = createBotSessions({
  supported: () => process.platform === "linux",
  sessions: async () => {
    const { known, bwrap } = wrapperPrograms();
    return t3Sessions({ procRoot, known, bwrap, mark: SETUP_MARK });
  },
  threads: async () => ((await t3Adapter.getShellSnapshot()).threads ?? []) as SessionThread[],
  archived: async () => ((await t3Adapter.getShellSnapshot(true)).threads ?? []) as SessionThread[],
  bots: async () => (await listBots()) as SessionBot[],
  rooms: () => rooms.list(),
  setup: async () => {
    const allowed = await Promise.all(
      (await listBots()).map(async ({ slug }) => ((await containerAccess.allowed(slug)) ? [slug] : [])),
    );
    return {
      on: isolationEnabled(dataRoot),
      setups: wrapperPrograms().setups,
      instances: isolatedInstances(dataRoot) ?? [],
      containers: new Set(allowed.flat()),
      peopleHere: !onlyOwner(),
      files: ({ workspaceRoot }) => (workspaceRoot ? filesMark(workspaceRoot) : null),
    };
  },
  whose: whoseConversations,
  t3: {
    dispatch: async (command) => (await t3rpc()).dispatch(command, { timeoutMs: 15_000 }),
    providerSessions: async (threadId) => {
      const projection = await t3Adapter.getThreadProjection(threadId);
      return (projection?.providerSessions ?? []) as { id: string; status?: string }[];
    },
  },
  log: (line) => console.warn(`[isolation] ${line}`),
});
/** The conversations no message of Kinbot's goes to first are looked at as often as the wrapper's other lists are written. */
let toldHeld = withInstructionsHeld();
const peopleSweep = () =>
  void ownerConversations
    .tell()
    .then(async () => {
      const held = withInstructionsHeld();
      if (held !== toldHeld) await refreshAllAgentsMd(); // the bots' instructions say it from the first person on
      toldHeld = held;
      if (held) await botSessions.sweep();
      if (held || ownMemory.slugs().length) {
        await ownMemoryWire.look();
        await ownMemoryWire.sweep();
      }
    })
    .catch((error) =>
      console.warn("[isolation] couldn't check the conversations with people:", (error as Error).message ?? error),
    );
sweepSoon = peopleSweep;
setTimeout(peopleSweep, 15_000).unref();
setInterval(peopleSweep, mcpPollMs).unref();
const botSessionRoutes = createBotSessionRoutes({
  control: botSessions,
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
});
/** What stops "Replace the keys" now: other computers that sync this one's vault, or a session outside the sandbox. */
async function rotationBlock() {
  return blockOf({ peers: (await nodeSync.status()).peers.length, sessions: await sessionsOutsideSandbox() });
}
async function rotationFacts(): Promise<RotationFacts> {
  const webhook = process.env.KINBOT_WEBHOOK_TOKEN?.trim();
  const block = await rotationBlock();
  return {
    peers: block?.kind === "peers" ? block.peers : 0,
    sessions: block?.kind === "sessions" ? block.bots : [],
    vaultItems: await vault.list().then(
      (items) => items.length,
      () => 0,
    ),
    bots: (await listBots()).length,
    botKey: process.env.BOT_MCP_TOKEN?.trim() && !envHolds("BOT_MCP_TOKEN") ? "outside" : "set",
    webhook: !webhook ? "none" : envHolds("KINBOT_WEBHOOK_TOKEN") ? "set" : "outside",
    t3TokenFile: tokenPath,
    passwordInEnv: Boolean(cfg.password),
  };
}
/** A swap a restart finished: the old bot keys are remembered (so a bot that holds one is told to restart), and the new webhook key is kept to be shown once. */
async function rememberRecovered() {
  const found = startupRecovered;
  startupRecovered = null;
  if (!found) return;
  const at = new Date().toISOString();
  const oldShared = found.old["bot-token"];
  if (oldShared) {
    const bots = await listBots();
    await retiredKeys.remember(
      [
        { token: oldShared, slug: null },
        ...bots.map((bot) => ({ token: workspaceTokenFrom(oldShared, bot.slug), slug: bot.slug as string | null })),
      ],
      at,
    );
  }
  await revealOnce.put({ at, ...(found.fresh["webhook-token"] ? { webhookToken: found.fresh["webhook-token"] } : {}) });
}
void rememberRecovered().catch((error) =>
  console.warn(
    "[keys] Couldn't record the replacement a restart finished:",
    error instanceof Error ? error.message : error,
  ),
);
const rotationRoutes = createRotationRoutes({
  enabled: () => isolationEnabled(dataRoot),
  facts: rotationFacts,
  // Asked again inside the switch's queue, right before it runs: a turn-off queued first, a peer joined or a session started meanwhile is seen.
  rotate: () =>
    isolation.exclusive(async () => {
      if (!isolationEnabled(dataRoot))
        throw Object.assign(new Error('Turn on "Isolate bots from Kinbot\'s secrets" first.'), {
          status: 409,
          code: "needs-isolation",
        });
      const block = await rotationBlock();
      if (block) throw refusal(block);
      return replaceKeys();
    }),
  last: keyRotation.last,
  pending: keyRotation.pending,
  staleBots: retiredKeys.stale,
  takeRecovered: revealOnce.take,
  passwordSet: passwordRequired,
  send,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
});
// (#67) The secrets the mask knows are the Vault's passwords and the tokens this gateway issues or holds; they are read again
// every few seconds, and after every change of the Vault (`maskAfter`) before that change returns, so a new password is masked at once.
let maskTokens: string[] = [];
async function refreshMaskKnown({ tokens = true }: { tokens?: boolean } = {}) {
  try {
    if (tokens) {
      const bots = await listBots();
      maskTokens = [
        token,
        botMcpToken,
        ...bots.map((bot) => workspaceToken(bot.slug)),
        ...[process.env.KINBOT_WEBHOOK_TOKEN, cfg.password].flatMap((value) =>
          typeof value === "string" && value ? [value.trim()] : [],
        ),
      ];
    }
    masker.setKnown([...(await vaultStore.secretValues()), ...maskTokens]);
    maskRunning = true;
  } catch (error) {
    console.warn("[mask] Couldn't read the secrets to mask:", error instanceof Error ? error.message : error);
  }
}
void refreshMaskKnown();
setInterval(() => void refreshMaskKnown(), 15_000).unref();
const secretRoutes = createSecretRoutes({
  reveal: (id) => masker.reveal(id),
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  audit: (id) => recordAudit({ action: "secret.reveal", target: id }),
});
const accessViewRoutes = createAccessViewRoutes({
  send,
  plan: () => isolationPlan(isolationPaths),
  isolation: () => isolation.status(),
  getBot: async (slug) => (await getBot(slug).catch(() => null)) ?? null,
  isRemote: async (bot) =>
    isRemoteBot(bot as Parameters<typeof isRemoteBot>[0], await localEnvironmentId().catch(() => null)),
  uncovered: uncoveredInstance,
  vault: async (slug) => {
    const grant = await vaultOrganizations.scopeGrant(slug, await vaultAccess.itemsFor(slug));
    const items = (await vaultStore.list()).filter((item) => mayUse(grant, item.id));
    return {
      logins: items.filter((item) => item.type === "login").length,
      tokens: items.filter((item) => item.botCanRead === true).length,
    };
  },
  executorFor: (slug) => connectorBots.executorFor(slug),
  containersFor: (slug) => containerAccess.allowed(slug),
  hardenedFor: (bot) =>
    hardeningActive(
      dataRoot,
      bot.workspaceRoot,
      process.platform,
      async () => (await isolation.status()).active === true && (await uncoveredInstance(bot)) === null,
    ),
  since: () => isolation.since(),
  masking: () => ({ running: maskRunning, known: masker.stats().known }),
});
/** Which items a bot may use was changed: its audit, and its organization's log. */
function vaultGranted(botSlug: string, grant: VaultGrant, req: IncomingMessage) {
  recordAudit({
    botSlug,
    action: "vault.access",
    target: grant === "all" ? "all" : `${grant.length} items`,
  });
  // (stage 4) which bot, and how many items: never which
  actionLogWire.note(req, organizationsLink.store()?.botOrganization(botSlug), {
    kind: "vault.granted",
    subject: { id: botSlug, name: botNames.get(botSlug) ?? botSlug },
    details: grant === "all" ? { all: true } : { count: grant.length },
  });
}
const vaultAccessRoutes = createVaultAccessRoutes({
  access: vaultAccess,
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  getBot: async (slug) => (await getBot(slug).catch(() => null)) ?? null,
  itemIds: async () => (await vaultStore.list()).map((item) => item.id),
  audit: vaultGranted,
  people: async (req) => {
    const person = roleVault.forRequest(req);
    if (!person) return null;
    const items = await person.only(await vault.list());
    return new Set(items.map((item) => item.id));
  },
});
const containerAccessRoutes = createContainerAccessRoutes({
  access: containerAccess,
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  getBot: async (slug) => (await getBot(slug).catch(() => null)) ?? null,
  isRemote: async (bot) =>
    isRemoteBot(bot as Parameters<typeof isRemoteBot>[0], await localEnvironmentId().catch(() => null)),
  apply: hardenBot,
  audit: (botSlug, allowed) =>
    recordAudit({ botSlug, action: allowed ? "containers.allow" : "containers.hide", target: botSlug }),
});
const roomDiscussionRoutes = createRoomDiscussionRoutes({
  mask: masker.maskValue, // (#180)
  rooms,
  discussions: roomDiscussions,
  flow: roomDiscussionFlow,
  engine: roomEngine,
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  log: (line) => console.log(line),
});
/** The machine a bot works on; null is this one. */
const environmentOfBot = async (slug: string): Promise<string | null> => {
  const bot = (await listBots()).find((one) => one.slug === slug);
  return bot?.activeEnvironmentId ?? bot?.environmentId ?? null;
};
const roomRoutines = createRoomRoutines({
  tasks: async (slug) => (await usageRoutines((await environmentOfBot(slug)) ?? "local")) as unknown as BoundTask[],
  upsert: async (slug, task) =>
    environmentPool.call(await environmentOfBot(slug), "scheduledTasks.upsert", {
      ...task,
      threadId: task.threadId ?? null,
    }),
  mainThread: async (slug) => (await getBot(slug))?.mainThreadId ?? null,
  unlinked: async (slug) => {
    const environment = await environmentOfBot(slug);
    if (!environment) return false;
    return resolveEnvironment(environment).then(
      () => false,
      (error: { code?: string }) => error.code === "unlinked",
    );
  },
  nameOf: async (slug) => (await getBot(slug).catch(() => null))?.name ?? slug,
  isPersons: (id) => routineAuthors.authorOf(id) !== null,
  keepAlone: (id, personId) => routineAuthors.keepAlone(id, personId),
  log: (line) => console.log(line),
});
const roomRoutes = createRoomRoutes({
  stopWork: (room) => roomWork.leaveFolder(room),
  writes: async (req, id, words, save) =>
    personMarks.writing(
      words.map(({ what, ...text }) => ({ what: `room:${id}:${what}`, ...text })),
      askedByPerson(req) ? (await viewerOf(req))?.name || SOMEBODY : null,
      async (key) => {
        const room = await rooms.get(id);
        return room && (room[key.slice(`room:${id}:`.length) as "name" | "description" | "guidance"] ?? "");
      },
      save,
    ),
  told: (req, what, room) => {
    // A discussion hangs from a message: only the rooms themselves are the organization's.
    const org = room.parentId ? null : organizationsLink.store()?.roomOrganization(room.id);
    return () => actionLogWire.note(req, org, { kind: `room.${what}`, subject: { id: room.id, name: room.name } });
  },
  mask: masker.maskValue, // (#180) what a bot wrote in a room's record
  rooms,
  engine: roomEngine,
  rpc: roomRpc,
  // A Bot made from a project works in the user's own folder, so it can't join a room.
  bots: async () =>
    (await listBots())
      .filter((bot) => !bot.adopted)
      .map((bot) => ({
        slug: bot.slug,
        name: bot.name,
        label: bot.label,
        color: bot.color,
        shape: bot.shape,
        avatarImage: (bot.avatarImage as string | null | undefined) ?? null,
        projectId: bot.projectId,
        mainThreadId: bot.mainThreadId,
        model: bot.model,
        accessLevel: bot.accessLevel, // a room thread follows the bot's own level
      })),
  launch: launchDefaults,
  // Feature-detected: a T3 without fresh sessions gets new threads on Start over instead.
  freshContext: async () => (await localDescriptor().catch(() => null))?.capabilities?.freshContext === true,
  leftThreads: keepLeft,
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  log: (line) => console.log(line),
  withAccess: (slug, threadId, send) => accessReconciler.withThreadAccess(slug, threadId, send),
  discussions: roomDiscussions,
  discussionFlow: roomDiscussionFlow,
  spend: teamSpend, // (stage 3) a person's message past a limit is refused: 429 spend-limit
  removed: (id) => {
    forgetInRoles({ room: id });
    void personMarks.forgetRoom(id).catch(() => {});
    void routineTriggers.roomGone(id).catch((error: Error) => console.error("routine triggers:", error.message));
  },
  moveRoutines: (threads) => roomRoutines.moveOut(threads),
  leaving: (id) => routineTriggers.leaving(id),
  folders: {
    ...roomFolders,
    mine: askedByOwner,
    changed: tidyRoomFolders,
    keys: (ids) =>
      account
        ? listKeys(account.store).flatMap(({ name, scope }) =>
            scope && "room" in scope && ids.includes(scope.room) ? [name] : [],
          )
        : [],
  },
});
// (#74) Chat channels: the owner talks to the bots from Telegram (WhatsApp next, docs/design/CHANNELS.md). The bridge runs
// here, in the gateway; a bot never sees the token. Messages wait in the database while T3 or the network is away.
const channelStore = createChannelStore(db.raw);
const channelHub = createChannelHub({
  store: channelStore,
  ports: createChannelPorts({
    listBots: () => listBots(),
    environmentOf: (threadId) => environmentForRoomPayload({ threadId }),
    pool: {
      call: (env, tag, payload) => environmentPool.call(env, tag, payload),
      dispatch: (env, command) => environmentPool.dispatch(env, command),
    },
    target: (env) => resolveEnvironment(env),
    withAccess: (slug, threadId, send) => accessReconciler.withThreadAccess(slug, threadId, send),
    // A link back works only where the owner's phone can reach Kinbot: the tailnet, a Tailscale service, the Cloudflare link
    // or the address Kinbot was given (APP_URL).
    remoteBase: async () => {
      const access = await remoteAccess.status().catch(() => null);
      const tailnet = access?.tailscale as { url?: string; serving?: boolean } | undefined;
      if (tailnet?.url && tailnet.serving) return tailnet.url;
      const service = access?.tailscale?.service;
      if (service?.enabled && service.serving && service.url) return service.url;
      if (access?.tunnel?.url) return access.tunnel.url;
      return exposure.landingOnly ? null : remoteAppOrigin(appUrl);
    },
    mask: (text) => masker.maskNotice(text),
    pause: pauseLinks.channels,
    notifyPolicy, // (#316) the same quiet hours and muted bots as the push
    goesOn: async (threadId, runId) => {
      const kept = await reserve.goesOn(threadId, runId); // (#423)
      if (!kept) return null;
      const when = kept.until && reserveWhen(ownerLocale(), kept.until, Date.now(), (await spendToday()).zone);
      return { waiting: kept.waiting, when: when || null };
    },
    locale: () => ownerLocale(),
    t: tr,
  }),
});
const telegramChannel = createTelegramService({
  config: telegramConfig,
  hub: channelHub,
  store: channelStore,
  keysDir: secondaryProfile ? null : keysDir,
  beforeWrite: checkKeys,
  t: tr,
});
// (#74) WhatsApp on the owner's own number; the library loads (and connects) only once the owner links it. A second
// profile shares the number's session no more than its phone would: only the personal profile runs it.
const whatsappChannel = secondaryProfile
  ? null
  : createWhatsAppService({
      config: whatsappConfig,
      hub: channelHub,
      store: channelStore,
      loadLibrary: loadBaileys,
      t: tr,
    });
const channelRoutes = createChannelRoutes({
  telegram: telegramChannel,
  whatsapp: whatsappChannel,
  useLink: (token) => channelHub.useLink(token),
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
});

// ---------- static ----------
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".webp": "image/webp",
  ".json": "application/json",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".mp4": "video/mp4",
};
// Encoded bodies are rebuild-stable: the key carries the mtime and size, so a new build misses.
const staticCompression = createCompressionCache();
async function serveStatic(req: IncomingMessage, res: ServerResponse, urlPath: string) {
  const safe = path.normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, "");
  const safePosix = safe.replace(/\\/g, "/");
  // The public landing page is the one route outside the single-page app.
  let file = path.join(cfg.staticDir, /^\/welcome\/?$/.test(safePosix) ? "welcome/index.html" : safe);
  if (!file.startsWith(cfg.staticDir)) return send(res, 403, "forbidden");
  let stat = await fs.stat(file).catch(() => null);
  if (!stat || stat.isDirectory()) {
    file = path.join(cfg.staticDir, "index.html");
    stat = await fs.stat(file).catch(() => null);
  }
  if (!stat) return send(res, 404, "web app not built");
  const ext = path.extname(file);
  // Cloudflare only answers Safari's range requests for a video it can cache at a known length.
  const cache = file.includes(`${path.sep}assets${path.sep}`)
    ? "public, max-age=31536000, immutable"
    : ext === ".mp4"
      ? "public, max-age=86400"
      : "no-cache";
  // The bundle is text, and nothing between Tailscale and the browser compresses it.
  const compressible = isCompressible(ext, stat.size);
  const encoding = pickEncoding(req.headers["accept-encoding"], compressible);
  const headers = {
    "content-type": MIME[ext] ?? "application/octet-stream",
    "cache-control": cache,
    vary: "Accept-Encoding",
  };
  if (encoding === "unacceptable") {
    res.writeHead(406, { vary: "Accept-Encoding", "cache-control": "no-store" });
    return res.end();
  }
  // Safari won't play a video unless it can ask for pieces of it.
  // With no validator, If-Range cannot match. Other static files only serve full representations.
  const range =
    ext === ".mp4" &&
    req.method === "GET" &&
    !req.headers["if-range"] &&
    /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
  if (encoding !== "identity") {
    const body = await staticCompression.get(
      `${file}:${stat.ino}:${stat.ctimeMs}:${stat.mtimeMs}:${stat.size}:${encoding}`,
      async () => encodeBody(await fs.readFile(file), encoding),
    );
    res.writeHead(200, { ...headers, "content-encoding": encoding, "content-length": body.length });
    return res.end(req.method === "HEAD" ? undefined : body);
  }
  if (range) {
    const start = Number(range[1]),
      end = Math.min(range[2] ? Number(range[2]) : stat.size - 1, stat.size - 1);
    if (start > end) {
      res.writeHead(416, { "content-range": `bytes */${stat.size}` });
      return res.end();
    }
    const body = (await fs.readFile(file)).subarray(start, end + 1);
    res.writeHead(206, {
      ...headers,
      "accept-ranges": "bytes",
      "content-range": `bytes ${start}-${end}/${stat.size}`,
      "content-length": body.length,
    });
    return res.end(body);
  }
  const body = req.method === "HEAD" ? undefined : await fs.readFile(file);
  res.writeHead(200, {
    ...headers,
    ...(ext === ".mp4" ? { "accept-ranges": "bytes" } : {}),
    "content-length": body?.length ?? stat.size,
  });
  res.end(body);
}

// ---------- router ----------
const authRoutes = createAuthRoutes({
  cookieName: COOKIE,
  makeSession,
  pageKey: pageKeyOf,
  sign: signDevice, // Device cookies only, keyed apart from the sessions
  passwordRequired,
  passwordMatches,
  authed,
  hasAccess: Boolean(verifyAccess),
  readBody,
  send,
  isHttps,
  isolated: () => isolationEnabled(dataRoot), // a loopback request can't name its client while bots are isolated
});
/** The bot whose own key this request carries, on this machine only: a request that came from elsewhere was not made by one. */
async function botOfBearer(req: IncomingMessage): Promise<string | null> {
  const raw = bearerToken(req.headers.authorization);
  if (!raw || requestIsRemote(req) || onTailnet(req, exposure)) return null;
  return (await resolveMcpAuth(raw).catch(() => null))?.botSlug ?? null;
}
// (organizations stage 2) People, roles and invites: who is in which organization, and the links that bring people in. Their
// routes answer for the people they were made for, behind the gatekeeper (gate.mts), whose resolver is `peopleWire.principal`.
/** Isolation is on and working, and the provider the bot runs on is wrapped by it (what lets a bot be shared with people). */
async function botIsolated(slug: string): Promise<boolean> {
  const bot = await getBot(slug).catch(() => null);
  return bot !== null && isolatedBot(bot);
}
async function isolatedBot(bot: Bot): Promise<boolean> {
  const status = await isolation.status();
  return status.enabled && status.active === true && !status.error && (await uncoveredInstance(bot)) === null;
}
const peopleWire =
  account &&
  createPeopleWire({
    account,
    organizations: organizationsLink.store,
    logoDir: path.join(keysDir, "organization-logos"),
    rooms: async () => {
      const list = await rooms.list();
      return (await settingsOrDefaults()).beta.roomFolder ? list : list.map(({ folder: _off, ...room }) => room);
    },
    membersApprove: (roomId) => privateRules.membersApprove(roomId), // (stage 4) part of what a Member of the room may do
    bots: async () => (await listBots()).filter((bot) => !bot.adopted).map(({ slug, name }) => ({ slug, name })),
    bot: async (slug) => {
      const bot = await getBot(slug).catch(() => null);
      return bot ? shareFacts(bot) : null;
    },
    isolated: botIsolated,
    apps: async (slug) => {
      const names = Object.keys(
        (
          await mcpServers()
            .list()
            .catch(() => null)
        )?.servers ?? {},
      );
      const allowed = connectionsLink.serversFor(slug, names);
      const executor = connectorBots.executorFor(slug) && Boolean(connectionsLink.executorFor(slug).profile);
      return (allowed ? allowed.size : names.length) + (executor ? 1 : 0);
    },
    vaultItems: async (slug) => {
      const grant = await vaultOrganizations.scopeGrant(slug, await vaultAccess.itemsFor(slug));
      return (await vaultStore.list()).filter((item) => mayUse(grant, item.id)).length;
    },
    aiAccounts: async (org) => {
      const config = await t3Config().catch(() => null);
      const all: string[] = (config?.providers ?? []).flatMap((one: { instanceId?: unknown }) =>
        typeof one.instanceId === "string" ? [one.instanceId] : [],
      );
      const usable = new Set(connectionsLink.view(org, { instances: all, servers: [] }).ai.ids);
      return (await providers.list()).filter((provider) => usable.has(provider.id));
    },
    actionLog, // (stage 4)
    usage: {
      spend: orgSpend,
      orgName: (orgId) => {
        const row = organizationsLink.store()?.find(orgId);
        return row ? organizationLabel(row) : null;
      },
    },
    owner: who,
    botSlug: botOfBearer,
    // A link carries a secret: it begins with a way in this Kinbot is set up on (Tailscale, a tunnel, APP_URL), matched against the
    // page's Host the way the sign-in's return address is (oauth-return.mts). From this computer it is the first such way in, so it
    // works on a phone; with none, this computer's own address. A Host nobody configured gets no link at all.
    linkOrigin: async (req) => {
      const configured = await returnOrigins();
      const address = returnAddressFor(req, { configured, isRemote: requestIsRemote(req) || onTailnet(req, exposure) });
      if (address.kind === "remote") return address.origin;
      if (address.kind === "local") return configured[0]?.origin ?? loopbackReturnOrigin(cfg.port);
      return null;
    },
    // (stage 2.8) A person with no organization left has no devices that hear, and nothing they looked at is kept.
    forgotten: (personId) => {
      void pushStore.forgetPerson(personId).catch(() => {});
      void personSeen.forget(personId).catch(() => {});
    },
    door: (req) => !(onTailnet(req, exposure) && !tailnetUserAllowed(req, exposure)),
    insecure: (req) => !isHttps(req) && !loopbackPeer(req.socket.remoteAddress),
    readBody,
    requireJson,
    send,
  });
/** (stage 4) A deleted room or bot leaves every custom role's scope. */
function forgetInRoles(gone: { room?: string; bot?: string }) {
  try {
    peopleWire?.people.forgetScoped(gone);
  } catch (error) {
    console.warn("[roles] couldn't forget what was deleted:", (error as Error).message);
  }
}
// (stage 4) What a person holds now, for a bot's tools that need more than talking while it answers them.
function botRights(personId: string, slug: string) {
  const org = organizationsLink.store()?.botOrganization(slug);
  return org ? (peopleWire?.people.store.rights(personId, org) ?? null) : null;
}
guestToolGuard.readsRights(botRights);
guestToolGuard.readsLateWork(lateWork);
const accountRoutes =
  account &&
  createAccountRoutes({
    account,
    ...(peopleWire ? { people: peopleWire.people } : {}),
    signedInBefore,
    appPasswordSet: passwordRequired,
    appPasswordMatches: passwordMatches,
    onCreated: async () => {
      await lockAppPassword();
      await rotateSecrets(); // every session from before the account ends
      dropUpgraded();
    },
    onName: (name) =>
      void withFileLock(settingsPath, async () => {
        await writeJson(settingsPath, { ...(await getSettings()), userName: name });
      })
        .then(refreshAllAgentsMd)
        .catch((error) => console.error("[account] couldn't save the name", (error as Error).message)),
    isolated: () => isolationEnabled(dataRoot),
    removeKey: (id) => accessKeys!.remove(id),
    roomName: async (id) => (await rooms.get(id))?.name ?? null,
    readBody,
    requireJson,
    send,
    isHttps,
  });
const inviteRoutes = peopleWire && accountRoutes ? peopleWire.inviteRoutes(accountRoutes.shared) : null;

// ---------- people in rooms (organizations stage 2.4, 2.8, 2.9) ----------
// What a room's bots wait on and who may answer (room-requests.mts), each person's Home and unread, and who hears which push.
// Without people (no readable account) the directory knows nobody: every request is the server owner's, as before.
const requestAnswers = createAnswerStore({ file: path.join(appDir, "request-answers.json") });
const personSeen = createPersonSeen({ file: path.join(appDir, "person-seen.json") });
/** What each person dismissed from Needs you, in a file of their own. A name that isn't an account's id is nobody's. */
const personDismissed = new Map<string, ReturnType<typeof createDismissedStore>>();
function dismissedOf(personId: string) {
  if (!/^[\w-]{1,100}$/.test(personId)) return null;
  let store = personDismissed.get(personId);
  if (!store) {
    store = createDismissedStore({ file: path.join(appDir, "people", `needs-dismissed-${personId}.json`) });
    personDismissed.set(personId, store);
  }
  return store;
}
const noOne = { roleOf: () => null, mayOpen: () => false, admins: () => [] };
/** What T3 holds waiting for a person, from the shell stream's threads that are not archived. */
const waitingNow = async () => {
  const threads = (await shellThreads(false).catch(() => [])) as (ApprovalShellThread & { updatedAt?: string })[];
  return threads.flatMap((thread) => {
    const request = thread.pendingRuntimeRequest;
    return !thread.archivedAt && typeof request?.id === "string" && typeof request.kind === "string"
      ? [{ threadId: thread.id, requestId: request.id, what: request.kind, at: thread.updatedAt ?? null }]
      : [];
  });
};
/** T3's side of an answer: the same command the person's own button sends (approval-enforcer.mts), never more. */
const respondToRequest = async (
  threadId: string,
  requestId: string,
  input: Parameters<Parameters<typeof createRoomRequests>[0]["respond"]>[2],
) => {
  const t3 = await t3rpc();
  if ("dismiss" in input)
    await t3.dispatch({ type: "thread.user-input.dismiss", threadId, requestId }, { timeoutMs: 15_000 });
  else await t3.dispatch({ type: "runtime-request.respond", threadId, requestId, ...input }, { timeoutMs: 15_000 });
};
roomRequests = createRoomRequests({
  rooms: () => rooms.list(),
  waiting: waitingNow,
  membersApprove: (roomId) => privateRules.membersApprove(roomId), // (stage 3) an admin's switch on the room
  logged: true, // (stage 4) a room's approvals go in the organization's action log
  roomOrg: (id) => organizationsLink.store()?.roomOrganization(id) ?? null,
  botOrg: (slug) => organizationsLink.store()?.botOrganization(slug) ?? null,
  botName: (slug) => botNames.get(slug) ?? slug,
  directory: peopleWire ? peopleDirectory(peopleWire.people.store) : noOne,
  // The same command the person's own button sends T3 (approval-enforcer.mts): only a decision, answers or a dismissal, never more.
  respond: respondToRequest,
  answers: requestAnswers,
  // A bot's question as a person reads and answers it: the member thread's own row, cut to safe text and masked (room-questions.mts).
  // A choice goes back to T3 as T3 offered it (`sends`), never as the cut, masked words the person picked from.
  questions: async (threadId, requestId) => {
    const asked = readQuestions(await roomReplies.questionsOf(threadId, requestId));
    return { view: masker.maskValue(asked.view), sends: asked.sends };
  },
  dismissed: async (personId) => (await dismissedOf(personId)?.get()) ?? {},
  seen: (personId) => personSeen.get(personId),
});
/** Who asks, as the room's people see them: the server owner (named as Settings names them) or a person with an account. */
async function viewerOf(req: IncomingMessage): Promise<Viewer | null> {
  const principal = gatePrincipalOf(req);
  if (principal?.kind === "server-owner") {
    const me = await who(req).catch(() => null);
    const name = cleanName(me?.name) || cleanName((await settingsOrDefaults().catch(() => null))?.userName) || "Owner";
    return { personId: principal.personId, name, serverOwner: true };
  }
  if (principal?.kind === "person") {
    const found = account?.signedIn(req);
    return found
      ? { personId: principal.personId, name: cleanName(found.user.name) || "Someone", serverOwner: false }
      : null;
  }
  return null;
}
/** The author of a message a request writes in a room: from the session, never from the body (room-author.mts). */
async function authorFor(req: IncomingMessage, roomId: string): Promise<MessageAuthor | null> {
  const principal = gatePrincipalOf(req);
  const viewer = await viewerOf(req);
  if (!viewer) return null;
  const org = organizationsLink.store()?.roomOrganization(roomId) ?? null;
  return authorOf(principal, {
    name: viewer.name,
    roleIn: (person) => {
      const held = org ? person.memberships.find((membership) => membership.orgId === org) : undefined;
      return held?.role ?? null;
    },
    roleNameIn: (person) => person.memberships.find((membership) => membership.orgId === org)?.roleName,
  });
}
const requestRoutes = createRequestRoutes({
  requests: roomRequests,
  // (stage 3) What waits in somebody's private chat and falls to this person (an admin): who asked and what for, never a word said.
  extraNeeds: (viewer) => privateRequests?.privateNeeds(viewer) ?? Promise.resolve([]),
  seen: personSeen,
  viewerOf,
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
});
/**
 * This browser's new session after the secret changed, and a device cookie so it stays known to the login cap. The session
 * gets its page's new key with it (#245).
 */
function freshSessionHeaders(req: IncomingMessage): Record<string, string | string[]> {
  if (account?.status() === "ready") {
    const renewed = account.renew(req);
    return renewed ? { "set-cookie": renewed.cookies, [PAGE_KEY_HEADER]: renewed.key } : {};
  }
  const value = makeSession();
  return {
    "set-cookie": [
      `${COOKIE}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${30 * 24 * 3600}${isHttps(req) ? "; Secure" : ""}`,
      authRoutes.deviceCookie(req),
    ],
    [PAGE_KEY_HEADER]: pageKeyOf(value),
  };
}
// a deleted or released bot takes its saved access level with it, in the bot's own queue, so a save that was
// waiting there finds the bot gone (404) instead of writing its entry back.
async function removeBotWithLevel(slug: string) {
  const existing = await getBot(slug).catch(() => null);
  await containerAccess.forget(slug); // first: a bot made later with this name must not have it
  const bots = withLevels(
    await accessReconciler.removeBot(slug, () => mainBots.remove(slug)),
    accessLevels,
    accessPending,
  );
  void connectorBots.forget(slug).catch(() => {}); // a bot made later with this name must not inherit its exclusion
  void fineAccess.forget(slug).catch(() => {}); // nor its tool levels
  void personMarks.forgetBot(slug).catch(() => {}); // nor who wrote its words
  void vaultAccess.forget(slug).catch(() => {}); // nor its Vault items (#306)
  executorProxy.revoke(slug);
  void memoryWire.forget(slug); // (#112) Its key stops working and its copy in memory search goes; the Markdown files are not touched
  void memoryReview.forget(slug); // (#66) Its review ledger and settings go with it
  void skillOffers.forget(slug).catch(() => {}); // nor what it offered to learn, and the answers
  void computerSkills.records.forget(slug).catch(() => {}); // nor where its copied skills came from
  void ownMemory.forget(slug).catch((error: Error) => console.warn(`[memory] ${error.message}`));
  organizationsLink.forgetBot(slug); // (#306) a bot made later with this name starts where it is made
  forgetInRoles({ bot: slug }); // (stage 4) a bot made later with this name is in no custom role's scope
  // Upstream: the tools T3 holds for this Bot's project go with it.
  if (existing?.projectId) {
    void clearBotMcpViaT3({
      pool: environmentPool,
      environmentId: existing.activeEnvironmentId ?? existing.environmentId,
      projectId: existing.projectId,
    }).catch(() => {});
  }
  return bots;
}
async function releaseAdoptedWithLevel(slug: string) {
  await containerAccess.forget(slug);
  const released = await accessReconciler.removeBot(slug, () => releaseAdopted(slug));
  void connectorBots.forget(slug).catch(() => {});
  void fineAccess.forget(slug).catch(() => {});
  void vaultAccess.forget(slug).catch(() => {});
  executorProxy.revoke(slug);
  void memoryWire.forget(slug);
  void memoryReview.forget(slug);
  void skillOffers.forget(slug).catch(() => {});
  void computerSkills.records.forget(slug).catch(() => {});
  organizationsLink.forgetBot(slug);
  await personMarks.forgetBot(slug).catch(() => {}); // nor who wrote its words
  forgetInRoles({ bot: slug }); // (stage 4) a bot adopted later with this name is in no custom role's scope
  return { ...released, bots: await withLevels(released.bots, accessLevels, accessPending) };
}
let cachedBotRoutes: ReturnType<typeof createBotRoutes> | null = null;
const botRoutes = () =>
  (cachedBotRoutes ??= createBotRoutes({
    maskValue: masker.maskValue, // (#67) The Memory tab's files and notes
    restore: masker.restore, // (#180) a save never writes a mark over the secret
    orgOf: (slug) => organizationsLink.store()?.botOrganization(slug) ?? null,
    told: (req, _slug, what, name, org, words) =>
      actionLogWire.note(req, org, {
        kind: `bot.${what}`,
        details: { bot: name, ...(words ? { field: "name" } : {}) },
      }),
    writes: async (req, slug, words, save) => {
      const saved = await personMarks.writing(
        words.map(({ what, ...text }) => ({ what: `bot:${slug}:${what}`, ...text })),
        askedByPerson(req) ? (await viewerOf(req))?.name || SOMEBODY : null,
        async (what) => (await getBot(slug))?.[what.endsWith(":name") ? "name" : "label"] ?? null,
        save,
      );
      // The same words, the owner's now: the instructions were written while they were still somebody's.
      if (!askedByPerson(req) && words.some(({ text, was }) => text.trim() === was.trim())) {
        const bot = await getBot(slug);
        if (bot) await writeAgentsMd(bot, await getSettings());
      }
      return saved;
    },
    appDir,
    listBots,
    getBot,
    saveBot,
    createBot: createBotOnce({ create: createBot, getBot }), // One bot per form's requestId
    selectMainBot: async (slug: string) => withLevels(await mainBots.select(slug), accessLevels, accessPending),
    removeBot: syncAfter(removeBotWithLevel),
    archivedBotIdentities,
    adoptableProjects: () => adoptableProjects(),
    roomProjects,
    remoteAdoptableProjects: async () => {
      const [{ machines: list }, bots, localId] = await Promise.all([
        machines.list({ maxAge: 5_000 }),
        listBots(),
        localEnvironmentId().catch(() => null),
      ]);
      return listRemoteAdoptableProjects({
        machines: list,
        pool: environmentPool,
        existingAdopted: takenProjects(bots, localId),
      });
    },
    adoptProject: async (input: AdoptRequest) => {
      // (#306) A bot made from a project runs in the owner's own project, with the owner's MCP servers and accounts, so it
      // can only be in the first organization (ISOLATION.md).
      const layout = connectionsLink.layout();
      if (!adoptedMayJoin(layout, organizationsLink.store()?.current()?.id))
        throw Object.assign(
          new Error(
            tr("org.adopted.firstOnly", {
              first: (layout.ids[0] && organizationsLink.store()?.find(layout.ids[0])?.name) || "Personal",
            }),
          ),
          { status: 409, code: "adopted-first-organization" },
        );
      const adopted = await adoptProject(input);
      organizationsLink.placeNewBot((adopted as { slug?: unknown } | null)?.slug); // (#306)
      return adopted;
    },
    releaseAdopted: syncAfter(releaseAdoptedWithLevel),
    readAvatarImage,
    sendBotImage,
    botFace,
    botBadgePng,
    avatarBodyLimit: AVATAR_BODY_LIMIT,
    codingWorkPatch,
    readMemoryFiles: async (opts: Parameters<typeof readMemoryFiles>[0]) => {
      // (#66) The shared file's lines no one judged yet, for the editor's marker
      const files = await readMemoryFiles(opts);
      const slug = path.basename(opts.botDir);
      const own = ownMemory.phase(slug) === "separate" ? await ownMemory.mine.snapshot(ownMemory.ownBot(slug)) : null;
      return {
        ...files,
        // How many are in the owner's part, for the count of what the bot remembers (this route is the server owner's alone).
        ...(own ? { own: own.entries.filter((entry) => entry.status === "active").length } : {}),
        shared: {
          ...files.shared,
          unjudged: await memoryReview.ledger.sharedUnjudged(files.shared.text, opts.sharedFile).catch(() => []),
        },
      };
    },
    listMemoryNotes,
    readMemoryNote,
    // (#306) The Memory tab shows the bot's organization's shared memory
    sharedMemoryOf: async (slug: string) => {
      const file = await sharedMemoryPlaces.fileFor(slug);
      return file ? { file, label: path.relative(cfg.botsRoot, file) } : null;
    },
    saveMemoryFile: syncAfter(async (input: Parameters<typeof saveMemoryFile>[0]) => {
      // (#66) What the person saves in the editor is theirs, adopted in the same turn as the write
      const bot =
        input.scope === "bot"
          ? (await mainBots.roster()).find((candidate) => candidate.dataDir === input.botDir)
          : null;
      const result = await memoryReview.ownerSave(input, bot ? { slug: bot.slug, botDir: bot.dataDir } : null);
      if (result.ok) memorySnapshotsSoon();
      return result;
    }),
    memoryTidyPrompt,
    setMemoryTidy,
    loadInstructions: async (bot: Bot) => {
      const away = memoryElsewhere.of(bot.slug, (await nodeSync.status()).peers);
      return { ...(await loadInstructions(bot)), ...(away.length ? { elsewhere: away } : {}) };
    },
    instructionsTarget,
    saveInstructions: syncAfter(saveInstructions),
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
const tailscaleServiceRoutes = createTailscaleServiceRoutes({
  access: remoteAccess,
  status: accessStatus,
  send,
  readBody,
  blocked: () => (secondaryProfile ? "Remote access is only available for the Personal profile" : null),
});
let cachedMachineRoutes: ReturnType<typeof createMachineRoutes> | null = null;
const machineRoutes = () =>
  (cachedMachineRoutes ??= createMachineRoutes({
    mask: { item: masker.maskLinkedItem, read: masker.maskLinkedRead }, // (#67) a linked thread's items, streamed and read
    machines,
    machineFor,
    readLinkedThread,
    streamLinkedThread: async (environmentId, threadId, onItem) => {
      const caps = await t3Adapter.capabilities().catch(() => null);
      if (!caps?.linkThreadStream) return null;
      return t3Adapter.subscribeLinkedThread({ environmentId, threadId, acceptCompactTurnItems: true }, onItem);
    },
    t3McpCall: (tool, args) => t3Mcp.call(tool, args),
    resolveEnvironment,
    resolveThreadLink,
    handoff: handoffService,
    failoverBot: handleFailoverBot,
    snapshotBot: captureBotSnapshot,
    nodeSync,
    selfNodeInfo,
    recordAudit,
    events,
    send,
    readBody,
    requireJson,
  }));
let cachedClusterPeerRoutes: ReturnType<typeof createClusterPeerRoutes> | null = null;
const clusterPeerRoutes = () =>
  (cachedClusterPeerRoutes ??= createClusterPeerRoutes({
    nodeSync,
    recordAudit,
    selfLabel: async () => {
      const desc = await localDescriptor().catch(() => null);
      return { id: desc?.environmentId ?? "local", label: desc?.label ?? PRODUCT_NAME };
    },
    send,
    readBody,
    requireJson,
  }));
let cachedMcpRoutes: ReturnType<typeof createMcpRoutes> | null = null;
// One MCP servers object, shared by the routes below and by what reads T3's list for a bot's Codex config
let cachedMcpServers: ReturnType<typeof createMcpServers> | null = null;
const mcpServers = () =>
  (cachedMcpServers ??= createMcpServers({
    rpc: async (tag, payload) =>
      withTimeout((await withTimeout(t3rpc(), 10_000, "T3 timed out")).call(tag, payload), 15_000, "T3 timed out"),
    envRpc: (environmentId, tag, payload) => environmentPool.call(environmentId, tag, payload, 15_000),
    mcpTool: (tool, args) => t3Mcp.call(tool, args),
    directMachines: async () => (await machines.list()).machines,
  }));
// ("Acesso fino") What is there now is what stays as it was: the bots, the apps connected and the MCP servers. In the
// background: a T3 or an Executor that is down is asked again at the first use.
setImmediate(() => {
  void fineAccess
    .seed()
    .catch((error: Error) => console.warn("[tool-access] couldn't write down the bots:", error.message));
});
const mcpRoutes = () =>
  (cachedMcpRoutes ??= createMcpRoutes({
    mcp: mcpServers(),
    onRemoved: (name, environmentId) => void oauthSignIn.forget(name, environmentId ?? null).catch(() => {}), // (#72) a removed server's sign-in goes with it
    events,
    send,
    readBody,
    requireJson,
    scope: mcpScopeFor, // (#306) only the organization's servers
    onConnection: (req, name, connected) =>
      actionLogWire.note(req, requestOrganization(req), {
        kind: connected ? "connection.connected" : "connection.disconnected",
        subject: { name },
        details: { connection: "mcp" },
      }),
  }));
// (#72) Signing in to an MCP server from the phone. Kinbot is the OAuth client, so the sign-in comes back to the address the person is on
// (a configured Tailscale, Cloudflare or APP_URL origin, never a Host a client wrote) instead of T3's localhost page. See oauth-signin.mts.
const returnOrigins = (() => {
  let cached: { at: number; value: ReturnType<typeof configuredReturnOrigins> } | null = null;
  return async () => {
    if (cached && Date.now() - cached.at < 15_000) return cached.value;
    const value = configuredReturnOrigins({
      access: await remoteAccess.status().catch(() => null),
      appUrl,
      allowedOrigins: originPolicy.allowed,
      landingOnly: exposure.landingOnly,
    });
    cached = { at: Date.now(), value };
    return value;
  };
})();
const oauthDelivery = createTokenDelivery(() => mcpServers());
const oauthSignIn = createOAuthSignIn({
  file: path.join(keysDir, "oauth-signins.json"),
  beforeWrite: checkKeys,
  ...oauthDelivery, // T3 keeps the token as a `sensitive` header value, for the address it was obtained for (oauth-deliver.mts)
  discover: (address) => discoverOAuth(address),
  clientFor: (loopbackOnly) => createDiscoveredClient({ loopbackOnly }),
  changed: () => {
    events.emit("mcp", { action: "changed", scope: "gateway" });
    scheduleCodexRefresh();
  },
  log: (line) => console.warn(line), // every way a sign-in fails, in the gateway's log (never a code, state or token)
});
setInterval(() => void oauthSignIn.refreshDue().catch(() => {}), 60_000).unref();
let cachedOAuthRoutes: ReturnType<typeof createOAuthRoutes> | null = null;
const oauthRoutes = () =>
  (cachedOAuthRoutes ??= createOAuthRoutes({
    signin: oauthSignIn,
    returnAddress: async (req) =>
      returnAddressFor(req, {
        configured: await returnOrigins(),
        isRemote: requestIsRemote(req) || onTailnet(req, exposure),
      }),
    // On this computer, a server T3's Labs MCP Gateway can't sign in (Labs off, say) comes back to this gateway's own port.
    loopbackOrigin: () => loopbackReturnOrigin(cfg.port),
    gatewaySignsIn: async (server) => {
      const gateway = await mcpServers().gatewayServers();
      const entry = gateway.servers.find((candidate) => candidate.name === server);
      return Boolean(gateway.enabled && entry && !entry.unavailable);
    },
    log: (line) => console.warn(line),
    send,
    readBody,
    requireJson,
    // (#306) A sign-in is its server's, so its organization's.
    allowsServer: async (req, server) => (await mcpScopeFor(req))?.allows(server) ?? true,
  }));
// Settings › Connectors: import from the user's other AI apps (read-only), saved through the same save as the editor
let cachedMcpImportRoutes: ReturnType<typeof createMcpImportRoutes> | null = null;
const mcpImportRoutes = () =>
  (cachedMcpImportRoutes ??= createMcpImportRoutes({
    context: () => ({ home: homedir() }),
    // a profile of its own shares the owner's home, so it must not read the owner's other apps' files
    unavailable: () =>
      secondaryProfile
        ? "Import isn't available in a profile: it would read the other apps of the person who owns this computer."
        : null,
    existing: async () => {
      const list = await mcpServers().list();
      return list.supported ? list.servers : {};
    },
    save: async (name, input, req) => {
      const result = await mcpServers().save(name, input as never);
      // (stage 4) an import adds servers; it works on this computer only, so it is the owner's doing, in the organization the
      // request was for (as the editor's saves), not whichever is in view now
      const orgId = requestOrganization(req);
      if (orgId)
        logEvent({
          orgId,
          actor: { personId: null, serverOwner: true },
          kind: "connection.connected",
          subject: { name },
          details: { connection: "mcp" },
        });
      return result;
    },
    remote: (req) => requestIsRemote(req) || onTailnet(req, exposure), // a device that is not this computer can't make it call an address
    changed: () => {
      events.emit("mcp", { action: "changed", scope: "environment" });
      scheduleCodexRefresh();
    },
    send,
    readBody,
    requireJson,
    checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  }));
let cachedWebhookRoutes: ReturnType<typeof createWebhookRoutes> | null = null;
const webhookRoutes = () =>
  (cachedWebhookRoutes ??= createWebhookRoutes({
    webhookToken: process.env.KINBOT_WEBHOOK_TOKEN?.trim() || undefined,
    authed,
    runRoutine: async (id) => {
      await routineAuthors.start(id, null); // (custom roles) the owner's webhook, not whoever ran it last
      await reserve.beforeRoutine(id); // (#423)
      return t3Adapter.call("scheduledTasks.runNow", { id });
    },
    // A routine a spend cap holds, or (custom roles) one paused with its author's access, never runs from a webhook; any other reaches T3.
    mayRun: async (id) =>
      !(await botPause.mayRun(id))
        ? { ok: false as const, why: "paused" as const }
        : routineAuthors.mayRun(id)
          ? spendGuard.mayRun(id)
          : { ok: false as const, why: "author" as const },
    recordAudit,
    send,
  }));

/**
 * A request with an access key, from its first byte to its last: one of the owner's programs on this computer, doing one of the
 * few things on its list (`keyMay`), or refused here. It never gets to the routes below, so nothing there can let one in.
 */
async function serveAccessKey(req: IncomingMessage, res: ServerResponse, url: URL, presented: string) {
  const answer = (status: number, body: object, headers: OutgoingHttpHeaders = {}) =>
    send(res, status, body, { "cache-control": "no-store", ...headers });
  if (!account || !accessKeys) return answer(503, refusedEntry());
  if (account.status() === "setup") return answer(401, refusedEntry());
  if (requestIsRemote(req) || onTailnet(req, exposure))
    return answer(403, { error: "An access key only works on this computer.", code: "key-remote" });
  // Never from a page: another site's, another port's, or one whose browser keeps its origin to itself.
  const site = req.headers["sec-fetch-site"];
  if (!sameOriginRequest(req, originPolicy) || (site !== undefined && site !== "same-origin" && site !== "none"))
    return answer(403, { error: "An access key isn't for a web page.", code: "key-origin" });
  const key = accessKeys.admit(req, presented);
  if (key === "wrong") return answer(401, { error: "This access key isn't valid.", code: "key-wrong" });
  if ("waitMs" in key)
    return answer(
      429,
      { ...accountRefusal("wait"), retryAfterMs: key.waitMs },
      { "retry-after": String(Math.ceil(key.waitMs / 1000)) },
    );
  const may = keyMay(key.scope, req.method ?? "GET", url.pathname);
  if (!may || requestClass(url.pathname) !== "org")
    return answer(403, { error: "This access key can't do that.", code: "key-scope" });
  accessKeys.hold(key.id, res);
  if (may === "events") return events.handle(req, res, await keyEvents(key));
  const asking = { name: key.name, pace: <T,>(deliver: () => Promise<T>) => keyPace(key, deliver) };
  if (!(await roomRoutes.handle(req, res, url, { key: asking }))) return answer(404, { error: "not found" });
}
const keyPace = createKeyPace({
  waiting: async (name) =>
    (await rooms.list())
      .flatMap((room) => room.turns)
      .filter((turn) => turn.fromKey === name && turn.status === "queued").length,
});
/** The events a key hears of: `rooms`, and with one room, only when that room changed. Nothing once the key is gone. */
async function keyEvents({ id, scope }: AdmittedKey): Promise<EventFilter> {
  const one = scope && "room" in scope ? scope.room : null;
  const look = async () => (one === null ? null : JSON.stringify(await rooms.get(one)));
  let seen = await look();
  return async (event) => {
    if (event !== "rooms") return false;
    if (one !== null) {
      const current = await look();
      if (current === seen) return false;
      seen = current;
    }
    return accessKeys!.live(id);
  };
}

// ---------- the gatekeeper (#306, stage 2.1) ----------
// Every request and every upgrade is decided once by `gate.check` (gate.mts) before a handler runs. Who asks is the principal
// resolver (`principalResolver`, below). Where things are comes from the organizations' registry; with none open, nothing is found.
const gateWorld: GateWorld = {
  orgExists: (id) => Boolean(organizationsLink.store()?.find(id)),
  botOrg: (slug) => organizationsLink.store()?.botOrganization(slug) ?? null,
  roomOrg: (id) => organizationsLink.store()?.roomOrganization(id) ?? null,
  roomParent: async (id) => (await rooms.get(id))?.parentId ?? null, // (stage 2.5) a discussion opens with its channel
  vaultItemOrg: (id) => organizationsLink.store()?.vaultItemOrganization(id) ?? null,
  projectOrg: async (id) => {
    const bot = await botOfProject(id, undefined);
    return bot ? (organizationsLink.store()?.botOrganization(bot.slug) ?? null) : null;
  },
  threadOrg: async (id) => threadOrgIn(await threadClaims(), id),
  // (stage 4) For a custom role that names only some bots. A discussion's bot is seen with its channel.
  botRooms: async (slug) =>
    (await rooms.list())
      .filter((room) => room.members.some((member) => member.slug === slug))
      .map((room) => room.parentId ?? room.id),
  threadBot: async (id) => threadBotIn(await threadBots(), id),
  threadRoom: async (id) => threadRoomIn(threadRoomsOf(await rooms.list()), id),
  ownsExecutor: (id) => connectionsLink.ownsExecutor(id),
  // (stage 3) A private chat is its person's alone. It is not a room and not in `threadClaims`: nobody else's request names it.
  dmChat: (id) => {
    const mark = privateChatsRef.current?.chatOf(id)?.privateChat;
    return mark ? { orgId: mark.orgId, personId: mark.personId } : null;
  },
};
/** Who claims each conversation now, from the bots' and the rooms' own lists (gate.mts `threadClaimsOf`). */
async function threadClaims(): Promise<ThreadClaims> {
  const store = organizationsLink.store();
  if (!store) return new Map();
  return threadClaimsOf({
    bots: await listBots(),
    rooms: await rooms.list(),
    botOrg: (slug) => store.botOrganization(slug),
    roomOrg: (id) => store.roomOrganization(id),
  });
}
/** Which bots claim each conversation (gate.mts `threadBotsOf`), for a role that manages only some of them. */
async function threadBots() {
  return threadBotsOf({ bots: await listBots(), rooms: await rooms.list() });
}
/** (#306) The chats a person's request may see: those of the organizations the gate's scope names. Null for the server's owner. */
async function visibleChats(req: IncomingMessage): Promise<((threadId: string) => boolean) | null> {
  const scope = gateScopeOf(req);
  return scope
    ? chatsInScope(scope, await threadClaims(), await threadBots(), threadRoomsOf(await rooms.list()))
    : null;
}
/**
 * (stage 4) What a custom role is shown and may change of a bot's memory: where a memory came from only for a room it reads or
 * the person's own private chat, and the memory every bot reads only when it manages them all. Null for everyone else.
 */
async function memoryLimitsOf(req: IncomingMessage, slug: string): Promise<MemoryLimits | null> {
  const principal = gatePrincipalOf(req);
  if (principal?.kind !== "person") return null;
  const org = organizationsLink.store()?.botOrganization(slug) ?? null;
  const held = principal.memberships.find((membership) => membership.orgId === org);
  if (!held?.custom) return null;
  const threads = threadRoomsOf(await rooms.list());
  const own = threadRoomsOf(
    ((await privateChatsRef.current?.list()) ?? []).filter(
      (chat) => chat.privateChat?.personId === principal.personId && chat.privateChat.orgId === org,
    ),
  );
  return {
    reads: (threadId) => {
      const room = threadRoomIn(threads, threadId);
      return room ? readsRoom(held, room) : threadRoomIn(own, threadId) !== null;
    },
    shared: managesEveryBot(held),
  };
}
/** (stage 4) Whether this person may bring the bot into a room of the organization, as they stand now. */
const guestMayAdd = (personId: string, slug: string, roomId: string): boolean => {
  const store = organizationsLink.store();
  const org = store?.roomOrganization(roomId) ?? null;
  const held = org ? (peopleWire?.people.store.rights(personId, org) ?? null) : null;
  return mayAddBot(held, slug, (each) => store?.botOrganization(each) ?? null);
};
/** The bots a request may add to a room (rooms-routes.mts `mayAdd`); null for the server's owner, who adds any. */
function mayAddFor(req: IncomingMessage): ((slug: string, room: { id: string } | null) => boolean) | null {
  const principal = gatePrincipalOf(req);
  // A person makes no room (the gate keeps that to the server's owner): with no room there is none they may add.
  return principal?.kind === "person"
    ? (slug, room) => room !== null && guestMayAdd(principal.personId, slug, room.id)
    : null;
}
// Who asks (people.mts `createPrincipalResolver`): a bot's bearer on this computer, the server's owner (the install's first
// account, by `who`), a person with the memberships they have now, or nobody. Without a readable account there are no people.
const principalResolver: PrincipalResolver =
  peopleWire?.principal ?? createPrincipalResolver({ account: null, people: null, owner: who, bot: botOfBearer });
const gate = createGate({ resolve: principalResolver, world: gateWorld });
/** What a refused request is told: as before for someone not signed in, and "not found" for everything a person can't see. */
const gateRefusal = (verdict: Extract<GateVerdict, { allow: false }>) =>
  verdict.status === 401
    ? { status: account ? 401 : 503, body: refusedEntry() }
    : { status: 404, body: { error: "not found" } };

// ---------- what a person is served of a room's conversation (stage 2.5, 2.6, 2.7) ----------
// A person never reaches T3: the gateway reads each member's thread with its own token and hands over a reduced view
// (`room-replies.mts`, `room-person-view.mts`), live (`room-live.mts`), with the files of the room (`room-files.mts`).
const roomFaces = async (): Promise<Map<string, Face>> =>
  new Map(
    (await listBots()).map((bot) => [
      bot.slug,
      {
        name: bot.name,
        label: bot.label,
        color: bot.color,
        shape: bot.shape,
        avatarImage: (bot.avatarImage as string | null | undefined) ?? null,
      },
    ]),
  );
const roomReplies = createRoomReplies({
  rpc: roomRpc,
  faces: roomFaces,
  mask: masker.maskValue,
  waits: () => reserve.waits(), // (#423)
});
/** The machine a room's threads are on: where its files are (null: this one; the pool and the router know it as `local` too). */
const roomEnvironment = async (room: { members: { threadId?: string | null }[] }) => {
  const env = await environmentForRoomPayload({
    threadId: room.members.find((member) => member.threadId)?.threadId ?? undefined,
  });
  return env === "local" ? null : env;
};
const t3Relative = (value: unknown): string => {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//"))
    throw new Error("T3 gave no place for the file");
  return value;
};
const roomFiles = createRoomFiles({
  dir: path.join(appDir, "room-uploads"),
  replies: roomReplies,
  t3: {
    // The bots' copy: a pending upload in T3, made with the gateway's token. The person's own session is never sent there.
    async upload(file, room) {
      const env = await roomEnvironment(room);
      const type = file.mime.startsWith("image/") ? "image" : "file";
      const made = (await environmentPool.call(env, "attachments.createUploadUrl", {
        type,
        name: quiet(file.name), // T3 writes it in the bot's prompt
        mimeType: file.mime,
        sizeBytes: file.bytes.length,
      })) as { attachmentId?: string; relativeUrl?: string };
      if (!made?.attachmentId) throw new Error("T3 gave no place for the file");
      const machine = await resolveEnvironment(env);
      const res = await fetch(machine.baseUrl + t3Relative(made.relativeUrl), {
        method: "POST",
        headers: { authorization: `Bearer ${machine.token}`, "content-type": file.mime },
        body: new Uint8Array(file.bytes),
        redirect: "error",
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) throw new Error(`T3 answered ${res.status} for the file`);
      return { id: made.attachmentId };
    },
    async read(attachmentId, room) {
      const env = await roomEnvironment(room);
      const made = (await environmentPool.call(env, "assets.createUrl", {
        resource: { _tag: "attachment", attachmentId, disposition: "attachment" },
      })) as { relativeUrl?: string };
      const machine = await resolveEnvironment(env);
      const res = await fetch(machine.baseUrl + t3Relative(made?.relativeUrl), {
        headers: { authorization: `Bearer ${machine.token}` },
        redirect: "error",
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok || !res.body) return null;
      const length = Number(res.headers.get("content-length"));
      return {
        body: Readable.fromWeb(res.body as never),
        size: Number.isFinite(length) && length >= 0 ? length : null,
      };
    },
  },
});
const roomFilesRoutes = createRoomFilesRoutes({
  rooms,
  files: roomFiles,
  viewerOf,
  send,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  log: (line) => console.log(line),
});
/** (beta) The files of a room's project folder that its bots name. */
const roomFolderFiles = createRoomFolderFiles({
  rooms,
  folderOf: roomFolders.usable,
  mine: askedByOwner,
  mask: masker,
  send,
});
/** The person's membership in the organization a room is in, or null. */
function membershipInRoom(principal: Extract<Principal, { kind: "person" }>, roomId: string) {
  const org = organizationsLink.store()?.roomOrganization(roomId) ?? null;
  return principal.memberships.find((membership) => membership.orgId === org) ?? null;
}
/** (#306) A person's room list: only the rooms they may open, each with its parent as listed (a channel isn't looked up again). */
const roomFilter = (scope: GateScope | null) =>
  scope ? (room: { id: string; parentId?: string | null }) => scope.mayOpenRoom(listedRoom(room)) : undefined;
/** How a request that is not the server owner's is shown a room (rooms-routes.mts `PersonPresenter`); null for the server owner. */
function personPresenterFor(req: IncomingMessage): PersonPresenter | null {
  const principal = gatePrincipalOf(req);
  if (principal?.kind !== "person") return null;
  return {
    room: async (room, roster) =>
      personRoom(room, roster as ReadonlyMap<string, RosterFace>, await roomReplies.forRoom(room), {
        admin: can(membershipInRoom(principal, room.id), "org.settings"),
        rules: {
          membersApprove: privateRules.membersApprove(room.parentId ?? room.id), // a discussion is under its channel's switch
          privateChatsOff: privateRules.roomOff(room.id) !== null,
        },
        away: await reserve.away(),
      }),
    summary: personSummary,
    turn: (room, turn) => personTurn(room, turn),
    claim: (room, requested) => roomFiles.claim(room.id, principal.personId, requested),
  };
}
const roomLive = createRoomLive({
  rooms: () => rooms.list(),
  replies: roomReplies,
  isBusy: (id) => roomEngine.isBusy(id),
  requests: async (viewer, id) => roomRequests.list(viewer, id),
  log: (line) => console.warn(line),
});
liveRooms.current = roomLive;

// ---------- private chats (organizations stage 3, front 1) ----------
// One person talking alone with one bot: a record in its own store (`private-chats.mts`), never in the rooms' list, served through
// the same machinery as a room (the engine, the reduced replies, the live channel, the files, the requests) on that store, under
// `/api/dm` (`dm-routes.mts`). Only the chat's own person is let in (the gate's `dm` subject); admins are told of an approval, never
// of a word. docs/internals.md, "Private chats".
const privateChats = createPrivateChats({
  file: path.join(appDir, "private-chats.json"),
  people: {
    ready: () => Boolean(peopleWire),
    membership: (personId, orgId) => peopleWire?.people.store.membership(personId, orgId) ?? null,
  },
  world: {
    // (security) Null until the first placing went through: before it, every organization reads as missing, so the sweep waits.
    ready: () => organizationsLink.store() !== null,
    orgExists: (id) => Boolean(organizationsLink.store()?.find(id)),
    botOrg: (slug) => organizationsLink.store()?.botOrganization(slug) ?? null,
    roomOrg: (id) => organizationsLink.store()?.roomOrganization(id) ?? null,
    rooms: () => rooms.list(),
    bots: async () => (await listBots()).filter((bot) => !bot.adopted),
    blockers: botGuestBlockers,
  },
  rules: privateRules,
  log: (line) => console.warn(line),
});
privateChatsRef.current = privateChats;
/**
 * A deleted chat leaves nothing of its own: its threads in T3, its files, what waited for the person's yes. A routine bound to it goes
 * on in a conversation of its own; throws, with nothing deleted, when it couldn't be moved there.
 */
async function deletePrivateChat(chat: Room) {
  const threads = [...chat.members, ...chat.formerMembers].flatMap(({ threadId, slug }) =>
    threadId ? [{ threadId, slug }] : [],
  );
  await roomRoutines.moveOut(threads, { personal: chat.privateChat!.personId });
  for (const member of [...chat.members, ...chat.formerMembers])
    if (member.threadId)
      await roomRpc.dispatch({ type: "thread.delete", threadId: member.threadId }).catch(async (error: Error) => {
        console.warn(`[private-chats] a thread wasn't deleted: ${error.message}`);
        await keepLeft([{ threadId: member.threadId!, slug: member.slug, name: `#${chat.name}` }]).catch(
          (failed: Error) => console.warn(`[private-chats] ${failed.message}`),
        );
      });
  await roomFiles.forget(chat.id).catch(() => {});
  await privateMemoryRef.current?.forget(chat.id).catch(() => {});
}
const privateDirectory = (() => {
  const base = peopleWire ? peopleDirectory(peopleWire.people.store) : noOne;
  return {
    ...base,
    // A chat opens for its person, and (to answer an approval it raised, never to read it) for the admins of its organization.
    mayOpen(personId: string, chatId: string, orgId: string) {
      const mark = privateChats.chatOf(chatId)?.privateChat;
      if (!mark || mark.orgId !== orgId) return false;
      return mayOpenChat(peopleWire?.people.store.rights(personId, orgId) ?? null, personId, chatId, mark);
    },
  };
})();
privateRequests = createRoomRequests({
  rooms: () => privateChats.list(),
  waiting: waitingNow,
  roomOrg: (id) => privateChats.chatOf(id)?.privateChat?.orgId ?? null,
  botOrg: (slug) => organizationsLink.store()?.botOrganization(slug) ?? null,
  botName: (slug) => botNames.get(slug) ?? slug,
  directory: privateDirectory,
  respond: respondToRequest,
  answers: requestAnswers,
  questions: async (threadId, requestId) => {
    const asked = readQuestions(await roomReplies.questionsOf(threadId, requestId));
    return { view: masker.maskValue(asked.view), sends: asked.sends };
  },
  approvalsToAdmins: true, // an approval from a private chat reaches the admins: nobody else was there to see it
  logged: "private", // (stage 4) an admin's answer, as the fact alone
});
const notifyPrivateChat = createPrivateNotifier({
  chatOf: (id) => privateChats.chatOf(id),
  mayOpen: (personId, chat) => privateDirectory.mayOpen(personId, chat.id, chat.privateChat?.orgId ?? ""),
  audienceOf: (event) => privateRequests!.pushAudience(event),
  botName: async (slug) => (slug ? ((await getBot(slug).catch(() => null))?.name ?? slug) : ""),
  send: async ({ speaker, ...push }, to) =>
    pushStore.send(
      {
        ...push,
        timestamp: Date.now(),
        ...(await roomIdentity(speaker ? await getBot(speaker).catch(() => null) : null)),
      },
      to,
    ),
});
const privateEngine = createRoomEngine({
  rooms: privateChats.store,
  rpc: roomRpc,
  bots: async () => new Map((await listBots()).filter((bot) => !bot.adopted).map((bot) => [bot.slug, bot])),
  defaults: launchDefaults,
  guestBlockers: botGuestBlockers, // a bot that can't be shared with people never runs for a person, alone or in a room
  goOn: (...stopped) => reserve.goOn(...stopped), // (#423)
  carry: (threadId) => reserve.carry(threadId),
  mayRun: (room) => privateChats.mayRun(room),
  // (security) and again when a queued message's turn comes: a switch turned off while it waited stops it too
  mayStart: async (room) => ((await privateChats.closedReason(room)) ? { why: "the chat is closed" } : null),
  spend: teamSpend, // (stage 3) the person's limit and the organization's hold a private chat too, before it runs and while it runs
  paused: pauseLinks.inRoom,
  notify: notifyPrivateChat,
  startsOver,
  withAccess: withThreadAccess,
  log: (line) => console.log(line),
});
const privateLive = createRoomLive({
  rooms: () => privateChats.list(),
  replies: roomReplies,
  isBusy: (id) => privateEngine.isBusy(id),
  requests: async (viewer, id) => privateRequests?.list(viewer, id) ?? null,
  log: (line) => console.warn(line),
});
const privateMemory = createPrivateMemory({
  file: privateMemoryFile,
  chats: () => privateChats.list(),
  // (security) The tool server isn't told which thread called: a call is the chat's only when the bot runs nothing else, by T3's
  // active runs (a room's, its main thread, a routine, another chat) and the rooms' own running turns.
  othersRunning: async (slug, chat) => {
    const own = chat.members.find((member) => member.slug === slug)?.threadId ?? null;
    const roomBusy = (await rooms.list()).some(
      (room) =>
        room.members.some((member) => member.slug === slug) && room.turns.some((turn) => turn.status === "running"),
    );
    return roomBusy || (await botThreadsNow(slug)).some((thread) => thread.live && thread.id !== own);
  },
  remember: (slug, args, by) => memoryReview.rememberConfirmed(slug, args, by),
  mayShare: ({ privateChat: mark }) => {
    const held = mark ? peopleWire?.people.store.rights(mark.personId, mark.orgId) : null;
    return !held?.custom || managesEveryBot(held);
  },
  onChange: (id) => privateLive.poke(id),
});
privateMemoryRef.current = privateMemory;
const privateFilesRoutes = createRoomFilesRoutes({
  rooms: privateChats.store,
  files: roomFiles,
  viewerOf,
  send,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  log: (line) => console.log(line),
});
const dmRoutes = createDmRoutes({
  chats: privateChats,
  engine: privateEngine,
  replies: roomReplies,
  faces: async () => (await roomFaces()) as Map<string, RosterFace>,
  away: () => reserve.away(), // (#423)
  requests: privateRequests,
  memory: privateMemory,
  rules: privateRules,
  claim: (chatId, personId, requested) => roomFiles.claim(chatId, personId, requested),
  files: privateFilesRoutes,
  spend: teamSpend, // (stage 3) a message past a limit is refused: 429 spend-limit
  world: {
    orgExists: (id) => Boolean(organizationsLink.store()?.find(id)),
    botOrg: (slug) => organizationsLink.store()?.botOrganization(slug) ?? null,
    roomOrg: (id) => organizationsLink.store()?.roomOrganization(id) ?? null,
  },
  roleOf: (personId, orgId) => peopleWire?.people.store.membership(personId, orgId)?.role ?? null,
  rights: (personId, orgId) => peopleWire?.people.store.rights(personId, orgId) ?? null,
  named: async (orgId) => {
    const store = organizationsLink.store();
    return {
      bots: (await listBots())
        .filter((bot) => !bot.adopted && store?.botOrganization(bot.slug) === orgId)
        .map((bot) => ({ slug: bot.slug, name: bot.name })),
      rooms: (await rooms.list())
        .filter((room) => !room.parentId && store?.roomOrganization(room.id) === orgId)
        .map((room) => ({ id: room.id, name: room.name })),
    };
  },
  viewerOf,
  sessionKey: sessionKeyOf,
  deleteChat: deletePrivateChat,
  live: privateLive,
  liveAccess: async (req, url) => {
    const verdict = await gate.check(req, url);
    const viewer = verdict.allow ? await viewerOf(req) : null;
    return verdict.allow && viewer ? { scope: verdict.scope, viewer } : null;
  },
  roomsChanged: (ids) => {
    for (const id of ids) roomLive.poke(id);
  },
  send,
  readBody,
  requireJson,
  checkOrigin: (req) => sameOriginRequest(req, originPolicy),
  log: (line) => console.log(line),
});
// (custom roles) The pages a role opens in a person's app: what each reaches, and the routines.
const roleReach = createRoleReach({
  rights: (personId, orgId) => peopleWire?.people.store.rights(personId, orgId) ?? null,
  bots: async () => (await listBots()) as Awaited<ReturnType<Parameters<typeof createRoleReach>[0]["bots"]>>,
  rooms: () => rooms.list(),
  botOrg: (slug) => organizationsLink.store()?.botOrganization(slug) ?? null,
  roomOrg: (id) => organizationsLink.store()?.roomOrganization(id) ?? null,
});
const roleVault = createRoleVault({
  reach: roleReach,
  items: () => vault.list(),
  typedBy: (id) => vault.typedBy(id),
  madeBy: (id) => vault.madeBy(id),
  holdsOthers: async (id, personId) => {
    const kept = (await vault.earlier()).get(id);
    return kept !== undefined && kept.whose !== personId;
  },
  itemOrg: (id) => organizationsLink.store()?.vaultItemOrganization(id) ?? null,
  grant: async (slug) => vaultOrganizations.scopeGrant(slug, await vaultAccess.itemsFor(slug)),
  setGrant: async (slug, id, on) => void (await (on ? vaultAccess.add(slug, id) : vaultAccess.take(slug, [id]))),
  granted: (req, slug, grant) => vaultGranted(slug, grant, req),
  send,
  readBody,
  requireJson,
});
const roleConnectors = createRoleConnectors({
  reach: roleReach,
  own: (orgId) => connectionsLink.ownsExecutor(orgId),
  apps: async (orgId) => {
    const config = connectionsLink.executorOfOrg(orgId);
    const { configured, hasToken } = publicExecutorConfiguration(config);
    return configured && hasToken ? executorClient(config.active, config).apps() : null;
  },
  uses: (slug) => connectorBots.executorFor(slug) && Boolean(connectionsLink.executorFor(slug).profile),
  mask: masker.maskValue,
  send,
});
const roleBots = createRoleBots({
  reach: roleReach,
  facts: async (slug) => {
    const bot = await getBot(slug).catch(() => null);
    return (
      bot && {
        label: bot.label ?? "",
        accessLevel: parseAccessLevel(bot.accessLevel) ?? null,
        ownersLevel: personMarks.ownersLevel(slug, parseAccessLevel(bot.accessLevel) ?? null),
        primary: bot.primary === true,
      }
    );
  },
  defaultLevel: async () => effectiveAccessLevel(null, globalRuntimeMode(await settingsOrDefaults())),
  mask: masker.maskValue,
  send,
});
const roleRoutines = createRoleRoutines({
  reach: roleReach,
  authors: routineAuthors,
  tasks: () => routineTasks as unknown as T3Task[],
  freshTasks: async () => (await listScheduledTasks(await t3rpc())) as unknown as T3Task[],
  zone: () => routineZoneNow,
  botOf: async (task) => (await routineOwnerOf(task as unknown as (typeof routineTasks)[number]))?.slug ?? null,
  dashboards: (id) => dashboard.owns(id),
  privateThreads,
  blockers: botGuestBlockers,
  runsAs: async (slug) => {
    const bot = await getBot(slug);
    if (!bot) throw new Error("the bot is gone");
    const settings = await settingsOrDefaults();
    return {
      modelSelection: await modelGuard.launchModelOf(slug, bot.model ?? settings.defaultModel),
      runtimeMode: runtimeModeFor(bot, settings),
    };
  },
  call: async (tag, input) => (await t3rpc()).call(tag, input, { timeoutMs: 15_000 }),
  // The owner isn't told of each run of somebody else's routine.
  made: (id, slug) => routinePrefs.set(id, { bot: slug, alerts: { finished: false } }),
  runs: (id) => routineHistoryRoutes.runsOf(id),
  dots: (ids) => routineHistoryRoutes.dotsOf(ids),
  projection: async (threadId) =>
    (await t3rpc()).call("orchestration.getThreadProjection", { threadId }, { timeoutMs: 15_000 }),
  mayRun: async (id) => {
    if (!(await routineFree(id))) return false;
    await reserve.beforeRoutine(id); // (#423) it starts right after this
    return true;
  },
  restore: masker.restore,
  spend: teamSpend,
  nameOf: async (req) => (await viewerOf(req))?.name ?? null,
  mask: masker.maskValue,
  send,
  readBody,
  requireJson,
  log: (line) => console.log(line),
});
await Promise.all([privateRules.load(), privateChats.start()]).catch((error) =>
  console.warn("[private-chats] couldn't be read:", (error as Error).message),
);
/**
 * The 30 days a person's private chats are kept once they lose their access (private-chats.mts `sweep`). First run once the
 * organizations were placed (below); every hour after, skipped by the sweep itself while the organizations or the people don't answer.
 */
const sweepPrivateChats = () =>
  void privateChats
    .sweep(deletePrivateChat)
    .catch((error) => console.warn("[private-chats]", (error as Error).message));
setInterval(sweepPrivateChats, 60 * 60_000).unref();
/** A damaged private memory's copy holds what people said in private: it goes when the memories would have. */
const dropOldPrivateMemory = () =>
  void dropSetAside(privateMemoryFile, PRIVATE_MEMORY_KEEP_MS).catch((error: Error) =>
    console.warn("[private-chats] an old copy wasn't deleted:", error.message),
  );
dropOldPrivateMemory();
setInterval(dropOldPrivateMemory, 60 * 60_000).unref();

// A server request always has its url and method.
const server = http.createServer(async (req, res) => {
  const url = askedUrl(req);
  if (!url) return send(res, 400, "bad request");
  const p = url.pathname;
  // (#245) A read ticket rides in this app's own addresses: no page here tells another origin where it came from.
  res.setHeader("referrer-policy", "same-origin");
  try {
    if (
      secondaryProfile &&
      !isLocalProfileRequest(req, profileId, cfg.port, {
        allowLoopbackHost: p === "/mcp/bot" || p === "/mcp/executor" || t3ToolsPath(p),
      })
    )
      return send(res, 403, { error: "This profile is only available on this device" });
    if (secondaryProfile && /^\/api\/access\/(tailscale|tunnel)$/.test(p))
      return send(res, 403, { error: "Remote access is only available for the Personal profile" });
    // Access leaves everything under /welcome public, so the landing page must be
    // the only thing that answers there, even for encoded paths that climb out of it.
    const landingAsset = /^\/welcome\/(img|fonts)\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(p);
    if (/^\/welcome(\/|\\|%2f|%5c)/i.test(p) && p !== "/welcome/" && !landingAsset) return send(res, 404, "not found");
    // A missing landing file must not fall through to the app shell.
    if (landingAsset && !existsSync(path.join(cfg.staticDir, p))) return send(res, 404, "not found");
    // Landing-only mode: the app isn't here at all. Bots still reach their local tool server.
    // The updater and `kinbot up` wait on this; it only says the gateway is up and its version.
    if (p === "/api/health" && req.method === "GET")
      return send(res, 200, {
        ok: true,
        product: "kinbot",
        version,
        runtime: currentRuntime(),
        ...(secondaryProfile ? { profile: profileId } : {}),
        ...(twinState === "taken" ? { localhostTaken: true } : {}), // `kinbot doctor` says it
      }); // The runtime, so a move to Bun can tell who answered
    // The deep check a guarded update asks for after it switches: T3 Code reached, a Bot's threads listed. This device only, and no login.
    if (p === "/api/health/ready" && req.method === "GET") {
      if (!isLocalProfileRequest(req, profileId, cfg.port))
        return send(res, 403, { error: "Only this device can ask" });
      return send(res, 200, await readiness());
    }
    if (publicPortClosed(req)) {
      if (p === "/mcp/bot" && !req.headers["cf-ray"])
        return await handleMcpHttp(req, res, {
          tools: botTools,
          resolveAuth: resolveMcpAuth,
          readBody,
          retired: explainRetired,
        });
      if (p === "/mcp/executor" && !req.headers["cf-ray"]) return await executorProxy.handle(req, res);
      if (t3ToolsPath(p) && !req.headers["cf-ray"]) return await t3Tools.handle(req, res, p);
      if (!["GET", "HEAD"].includes(req.method!) || !landingPath(p)) return send(res, 404, "not found");
      return await serveStatic(req, res, p === "/" ? "/welcome/" : p);
    }
    const accessKey = presentedAccessKey(req);
    if (accessKey !== null) return await serveAccessKey(req, res, url, accessKey);
    // Peer-to-peer cluster sync endpoints authenticate via join code or cluster bearer, never cookies.
    if (p === "/api/cluster/redeem" || p === "/api/cluster/manifest" || p === "/api/cluster/file") {
      if (await clusterPeerRoutes().handle(req, res, url)) return;
    }
    // Cookies travel on cross-site requests, so changes must also come from this app's own pages.
    if (
      (p.startsWith("/api/") || p.startsWith("/t3/")) &&
      !["GET", "HEAD"].includes(req.method!) &&
      !sameOriginRequest(req, originPolicy)
    ) {
      return send(res, 403, { error: "cross-site request refused" });
    }
    // (#306) The one gatekeeper: nothing below runs for a request the gate refuses. Public routes pass; the account's own sign-in
    // routes pass for someone not signed in (they check the session themselves); the rest is the server owner's or an organization's.
    {
      const verdict = await gate.check(req, url);
      if (!verdict.allow) {
        const refusal = gateRefusal(verdict);
        return send(res, refusal.status, refusal.body);
      }
    }
    // (#245) Another program has the other address `localhost` means: no new sign-in by that name, which that program could
    // be handed. A profile has no other name, so there it is only said (the log, Health, `kinbot doctor`).
    if (
      twinState === "taken" &&
      !secondaryProfile &&
      req.method === "POST" &&
      /^\/api\/(login|account|account\/(sign-in|code|password\/reset))$/.test(p) &&
      viaLocalhost(req.headers.host, cfg.port)
    )
      return send(res, 409, accountRefusal("localhost-taken"));
    // (#245) The page's read ticket, for what the browser loads by itself, renewed each time it asks who it is.
    if (p === "/api/session" || (p === "/api/account" && req.method === "GET")) {
      const ticket = await pageTicket(req).catch(() => null);
      if (ticket) {
        res.setHeader(PAGE_TICKET_HEADER, ticket.ticket);
        res.setHeader(PAGE_TICKET_LIFE_HEADER, String(ticket.lifeMs));
      }
    }
    // A person's own use and limits (stage 3): the people's routes answer it, for the session that asks and nobody else.
    if (p === "/api/account/usage" && peopleWire && (await peopleWire.peopleRoutes.handle(req, res, url))) return;
    if (p === "/api/account" || p.startsWith("/api/account/")) {
      if (!accountRoutes) return send(res, 503, { ...accountRefusal("account-unreadable"), status: "unreadable" });
      if (await accountRoutes.handle(req, res, url)) return;
      return send(res, 404, { error: "not found" });
    }
    // A link's page asks about its invite and accepts it, before there is an account: the invite's secret is the credential.
    if (p === "/api/invites/info" || p === "/api/invites/accept") {
      if (!inviteRoutes) return send(res, 503, { ...accountRefusal("account-unreadable"), status: "unreadable" });
      if (await inviteRoutes.handle(req, res, url)) return;
      return send(res, 404, { error: "not found" });
    }
    // People, roles and invites of an organization: each route asks who the request is, and checks the role itself.
    if (peopleWire && (await peopleWire.peopleRoutes.handle(req, res, url))) {
      if (req.method !== "GET") {
        void routineAuthors.enforce(); // (custom roles) who left, or lost routines, has none running
        sweepSoon(); // somebody may reach a bot from now on
      }
      return;
    }
    // With an account, the app's old sign-in asks the new one: it has no field for an e-mail, so only a known device gets in by it.
    if (account?.status() !== "none" && /^\/api\/(login|logout|session)$/.test(p)) {
      if (p === "/api/session") {
        // The server's owner, or a person who came by an invite: either is in, and the page is told who.
        const owner = await who(req);
        const asked = owner ? null : await principalResolver(req);
        const found = asked?.kind === "person" ? account?.signedIn(req) : null;
        const person =
          owner ??
          (found
            ? {
                ...account!.personOf(found.user, "person"),
                memberships: (await peopleWire?.sessionMemberships(found.user.id)) ?? [],
              }
            : null);
        return send(res, 200, {
          authenticated: person !== null,
          passwordRequired: true,
          accessLogin: false,
          ...(person ? { person } : {}),
        });
      }
      if (await accountRoutes?.handle(req, res, url)) return;
      return send(res, account ? 404 : 503, refusedEntry());
    }
    if (await authRoutes.handle(req, res, url)) return;
    if (p === "/oauth/callback" && (await oauthRoutes().handle(req, res, url))) return; // (#72) The sign-in's return page; its one-use state is the credential
    if (await webhookRoutes().handle(req, res, url)) return;
    // The Bots' own tool server: local callers with its bearer only, never the app's login.
    if (p === "/mcp/bot")
      return await handleMcpHttp(req, res, {
        tools: botTools,
        resolveAuth: resolveMcpAuth,
        readBody,
        retired: explainRetired,
      });
    if (t3ToolsPath(p)) return await t3Tools.handle(req, res, p); // T3's tools for the bots in the sandbox, local callers with a session's bearer only
    if (p === "/mcp/executor") return await executorProxy.handle(req, res); // (#101) Executor's tools for the bots, local callers with their own bearer only

    // (#74) A one-time link from a chat app: spent here, then to the conversation, where the sign-in still asks.
    if (channelRoutes.openLink(req, res, url)) return;
    if (p.startsWith("/api/") || p.startsWith("/t3/")) {
      // (#306) Who the gate found signed in, without asking the session again; a route the gate didn't ask about asks it here.
      const principal = gatePrincipalOf(req);
      const signedIn = principal ? principal.kind === "server-owner" || principal.kind === "person" : await authed(req);
      if (!signedIn) return send(res, account ? 401 : 503, refusedEntry());
      account?.hold(req, res); // a stream ends with the device it is for
      if (url.searchParams.has(TICKET_PARAM)) url.searchParams.delete(TICKET_PARAM); // it was for this gateway: T3 and the routes never see it
    }
    // (#119) Clearing a browser profile has its own route, with a confirmation; the raw RPC is never forwarded.
    if (p === "/api/preview/clear-profile" && req.method === "POST") {
      const result = await profileClear.handle(await readBody(req, 4096), sessionKeyOf(req));
      return send(res, result.status, result.body, { "cache-control": "no-store" });
    }
    if (p === "/api/dev-servers" && req.method === "GET")
      return send(res, 200, forViewer(await devServers(), viewerReach(req, { tailnet: onTailnet(req, exposure) })), {
        "cache-control": "no-store",
      });
    if (p === "/api/events" && req.method === "GET") {
      // (#306) A person hears only that a room they may open changed; the rest is the server owner's.
      const scope = gateScopeOf(req);
      events.handle(req, res, scope ? await personRoomEvents(scope, () => rooms.list()) : null);
      return;
    }
    if (p === "/api/room-live" && req.method === "GET") {
      // (stage 2.6) A person's rooms, as they change: only rooms they may open, asked of the gate again every tick (it ends with their access).
      const access = async (): Promise<LiveAccess | null> => {
        const verdict = await gate.check(req, url);
        const viewer = verdict.allow ? await viewerOf(req) : null;
        return verdict.allow && viewer ? { scope: verdict.scope, viewer } : null;
      };
      const first = await access();
      if (!first) return send(res, 404, { error: "not found" });
      // One gate check a look for every channel of the same device (tabs), and a few channels a person at most (room-live.mts).
      await roomLive.open(req, res, first, access, { session: `${first.viewer.personId}:${sessionKeyOf(req)}` });
      return;
    }
    if (p.startsWith("/t3/")) {
      const route = environmentPath(p);
      // (#119) The stream's HTTP routes are exactly two, and each is as much a Bot's own tab's as its frames are. Any other
      // spelling of the stream's path is a 404 here, and T3 never sees it.
      const stream = previewHttpRoute(route.path);
      let maxBytes: number | undefined;
      if (stream === "deny") return send(res, 404, { error: "Not found" });
      const target = await resolveEnvironment(route.environmentId);
      if (stream === "gate") {
        const request = previewRequest(url.searchParams, false);
        const verdict = request
          ? await previewGate(route.environmentId, request)
          : { ok: false as const, code: 4403 as const, reason: "Name a thread and a tab." };
        if (!verdict.ok) return send(res, verdict.code === 4404 ? 404 : 403, { error: verdict.reason });
        // An upload answers a file picker only a person in control can see: no control stream says "you", no upload.
        if (
          route.path.endsWith("/upload") &&
          (req.method !== "POST" || !previewStreams.heldBy(streamKey(target.baseUrl, request!), sessionKeyOf(req)))
        )
          return send(res, 403, { error: "Take control of the browser first." });
        if (route.path.endsWith("/download") && req.method !== "GET")
          return send(res, 405, { error: "Method not allowed" });
        maxBytes = route.path.endsWith("/download") ? PREVIEW_DOWNLOAD_MAX_BYTES : undefined;
      }
      return await proxyT3(req, res, route.path + url.search, target, { maxBytes, mask: masker });
    }

    if (await machineRoutes().handle(req, res, url)) return;
    if (await tailscaleServiceRoutes.handle(req, res, url)) return;
    // ("Acesso fino") Before a server is added or changed, what is connected now is written down.
    // One that would be added while T3 can't say what there is waits: nobody could tell it from the ones of before.
    if (url.pathname.startsWith("/api/mcp") && req.method !== "GET") {
      const ready = await fineAccess.baseline("mcp");
      if (!ready && req.method !== "DELETE" && url.pathname !== "/api/mcp/probe")
        return send(res, 503, { error: tr("tools.notReady.servers"), code: "not-ready" });
    }
    if (await mcpImportRoutes().handle(req, res, url)) return;
    if (await oauthRoutes().handle(req, res, url)) return;
    if (await mcpRoutes().handle(req, res, url)) {
      if (req.method !== "GET" && url.pathname.startsWith("/api/mcp/")) scheduleCodexRefresh(); // Codex bots follow a change of servers
      return;
    }
    if (await profileMoveRoutes.handle(req, res, url)) return;
    const profileRoute = /^\/api\/profiles(?:\/([a-z][a-z0-9-]{0,31})(?:\/(restart|open))?)?$/.exec(p);
    // Settings → Beta → User profiles: while it's off, the default profile has no profiles at all.
    if ((profileRoute || p === "/api/profile-connections") && !(await profilesOn())) {
      if (p === "/api/profiles" && req.method === "GET") return send(res, 200, null, { "cache-control": "no-store" });
      return send(res, 404, { error: "not found" });
    }
    if (p === "/api/profile-connections" && req.method === "GET") {
      if (!isLocalProfileRequest(req, profileId, cfg.port))
        return send(res, 403, { error: "Check connections on the host device" });
      const connections = await profileConnections({
        home: profileRoot,
        profiles: readProfileList(),
        current: profileId,
        t3Url: cfg.t3Url,
        token,
        gatewayStatus: managedProfiles?.status(),
      });
      return send(res, 200, { connections }, { "cache-control": "no-store" });
    }
    if (profileRoute) {
      const id = profileRoute[1];
      const subAction = profileRoute[2];
      const local = isLocalProfileRequest(req, profileId, cfg.port);
      // Through Kinbot's name, the profiles' links are names too (issue #88); through the old address they are as before.
      const viaName = localName(req.headers.host);
      const directory = () =>
        profileDirectory(readProfileList(), profileRootPort, profileId, profileRoot, {
          includeConnectionDetails: !secondaryProfile && local,
          ...(viaName ? { named: (profile: string) => profileNames.origin(profile) } : {}),
        });
      if (!id && req.method === "GET")
        return send(res, 200, local ? directory() : null, { "cache-control": "no-store" });
      // (#240) Where the app's links to a profile go. A new one belongs to whoever opens its setup link, so the person signed
      // in here gets it on the way; nobody who finds the profile's port does. Another site's page can't spend it.
      if (id && subAction === "open" && req.method === "GET") {
        const site = req.headers["sec-fetch-site"];
        if (!local || secondaryProfile || (site !== undefined && site !== "same-origin" && site !== "none"))
          return send(res, 403, { error: "Open profiles from the default profile on this device" });
        const entry = directory().entries.find((each) => each.id === id && !each.archived);
        if (!entry) return send(res, 404, { error: "Active profile not found" });
        const target = new URL(entry.url);
        const setup = id === profileId ? null : profileSetupToken(homedir(), profileHome(profileRoot, id));
        if (setup) target.hash = `setup=${setup}`;
        // The app asks with its key and goes there itself: a redirect to another address would take the key along (#245).
        if (String(req.headers.accept ?? "").includes("application/json"))
          return send(res, 200, { url: target.href }, { "cache-control": "no-store" });
        res.writeHead(302, { location: target.href, "cache-control": "no-store", "referrer-policy": "no-referrer" });
        return res.end();
      }
      if (!local || secondaryProfile || !sameOriginRequest(req, { allowed: originPolicy.allowed }))
        return send(res, 403, { error: "Manage profiles from the default profile on this device" });
      try {
        if (!id && req.method === "POST") {
          requireJson(req);
          const { name, color, avatar, t3Url, token: newToken, t3SecretsDir } = await readBody(req, 8192);
          const created = await addLocalProfile({
            home: profileRoot,
            primaryPort: cfg.port,
            primaryT3Url: cfg.t3Url,
            primaryT3SecretsDir: cfg.t3SecretsDir,
            primaryToken: token,
            reservedPorts: exposure.tailnetPort ? [exposure.tailnetPort] : [],
            name,
            color,
            avatar,
            t3Url,
            token: newToken,
            t3SecretsDir,
          });
          await syncProfileGateways();
          return send(res, 201, { ...directory(), created: created.id }, { "cache-control": "no-store" });
        }
        if (id && subAction === "restart" && req.method === "POST") {
          const target = readProfileList().find((profile) => profile.id === id && !profile.archived);
          if (!target) return send(res, 404, { error: "Active additional profile not found" });
          await syncProfileGateways();
          managedProfiles?.restart(id);
          return send(res, 200, directory(), { "cache-control": "no-store" });
        }
        if (id && !subAction && req.method === "PATCH") {
          requireJson(req);
          const { name, color, avatar, archived, t3Token, port, t3Url, t3SecretsDir } = await readBody(req, 8192);
          const isStandaloneTokenRenewal =
            t3Token !== undefined &&
            [name, color, avatar, archived, port, t3Url, t3SecretsDir].every((value) => value === undefined);
          if (isStandaloneTokenRenewal) {
            await renewProfileToken(profileRoot, cfg.port, id, t3Token, token);
            managedProfiles?.reload(id);
            return send(res, 200, directory(), { "cache-control": "no-store" });
          }
          if (archived !== undefined && typeof archived !== "boolean")
            return send(res, 400, { error: "Invalid archive state" });
          await editProfile(
            profileRoot,
            cfg.port,
            id,
            {
              name,
              color,
              avatar,
              archived,
              port,
              t3Url,
              t3SecretsDir,
              t3Token,
            },
            {
              primaryT3Url: cfg.t3Url,
              primaryT3SecretsDir: cfg.t3SecretsDir,
              primaryToken: token,
              reservedPorts: exposure.tailnetPort ? [exposure.tailnetPort] : [],
            },
          );
          await syncProfileGateways();
          if (t3Token !== undefined) managedProfiles?.reload(id);
          return send(res, 200, directory(), { "cache-control": "no-store" });
        }
        if (id && !subAction && req.method === "DELETE") {
          // Only an archived profile can go, and its gateway is already stopping; never stop a running one here.
          if (!readProfileList().some((profile) => profile.id === id && profile.archived))
            return send(res, 400, { error: "Archive this profile before deleting it" });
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
    if (p === "/api/config")
      return send(res, 200, {
        botsRoot: cfg.botsRoot,
        accessLogout: Boolean(process.env.CF_ACCESS_TEAM_DOMAIN) && !onTailnet(req, exposure),
        executorUrl: ((profile) => (profile?.credential ? profile.publicUrl : null))(
          connectionsLink.executorOfOrg(requestOrganization(req)).profile, // (#306) the tab's organization's
        ),
        sandbox: sandbox.mode,
      });
    if (p === "/api/watchdog" && req.method === "GET")
      return send(res, 200, masker.maskValue(Object.fromEntries(watchdogNotices)), { "cache-control": "no-store" });
    if (p === "/api/audit" && req.method === "GET") {
      const botSlug = url.searchParams.get("bot") ?? undefined;
      const limit = Number(url.searchParams.get("limit") ?? 100);
      const beforeId = url.searchParams.get("beforeId");
      return send(
        res,
        200,
        { entries: db.listAudit({ botSlug, limit, beforeId: beforeId ? Number(beforeId) : undefined }) },
        { "cache-control": "no-store" },
      );
    }
    const revokeTokenMatch = /^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/mcp-token\/revoke$/.exec(p);
    if (revokeTokenMatch && req.method === "POST") {
      const bot = await getBot(revokeTokenMatch[1]);
      if (!bot) return send(res, 404, { error: "Bot not found" });
      // Read the settings first: an unreadable settings.json must not leave the workspace holding a revoked token.
      const settings = await getSettings();
      db.setMeta(workspaceTokenKey(bot.slug), randomUUID());
      executorProxy.revoke(bot.slug); // (#101) Its Executor connections open under the old token are cut too
      await writeAgentsMd(bot, settings);
      db.recordAudit({ botSlug: bot.slug, action: "mcp.token.rotate", status: "ok" });
      return send(res, 200, { ok: true, revoked: 1 }, { "cache-control": "no-store" });
    }
    // (#306) The Executor of the organization the page is in.
    // ("Acesso fino") Before anything is connected or changed in Executor, what is connected now is written down.
    if (p.startsWith("/api/executor") && req.method !== "GET") {
      const adds =
        p === "/api/executor/install" || /^\/api\/executor\/apps\/([^/]+)(?:\/(accounts|connections))?$/.test(p);
      const ready = await fineAccess.baseline(
        adds ? connectionsLink.executorOfOrg(requestOrganization(req)).profile : null,
      );
      if (!ready) return send(res, 503, { error: tr("tools.notReady.apps"), code: "not-ready" });
      // (custom roles) The first app of an Executor with no limit is the server owner's to give.
      if (adds && askedByPerson(req))
        await fineAccess.limitFirst(connectionsLink.executorOfOrg(requestOrganization(req)).profile);
      res.once("finish", () => (fineAccess.access.invalidate(), appsChanged())); // and what there is after it is read again
    }
    const orgExecutor = p.startsWith("/api/executor") ? connectionsLink.executorOfOrg(requestOrganization(req)) : null;
    // (custom roles) A person is told of the accounts in use alone (role-connectors.mts).
    const shownApp = (app: ExecutorApp) => (askedByPerson(req) ? appForPeople(app) : app);
    if (p === "/api/executor" && req.method === "GET") {
      const status = await executorStatus(orgExecutor!);
      return send(res, 200, {
        ...status,
        // Where the server owner's token opens is theirs.
        ...(askedByPerson(req) ? { url: null, organization: null } : {}),
        connections: (status.connections as ExecutorApp[]).map(shownApp),
      });
    }
    // ("Acesso fino") The bots that connecting this app would limit, said before it is connected.
    if (p === "/api/executor/programs" && req.method === "GET") {
      const means = await fineAccess.connecting(orgExecutor!.profile, url.searchParams.getAll("app").slice(0, 5));
      if (!askedByPerson(req)) return send(res, 200, means);
      return send(res, 200, {
        bots: await roleConnectors.named(req, requestOrganization(req), means.bots),
        free: [],
      });
    }
    // The first app of an Executor with none is limited for the bots there are only when asked for here.
    if (p === "/api/executor/programs" && req.method === "POST") {
      await fineAccess.limitFirst(orgExecutor!.profile);
      return send(res, 200, { ok: true });
    }
    if (p === "/api/executor/catalog" && req.method === "GET")
      return send(
        res,
        200,
        await executorClient(orgExecutor!.active, orgExecutor!).catalog(url.searchParams.get("search") ?? ""),
      );
    if (p === "/api/executor/install" && req.method === "POST") {
      const { app } = await executorClient(orgExecutor!.active, orgExecutor!).install(await readBody(req));
      // One that takes no account works from now on; the others are written down once their sign-in is done.
      if (app.status === "ready") noteApp(req, app, true);
      return send(res, 200, { app: shownApp(app) });
    }
    if (p === "/api/executor/resolve-link" && req.method === "POST") {
      const link = await executorClient(orgExecutor!.active, orgExecutor!).resolveLink((await readBody(req)).url);
      return send(res, 200, link.kind === "app" ? { ...link, app: shownApp(link.app) } : link);
    }
    const executorAppRoute = p.match(/^\/api\/executor\/apps\/([^/]+)(?:\/(accounts|connections))?$/);
    if (executorAppRoute) {
      let id;
      try {
        id = decodeURIComponent(executorAppRoute[1]);
      } catch {
        return send(res, 400, { error: "Invalid app identifier" });
      }
      const client = executorClient(orgExecutor!.active, orgExecutor!);
      if (!executorAppRoute[2] && req.method === "GET") return send(res, 200, { app: shownApp(await client.app(id)) });
      const asked = req.method === "POST" ? await readBody(req) : null;
      if (askedByPerson(req) && req.method === "POST") {
        const refused = appAccountRefusal(await client.app(id), asked, executorAppRoute[2] === "connections");
        if (refused) return send(res, refused.status, refused.body);
      }
      if (executorAppRoute[2] === "accounts" && req.method === "POST") {
        const { app } = await client.link(id, asked);
        noteApp(req, app, asked?.linked === true);
        return send(res, 200, { app: shownApp(app) });
      }
      if (executorAppRoute[2] === "connections" && req.method === "POST") {
        const started = await client.connect(id, asked);
        // (stage 4) in the action log once its sign-in is done
        await actionLogWire.appConnection(
          req,
          started,
          async (app) => (await client.app(app)).name,
          requestOrganization(req),
        );
        return send(res, 200, started);
      }
    }
    const executorConnectionRoute = p.match(/^\/api\/executor\/connections\/([^/]+)$/);
    if (executorConnectionRoute && req.method === "GET") {
      let id;
      try {
        id = decodeURIComponent(executorConnectionRoute[1]);
      } catch {
        return send(res, 400, { error: "Invalid connection identifier" });
      }
      const client = executorClient(url.searchParams.get("backend") ?? orgExecutor!.active, orgExecutor!);
      const found = await client.connection(id);
      if (found.status === "completed") {
        fineAccess.access.invalidate(); // ("Acesso fino") a new app counts at once
        appsChanged();
      }
      await actionLogWire.appConnection(req, found, async (app) => (await client.app(app)).name); // (stage 4)
      return send(res, 200, found);
    }
    if (p === "/api/system" && req.method === "GET") {
      const updates = await checkUpdates({ force: url.searchParams.get("check") === "1" });
      return send(res, 200, {
        version,
        installed: installedRuntime(),
        service: process.env.KINBOT_SERVICE === "1",
        runtime: currentRuntime(),
        runtimeNote: runtimeNote(dataRoot),
        ...updates,
        ...(await autoUpdate.status()),
        lastUpdate: summarize(lastRun()),
      }); // Runtime and runtimeNote (docs/design/BUN.md, slice 7); lastUpdate is the guarded update's last run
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
      if (account?.status() === "ready")
        return send(res, 409, { error: "Your account's password is the one Kinbot asks for now.", code: "exists" });
      const { password } = await readBody(req, 4096);
      // The password keeps bots out of the API; checked in the switch's queue, so it can't go on meanwhile
      const kept = await isolation.exclusive(async () => {
        if ((password ?? null) === null && isolationEnabled(dataRoot)) return false;
        await remoteAccess.setPassword(password ?? null);
        return true;
      });
      if (!kept) return send(res, 409, { error: PASSWORD_KEEPS_ISOLATION, code: "isolation-on" });
      // Everyone signs in again with the new password, open connections included; this browser gets a fresh session now.
      await rotateSecrets();
      dropUpgraded();
      return send(res, 200, await accessStatus(), password ? freshSessionHeaders(req) : {}); // With a device cookie
    }
    if (p === "/api/access/tailscale" && req.method === "POST") {
      const { on } = await readBody(req, 1024);
      if (on && account?.status() !== "ready") return send(res, 409, accountRefusal("needs-account"));
      if (on) await remoteAccess.tailscaleOn();
      else await remoteAccess.tailscaleOff();
      return send(res, 200, await accessStatus());
    }
    if (p === "/api/access/tunnel" && req.method === "POST") {
      const { on } = await readBody(req, 1024);
      if (on && account?.status() !== "ready") return send(res, 409, accountRefusal("needs-account"));
      if (on) await remoteAccess.tunnelOn();
      else await remoteAccess.tunnelOff();
      return send(res, 200, await accessStatus());
    }
    if (p === "/api/telemetry" && req.method === "GET")
      return send(res, 200, await telemetry.status(), { "cache-control": "no-store" });
    if (p === "/api/telemetry" && req.method === "PUT")
      return send(res, 200, await telemetry.setEnabled((await readBody(req)).enabled));
    if (p === "/api/telemetry/preview" && req.method === "GET")
      return send(res, 200, await telemetry.preview(), { "cache-control": "no-store" });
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
        if (Date.now() - usagePass.lastPassAt > 120_000)
          await Promise.race([usagePass.refresh(), new Promise((resolve) => setTimeout(resolve, 5000).unref())]);
        return send(res, 200, await usagePass.rows({ days, timeZone }), { "cache-control": "no-store" });
      }
      const { since, until } = usageDays(days, timeZone);
      try {
        const summary = (await withTimeout(
          (await withTimeout(t3rpc(), 10000, "T3 timed out")).call("server.getUsageSummary", {
            sinceDay: since,
            untilDay: until,
            timeZone,
            provisional: true,
          }),
          15000,
          "T3 timed out",
        )) as { buckets?: unknown } | null;
        return send(
          res,
          200,
          { since, until, timeZone, accounts: accountsFromBuckets(summary?.buckets) },
          { "cache-control": "no-store" },
        );
      } catch (error) {
        // T3's error text can carry local paths; keep it in the log, not the response.
        console.log(`usage accounts: ${String((error as Error)?.message ?? error)}`.slice(0, 200));
        return send(res, 502, { error: "Usage summary unavailable. Try again in a moment." });
      }
    }
    // Free room on the disk T3 keeps its speech models on (Settings › Voice, "57 GB free"). Null when T3 is on another
    // computer. Only `statfs`: the nearest folder that exists, so a T3 that has made no folder yet still answers.
    if (p === "/api/voice/disk" && req.method === "GET") {
      let where = t3DirFor({ stateDir: process.env.T3_STATE_DIR, t3Url: cfg.t3Url, userHome: homedir() });
      let free: number | null = null;
      while (where && free === null) {
        free = await fs.statfs(where).then(
          (s) => Number(s.bavail) * Number(s.bsize),
          () => null,
        );
        const up = path.dirname(where);
        where = up === where ? null : up;
      }
      return send(res, 200, { free }, { "cache-control": "no-store" });
    }
    if (p === "/api/voice/cloud" && req.method === "GET")
      return send(res, 200, await cloudTranscription.status(), { "cache-control": "no-store" });
    if (p === "/api/voice/cloud" && req.method === "PUT") {
      requireJson(req);
      return send(res, 200, await cloudTranscription.update(await readBody(req, 4096)), {
        "cache-control": "no-store",
      });
    }
    if (p === "/api/voice/cloud/transcribe" && req.method === "POST") {
      // A non-form content type means a cross-site page can't send this without a CORS preflight.
      if (!/^audio\/wav\b/i.test(String(req.headers["content-type"] ?? "")))
        throw Object.assign(new Error("content-type must be audio/wav"), { status: 415 });
      const text = await cloudTranscription.transcribe(
        await readRaw(req, MAX_AUDIO_BYTES),
        url.searchParams.get("lang") ?? "",
      );
      return send(res, 200, { text }, { "cache-control": "no-store" });
    }
    // the helper bots waiting on the owner ("Ask me first"), and their answer. Behind `authed` like every route here, so with isolation on
    // a bot's program (no session) can't approve its own request; same origin and JSON, so a page of another site can't either.
    if (p === "/api/helper-requests" && req.method === "GET")
      return send(
        res,
        200,
        { requests: masker.maskValue((await helperRequests.pending()).map(summarizeHelperRequest)) }, // (#180) a bot's words
        { "cache-control": "no-store" },
      );
    const helperAnswer = /^\/api\/helper-requests\/([\w-]{1,100})\/(approve|decline)$/u.exec(p);
    if (helperAnswer && req.method === "POST") {
      requireJson(req);
      if (!sameOriginRequest(req, originPolicy)) return send(res, 403, { error: "Not from this page." });
      if (helperAnswer[2] === "approve") {
        const made = await helperRequests.approve(helperAnswer[1]!);
        return send(res, 200, { slug: made.slug, name: made.name }, { "cache-control": "no-store" });
      }
      await helperRequests.decline(helperAnswer[1]!);
      return send(res, 200, { declined: true }, { "cache-control": "no-store" });
    }
    // The bots whose app approval came over as automatic (#197), for the owner to look at once; `keep` leaves them so.
    if (p === "/api/approval-notice" && req.method === "GET")
      return send(res, 200, { bots: await approvalNotice.list() }, { "cache-control": "no-store" });
    if (p === "/api/approval-notice/keep" && req.method === "POST") {
      requireJson(req);
      if (!sameOriginRequest(req, originPolicy)) return send(res, 403, { error: "Not from this page." });
      await approvalNotice.keep();
      return send(res, 200, { bots: [] }, { "cache-control": "no-store" });
    }
    // The list of which conversation is each bot's can't be read: the owner has it made again, and then confirms each bot's (#237).
    if (p === "/api/bot-homes/remake" && req.method === "POST") {
      requireJson(req);
      if (!sameOriginRequest(req, originPolicy)) return send(res, 403, { error: "Not from this page." });
      const remade = await remakeBotHomes(botHomesOptions);
      await listBots(); // Each bot's bot.json is taken in again, as a claim
      await settleHomes();
      events.emit("bots", { action: "updated" });
      return send(res, 200, { remade }, { "cache-control": "no-store" });
    }
    // The owner's answer about a bot whose conversation Kinbot isn't sure of (#237).
    const homeAnswer = /^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/home$/u.exec(p);
    if (homeAnswer && req.method === "POST") {
      requireJson(req);
      if (!sameOriginRequest(req, originPolicy)) return send(res, 403, { error: "Not from this page." });
      const choice = (await readBody(req))?.choice;
      if (choice !== "check" && choice !== "keep" && choice !== "new")
        return send(res, 400, { error: "choice must be check, keep or new" });
      const slug = homeAnswer[1]!;
      await mainBots.decideHome(slug, choice);
      events.emit("bots", { action: "updated", slug });
      if (choice === "check") await settleHomes();
      else void reapplyLevel(slug).then(rejudgeApprovals);
      if (choice === "new") void provisioner?.runNow();
      return send(res, 200, { bot: await getBot(slug) }, { "cache-control": "no-store" });
    }
    if (p === "/api/settings" && req.method === "GET") return send(res, 200, await settingsOrDefaults());
    if (p === "/api/settings" && req.method === "PUT") {
      // The confirmation, and the bots it named, go with the save and are never saved themselves.
      const { confirmFullAccess, confirmedBots, ...patch } = (await readBody(req)) ?? {};
      return await withFileLock(settingsPath, async () => {
        const current = await getSettings();
        const lookError = await lookProblem(patch, themeStore); // Palette, theme, accent, corners, font, size and themeId are checked (#118)
        if (lookError) return send(res, 400, { error: lookError });
        const next = { ...current, ...patch };
        if ("beta" in patch) next.beta = patchBeta(current.beta, patch.beta);
        if ("codingWork" in patch) next.codingWork = codingWorkPatch(patch.codingWork);
        if ("desktop" in patch) next.desktop = desktopPatch(patch.desktop);
        if ("notify" in patch) {
          const rules = patchNotifyRules(current.notify, patch.notify); // (#289) quiet hours and the choice per kind
          if ("error" in rules) return send(res, 400, { error: rules.error });
          next.notify = rules.value;
        }
        if ("replyVoices" in patch) {
          const voices = replyVoicesPatch(patch.replyVoices);
          if ("error" in voices) return send(res, 400, { error: voices.error });
          next.replyVoices = voices.value;
        }
        if ("autoReview" in patch && typeof patch.autoReview !== "boolean")
          return send(res, 400, { error: "autoReview must be true or false" });
        // Full access as the default reaches every bot with no level of its own (#224): the same confirmation one bot takes,
        // enforced here as it is in `setLevel`, so an old tab or another client can't skip it.
        // The answer holds for the bots it named: one that joined them while the question was open asks again.
        if (raisesDefaultToFull(current, next)) {
          const reached = botsOnDefault(await listBots());
          const named: unknown[] = Array.isArray(confirmedBots) ? confirmedBots : [];
          if (confirmFullAccess !== true || reached.some(({ slug }) => !named.includes(slug)))
            return send(res, 409, {
              error:
                "Full access as the default also reaches the bots without their own level, so it needs your confirmation. Send confirmFullAccess: true and their slugs in confirmedBots once you have confirmed it.",
              code: "confirm-full-access",
              bots: reached.map(({ slug, name }) => ({ slug, name })),
            });
        }
        if ("linkPreviews" in patch && typeof patch.linkPreviews !== "boolean")
          return send(res, 400, { error: "linkPreviews must be true or false" });
        if ("chatPermissions" in patch && typeof patch.chatPermissions !== "boolean")
          return send(res, 400, { error: "chatPermissions must be true or false" });
        if ("helperBots" in patch && !HELPER_BOTS_MODES.includes(patch.helperBots))
          return send(res, 400, { error: `helperBots must be one of ${HELPER_BOTS_MODES.join(", ")}` });
        if ("starReminderDismissed" in patch && typeof patch.starReminderDismissed !== "boolean")
          return send(res, 400, { error: "starReminderDismissed must be true or false" });
        if ("whatsNewSeen" in patch) {
          const seen = whatsNewSeenPatch(patch.whatsNewSeen, { saved: current.whatsNewSeen, running: version });
          if ("error" in seen) return send(res, 400, { error: seen.error });
          next.whatsNewSeen = seen.value;
        }
        if ("language" in patch && !isLanguage(patch.language))
          return send(res, 400, { error: "language must be auto, en or pt-BR" });
        if ("detectedLanguage" in patch && patch.detectedLanguage !== "" && !isLocale(patch.detectedLanguage))
          return send(res, 400, { error: "detectedLanguage must be en or pt-BR" });
        await writeJson(settingsPath, next);
        setOwnerLanguage(next); // push and approval text follow the owner's language from the next notice on
        if (next.chatPermissions !== current.chatPermissions) await syncChatPermissions(next.chatPermissions);
        // Every bot's threads follow the saved level or the default, explicit levels too. Applied on every save, changed
        // or not: a save is also the user's way to retry a reconcile that failed.
        void accessReconciler.reconcileAll();
        if (!next.beta.projects) projectRoutes.closeStreams();
        if (next.beta.settleBotThreads && !current.beta.settleBotThreads) settleBots();
        if (next.beta.profiles !== current.beta.profiles) await syncProfileGateways();
        if (next.beta.roomFolder !== current.beta.roomFolder) tidyRoomFolders();
        if (
          "rules" in patch ||
          "userName" in patch ||
          "timezone" in patch ||
          "codingWork" in patch ||
          "desktop" in patch ||
          next.beta.projects !== current.beta.projects
        )
          await refreshAllAgentsMd();
        return send(res, 200, next);
      });
    }
    // ("Acesso fino") A login's "ask before each use" is fine-access's route, not the Vault's.
    if (p === "/api/vault" || (p.startsWith("/api/vault/") && !p.endsWith("/ask")))
      return await vaultRoutes.handle(req, res, url);
    if (p === "/api/organizations" || p.startsWith("/api/organizations/")) {
      if (await roleVault.handle(req, res, url)) return; // (custom roles) its logins, for whoever's role has the Vault
      if (await roleConnectors.handle(req, res, url)) return; // (custom roles) its apps
      if (await roleBots.handle(req, res, url)) return; // (custom roles) the bots a role manages
      if (await roleRoutines.handle(req, res, url)) return; // (custom roles) its routines, for whoever's role has them
      if (await dmRoutes.handle(req, res, url)) return; // (stage 3) an organization's switches for private chats and for who approves
      if (await connectionsRoutes.handle(req, res, url)) return;
      if (await organizationRoutes.handle(req, res, url)) return;
      return send(res, 404, { error: "not found" });
    }
    // (stage 2.8) A push device is its person's: the session says whose, and a person only ever sees or changes their own.
    const pushAs = pushOwner(req);
    if (p === "/api/push" && req.method === "GET") {
      // With ?endpoint=, also whether the gateway holds this device's subscription (it may have refused it).
      const endpoint = url.searchParams.get("endpoint");
      return send(
        res,
        200,
        {
          publicKey: await pushStore.publicKey(),
          devices: await pushStore.devices(pushAs),
          ...(endpoint ? { registered: await pushStore.has(endpoint, pushAs) } : {}),
        },
        { "cache-control": "no-store" },
      );
    }
    if (p === APP_BADGE_URL && req.method === "GET") return await sendBotImage(res, appBadgePng());
    if (p === "/api/push/key" && req.method === "GET") {
      return send(res, 200, { publicKey: await pushStore.publicKey() }, { "cache-control": "no-store" });
    }
    if (p === "/api/push/test" && req.method === "POST") {
      // Only the device that asks: the pane sends its own endpoint, and nothing is broadcast.
      requireJson(req);
      const endpoint = (await readBody(req))?.endpoint;
      if (typeof endpoint !== "string" || !endpoint) return send(res, 400, { error: tr("push.noDevice") });
      // a device the gateway doesn't hold (expired, never registered) is a diagnosis, not a 200 with nothing sent.
      const registered = await pushStore.has(endpoint, pushAs);
      if (!registered)
        return send(res, 200, { sent: 0, removed: 0, watching: 0, registered }, { "cache-control": "no-store" });
      const tested = await pushStore.send(
        {
          title: PRODUCT_NAME,
          body: tr("push.test"),
          tag: "test:notification",
          url: "/?page=settings&section=notifications", // a click lands where the step lives
          icon: "/icon-192.png",
          timestamp: Date.now(),
        },
        { endpoint },
      );
      // (stage 2.8) A person is told why in words, never the push service's status code: their device's host is no probe.
      const result = testResultFor(tested, pushAs);
      return send(res, 200, { ...result, registered }, { "cache-control": "no-store" });
    }
    if (p === "/api/push/subscribe" && req.method === "POST") {
      requireJson(req);
      const body = await readBody(req);
      // The worker renewing a rotated subscription names the one it replaces: if that device turned
      // push off (the gateway forgot it), the renewal is refused instead of quietly turning it back on.
      const result = await pushStore.subscribe(
        body?.subscription,
        req.headers.origin,
        typeof body?.replaces === "string" ? body.replaces : undefined,
        body?.device,
        pushAs,
      ); // Phone or desktop
      if (!result.ok) return send(res, "off" in result ? 409 : 400, { error: result.message });
      // Ending this device ends its notifications too.
      const here = account?.live(req);
      if (here && typeof body?.subscription?.endpoint === "string")
        account!.store.notePush(here.device.id, body.subscription.endpoint);
      return send(res, 200, result, { "cache-control": "no-store" });
    }
    if (await phoneRoute(req, res, p)) return; // (#288) the first run's phone step
    if (p === "/api/push/presence" && req.method === "POST") {
      // a script on this machine (a Bot that isn't isolated) sends no Origin, and could keep the phone quiet by saying a desktop is active.
      if (!presenceAllowed(req, hasSession(req)))
        return send(res, 403, { error: "presence comes from the app's own pages" });
      requireJson(req);
      const body = await readBody(req);
      const result = await pushStore.presence(
        body?.endpoint,
        body?.bot,
        body?.room,
        body?.thread,
        body?.client,
        pushAs,
      ); // The heartbeat of a page, with or without push
      if (!result.ok) return send(res, 400, { error: result.message });
      if (body?.client?.device === "phone") phoneLink.seen(body.client.installed === true); // (#288) the phone step's "connected" and "installed"
      return send(res, 200, result, { "cache-control": "no-store" });
    }
    if (p === "/api/push/unsubscribe" && req.method === "POST") {
      requireJson(req);
      return send(res, 200, await pushStore.unsubscribe((await readBody(req))?.endpoint, pushAs), {
        "cache-control": "no-store",
      });
    }
    if (p === "/api/thread-previews" && req.method === "POST") {
      requireJson(req);
      return send(
        res,
        200,
        { previews: await threadPreviews((await readBody(req))?.stamps) },
        { "cache-control": "no-store" },
      );
    }
    if (p === "/api/site-icon" && req.method === "GET") {
      if (!normalizeDomain(url.searchParams.get("domain"))) return send(res, 400, { error: "invalid domain" });
      const icon = await siteIcons.get(url.searchParams.get("domain"));
      if (!icon) return send(res, 404, { error: "no icon" }, { "cache-control": "private, max-age=86400" });
      return send(res, 200, icon.bytes, {
        "content-type": icon.type,
        "cache-control": "private, max-age=604800",
        "content-security-policy": "default-src 'none'",
        "x-content-type-options": "nosniff",
      });
    }
    if (await linkPreviewRoutes.handle(req, res, url)) return; // (#302)
    if (await routineHistoryRoutes.handle(req, res, url)) return;
    if (await routineAlertRoutes.handle(req, res, url)) return;
    if (await handleRoutineAuthors(routineAuthors, req, res, url, (bot) => actionLogWire.tookRoutine(req, bot))) return;
    if (await routineGate.handle(req, res, url, readBody)) return;
    if (await routineTriggers.handle(req, res, url, readBody)) return;
    if (await projectRoutes.handle(req, res, url)) return;
    if (p === "/api/bot-talk" && req.method === "GET")
      return send(res, 200, masker.maskValue(await botMap.talk()), { "cache-control": "no-store" }); // The Bot map's timed messages, masked (#180)
    if (await requestRoutes.handle(req, res, url)) {
      // what a room's bots wait on, and each person's Home (stage 2.8, 2.9): an answer is told to the people looking at the room now
      const [, answerApi, answerArea, answerRoom, answerSection] = p.split("/");
      if (
        req.method === "POST" &&
        answerApi === "api" &&
        answerArea === "rooms" &&
        answerSection === "requests" &&
        answerRoom
      )
        roomLive.poke(answerRoom);
      return;
    }
    if (await roomDiscussionRoutes.handle(req, res, url)) return;
    if (await roomWorkRoutes.handle(req, res, url)) return;
    // (#306) a person lists only their rooms. (stage 2.4) A message's author is who the session says, never the body.
    const [, writingApi, writingArea, writingIn, writingTo, ...writingMore] = p.split("/");
    const author =
      req.method === "POST" &&
      writingApi === "api" &&
      writingArea === "rooms" &&
      writingTo === "messages" &&
      writingMore.length === 0
        ? await authorFor(req, writingIn!)
        : null;
    if (await dmRoutes.handle(req, res, url)) return; // (stage 3) a person's private chats, an admin's approvals of them, and the switches
    if (await roomFilesRoutes.handle(req, res, url)) return; // (stage 2.7) a person's files in a room, and the bots'
    if (await roomFolderFiles.handle(req, res, url)) return;
    if (
      await roomRoutes.handle(req, res, url, {
        only: roomFilter(gateScopeOf(req)),
        author,
        person: personPresenterFor(req),
        mayAdd: mayAddFor(req),
      })
    )
      return;
    if (await accessRoutes.handle(req, res, url)) return;
    if (await skillsRoutes.handle(req, res, url)) return;
    if (await computerSkillsRoutes.handle(req, res, url)) return;
    if (await executorCopiesRoutes.handle(req, res, url)) return;
    if (await executorSetupFor(req).handle(req, res, url)) {
      // (stage 4) Executor connected or disconnected in this organization, when it was
      if (url.pathname === "/api/executor/settings" && res.statusCode === 200 && req.method !== "GET")
        actionLogWire.note(req, requestOrganization(req), {
          kind: req.method === "DELETE" ? "connection.disconnected" : "connection.connected",
          details: { connection: "executor" },
        });
      return;
    }
    if (await connectorBotsRoutes.handle(req, res, url)) return;
    if (await routerRoutes.handle(req, res, url)) return;
    if (await voiceRoutes.handle(req, res, url)) return;
    if (await channelRoutes.handle(req, res, url)) return;
    if (await providerRoutes.handle(req, res, url)) return;
    if (await spendRoutes.handle(req, res, url)) return;
    if (await botPauseRoutes(req, res, url)) return;
    if (await routineEndRoutes(req, res, url)) return;
    if (await planUsageRoutes.handle(req, res, url)) return;
    if (await reserveRoutes.handle(req, res, url)) return;
    if (await cutAnswerRoutes.handle(req, res, url)) return;
    if (await themeRoutes.handle(req, res, url)) return;
    if (await gatewayHealth.routes.handle(req, res, url)) return; // /api/health/report, /checks/:id, /actions/:id
    if (await evidenceRoutes.handle(req, res, url)) return; // (#64) POST /api/bots/:slug/evidence/files
    if (await memoryWire.routes.handle(req, res, url)) return; // (#112) /api/memory/status, /api/bots/:slug/memory/search and /page
    if (await ownMemoryWire.handle(req, res, url)) return; // /api/own-memory/:slug/sides, /split and /start: the server owner's
    if (await memoryReview.handle(req, res, url)) return; // (#66) /api/bots/:slug/memory/review, /settings, /entries and /turn
    if (await onboardingRoutes.handle(req, res, url)) return;
    const person = pushOwner(req);
    if (url.pathname === "/api/needs/dismissed" && person !== null) {
      // (stage 2.8) A person dismisses from their own Needs you: a file of their own, and nobody else hears of it.
      const store = dismissedOf(person);
      if (!store) return send(res, 404, { error: "not found" });
      if (await (personDismissedRoutes.get(store) ?? makePersonDismissedRoutes(store)).handle(req, res, url)) return;
    }
    if (await needsDismissedRoutes.handle(req, res, url)) return;
    if (await whatsNewRoutes.handle(req, res, url)) return;
    if (await chatLinksRoutes.handle(req, res, url)) return;
    if (await toReadRoutes.handle(req, res, url)) return;
    if (await dashboardRoutes.handle(req, res, url)) return;
    if (await chatTitlesRoutes.handle(req, res, url)) return;
    if (await routineModelRoutes.handle(req, res, url)) return; // (#71) /api/routine-models
    if (await approvalRuleRoutes.handle(req, res, url)) return;
    if (await fineAccess.handle(req, res, url)) return; // ("Acesso fino") tool levels and the calls waiting
    if (await rotationRoutes.handle(req, res, url)) return; // before /api/isolation's own, which matches only its exact path
    if (await isolationRoutes.handle(req, res, url)) return;
    if (await botSessionRoutes.handle(req, res, url)) return; // (#160) /api/isolation/sessions
    if (await containerAccessRoutes.handle(req, res, url)) return; // (#168) PUT /api/bots/:slug/containers
    if (await vaultAccessRoutes.handle(req, res, url)) return; // (#306) GET/PUT /api/bots/:slug/vault
    if (await accessViewRoutes.handle(req, res, url)) return; // (#67) /api/bots/:slug/access, /api/isolation/criteria
    if (await secretRoutes.handle(req, res, url)) return; // (#67) POST /api/secrets/reveal
    if (p === "/api/thread-meta" && req.method === "GET")
      return send(
        res,
        200, // A missing thread id is refused by threadMeta.get's own check.
        await threadMeta.get(url.searchParams.get("thread") as string),
        { "cache-control": "no-store" },
      );
    if (p === "/api/thread-meta/reactions" && req.method === "POST") {
      requireJson(req);
      return send(res, 200, await threadMeta.toggleReaction(await readBody(req)));
    }
    if (p === "/api/thread-meta/voice-calls" && req.method === "POST") {
      requireJson(req);
      return send(res, 200, await threadMeta.addVoiceCall(await readBody(req)));
    }
    const exportMatch = /^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/export$/.exec(p);
    if (exportMatch && req.method === "GET") {
      const bot = await getBot(exportMatch[1]);
      if (!bot) return send(res, 404, { error: "Bot not found" });
      // A Bot hosted on another machine keeps its files there; a copy from here would be stale.
      const hostedOn = bot.environmentId ?? "local";
      if (hostedOn !== "local" && hostedOn !== (await localEnvironmentId().catch(() => null)))
        return send(res, 409, { error: "Export this Bot from the machine that hosts it." });
      const asking = gatePrincipalOf(req);
      const org = organizationsLink.store()?.botOrganization(bot.slug);
      const seesRoutines =
        asking?.kind !== "person" ||
        can(
          asking.memberships.find((membership) => membership.orgId === org),
          "org.routines",
        );
      // Its routines live in T3; they go in the ZIP when T3 answers, and the report says when it didn't
      const routines = !seesRoutines
        ? { routines: [], skipped: [], warning: "Routines weren't included: your role doesn't manage routines." }
        : bot.projectId
          ? // (#89) An adopted Bot takes only the routines that are its own, never the ones the person made in that project
            await listScheduledTasks(await t3rpc()).then(
              async (tasks) => {
                const bots = await listBots();
                return exportedRoutines(tasks, bot, async (task) =>
                  routineOwner(task, bots, await routinePrefs.get(String(task.id)).catch(() => null)),
                );
              },
              () => ({
                routines: [],
                skipped: [],
                warning: "Routines weren't included: T3 didn't answer. Try again when it is connected.",
              }),
            )
          : undefined;
      const archive = await exportBotArchive(bot, routines, writersOfBot(bot));
      return send(res, 200, archive.bytes, {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="${bot.slug}.zip"`,
        "cache-control": "no-store",
      });
    }
    if ((p === "/api/bots/import/preview" || p === "/api/bots/import") && req.method === "POST") {
      if (!/^application\/zip\b/i.test(String(req.headers["content-type"] ?? "")))
        return send(res, 415, { error: "Choose a ZIP file." });
      const { preview, files, writers } = await validateBotArchive(await readRaw(req, ARCHIVE_MAX_UPLOAD_BYTES));
      const suggest = async (requested: string) => {
        const taken = new Set((await listBots()).map((bot) => bot.name.toLocaleLowerCase()));
        let name = requested,
          n = 2;
        while (taken.has(name.toLocaleLowerCase())) {
          const suffix = ` ${n++}`;
          name = requested.slice(0, 100 - suffix.length).trimEnd() + suffix;
        }
        return name;
      };
      if (p.endsWith("/preview"))
        return send(res, 200, masker.maskValue({ ...preview, name: await suggest(preview.name) }), {
          "cache-control": "no-store",
        }); // (#180) the archive's memory and instructions, to look at; the import itself reads the ZIP again
      const requested = (url.searchParams.get("name") ?? preview.name).trim();
      if (!requested || requested.length > 100)
        return send(res, 400, { error: "Enter a Bot name of at most 100 characters." });
      const created = await withBotCreateLock(async () =>
        createBotUnlocked(
          {
            name: await suggest(requested),
            label: preview.label,
            shape: preview.shape,
            color: preview.color,
            material: preview.material,
            avatarDefinition: preview.avatarDefinition,
            avatarImage: preview.avatarImage,
            instructions: preview.instructions,
          },
          {
            memory: preview.memory,
            install: async (bot) => {
              for (const [name, data] of files) {
                if (![".agents/skills/", ".claude/skills/", ".codex/skills/"].some((root) => name.startsWith(root)))
                  continue;
                const dest = path.join(bot.workspaceRoot, ...name.split("/"));
                await fs.mkdir(path.dirname(dest), { recursive: true });
                const temp = `${dest}.import-${randomUUID()}`;
                await fs.writeFile(temp, data, { flag: "wx", mode: 0o600 });
                await archiveRename(temp, dest);
              }
            },
          },
          undefined,
          // A name typed now is the owner's; the archive's, whoever's it says.
          { name: requested === preview.name ? writers.name : null, label: writers.label },
        ),
      );
      events.emit("bots", { action: "created", slug: created.slug });
      if (preview.routines.length) {
        // Each routine comes in paused, on the new Bot's project, with its model; a failure is said, never fatal
        // (#306) On one of its organization's AI accounts; with none, the routines aren't imported (said below).
        const picked = await modelGuard
          .launchModelOf(created.slug, created.model ?? (await settingsOrDefaults()).defaultModel)
          .then(
            (model) => ({ model }),
            () => null,
          );
        const outcome =
          created.projectId && created.mainThreadId && picked
            ? await importRoutines({
                client: await t3rpc(),
                bot: created,
                routines: preview.routines,
                modelSelection: picked.model,
                runtimeMode: "approval-required",
              }).catch((error: Error) => ({ imported: 0, failed: [error.message] }))
            : {
                imported: 0,
                failed: [
                  picked ? "the Bot's conversation has not started yet" : "its organization has no AI account yet",
                ],
              };
        if (outcome.imported)
          preview.report.warnings.push(
            `${outcome.imported} of ${preview.routines.length} routines imported, paused. Turn them on in Routines once you have read them.`,
          );
        for (const failure of outcome.failed) preview.report.warnings.push(`Routine not imported (${failure}).`);
      }
      if (!created.mainThreadId)
        preview.report.warnings.push(
          "The Bot was created, but its conversation has not started. Check the T3 connection.",
        );
      return send(res, 200, { bot: created, report: preview.report }, { "cache-control": "no-store" });
    }
    if (await selfChangeRoutes.handle(req, res, url)) return;
    if (await skillOfferRoutes.handle(req, res, url)) return;
    if (await botRoutes().handle(req, res, url)) return;
    if (p.startsWith("/api/")) return send(res, 404, { error: "not found" });

    return await serveStatic(req, res, p);
  } catch (err) {
    console.error("%s %s", req.method, masker.mask(p).slice(0, 200), err); // anybody chooses the path, before any sign-in
    if (!res.headersSent)
      send(res, (err as HttpError).status ?? 500, {
        error: masker.mask(String((err as HttpError).message ?? err)), // (#180) an error can quote a file or a command
        ...((err as HttpError).status && (err as HttpError).code ? { code: (err as HttpError).code } : {}),
        ...((err as HttpError).code === "needs-operator"
          ? { command: (err as HttpError & { command: string }).command }
          : {}),
      });
    else res.end();
  }
});

const liveWss = new WebSocketServer({ noServer: true, maxPayload: MAX_LIVE_FRAME_BYTES, perMessageDeflate: false });
/** Dictation streamed to OpenAI: the browser talks to us, we talk to OpenAI with the saved key. */
async function liveDictationUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, url: URL) {
  if (!(await authed(req).catch(() => false))) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    return socket.destroy();
  }
  let target: { key: string; model: string };
  try {
    target = await cloudTranscription.liveTarget();
  } catch (error) {
    socket.end(
      `HTTP/1.1 ${(error as HttpError).status ?? 500} Live dictation unavailable\r\nConnection: close\r\n\r\n`,
    );
    return;
  }
  liveWss.handleUpgrade(req, socket, head, (client) => {
    const upstream = new WebSocket("wss://api.openai.com/v1/realtime?intent=transcription", {
      headers: { authorization: `Bearer ${target.key}` },
      handshakeTimeout: LIVE_CONNECT_MS,
      maxPayload: MAX_WS_PAYLOAD,
    });
    relayLiveDictation(client, upstream, { model: target.model, lang: url.searchParams.get("lang") ?? "" });
  });
}

server.on("upgrade", (req, socket, head) => {
  closeOnError(socket);
  // An error here has no answer to go in: the connection is closed, and the gateway goes on.
  upgrade(req, socket, head).catch((error: Error) => {
    console.warn("[gateway] a WebSocket couldn't be opened:", masker.mask(String(error?.message ?? error)));
    socket.destroy();
  });
});
async function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
  upgraded.add(socket as Socket);
  socket.once("close", () => upgraded.delete(socket as Socket));
  if (publicPortClosed(req) || (secondaryProfile && !isLocalProfileRequest(req, profileId, cfg.port))) {
    socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    return socket.destroy();
  }
  // An access key opens no socket, whatever else the request carries.
  if (presentedAccessKey(req) !== null) {
    socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    return socket.destroy();
  }
  // Browsers let any website open a WebSocket here and attach the Access cookie.
  if (!sameOriginRequest(req, originPolicy)) {
    console.warn(`refused cross-site WebSocket from ${String(req.headers.origin ?? "unknown").slice(0, 120)}`);
    socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    return socket.destroy();
  }
  const url = askedUrl(req);
  if (!url) {
    socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    return socket.destroy();
  }
  // (#306) A socket is asked of the gate like any request: T3's and dictation's are the server owner's, every other path is refused.
  const verdict = await gate.check(req, url);
  if (!verdict.allow) {
    socket.write(
      `HTTP/1.1 ${verdict.status === 401 ? "401 Unauthorized" : "404 Not Found"}\r\nConnection: close\r\n\r\n`,
    );
    return socket.destroy();
  }
  account?.hold(req, socket);
  if (url.pathname === "/api/voice/cloud/live") return liveDictationUpgrade(req, socket, head, url);
  // (#306) T3's proxy reads the path after its first three characters: only `/t3/` reaches it, as route-classes.mts says.
  if (!t3Socket(url.pathname)) {
    socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    return socket.destroy();
  }
  return upgradeT3(req, socket, head, url, {
    authed,
    resolveEnvironment,
    previewGate,
    streams: previewStreams,
    sessionOf: sessionKeyOf,
    mask: masker,
    gate: pageGate, // (section 54) a paused bot's messages are kept, and nothing of it starts
    watch: actionLogWire.t3Watch, // (stage 4) the owner's approvals and routines, for the action log
  });
}

// ---------- machines ----------
// Settings → Machines, remote threads in the app, and offline alerts. See machines.mts.
const machines = createMachines({
  appDir,
  t3Url: cfg.t3Url,
  version,
  localDescriptor,
  // Feature-detected: T3 older than 0.1.9 has no links, and Kinbot keeps only its direct routes.
  async listLinks() {
    return t3Adapter.listPeerLinks<PeerLink>();
  },
  async pairClient(environmentId) {
    return t3Adapter.pairClient(environmentId);
  },
  tailscalePeers: () => (secondaryProfile ? Promise.resolve([]) : tailscale.peers()),
  onRoutesChanged: (environmentId) => environmentPool.invalidate(environmentId),
  routeFiles: configuredRoutes,
});
const handoffService = createHandoffService({
  pool: environmentPool,
  getBot,
  saveBot,
  localEnvironmentId,
  // a bot that was moved to another machine has its level applied there, in its own queue; a machine that doesn't answer leaves it pending
  afterMove: (bot) => {
    void accessReconciler
      .reapply(bot.slug)
      .catch((error) => console.log(`[access] ${bot.slug} after its move: ${error?.message ?? error}`));
  },
});
async function handleClusterApplied(rel: string, write: () => Promise<boolean>) {
  if (rel === ".botapp/projects.json") return projects.reload(write);
  if (rel === ".botapp/rooms.json") {
    const applied = await rooms.reload(write);
    if (applied) events.emit("rooms");
    return applied;
  }
  if (!(await write())) return false;

  const sent = /^([a-z0-9][a-z0-9-]{0,62})\/\.bot\/bot\.json$/u.exec(rel);
  if (sent) await mainBots.heard(sent[1]!).catch((error) => console.error("[bots] a peer's news wasn't taken:", error));
  if (rel === "vault.enc") await vault.reload().catch(() => {});
  if (rel.endsWith("bot.json") || rel.endsWith("AGENTS.md") || rel.includes("/memory/"))
    events.emit("bots", { action: "synced" });
  return true;
}
async function selfNodeInfo(): Promise<{ id: string; label: string; url: string }> {
  const desc = await localDescriptor().catch(() => null);
  const access = await remoteAccess.status().catch(() => null);
  const url = access?.tailscale?.url ?? remoteAppOrigin(appUrl) ?? `http://127.0.0.1:${cfg.port}`;
  return { id: desc?.environmentId ?? "local", label: desc?.label ?? PRODUCT_NAME, url };
}
async function captureBotSnapshot(slug: string) {
  const bot = await getBot(slug);
  if (!bot) throw Object.assign(new Error("Bot not found"), { status: 404 });
  if (!bot.mainThreadId) return { ok: false, reason: "no main thread" };
  const envId = activeEnvironmentOf(bot, await localEnvironmentId().catch(() => null));
  const projection = await environmentPool.adapter(envId).getThreadProjection(bot.mainThreadId);
  const content = buildContextSnapshot(bot.name, projection);
  await writeContextSnapshot(bot.workspaceRoot, content);
  return { ok: true, bytes: content.length };
}
async function handleFailoverBot(slug: string, input: { targetEnvironmentId?: string; userMessage?: string }) {
  const found = await getBot(slug);
  if (!found) throw Object.assign(new Error("Bot not found"), { status: 404 });
  // Its machine may be off before Kinbot could check with it that the bot is there: that is the machine it is leaving.
  const bot = found.homeMachine ? { ...found, activeEnvironmentId: found.homeMachine } : found;
  if (bot.adopted)
    throw Object.assign(new Error("Adopted project Bots are pinned to their host machine."), { status: 409 });
  const localId = await localEnvironmentId().catch(() => null);
  const { machines: allMachines } = await machines.list({ maxAge: 5_000 });
  const target = input.targetEnvironmentId
    ? allMachines.find(
        (m) =>
          m.environmentId === input.targetEnvironmentId &&
          m.status === "online" &&
          (m.route === "local" || m.route === "direct"),
      )
    : pickFailoverTarget(bot, allMachines, localId);
  if (!target) throw Object.assign(new Error("No online direct machine is available for failover."), { status: 409 });
  const prevEnvId = activeEnvironmentOf(bot, localId);
  const prevLabel = allMachines.find((m) => m.environmentId === prevEnvId)?.label ?? prevEnvId;
  const settings = await settingsOrDefaults();
  // (#306) On one of its organization's AI accounts (refused when it has none).
  const modelSelection = await modelGuard.launchModelOf(slug, bot.model ?? settings.defaultModel ?? DEFAULT_BOT_MODEL);
  const runtimeMode = runtimeModeFor(bot, settings);
  const targetAdapter = environmentPool.adapter(target.local ? "local" : target.environmentId);
  await ensureBotGitRepo(bot.workspaceRoot).catch(() => {});
  const result = await executeBotFailover({
    bot,
    targetEnvironmentId: target.environmentId,
    previousLabel: prevLabel,
    targetWorkspaceRoot: bot.workspaceRoot,
    modelSelection,
    runtimeMode,
    userMessage: input.userMessage,
    localId,
    dispatchOnTarget: (cmd) => targetAdapter.dispatch(cmd),
    findOrCreateProject: async (workspaceRoot, title) => {
      // No answer must stop the failover: read as "no projects", it would make a second project for the same folder.
      const snap = await targetAdapter.getShellSnapshot(false).catch((error) => {
        throw Object.assign(new Error(`Couldn't read the projects on ${target.label}: ${error?.message ?? error}`), {
          status: 502,
        });
      });
      const existing = (snap.projects ?? []).find((p) => p.workspaceRoot === workspaceRoot && !p.archivedAt);
      if (existing) return existing.id;
      const projectId = randomUUID();
      await targetAdapter.call("projects.mutate", {
        type: "project.create",
        commandId: randomUUID(),
        projectId,
        title,
        workspaceRoot,
        createWorkspaceRootIfMissing: true,
        defaultModelSelection: modelSelection,
      });
      return projectId;
    },
    saveBot,
  });
  void accessReconciler
    .reapply(slug)
    .catch((error) => console.log(`[access] ${slug} after its failover: ${error?.message ?? error}`)); // Its level (and rules) follow it to the machine it is on now
  recordAudit({
    action: "bot.failover",
    botSlug: slug,
    threadId: result.threadId,
    target: target.environmentId,
    details: { previousEnvironmentId: prevEnvId },
  });
  // Push updated placementEpoch to online cluster peers immediately.
  void nodeSync.syncAll().catch(() => {});
  return { ...result, target: { environmentId: target.environmentId, label: target.label } };
}
const t3Mcp = createT3Mcp({
  baseUrl: cfg.t3Url,
  token,
  file: path.join(appDir, "machines", "t3-mcp.json"),
  fetcher: async (url, init) => {
    requireLocalT3();
    await checkProfileT3?.();
    return fetch(url, init);
  },
});
async function machineFor(environmentId: string): Promise<Machine> {
  const machine = (await machines.list()).machines.find(
    (candidate) => candidate.environmentId === environmentId && !candidate.local,
  );
  if (!machine) throw Object.assign(new Error("That machine isn't linked to this one."), { status: 404 });
  return machine;
}
/** A remote thread read through T3's link: its latest messages, or the ones after `after`. */
async function readLinkedThread(environmentId: string, threadId: string, after: number | null) {
  const read = (cursor: { afterPosition?: number; beforePosition?: number } = {}) =>
    t3Mcp.call("t3_thread_read", {
      environmentId,
      threadId,
      view: "messages",
      limit: 100,
      maxCharsPerItem: 20000,
      runLimit: 1,
      ...cursor,
    });
  if (after !== null) return read({ afterPosition: after });
  // T3 Code that reads backward answers with the newest messages that fit, and says so with `earlierPosition`.
  // Older versions ignore `beforePosition` (or refuse it) and read forward from the oldest.
  const newest = await read({ beforePosition: 2 ** 31 - 1 }).catch(() => null);
  if (newest && typeof newest === "object" && "earlierPosition" in newest) return newest;
  // No position yet: find the end, then read the tail of the conversation.
  const head = newest ?? (await read());
  const count = Number(head?.thread?.itemCount) || 0;
  return count > 200 && head?.hasMore ? read({ afterPosition: count - 200 }) : head;
}
/** how the gateway posts to a bot's main thread (machine alerts, and #169's answers to a helper bot request): the bot's mode first, in the same turn of its queue. */
function makeAlertPost() {
  return createAlertPost({
    // The client of the machine that holds the thread, its connection bounded as before (10 s).
    connect: createAlertConnect({
      environmentForThread,
      connect: (environmentId) => environmentPool.connect(environmentId),
    }),
    bots: listBots,
    withThreadAccess: (slug, threadId, send) => accessReconciler.withThreadAccess(slug, threadId, send),
    keep: async (slug, threadId, command) =>
      botPause.keepCommand(slug, null, await environmentForThread(threadId), command),
  });
}
const outageAlerts = createOutageAlerts({
  file: path.join(appDir, "machines", "outages.json"),
  log: (line) => console.log(line),
  // the alert gets the bot's mode first, in the same turn of the bot's queue; a retried alert keeps its message id.
  // Upstream: the thread may live on another machine, so the dispatch goes to the environment that holds it.
  post: makeAlertPost(),
});
function startMachineMonitor() {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await outageAlerts.observe((await machines.list({ maxAge: 0 })).machines, botWorkOn);
    } catch (error) {
      console.error("machines: monitor", (error as Error).message);
    } finally {
      busy = false;
    }
  };
  // KINBOT_MACHINE_POLL_MS is for the disposable fixture; a minute is plenty for real outages.
  const every = Math.max(500, Number(process.env.KINBOT_MACHINE_POLL_MS) || 60_000);
  setInterval(tick, every).unref();
  setTimeout(tick, Math.min(every, 5_000)).unref();
  // Auto-upgrade full-access T3 peer links to direct routes when T3 advertises `linkClientPairing`.
  if (!secondaryProfile) {
    setTimeout(() => {
      void machines
        .autoPairEligible()
        .then((upgraded) => {
          if (upgraded.length) {
            console.log(`machines: auto-paired ${upgraded.map((u) => u.environmentId).join(", ")} via T3 peer links`);
            events.emit("machines", { action: "paired" });
          }
        })
        .catch(() => {});
    }, 8_000).unref();
    // Periodically snapshot portable Bot context and sync cluster peers for unplanned failover readiness.
    const syncTick = async () => {
      const bots = await listBots().catch(() => []);
      for (const bot of bots) {
        if (bot.adopted || !bot.mainThreadId) continue;
        await captureBotSnapshot(bot.slug).catch(() => {});
      }
      await nodeSync.syncAll().catch(() => {});
    };
    setInterval(() => {
      void syncTick();
    }, 5 * 60_000).unref();
  }
}
/** Settings → Machines → Where coding work runs, as stored: two machines by id, either may be empty. */
function codingWorkPatch(value: unknown): CodingWork | null {
  if (value === null) return null;
  const machine = (raw: unknown) => {
    if (raw === null || raw === undefined) return null;
    const candidate = raw as { environmentId?: unknown; label?: unknown };
    if (typeof candidate.environmentId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(candidate.environmentId))
      throw Object.assign(new Error("Pick a linked machine"), { status: 400 });
    return {
      environmentId: candidate.environmentId,
      label:
        String(candidate.label ?? "")
          .replace(/[\r\n`*]/g, " ")
          .trim()
          .slice(0, 80) || "Linked machine",
    };
  };
  if (!value || typeof value !== "object")
    throw Object.assign(new Error("codingWork must be an object or null"), { status: 400 });
  const work = value as { preferred?: unknown; fallback?: unknown };
  return { preferred: machine(work.preferred), fallback: machine(work.fallback) };
}

const provisioner = remoteOnly
  ? null
  : startProvisioner({
      t3Url: cfg.t3Url,
      token,
      beforeRequest: checkProfileT3,
      listBots: async () => (await listBots()).filter((bot) => !importingSlugs.has(bot.slug)),
      saveBot,
      getSettings: async () => ({ ...(await settingsOrDefaults()), isolatedInstances: isolatedInstances(dataRoot) }),
      writeInstructions: writeBotInstructions,
      localEnvironmentId,
      withAccess: (slug, threadId, send) => accessReconciler.withThreadAccess(slug, threadId, send),
      // (#306) A new bot's first conversation waits until its project's MCP servers are off.
      beforeLaunch: (bot) =>
        requireStartedOff(bot.slug, bot.activeEnvironmentId ?? bot.environmentId, bot.projectId!, {
          hold: !bot.adopted,
        }),
      // (#306) and on one of its organization's AI accounts, never another's: with none yet, it waits.
      modelFor: (bot, proposed) => modelGuard.launchModelOf(bot.slug, proposed),
    });

// T3 settles a thread after a week idle; the threads Kinbot owns stay active. A new thread is
// caught within the hour, long before it could settle.
const keepActive = () =>
  void keepBotThreadsActive().catch((error) => console.error("[auto-settle]", (error as Error).message ?? error));
setTimeout(keepActive, 5_000).unref();
setInterval(keepActive, 3_600_000).unref();

// Settings → Beta → "Settle Bot threads in T3 Code": the user reads Bots in Kinbot, so their threads
// stay out of T3's active list. Every minute, quiet Bot threads that a message woke are settled again.
let settling = false;
const settleBots = () => {
  if (settling) return;
  settling = true;
  void settleBotThreads()
    .catch((error) => console.error("[settle]", (error as Error).message ?? error))
    .finally(() => {
      settling = false;
    });
};
setTimeout(settleBots, 5_000).unref();
setInterval(settleBots, 60_000).unref();

// Bot instructions may have changed with this version of the gateway.
refreshAllAgentsMd().catch((e) => console.error("refreshing AGENTS.md failed", e));
startMemoryWatcher();
void ownMemory.resume();
void memoryWire.start(); // (#112) Never throws; without it the bots keep their memory files
startMachineMonitor();

// (#63) a push before a request with a deadline expires. Silent until T3 sends a deadline.
const expiryWarner = createExpiryWarner({
  owner: async (thread) => {
    const bot = (await listBots()).find(
      (candidate) => !!candidate.projectId && candidate.projectId === thread.projectId,
    );
    return bot ? { slug: bot.slug, name: bot.name, mainThreadId: bot.mainThreadId } : null;
  },
  send: (payload) => pushStore.send(payload),
  log: (line) => console.log(line),
});
// Web Push: one shell subscription, one push per Bot transition. It reconnects if T3 restarts.
const pushNotifier = createPushNotifier({
  connect: t3rpc,
  bots: listBots,
  handled: (threadId, runId) => reserve.takes(threadId, runId), // (#423) an answer that goes on isn't "back at 18h40"
  timeZone: async () => (await settingsOrDefaults()).timezone?.trim() || undefined, // (#291) "back at 18h40" in the owner's time
  send: (payload: PushPayload) => {
    void channelHub.needsYou(payload).catch(() => {}); // (#74) to the chat apps where the owner turned it on
    return pushStore.send(payload);
  },
  preview: async (threadId, stamp) => {
    const previews = await threadPreviews({ [threadId]: stamp ?? new Date().toISOString() }).catch(() => null);
    return previews?.[threadId] ?? null;
  },
  // Per-routine records live beside push.json; without a record, each routine keeps the defaults
  // that matched its old behaviour (the Bot's chat notifies, its own and new threads stay silent).
  routines: { alerts: (taskId) => routinePrefs.get(taskId) },
  answered: (threadIds) => void pushStore.answered(threadIds).catch(() => {}), // What was held for a request answered while the gateway was away is stale
  onShell: (event) => {
    reserve.noticeShell(event as Parameters<typeof reserve.noticeShell>[0]);
    modelGuard.noticeShell(event as Parameters<typeof modelGuard.noticeShell>[0]);
    accessReconciler.noticeShell(event);
    approvalEnforcer.noticeShell(event as Parameters<typeof approvalEnforcer.noticeShell>[0]);
    expiryWarner.noticeShell(event as Parameters<typeof expiryWarner.noticeShell>[0]);
    spendGuard.noticeShell(event as Parameters<typeof spendGuard.noticeShell>[0]);
    botPause.noticeShell(event as Parameters<typeof botPause.noticeShell>[0]);
    roomWork.noticeShell(event as Parameters<typeof roomWork.noticeShell>[0]);
  }, // a Kinbot thread whose mode was changed in T3 Code is put back; a capped bot's runs are watched
});
notifyMissed = (task, slot) => pushNotifier.missed(task, slot);
botPause.start();
if (!remoteOnly) routineEnds.start();
if (!remoteOnly) {
  pushNotifier.start();
  routineHistoryRoutes.start();
  awakeJournal.start();
  keepAwake.start();
  routineGate.start();
  routineTriggers.start();
  setInterval(() => void routineAuthors.enforce(), 15_000).unref(); // a person's access may change with no request here
} // The history watches T3 from the start, so a missed run is found when the service comes back
void keepTrying(pushStore.start, (error) => console.error("push: couldn't start", error.message)); // What a stopped gateway left held is sent when no desktop is active
void telegramChannel.start().catch((error) => console.error("channels: couldn't start", (error as Error).message)); // (#74) what Telegram kept while Kinbot was off arrives now
void whatsappChannel
  ?.start()
  .catch((error) => console.error("channels: whatsapp couldn't start", (error as Error).message)); // (#74) and what WhatsApp held for this device

if (envTailnet) {
  if (!exposure.tailnetUsers.size) throw new Error("TAILNET_PORT needs TAILNET_USERS");
  await openTailnet(exposure.tailnetPort, [...exposure.tailnetUsers]);
}
// Tailscale and Cloudflare links switched on in Settings come back with the gateway.
if (!secondaryProfile) void keepTrying(remoteAccess.boot, (error) => console.error("remote access", error.message));
const pidFile = path.join(dataRoot, "gateway.pid");
async function stopGateway() {
  providerRoutes.closeStreams(); // No sign-in or install the app started outlives the gateway
  gatewayHealth.data.stop();
  leftCleanup.stop();
  void memoryWire.stop(); // (#112) The store goes with the gateway
  void providers.close();
  managedProfiles?.stop();
  environmentPool.closeAll();
  events.closeAll();
  roomLive.closeAll();
  privateLive.closeAll();
  remoteAccess.stop();
  routineHistoryRoutes.close(); // The history's own link to T3 and its watch
  routineGate.close();
  void routineTriggers.close();
  keepAwake.close(); // A hold on sleep goes with the gateway
  awakeJournal.close();
  // (#74) The long poll is cut (the next start isn't refused as a second reader) and a hand-over in flight is marked before
  // the database closes; a deadline, so a stop never hangs on the network.
  // What came into a memory file as it was written is joined to it (memory-write.mts).
  // WhatsApp (its session written down) and Telegram's service (with the hub) stop side by side, each with its own 3 s.
  await stopEach(
    [() => whatsappChannel?.stop() ?? Promise.resolve(), () => telegramChannel.stop(), settleMemory],
    3_000,
  );
  try {
    db.close();
  } catch {}
  accessKeys?.stop();
  account?.stop();
  // Only our own PID: a newer gateway may already have written its own.
  if (!secondaryProfile) {
    try {
      if (readFileSync(pidFile, "utf8").trim() === String(process.pid)) unlinkSync(pidFile);
    } catch {}
  }
  process.exit(0);
}
for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, stopGateway);
if (!secondaryProfile && process.platform !== "win32") {
  process.on("SIGHUP", () => {
    syncProfileGateways().catch((error) => console.error(`Could not reload ${PRODUCT_NAME} profiles:`, error));
  });
}
onProfileDisconnect = stopGateway;
if (!secondaryProfile) {
  // An update this gateway's predecessor started either worked or rolled back; record which for the app.
  await autoUpdate.settle().catch((error) => console.error("auto-update: couldn't read its state", error));
  // Copies that can update themselves check on their own, so the sidebar's update button shows without
  // anyone opening Settings, and an automatic update can start. The checker answers from its stored
  // result until a check is due; the automatic update acts once per new answer.
  if (selfUpdating)
    startUpdateChecks(() => {
      resumeStuckUpdate();
      // An update that ended without restarting us (held back, rolled back before the switch) is noticed now, not at the next start
      return autoUpdate
        .settle()
        .then(() => checkUpdates())
        .then(autoUpdate.consider)
        .catch((error) => console.error("auto-update failed", error));
    });
  telemetry.start();
}
const onListening = () => {
  keepServing(server, (line) => console.warn(`[http] ${line}`));
  if (anyPort) keepServing(anyPort, (line) => console.warn(`[http] ${line}`));
  void holdTwin(server, {
    host: cfg.host,
    port: cfg.port,
    onChange: (state, address) => {
      const was = twinState;
      twinState = state;
      if (state === "taken")
        console.error(`[localhost] ${localhostTakenMessage(cfg.port, cfg.host, secondaryProfile ? profileId : null)}`);
      else if (was === "taken") console.log(`[localhost] port ${cfg.port} of ${address} is ${PRODUCT_NAME}'s again`);
    },
  });
  console.log(`bot gateway on http://${cfg.host}:${cfg.port} → T3 ${cfg.t3Url}, bots in ${cfg.botsRoot}`);
  syncProfileGateways().catch((error) => console.error(`Could not start ${PRODUCT_NAME} profiles:`, error));
  if (!secondaryProfile) gatewayHealth.data.start(); // Folds the WAL back on a schedule and writes it down
  // Windows restarts the gateway by PID (it has no service manager to ask), and `kinbot profile`
  // finds it here to send SIGHUP elsewhere. A read-only home only costs those, so a failed write stays quiet.
  if (!secondaryProfile) {
    // a pid file of a process that is gone means the last run was killed, so say we are back.
    if (stoppedUnexpectedly(pidFile) && restartNoticeDue(path.join(dataRoot, "restart-notice.stamp")))
      void pushStore
        .send(restartNotice())
        .catch((error) => console.error("push: restart notice failed", (error as Error).message));
    try {
      replaceFileSync(pidFile, String(process.pid));
    } catch {
      /* best effort */
    } // Never through a link
  }
};
if (anyPort)
  listenOnHeld(server, anyPort, onListening); // Bun can't hand a net listener to an HTTP server
else {
  // a busy port is said plainly, with the way out (port-busy.mts), and the process ends so a service restarts it.
  server.once("error", (error) => {
    if (!isPortBusy(error)) throw error;
    console.error(portBusyMessage(cfg.port, dataRoot));
    process.exit(1);
  });
  server.listen(cfg.port, cfg.host, onListening);
}
// A room turn that was running when the gateway stopped does not resume.
void roomEngine.recover().catch((err) => console.error("[rooms]", (err as Error).message));
void privateEngine.recover().catch((err) => console.error("[private-chats]", (err as Error).message));
// (#306) The first start makes the first organization and puts every bot and room in it (routines follow their bot); every
// start after it, and every change of bots, places what has none (organizations-store.mts `placeUnowned`). Never in the way
// of the start.
void organizationsLink.place().then((placed) => {
  if (placed) sweepPrivateChats(); // (security) only now does "no such organization" mean one
  leftCleanup.start();
  void connectionsLink.syncFallback();
  holdToOrganizations();
  sharedMemoryMaybeMoved();
  markOrganizations(true);
});
// (#306) T3's fallback model stays off with two organizations or more, also when something turns it back on.
setInterval(() => void connectionsLink.syncFallback(), 10 * 60_000).unref();
