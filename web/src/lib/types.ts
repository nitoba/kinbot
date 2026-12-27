import type { AvatarMaterialName } from "../../../shared/avatar-material.mts";
import type { AccessLevel } from "../../../shared/access-level.mts";
import type { NotifyRules } from "../../../shared/notify-rules.mts";
import type { ReplyVoices } from "../../../shared/reply-voices.mts";

export type DetailsTab = "details" | "instructions" | "library" | "computer" | "memory" | "access";

export type Bot = {
  slug: string;
  workspaceRoot: string;
  name: string;
  label: string;
  shape: string;
  color: string;
  material?: AvatarMaterialName;
  /** How much the Bot may do before it asks; absent follows Settings → Permissions; null in a patch clears it. */
  accessLevel?: AccessLevel | null;
  /** The saved level hasn't reached all of the bot's threads yet; the gateway keeps retrying. */
  accessPending?: boolean;
  avatarImage?: string | null;
  /** The Bot's own object look, for `shape: "object:<its id>"`. Unvalidated until read through objectAvatars. */
  avatarDefinition?: unknown;
  section: string | null;
  pinned: boolean;
  hidden: boolean;
  primary: boolean;
  creator?: boolean;
  notifications: boolean;
  projectId: string | null;
  mainThreadId: string | null;
  /** Why the gateway isn't sure which project and conversation are the bot's (#237); absent when it is. */
  homeProblem?: "unchecked" | "waiting" | "unreadable" | "project" | "thread" | "taken" | "confirm";
  /** The conversation the owner is asked to confirm. */
  homeTitle?: string;
  /** The machine it may be on, by its environment id, while that isn't sure. */
  homeMachine?: string;
  createdAt: string;
  updatedAt?: string;
  model?: ModelSelection | null;
  /** Made from an existing T3 project: it works in that project's folder and keeps its own files in `.bot/`. */
  adopted?: boolean;
  /** The machine the Bot is currently active on ("local": the gateway's, or a remote environmentId). */
  environmentId?: string;
  /** Portable placement metadata: where the Bot is homed, currently active, and per-machine threads. */
  policy?: "pinned" | "portable";
  homeEnvironmentId?: string;
  activeEnvironmentId?: string;
  fallbackOrder?: string[];
  placementEpoch?: number;
  placements?: Record<
    string,
    { environmentId: string; projectId: string; mainThreadId: string; role: string; updatedAt: string }
  >;
  /** This Bot's own "Where coding work runs"; absent or null uses the global setting. */
  codingWork?: CodingWork | null;
  /** The T3 routine that tidies this Bot's memory; absent means it has never been set up here. */
  memoryTidyRoutineId?: string;
  /** How Executor answers app approval prompts for this Bot; absent keeps the configured default. */
  executorApproval?: "ask" | "automatic";
};

/** A T3 project on this machine that could become a Bot. */
export type AdoptableProject = {
  id: string;
  title: string;
  workspaceRoot: string;
  /** "local", or the T3 environmentId of the machine the project is on. */
  environmentId: string;
  /** The machine's name, for a project on another machine. */
  machineLabel?: string;
  archived: boolean;
  exists: boolean;
  git: boolean;
  /** (#84) Why it can't become a Bot, for a project whose folder Kinbot can't read (macOS without Full Disk Access): listed, not picked. */
  blocked?: string;
  /** A project on another machine: the threads it could keep as its main conversation. */
  threads?: Array<{ id: string; title: string; updatedAt: string | null }>;
};

/** A machine as Settings → Machines lists it (server/machines.mts). */
export type Machine = {
  environmentId: string;
  label: string;
  local: boolean;
  status: "online" | "asleep" | "unreachable" | "expired";
  lastSeenAt: string | null;
  t3Version: string | null;
  kinbotVersion: string | null;
  laptop: boolean;
  /** local: this machine. direct: a session there (live threads and files). linked: through T3's link. none: link expired. */
  route: "local" | "direct" | "linked" | "none";
  paired: boolean;
  lastError: string | null;
  alwaysOn?: boolean;
  access?: string | null;
  canAutoPair?: boolean;
  canStreamLinked?: boolean;
  canHandoff?: boolean;
  kinbotUrl?: string | null;
  tailscaleHost?: string | null;
};
export type CodingMachine = { environmentId: string; label: string };
/** Settings → Machines → Where coding work runs. environmentId "local" is the machine Kinbot runs on. */
export type CodingWork = { preferred: CodingMachine | null; fallback: CodingMachine | null };

