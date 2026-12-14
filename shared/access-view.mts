// (#67) What a bot can reach, as the gateway answers it (`GET /api/bots/:slug/access`) and the Details › Access tab draws it.
// The folders and what is hidden come from `isolationPlan` (server/isolation.mts), never from a list written for the screen.

export type HiddenGroupId =
  | "kinbot-keys"
  | "kinbot-data"
  | "t3-data"
  | "other-bots"
  | "browsers"
  | "credentials"
  | "history"
  | "owner-memory"
  | "session"
  | "desktop"
  | "containers";

/** The words the tab uses for each group of hidden paths. */
export const HIDDEN_LABEL: Record<HiddenGroupId, string> = {
  "kinbot-keys": "Kinbot's keys and settings",
  "kinbot-data": "Kinbot's database, logs and deleted bots",
  "t3-data": "T3 Code's data and transcripts",
  "other-bots": "Other bots' folders",
  browsers: "Browser cookies and passwords",
  credentials: "Your GPG keys and AWS sign-in",
  history: "Your own Claude and Codex history",
  "owner-memory": "Your ai-memory notes",
  session: "The desktop session's control sockets",
  desktop: "Your screen, sound, keyring and the system bus",
  containers: "Podman and Docker",
};

/** `on`: bots run in the sandbox; `off`: they run as the person; `unavailable`: this computer can't (macOS, or no bubblewrap). */
export type IsolationState = "on" | "off" | "unavailable";

export type AccessFolder = {
  path: string;
  mode: "write" | "read";
  /** `bot`: its own folder; `project`: the folder of a project it was made from; `shared`: the memory every bot shares (a project's bot: all of `.botapp`), read-only; `attachments`: T3's, only its own conversation's and read-only (a project's bot: everyone's). */
  kind: "bot" | "project" | "shared" | "attachments";
};

export type AccessView = {
  /** The bot lives on another computer: the access there is set there, and nothing else is in this answer. */
  remote: false;
  slug: string;
  platform: string;
  isolation: {
    state: IsolationState;
    /** Whether T3 launches the sandbox now; `null` when T3 didn't answer, and always `null` when it isn't on. */
    active: boolean | null;
    /** Why this computer can't, for `unavailable`. */
    reason: string | null;
    /** The provider this bot runs on, when it is one the sandbox doesn't cover (Codex) while the switch is on: `state` is `unavailable`. */
    provider?: string;
    /** The switch's last failure, when it has one. */
    error: string | null;
  };
  /** Where the bot writes (and reads), and with isolation off, that it reaches everything the person does. */
  reach: "own-folders" | "as-you";
  folders: AccessFolder[];
  /** Folders and files the sandbox holds read-only (settings, shell start-up, tools): a count and where. */
  locked: { count: number; paths: string[] };
  hidden: { id: HiddenGroupId; label: string; count: number; paths: string[] }[];
  /**
   * (#167) Claude's own sandbox in the bot's settings: `missing` when Kinbot couldn't put it there (the file is tracked by git or isn't
   * JSON), so only the wrapper holds the bot. Null while it isn't isolated.
   */
  hardening: "on" | "missing" | null;
  /** (#168) Podman's and Docker's sockets: hidden, or allowed for this bot by the owner. Null while it isn't isolated. */
  containers: "hidden" | "allowed" | null;
  /**
   * The T3 conversations it reads, writes in, renames and the rest with T3's tools (`own`: it can also message another bot; `thread`:
   * only the one it runs in, a bot made from a project, whose T3 tools only the guard checks).
   */
  conversations: "own" | "thread" | "all";
  network: { mode: "open" };
  vault: { logins: number; tokens: number };
  /** Whether the bot has Executor's connected apps. */
  executor: boolean;
};

export type RemoteAccessView = { remote: true; slug: string };
export type AccessAnswer = AccessView | RemoteAccessView;