/** The roster line for a conversation, which T3's shell stream leaves empty. */
export type ThreadPreview = {
  kind: "text" | "attachment" | "question" | "sent";
  role: "user" | "assistant";
  text: string;
  at: string | null;
  routine?: { taskId: string; runId: string };
  routineOrigin?: { taskId: string; runId: string };
  remoteWork?: { kind: "active" } | { kind: "done"; at: string };
  pass?: true;
};

export type ThreadMeta = { reactions: Record<string, string[]>; voiceCalls: { at: string; seconds: number }[] };

export type Settings = {
  userName: string;
  /** The language of the app and of what the gateway writes for you (push, approval cards): "auto" follows the browser. */
  language?: "auto" | "en" | "pt-BR";
  /** What the first browser that opened Kinbot speaks, so the gateway can follow "auto". */
  detectedLanguage?: "en" | "pt-BR" | "";
  theme: "system" | "light" | "dark";
  palette: "kinbot" | "amoled" | "graphite" | "midnight" | "t3" | "t3-chat" | "grove" | "ocean" | "ember" | "iris";
  accent: "bot" | "black";
  /** One of your own themes ("" = the preset in `palette`), and the look every device shares (#118). */
  themeId?: string;
  corners?: "sharp" | "soft" | "round";
  /** Whose messages sit on which side: yours on the right and the bots' on the left (the default), or everyone's on one. */
  messageSides?: "split" | "left" | "right";
  font?: "geist" | "inter" | "system";
  uiScale?: 90 | 100 | 110 | 125;
  timezone: string;
  autoReview: boolean;
  /** Requests relayed from the user's other chats and Bots carry their permission. */
  chatPermissions: boolean;
  /** whether bots may make helper bots: always, ask (the default when missing) or never. */
  helperBots?: "always" | "ask" | "never";
  rules: { alwaysAsk: string[]; allowWithoutAsking: string[] };
  sections: string[];
  defaultModel: ModelSelection | null;
  /** Settings → Avatar drawing model. Null picks a fast model automatically (see lib/avatarDrawing). */
  avatarDrawingModel?: ModelSelection | null;
  /** Settings → Beta: experimental features, saved on the server because they change what Bots get. */
  beta: { projects: boolean; settleBotThreads?: boolean; profiles?: boolean; roomFolder?: boolean };
  codingWork?: CodingWork | null;
  /** Settings → Computer → Remote desktop: shown in the Computer view instead of T3's browser. */
  desktop?: { url: string; howTo: string } | null;
  /** The "Star Kinbot on GitHub" reminder was starred or closed: it never shows again. */
  starReminderDismissed?: boolean;
  /** The newest version whose "What's new" was read, for every device. Null until the gateway sets the baseline. */
  whatsNewSeen?: string | null;
  /** (#289) Settings › Notifications: quiet hours and the choice per kind. Read with readNotifyRules (shared/notify-rules.mts). */
  notify?: NotifyRules;
  /** (#302) Settings › Appearance › Link previews: off, no card is drawn and the gateway fetches nothing. On when missing. */
  linkPreviews?: boolean;
  /** (#304) Settings › Voice: the voice that reads the replies, and one per bot (shared/reply-voices.mts). */
  replyVoices?: ReplyVoices;
};

export type ProviderOptionSelection = { id: string; value: string | boolean };

export type ModelSelection = {
  instanceId: string;
  model: string;
  options?: ProviderOptionSelection[];
};

export type RunStatus =
  | "idle"
  | "preparing"
  | "queued"
  | "starting"
  | "running"
  | "waiting"
  | "completed"
  | "interrupted"
  | "failed"
  | "cancelled"
  | "rolled_back"
  /** (#423) Kinbot's own (reserveWaits.ts): the message is kept until the AI plan is back; `plan-ask`: a person looks first. */
  | "plan-wait"
  | "plan-ask";

export type ThreadShell = {
  /** (#423) What T3 said of it before `plan-wait` took its place. */
  planWait?: { error: string | null; errorClass: string | null };
  id: string;
  projectId: string;
  title: string;
  status: RunStatus;
  activityRunStatus?: RunStatus | null;
  activityRunStartedAt?: string | null;
  activeRunId: string | null;
  latestRunId: string | null;
  /** Missing on older servers; explicit null means no completed latest run. */
  latestRunCompletedAt?: string | null;
  latestRunStartedAt?: string | null;
  latestRunRequestedAt?: string | null;
  modelSelection: ModelSelection;
  runtimeMode: string;
  /** Optional: older shells omit it. */
  interactionMode?: string;
  pendingRuntimeRequest: {
    id: string;
    kind: string;
    blocking: boolean;
    /** a question only the person can answer (a secret); any other question of a helper goes to the bot that started it. */ userOnly?: boolean;
    expiresAt?: string | null;
  } | null;
  latestVisibleMessage: { id: string; role: string; text: string; updatedAt: string } | null;
  latestUserMessageAt: string | null;
  lineage: {
    parentThreadId: string | null;
    relationshipToParent: string | null;
    rootThreadId: string;
    sideChat?: boolean;
    workflowStep?: boolean;
  };
  delegatedFrom?: { environmentId: string; threadId: string };
  /** Set when the thread works in its own git worktree instead of the project's folder. */
  worktreePath?: string | null;
  archivedAt: string | null;
  /** Settlement is an inbox lifecycle, independent of the latest run outcome. */
  settledOverride?: "settled" | "active" | null;
  settledAt?: string | null;
  unsettledAt?: string | null;
  snoozedUntil?: string | null;
  autoSettleDisabledAt?: string | null;
  pinnedAt?: string | null;
  pinOrderKey?: string | null;
  activeOrderKey?: string | null;
  lastErrorClass?: string | null;
  limitRecovery?: unknown;
  environmentId?: string;
  lastVisitedAt: string | null;
  lastError?: string | null;
  /** T3's thread tags; Kinbot marks its chats with "kinbot:chat". Absent on older servers. */
  tags?: string[];
  createdAt: string;
  updatedAt: string;
};

/** One agent of a T3 Workflow. Every field may be missing: the record comes from the gateway and T3, not from us. */
export type SubagentWorkflowAgent = {
  label?: string | null;
  state?: string | null;
  attempt?: number | null;
  totalTokens?: number | null;
  toolCalls?: number | null;
  durationMs?: number | null;
  phaseTitle?: string | null;
  childThreadId?: string | null;
};

export type SubagentWorkflow = {
  phases?: { index?: number; title?: string | null }[] | null;
  agents?: SubagentWorkflowAgent[] | null;
  totalTokens?: number | null;
  toolCalls?: number | null;
  durationMs?: number | null;
};

export type Subagent = {
  id: string;
  title: string | null;
  status: string;
  childThreadId: string | null;
  remoteChild?: { threadId: string; environmentId: string; label?: string; stoppedThere?: boolean };
  /** The harness and model T3 runs the task on; older servers may omit them. */
  driver?: string | null;
  providerInstanceId?: string | null;
  model?: string | null;
  /** What the helper was asked, and the model it really ran on. Both may be missing; helper text is never trusted. */
  prompt?: string | null;
  executedModel?: string | null;
  modelSelection?: { instanceId?: string; model?: string } | null;
  /** `provider_native` (the provider's own subagent) or `app_owned` (T3's); an older server may not say. */
  origin?: string | null;
  runId?: string | null;
  workflow?: SubagentWorkflow | null;
  progress?: string | null;
  completionDelivery?: { state: string; observedByRunId?: string | null } | null;
  result: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
};

export type ProjectShell = {
  id: string;
  title: string;
  workspaceRoot: string;
  defaultModelSelection: ModelSelection | null;
  /** Set in T3 Code; missing on older servers. */
  pinnedAt?: string | null;
  archivedAt?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type TurnItem = {
  id: string;
  threadId: string;
  runId: string | null;
  ordinal: number;
  status: string;
  title: string | null;
  type: string;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  parentItemId: string | null;
  [k: string]: any;
};

export type Run = {
  id: string;
  ordinal: number;
  status: RunStatus;
  requestedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  modelSelection: ModelSelection;
  userMessageId?: string;
};

export type RuntimeRequest = {
  id: string;
  kind: string;
  status: "pending" | "resolved" | "expired" | "cancelled";
  responseCapability?: { type: string };
  /** When T3 raised the request (an old one is offered Dismiss). */
  createdAt?: string;
};

export type ProviderOptionChoice = { id: string; label: string; description?: string; isDefault?: boolean };

export type ProviderOptionDescriptor =
  | {
      id: string;
      label: string;
      description?: string;
      type: "select";
      options: ProviderOptionChoice[];
      currentValue?: string;
      promptInjectedValues?: string[];
    }
  | { id: string; label: string; description?: string; type: "boolean"; currentValue?: boolean };

export type ProviderModel = {
  slug: string;
  name: string;
  shortName?: string;
  subProvider?: string;
  aliases?: string[];
  isCustom?: boolean;
  isDefault?: boolean;
  isLegacy?: boolean;
  badge?: "new";
  capabilities?: { optionDescriptors?: ProviderOptionDescriptor[] };
};

export type Provider = {
  instanceId: string;
  driver: string;
  displayName: string;
  enabled: boolean;
  status: string;
  accentColor?: string;
  models: ProviderModel[];
};

/** Per provider instance, from T3's `server.getConfig().settings.providerModelPreferences`. */
export type ProviderModelPreferences = Record<string, { hiddenModels: string[]; modelOrder: string[] }>;

export type ScheduledTask = {
  id: string;
  /** The paired machine whose T3 owns this routine; absent for this machine's own. Kinbot adds it, T3 does not send it. */
  environmentId?: string;
  title: string;
  prompt: string;
  /** What T3 keeps as the prompt, when somebody of the organization wrote it: the line that says so, then `prompt`. Kinbot adds it. */
  framed?: string;
  enabled: boolean;
  schedule:
    | { type: "interval"; everyMs: number }
    | { type: "fixed_time"; timeOfDay: string; weekdays?: number[] }
    | { type: "once"; runAt: string }
    | { type: "webhook"; [k: string]: unknown };
  projectId: string;
  threadId: string | null;
  /** Where runs go. T3 versions before thread modes omit it; their bound tasks continue the conversation. */
  threadMode?: "new_thread" | "continue" | "fresh_session";
  /** The model T3 starts a thread with. A run bound to an existing thread follows that thread's model instead. */
  modelSelection?: ModelSelection;
  runtimeMode?: string;
  interactionMode?: string;
  workspaceStrategy?: unknown;
  /** Stamped on each run's message. T3 keeps createdBy from creation but overwrites creationSource on every save, so edits send back what is stored. */
  createdBy?: "user" | "agent" | "system";
  creationSource?: "web" | "mobile" | "mcp" | "provider" | "server";
  nextRunAt?: string | null;
  lastRunAt?: string | null;
  lastRunStatus?: string | null;
  lastRunError?: string | null;
  runCount?: number;
  /** Why T3 won't run this task at all, such as an administrator's policy. */
  blockedByPolicy?: string;
};

export type SnoozePreset =
  | { kind: "after"; minutes: number }
  | {
      kind: "at";
      day: "today" | "tomorrow" | "monday" | "tuesday" | "wednesday" | "thursday" | "friday" | "saturday" | "sunday";
      time: string;
    };
export type RuntimeFeatures = {
  shellOlderSettled: boolean;
  threadFind: boolean;
  threadResumeCompletionMarker: boolean;
  sideChats: boolean;
  threadForceStop: boolean;
  voiceTranscription: boolean;
  freshContext: boolean;
  scheduledTaskThreadModes: boolean;
  linkThreadStream?: boolean;
  /** T3 takes files with a question's answer (`attachmentsByQuestionId`). Without it a question can't carry them. */
  questionAttachments?: boolean;
};
