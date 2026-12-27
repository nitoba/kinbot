// Keeps a bot's agent away from Kinbot's own secrets (docs/design/ISOLATION.md).
// Two layers, both written by the gateway:
//   1. An OS wrapper (Linux, bubblewrap) around the `claude` binary T3 launches: the whole filesystem as it is, but
//      Kinbot's secrets are hidden and the files that would let a bot undo the wrapper are read-only.
//   2. Claude Code's own sandbox, switched on in each bot's `.claude/settings.local.json` while the switch is on, and
//      taken out again, exactly, when it goes off.
// `isolationPlan` is the one list both layers read; nothing else in the codebase names a path to hide.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import fs from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { HiddenGroupId } from "../shared/access-view.mts";
import {
  aboveFunctions,
  aboveGlobs,
  aboveSteps,
  foldersAbove,
  heldAbove,
  heldAboveStep,
  homeFilesStep,
  homeHeld,
  type AboveTops,
} from "./above-folders.mts";
import { keysRootOf } from "./app-keys.mts";
import { findBinary } from "./binaries.mts";
import { GIT_ROOT_KEY } from "./bot-repos.mts";
import { IMPORT_BACKUP_PREFIX } from "./import-home.mts";
import { linkFix, withFix, type FixableError } from "./link-fix.mts";
import {
  accountsStep,
  claudeLockedPaths,
  BOT_SESSIONS_DIR,
  claudeConfigPaths,
  claudeConversationRules,
  sessionIdStep,
  tempStep,
  claudeFilePaths,
  claudeFolderStep,
  claudeStatePaths,
  roomsStep,
  threadViewStep,
  type ClaudePaths,
  type ThreadView,
} from "./own-files.mts";
import { OUTSIDE_TOOL_MATCHER, OWN_MEMORY_MISSING, T3_TOOL_MATCHER } from "./isolation-guard.mts";
import { OWNER_MEMORY_SERVERS, ownerMemoryDirs } from "./owner-memory.mts";
import {
  APART_NAME,
  CONVERSATION_KEY,
  holdInstructions,
  OWNER_CONVERSATIONS_NAME,
  PEOPLE_DIR,
  OWN_SETTINGS_NAME,
  ownStep,
  PEOPLE_SETTINGS_NAME,
  whoseAnswer,
  whoseStep,
} from "./people-lock.mts";
import { createFileOnce, openNoLink, removeInside, replaceFile, replaceFileSync, writeInside } from "./safe-write.mts";

export const WRAPPER_NAME = "kinbot-claude";
export const GUARD_NAME = "kinbot-t3-guard.mts";
export const RELAY_NAME = "kinbot-t3-relay.mts";
/** What a bot's session reads as the owner's `~/.claude/settings.json` while the wrapper runs it (#111): nothing of theirs. */
export const BOT_SETTINGS_NAME = "kinbot-bot-settings.json";
/**
 * (#116) The git worktrees of the bots' repositories the gateway knows of, one folder a line (`writeBotWorktrees`). A
 * session that starts in one is a bot's. In the bin folder, which a bot's session can't write: the worktree's own `.git` file is
 * the bot's to rewrite, so it can't be what decides.
 */
export const BOT_WORKTREES_NAME = "kinbot-bot-worktrees";
/** (#167) Your T3 projects' folders, one a line, for the wrapper (`writeOwnerRepos`). In the bin folder, which no bot writes. */
export const OWNER_REPOS_NAME = "kinbot-owner-repos";
/**
 * (#159) Where a bot's own global installs go (npm, Bun, Cargo, pnpm, Go, Deno, uv, pipx) while the PATH folders of your home are
 * read-only for it: inside its own folder (a project's `.bot/`, which git ignores through `.git/info/exclude`; a bot's, by `.gitignore`).
 */
export const BOT_TOOLS_DIR = ".bot/tools";
/** In that list, where a bot's folder goes, for a worktree of a project a bot was made from: never a path. */
const PROJECT_WORKTREE = "project";

/** The folder the user's tools keep their settings in: `$XDG_CONFIG_HOME` when it is an absolute path, else `~/.config`. */
export function configHome(env: NodeJS.ProcessEnv = process.env, home: string = homedir()) {
  const xdg = env.XDG_CONFIG_HOME;
  return xdg && path.isAbsolute(xdg) ? xdg : path.join(home, ".config");
}

/** Folders and files that hold the owner's own credentials. */
export type Credentials = { dirs: string[]; files: string[] };

/**
 * (#166) Where the owner's GPG keys and AWS sign-in are: `~/.gnupg` and `~/.aws`, and where `env` says they are instead
 * (`GNUPGHOME`, `AWS_SHARED_CREDENTIALS_FILE`, `AWS_CONFIG_FILE`). `~/.ssh` isn't here: the owner chose to leave it to the bots, so
 * git over SSH works. A `GNUPGHOME` that holds the home folder is left out (hiding it would hide everything).
 */
export function ownerCredentials(home: string, env: NodeJS.ProcessEnv = process.env): Credentials {
  const at = (value: string | undefined) => {
    const file = value?.startsWith("~/") ? path.join(home, value.slice(2)) : value;
    return file && path.isAbsolute(file) ? [path.resolve(file)] : [];
  };
  return {
    dirs: [
      ...new Set([
        path.join(home, ".gnupg"),
        path.join(home, ".aws"),
        ...at(env.GNUPGHOME).filter((dir) => dir !== path.parse(dir).root && !within(dir, path.resolve(home))),
      ]),
    ],
    files: [...new Set([...at(env.AWS_SHARED_CREDENTIALS_FILE), ...at(env.AWS_CONFIG_FILE)])],
  };
}

/** (#168) The bots the owner lets use Podman and Docker, one folder a line: in the bin folder, which no bot writes. */
export const CONTAINER_BOTS_NAME = "kinbot-container-bots";

/**
 * (#168) What Podman's and Docker's sockets are called in a runtime folder, as shell patterns: the sockets, the folders that hold
 * them, and Podman's own state (`libpod`, which has a socket for each container's console).
 */
const CONTAINER_NAMES = ["podman*", "docker*", "containerd*", "crio*", "buildkit*", "libpod", "containers"];

/** Folders of the user's own that hold a container engine's socket (Docker Desktop, Colima, Lima, Rancher Desktop). */
const CONTAINER_HOME_DIRS = [
  ".docker/run",
  ".docker/desktop",
  ".colima",
  ".lima",
  ".rd",
  ".local/share/containers/podman/machine",
];

/**
 * (#168) The desktop's own doors in the user's runtime folder, hidden with the container sockets (a bot allowed those keeps these too):
 * the session bus, the screen (Wayland, and the keys Xwayland and a display manager give X clients), the sound server, the keyring
 * (gnome-keyring, gcr, KWallet, p11-kit) and the accessibility bus, which reads the text of every window. The SSH agent comes back
 * even when it lives in one of them (`gcr/ssh`): the owner keeps `~/.ssh` for the bots (#166), so git over SSH works.
 */
const DESKTOP_NAMES = [
  "bus",
  "wayland-*",
  ".mutter-Xwaylandauth.*",
  "xauth_*",
  "pipewire-*",
  "pulse",
  "keyring",
  "gcr",
  "kwallet*",
  "p11-kit",
  "at-spi",
];

/**
 * (#159) Where the usual tools put the programs your shell finds by name, besides `~/.local/bin` (read-only for every session):
 * read-only in a bot's session when they are there, whatever the PATH it was started with says.
 */
const HOME_PATH_DIRS = [
  ".bun/bin",
  ".cargo/bin",
  ".npm-global",
  ".npm-global/bin",
  ".deno/bin",
  ".volta/bin",
  ".yarn/bin",
  ".local/share/pnpm",
  ".dotnet/tools",
  "go/bin",
  "bin",
];

/** (#159) The PATH folders of `env` and the usual ones, as written (the wrapper resolves them when a session starts). */
export function pathFolders(home: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const listed = (env.PATH ?? "").split(path.delimiter).filter((dir) => path.isAbsolute(dir) && !/[\r\n]/.test(dir));
  return [...new Set([...listed, ...HOME_PATH_DIRS.map((dir) => path.join(home, dir))])];
}

/** (#168) The Unix sockets `DOCKER_HOST` and `CONTAINER_HOST` name. */
export function containerSocketsOf(env: NodeJS.ProcessEnv): string[] {
  return ["DOCKER_HOST", "CONTAINER_HOST"].flatMap((name) => {
    const file = /^unix:\/\/(\/.+)$/.exec(env[name] ?? "")?.[1];
    return file && !/[\r\n]/.test(file) ? [path.resolve(file)] : [];
  });
}

export type ContainerPaths = {
  /** The user's runtime folder, where the rootless sockets are. The wrapper also looks at its own `$XDG_RUNTIME_DIR`. */
  runtimeDirs: string[];
  /** The system's runtime folder (`/run`), where the system sockets are. */
  systemDir: string;
  /** Folders hidden whole when they are there (`CONTAINER_HOME_DIRS`). */
  dirs: string[];
  /** Sockets somewhere else (`containerSocketsOf`). */
  sockets: string[];
  /** The list of the bots that keep all of it (`CONTAINER_BOTS_NAME`). */
  allowed: string;
  /** (#168) The system bus's socket (`DBUS_SYSTEM_BUS_ADDRESS` is read too), and the folder of the X servers' sockets. */
  systemBus: string;
  x11Dir: string;
};

export type IsolationPaths = {
  /** The user's home folder. */
  home: string;
  /** Kinbot's data folder (KINBOT_HOME), where the vault and the tokens live. */
  kinbotHome: string;
  /** The folder that holds the bots and the `.botapp` data folder. */
  botsRoot: string;
  vaultFile: string;
  vaultKeyFile: string;
  /**
   * (#170) The folder the vault key was in before it moved to the keys' folder (VAULT_KEY_FILE's, else KINBOT_HOME): the
   * old copies kept for a rollback, `transcription.json` and `bot-secrets/` are there. Defaults to the vault key's folder.
   */
  secretsDir?: string;
  /** The T3 token file the gateway reads, when it isn't `<kinbotHome>/t3-token`. */
  t3TokenFile?: string;
  /** T3's `userdata` folder. */
  t3Userdata?: string;
  /** The per-user runtime folder (`/run/user/<uid>`), where the session bus sockets are. */
  runtimeDir?: string;
  /** Claude's own folder, `~/.claude`. */
  claudeDir?: string;
  /** (#178) The folders of the owner's other Claude accounts (`claudeAccounts`). */
  claudeAccounts?: string[];
  /** `$XDG_CONFIG_HOME` or `~/.config`, where the user's tools keep their settings (`configHome`). */
  configDir?: string;
  /** The runtime that runs the T3 tool guard (`GUARD_NAME`): locked, or a bot could swap it for one that allows all. */
  runtime?: string;
  /** The projects bots were made from, outside `botsRoot`: each one's `.claude` is locked like another bot's. */
  adoptedProjects?: string[];
  /** The owner's ai-memory data folders (`ownerMemoryDirs`), hidden in a bot's session. Defaults to the usual places under `home`. */
  ownerMemoryDirs?: string[];
  /** The owner's GPG and AWS credentials (`ownerCredentials`), hidden in a bot's session. Defaults to `~/.gnupg` and `~/.aws`. */
  credentials?: Credentials;
  /** (#168) Where Podman's and Docker's sockets are, besides the usual places: `containerSocketsOf`, and `/run` by another name. */
  containers?: { sockets?: string[]; systemDir?: string; x11Dir?: string };
  /** (#159) The PATH folders the gateway knows of (`pathFolders`); the wrapper adds its own PATH's. */
  pathDirs?: string[];
  /** What the T3 tools relay reads (`t3-tools-relay.mts`), in the keys' folder. Without it, no session gets a relay. */
  t3ToolsInfo?: string;
  /**
   * (#306) Whether each organization has its own shared memory now (two or more): then no session finds the first one's in
   * `.botapp` (`botAppFiles` is empty), since the wrapper can't tell the bots' organizations apart; the `<memory>` block carries it.
   */
  sharedMemoryApart?: () => boolean;
};

export type IsolationPlan = {
  /** Files that read as empty (`/dev/null` bound over them): Kinbot's keys and tokens, and the sockets that start a process outside the wrapper. */
  hideFiles: string[];
  /** Folders that read as empty. */
  hideDirs: string[];
  /** Folders whose regular files (not their subfolders) read as empty: T3's secret store keeps `files/` for the bots. */
  hideChildFiles: string[];
  /** Read-only files. A file held read-only stays so only until something outside renames a new one over it. */
  readOnlyFiles: string[];
  /**
   * Read-only folders: robust, a rename inside them from outside does not undo the mount. What a link directly inside
   * one points to is read-only too.
   */
  readOnlyDirs: string[];
  /** Folders made writable again inside a read-only one. */
  writableDirs: string[];
  /**
   * Files another tool keeps the user's MCP servers in, which start outside Claude's sandbox (and in the user's own tool): the
   * wrapper leaves `~/.claude.json` writable (Claude rewrites it all the time), but a bot's tools may not write it; the same for
   * Cursor's `~/.cursor/mcp.json`. `~/.codex` is a read-only folder in the wrapper; Claude Desktop's file is under `~/.config`.
   */
  toolLockedFiles: string[];
  /**
   * Folders of app data (`~/.config`): in each app folder that looks like a Chromium or Electron profile, the cookies
   * and site storage read as empty when the wrapper starts (`APP_PROFILE_STORES`).
   */
  appDataDirs: string[];
  /**
   * Paths as the gateway reads them (KINBOT_HOME, the keys' folder), not resolved: the wrapper refuses to start when a
   * part of one is a link (or not a folder) in a folder the user can write, which a bot could swap for its own.
   */
  noSwappableLinks: string[];
  /**
   * Hidden files the gateway or the CLI read, as they read them: the wrapper hides one by binding `/dev/null` over what
   * it points to, so a link among them, in a folder a bot writes, is not held itself and a bot could swap it for a file
   * of its own (`.env` with `BOT_PASSWORD`). The wrapper refuses to start while one is a link there.
   */
  noLinkFiles: string[];
  /**
   * What the gateway always keeps. The wrapper refuses to start when one is gone or became a link: a folder renamed
   * away (by a bot before this check existed, or by anything outside) would take the files it hides with it.
   */
  required: string[];
  /**
   * The folder that holds the bots: the wrapper makes each bot's `.mcp.json` in it read-only (`BOT_LOCKED_FILES`), and
   * every other bot's `.claude` folder (its hooks and its hardening).
   */
  botsRoot: string;
  /**
   * `<botsRoot>/.botapp`, the one folder in `botsRoot` besides its own that is there in a bot's session, read-only and with nothing but
   * the memory the bots share in it (`botAppFiles`). Every other folder in `botsRoot` is another bot's, and is not there for a bot's session.
   * (#306) The same in a session of a bot made from a project, where the other bots' folders stay (the owner's sessions start there too).
   */
  appDir: string;
  /** The projects bots were made from: every one's `.claude` but the session's own is read-only, as in `botsRoot`. */
  adoptedProjects: string[];
  /**
   * Folders that read as empty only in a session that runs in a bot's folder (under `botsRoot`): the owner's ai-memory store
   * and its master token (#111). The owner's own Claude sessions go through the same wrapper and keep them.
   */
  botHideDirs: string[];
  /**
   * (#166) The owner's GPG keys and AWS sign-in (`ownerCredentials`), hidden in a bot's session and in one of a bot made from a
   * project, as these paths read when the session starts (not resolved here: a link is followed then). The wrapper makes the
   * folders that aren't there, so one made later stays out, and reads the same variables from its own environment.
   */
  botCredentialDirs: string[];
  botCredentialFiles: string[];
  /**
   * (#166) Where gpg-agent's sockets are (`<runtimeDir>/gnupg`): an agent outside the sandbox signs, and can hand a key over, for
   * whoever reaches one. Hidden like the folders above, but for `S.gpg-agent.ssh`, which some people's git over SSH goes through.
   */
  botAgentDirs: string[];
  /**
   * (#101) Files and folders a bot's tools may not read, whatever the privacy option (the `Read` rules and
   * Claude's `denyRead`): T3's database and its logs keep every thread's transcript, and a transcript holds what a session printed,
   * a bot's token among it (measured: per-bot bearers sat there from a thread that had read a bot's `.mcp.json`); T3's provider
   * homes and browser captures, and Codex's own folder (its sessions), hold copies of other threads. The wrapper hides them whole
   * (`botEmptyDirs`). The owner's own sessions keep them.
   */
  botHideFiles: string[];
  botPrivateDirs: string[];
  /**
   * Kinbot's own database (`kinbot.db`, with its WAL and journal files; the rooms are in it), the rooms' JSON copies, and what it keeps that
   * isn't a bot's: `logs/` and the bots taken to the trash. They read as empty in a bot's session (the wrapper) and its tools may
   * not read them (the `Read` rules and Claude's `denyRead`). The owner's sessions keep them.
   */
  botDataFiles: string[];
  botDataDirs: string[];
  /**
   * (#306) The start of the path of the import's backup folders, `<home>/kinbot-import-backup-*` (`IMPORT_BACKUP_PREFIX`): a tar of the
   * old data folder (the rooms, `.botapp`, the bots' tokens), its database and a copy of T3's state with every thread. They read as empty in
   * a bot's session and in one of a bot made from a project; a link of that name is left alone (a bot could plant one).
   */
  botImportBackups: string;
  /**
   * (#101) Folders that read as empty, whole, in a bot's session: a file SQLite makes or renames in later
   * stays out too (a `/dev/null` bound over `statev2.sqlite-wal` was undone when SQLite made the file again). T3's `userdata` and
   * Codex's folder; `botKeepDirs` go inside them.
   */
  botEmptyDirs: string[];
  /**
   * (#178) What a bot's session sees, read-only, inside `botEmptyDirs`: T3's attachments and the files `request_secret` leaves, only its
   * own thread's. T3 keeps each kind in one folder, so the session gets `<botSessions>/threads/<thread>/<view>` in its place, where
   * the relay and the gateway link that thread's files (`own-files.mts`).
   */
  botKeepDirs: { dir: string; view: ThreadView }[];
  /** (#178) Kinbot's folder of what it keeps for each bot's session (`BOT_SESSIONS_DIR`): hidden itself, its parts mounted where they go. */
  botSessions: string;
  /** (#178) Claude's own folder and the owner's other accounts', of which a bot's session sees only its own part (`accountsStep`). */
  botClaude: ClaudePaths;
  /** (#178) The files of those a bot's tools may not read, by their path: see `claudeFilePaths`. */
  botClaudeFiles: string[];
  /** (#178) The files of `.botapp` a bot's session reads; the rest of that folder isn't there. */
  botAppFiles: string[];
  /**
   * (#101) Claude's transcripts of every session, `~/.claude/projects`: in a bot's session only the folder of
   * the one it starts in (Claude's name for its working folder) is there.
   */
  botTranscripts: string;
  /**
   * The owner's `~/.claude/settings.json` and what a bot's session reads in its place (`BOT_SETTINGS_NAME`, `{}`): their hooks
   * (ai-memory's capture among them) never run for a bot, while the bot's own settings, the T3 tool guard included, still do.
   */
  userSettings: string;
  botUserSettings: string;
  /** What it reads there in a conversation people read or write (`PEOPLE_SETTINGS_NAME`). */
  peopleSettings: string;
  /** Which conversations are the owner's, for when the gateway doesn't answer (`OWNER_CONVERSATIONS_NAME`). */
  ownerConversations: string;
  /** The bots whose memory is in two parts (`APART_NAME`), and Claude's settings in the owner's conversations with them. */
  memoryApart: string;
  ownSettings: string;
  /** (#116) The known worktrees of the bots' repositories (`BOT_WORKTREES_NAME`). */
  botWorktrees: string;
  /** (#116) Where a listed worktree may be: T3's worktrees folder (`~/.t3/worktrees`) and the bots' one. */
  botWorktreeRoots: string[];
  /** (#116) The user's home folder, which no listed worktree may hold. */
  home: string;
  /** The folders above a bot's own, held read-only in every bot's session (`above-folders.mts`). */
  above: AboveTops;
  /**
   * (#168) Podman's and Docker's sockets: a container asked for through one runs outside the sandbox and mounts anything of the
   * owner's. Hidden in a bot's session and in one of a bot made from a project, unless the owner allowed that bot.
   */
  containers: ContainerPaths;
  /**
   * (#167, #159) Folders read-only in a bot's session and in one of a bot made from a project, where they exist (`BOT_LOCKED_DIRS`):
   * `~/.ssh`, which the bots read (#166) but must not write (its `known_hosts` stays writable), and the other places something runs from.
   */
  botLockedDirs: string[];
  /** (#167) Start-up files read-only in the same sessions (`BOT_START_FILES`); your own sessions keep them as they were. */
  botLockedFiles: string[];
  /** (#167) Of `botLockedDirs`, the ones those sessions make empty first when they aren't there (`BOT_MADE_DIRS`). */
  botMadeDirs: string[];
  /**
   * (#159) The PATH folders (`pathFolders`): in the same sessions, the ones in the home folder are read-only, with their subfolders
   * writable again and what each link in them leads to read-only. The wrapper adds the folders of the PATH it is started with.
   */
  botPathDirs: string[];
  /**
   * (#167) The folders of your T3 projects, one a line (`OWNER_REPOS_NAME`, written by the gateway): in a bot's session the `.git` of each
   * one it doesn't start in is read-only, so no hook or `core.*` command lands where you commit.
   */
  ownerRepos: string;
  /**
   * (#67) Everything a bot's session can't read, sorted into the groups the Access tab shows, by `hiddenGroups`. Derived from
   * the lists above, so a path added to one of them lands in a group by itself (a test checks that every one does).
   */
  hiddenGroups: HiddenGroup[];
};

export type { HiddenGroupId };
/** `botFolderOnly`: the wrapper hides these only in a session that starts in a bot's folder under `botsRoot`, not in a project a bot was made from. */
export type HiddenGroup = { id: HiddenGroupId; paths: string[]; botFolderOnly?: true };

/**
 * Files in a bot's folder that start a process outside Claude's sandbox when the next session opens: a stdio server in
 * `.mcp.json` runs as the user, beside Claude, and reaches Kinbot's API on the loopback. Only the gateway writes them.
 */
export const BOT_LOCKED_FILES = [".mcp.json"];
/** (#101) The other files in a bot's folder that hold its bearer: no other bot reads them. */
export const BOT_SECRET_FILES = [".codex/config.toml", ".pi/mcp.json"];
/** (#78 review) In the folder a bot's or a project's session starts in: the folders held in place, so none can be renamed away. */
const OWN_HELD_DIRS = [".claude", ".codex", ".pi"];
/** The servers the gateway puts in a bot's `.mcp.json` (`writeMcpConfig`): while the switch is on, Claude starts only these. */
export const GATEWAY_MCP_SERVERS = ["bot", "executor"];

const SHELL_FILES = [
  ".bashrc",
  ".bash_profile",
  ".bash_login",
  ".bash_logout",
  ".profile",
  ".zshrc",
  ".zshenv",
  ".zprofile",
  ".zlogin",
];

/**
 * (#167) More start-up files in the home folder, read by a shell, git, a package manager, an editor or the desktop when you use them:
 * each can run a command of its own. Read-only in a bot's session and in one of a bot made from a project, where they exist; your own
 * sessions keep them as they were. One that doesn't exist yet can't be held by bubblewrap without making it: in a bot's session what it
 * makes at the top of the home folder never reaches yours (`homeStep`), and Claude's own sandbox holds the rest (`Edit` rules).
 */
const BOT_START_FILES = [
  ".zlogout",
  ".bash_aliases",
  ".gitconfig",
  ".npmrc",
  ".yarnrc",
  ".yarnrc.yml",
  ".bunfig.toml",
  ".vimrc",
  ".exrc",
  ".tmux.conf",
  ".inputrc",
  ".xprofile",
  ".xinitrc",
  ".xsessionrc",
  ".pam_environment",
  ".cargo/env",
  ".cargo/config",
  ".cargo/config.toml",
  ".rustup/settings.toml",
];

/**
 * (#167, #159) Folders read-only in the same sessions, where they exist. Places something runs from later: `~/.ssh` (a `config` with a
 * `ProxyCommand`, or an `rc`; its `known_hosts` stays writable), what a shell or an editor loads, and what the desktop starts (an app's
 * launcher, a session-bus service, a shell extension, a file manager's script). And the programs the version managers keep, which you
 * run by name: a bot runs them as they are, and installing another version there fails (its own global installs go to `BOT_TOOLS_DIR`).
 */
const BOT_LOCKED_DIRS = [
  ".ssh",
  ".bashrc.d",
  ".zshrc.d",
  ".oh-my-zsh",
  ".vim",
  ".emacs.d",
  ".local/share/applications",
  ".local/share/dbus-1",
  ".local/share/gnome-shell/extensions",
  ".local/share/nautilus",
  ".local/share/nautilus-python",
  ".local/share/kio",
  ".local/share/kservices5",
  ".local/share/kservices6",
  ".local/share/kwin",
  ".local/share/plasma",
  ".local/share/konsole",
  ".local/share/flatpak/overrides",
  ".local/share/flatpak/exports",
  ".local/share/nvim",
  ".nvm",
  ".fnm",
  ".local/share/fnm",
  ".volta/tools",
  ".local/share/mise",
  ".asdf",
  ".pyenv",
  ".rustup/toolchains",
  ".sdkman/bin",
  ".sdkman/candidates",
  ".sdkman/contrib",
  ".sdkman/etc",
  ".sdkman/ext",
  ".sdkman/libexec",
  ".sdkman/src",
  ".bun/install/global",
  ".local/share/uv/tools",
  ".local/share/uv/python",
  ".local/share/pipx",
  ".local/pipx",
  ".local/lib",
];
/** (#167) Of those, the ones a bot's session makes (empty, yours) when they aren't there yet, so a launcher or a bus service can't be planted. */
const BOT_MADE_DIRS = [".local/share/applications", ".local/share/dbus-1"];

/**
 * The paths the wrapper hides or locks, and the paths Claude's sandbox denies. Plain strings: the wrapper tests for
 * each one when it runs, so a file made later (the vault key of a fresh install) is still covered once it exists.
 */
export function isolationPlan(p: IsolationPaths): IsolationPlan {
  const secrets = p.secretsDir ?? path.dirname(p.vaultKeyFile);
  // KINBOT_HOME keeps its `.env` (the password, the webhook token) even when the vault key lives elsewhere.
  const secretDirs = [...new Set([secrets, p.kinbotHome])];
  const appDir = path.join(p.botsRoot, ".botapp");
  const claudeDir = p.claudeDir ?? path.join(p.home, ".claude");
  const configDir = p.configDir ?? path.join(p.home, ".config");
  // Every install's keys, always in `~/.config` (made read-only below with the tools' config folder): nothing in it can
  // be swapped from inside.
  const keysRoot = keysRootOf(p.home);
  const userdata = p.t3Userdata ?? path.join(p.home, ".t3", "userdata");
  const kinbotFiles = [
    p.vaultFile,
    p.vaultKeyFile,
    ...[
      // (#170) The old copies of the vault key and the tokens, kept equal to the keys' folder's while a rollback can start a
      // version that reads them, then deleted. Written in place, never renamed, so a session already running keeps them hidden.
      ".vault-key",
      ".bot-mcp-token",
      ".env",
      "t3-token",
      "executor-cloud-token",
      "transcription.json",
      "router.json", // (#125) a copy left beside the vault key by hand is hidden too (the real one is in the keys' folder, hidden whole)
      "voice-service.json", // (#75) The transcription service's sealed setup, the same
      "profiles.json",
      "personal-profile.json",
    ].flatMap((name) => secretDirs.map((dir) => path.join(dir, name))),
    ...(p.t3TokenFile ? [p.t3TokenFile] : []),
    // (#170) What is already in the keys' folder is hidden with it, whole.
  ].filter((file) => path.relative(keysRoot, file).startsWith("..") || path.isAbsolute(path.relative(keysRoot, file)));
  const hideFiles = [
    ...kinbotFiles,
    // T3's own credentials: `t3 auth session issue` reads them to mint a token with `providers:manage`, which is all
    // it takes to point T3 back at the real `claude`.
    ...["server-owner.sqlite", "server-owner.sqlite-wal", "server-owner.sqlite-shm", "server-owner.sqlite-journal"].map(
      (name) => path.join(userdata, name),
    ),
    // The user bus starts units outside the wrapper (`systemd-run --user`), so a bot that reaches it leaves.
    ...(p.runtimeDir ? [path.join(p.runtimeDir, "bus")] : []),
  ];
  const browsers = browserProfiles(p.home, configDir);
  const hideDirs = [
    ...browsers,
    ...["bot-secrets", "profiles"].flatMap((name) => secretDirs.map((dir) => path.join(dir, name))),
    path.join(appDir, "machines"),
    // The database copies an update takes: they hold everything the database does, and a bot has no use for them. `runtime/` is
    // read-only for it, so it can't write them; reading them is a thing it needn't do either.
    path.join(p.kinbotHome, "runtime", "backups"),
    // Whole, not file by file: the gateway renames new keys in and makes them while sessions run.
    keysRoot,
    // (#112) Kinbot's own ai-memory, its data and its root token. The bots reach their memory through the gateway's tools.
    path.join(p.kinbotHome, "memory"),
    path.join(p.kinbotHome, BOT_SESSIONS_DIR),
    // (#88) portless's state folder holds the CA's private key (a copy of it signs a certificate for any name the CA may sign)
    // and the routes of the proxy that serves kinbot.localhost: a bot that could rewrite those could answer for that name.
    path.join(p.home, ".portless"),
    path.join(userdata, "clerk"),
    path.join(userdata, "relay-clients"),
    ...(p.runtimeDir ? [path.join(p.runtimeDir, "systemd")] : []),
  ];
  // `secrets/files`, where `request_secret` leaves what the user typed, stays as it is in the owner's sessions (a bot's: `botKeepDirs`).
  const hideChildFiles = [path.join(userdata, "secrets")];
  const local = path.join(p.home, ".local");
  // Whole folders, not the files in them: a file that isn't there yet can't be made in a read-only folder, and a link
  // in it (`~/.config/fish` into a dotfiles repo) can't be swapped. The wrapper also locks what each link in these
  // folders points to.
  const readOnlyDirs = [
    path.join(p.kinbotHome, "bin"),
    path.join(p.kinbotHome, "runtime"),
    // (#120) The skills store's cache: the folder its worker starts in (a `bunfig.toml` there would run code outside the
    // sandbox), the audits and the commits it trusts, the copies it shows, and what it recorded for each bot. Only the gateway writes it.
    path.join(p.kinbotHome, "skills-cache"),
    userdata,
    // T3 runs this CLI (`T3CODE_CLI_PATH`) outside the wrapper.
    path.join(p.home, ".t3", "bin"),
    ...["hooks", "skills", "agents", "commands", "plugins"].map((name) => path.join(claudeDir, name)),
    // Shell and session start-up (fish, systemd user units, autostart, environment.d) and every other tool's config.
    ...new Set([configDir, path.dirname(path.dirname(keysRoot))]),
    // On PATH ahead of the system, and `~/.local/bin/claude` is a link into `~/.local/share/claude/versions`.
    path.join(local, "bin"),
    path.join(local, "share", "claude"),
    path.join(local, "share", "systemd"),
    // (#88) The copy of portless the proxy's service runs, at every login: a bot must not be able to change it.
    path.join(local, "share", "kinbot"),
    // Codex runs outside the wrapper and reads its config, hooks and AGENTS.md from here.
    path.join(p.home, ".codex"),
    // (#120) Codex, Pi and OpenCode read the owner's skills from here, and a skill is text the agent obeys. The skills store
    // installs into each bot's own folder, never here, so a bot has no reason to write to it.
    path.join(p.home, ".agents"),
  ];
  const readOnlyFiles = [
    path.join(p.kinbotHome, "bin", WRAPPER_NAME),
    // (#88) See READ_ONLY_PLACEHOLDERS.
    path.join(p.kinbotHome, "bunfig.toml"),
    path.join(claudeDir, "settings.json"),
    // Every Claude session the user starts reads it.
    path.join(claudeDir, "CLAUDE.md"),
    ...SHELL_FILES.map((name) => path.join(p.home, name)),
    path.join(p.home, ".ssh", "authorized_keys"),
    ...(p.runtime ? [p.runtime] : []),
  ];
  // The owner's sessions write the files they hand to T3 here (t3_attachment_prepare_upload). A bot's reads its own thread's (`botKeepDirs`).
  const writableDirs = [path.join(userdata, "attachments")];
  // The gateway makes these when it starts (the keys' folder too); the vault key is made on first use, so it isn't here.
  const required = [p.kinbotHome, secrets, p.botsRoot, appDir, keysRoot, userdata];
  const botHideDirs = p.ownerMemoryDirs ?? ownerMemoryDirs(p.home, {});
  const credentials = p.credentials ?? ownerCredentials(p.home, {});
  const botAgentDirs = p.runtimeDir ? [path.join(p.runtimeDir, "gnupg")] : [];
  const botHideFiles = ["statev2.sqlite", "state.sqlite"].flatMap((db) =>
    ["", "-wal", "-shm", "-journal"].map((suffix) => path.join(userdata, db + suffix)),
  );
  const botPrivateDirs = [
    ...["logs", "providers", "browser-artifacts"].map((name) => path.join(userdata, name)),
    path.join(p.home, ".codex"),
  ];
  const botEmptyDirs = [userdata, path.join(p.home, ".codex")];
  const botDataFiles = [
    ...["", "-wal", "-shm", "-journal"].map((suffix) => `kinbot.db${suffix}`),
    // What the rooms said, and what other bots asked the owner for.
    "rooms.json",
    "room-discussions.json",
    "helper-requests.json",
  ].map((name) => path.join(appDir, name));
  const botDataDirs = [path.join(p.kinbotHome, "logs"), path.join(appDir, "trash")];
  const botImportBackups = path.join(p.home, IMPORT_BACKUP_PREFIX);
  const botSessions = path.join(p.kinbotHome, BOT_SESSIONS_DIR);
  const botClaude = { dir: claudeDir, config: path.join(p.home, ".claude.json"), others: p.claudeAccounts ?? [] };
  const claudeState = claudeStatePaths(botClaude);
  const botTranscripts = path.join(claudeDir, "projects");
  const systemDir = p.containers?.systemDir ?? "/run";
  const containers: ContainerPaths = {
    runtimeDirs: p.runtimeDir ? [p.runtimeDir] : [],
    systemDir,
    dirs: CONTAINER_HOME_DIRS.map((name) => path.join(p.home, name)),
    sockets: p.containers?.sockets ?? [],
    allowed: path.join(p.kinbotHome, "bin", CONTAINER_BOTS_NAME),
    systemBus: path.join(systemDir, "dbus", "system_bus_socket"),
    x11Dir: p.containers?.x11Dir ?? "/tmp/.X11-unix",
  };
  const botLockedDirs = BOT_LOCKED_DIRS.map((dir) => path.join(p.home, dir));
  const botLockedFiles = BOT_START_FILES.map((file) => path.join(p.home, file));
  const botMadeDirs = BOT_MADE_DIRS.map((dir) => path.join(p.home, dir));
  const botPathDirs = p.pathDirs ?? HOME_PATH_DIRS.map((dir) => path.join(p.home, dir));
  // (#178, #306) For the Access tab: what of `.botapp` isn't there, everything but the memory the bots share.
  const appRest = [path.join(appDir, "*")];
  return {
    hideFiles,
    hideDirs,
    hideChildFiles,
    readOnlyFiles,
    readOnlyDirs,
    writableDirs,
    // (#102) Cursor reads ~/.cursor/mcp.json for every project, so a server a bot wrote there would start in the user's own Cursor.
    toolLockedFiles: [...claudeConfigPaths(botClaude), path.join(p.home, ".cursor", "mcp.json")],
    appDataDirs: [configDir],
    noSwappableLinks: [p.kinbotHome, keysRoot],
    noLinkFiles: [...new Set(kinbotFiles.map((file) => path.resolve(file)))],
    required,
    botsRoot: p.botsRoot,
    appDir,
    adoptedProjects: p.adoptedProjects ?? [],
    botHideDirs,
    botCredentialDirs: credentials.dirs,
    botCredentialFiles: credentials.files,
    botAgentDirs,
    botHideFiles,
    botPrivateDirs,
    botDataFiles,
    botDataDirs,
    botImportBackups,
    botEmptyDirs,
    botKeepDirs: [
      { dir: path.join(userdata, "attachments"), view: "attachments" },
      { dir: path.join(userdata, "secrets", "files"), view: "secrets" },
    ],
    botSessions,
    botClaude,
    botClaudeFiles: claudeFilePaths(botClaude),
    botAppFiles: p.sharedMemoryApart?.()
      ? []
      : ["shared-memory.md", "shared-memory.md.tombstones.json"].map((name) => path.join(appDir, name)),
    botTranscripts,
    userSettings: path.join(claudeDir, "settings.json"),
    botUserSettings: path.join(p.kinbotHome, "bin", BOT_SETTINGS_NAME),
    peopleSettings: path.join(p.kinbotHome, "bin", PEOPLE_SETTINGS_NAME),
    ownerConversations: path.join(p.kinbotHome, "bin", OWNER_CONVERSATIONS_NAME),
    memoryApart: path.join(p.kinbotHome, "bin", APART_NAME),
    ownSettings: path.join(p.kinbotHome, "bin", OWN_SETTINGS_NAME),
    botWorktrees: path.join(p.kinbotHome, "bin", BOT_WORKTREES_NAME),
    botWorktreeRoots: [path.join(path.dirname(userdata), "worktrees"), p.botsRoot],
    home: p.home,
    above: {
      home: p.home,
      own: [p.kinbotHome, path.join(path.dirname(userdata), "worktrees")],
      tops: [p.botsRoot, ...(p.adoptedProjects ?? []).map((dir) => path.dirname(dir))],
      claude: claudeOf([claudeDir, ...botClaude.others]),
    },
    containers,
    botLockedDirs,
    botLockedFiles,
    botMadeDirs,
    botPathDirs,
    ownerRepos: path.join(p.kinbotHome, "bin", OWNER_REPOS_NAME),
    hiddenGroups: hiddenGroups({
      home: p.home,
      userdata,
      browsers,
      botsRoot: p.botsRoot,
      runtimeDir: p.runtimeDir,
      files: [
        ...hideFiles,
        ...botHideFiles,
        ...botDataFiles,
        ...credentials.files,
        ...claudeState,
        ...appRest,
        `${botImportBackups}*`,
      ],
      dirs: [
        ...hideDirs,
        ...hideChildFiles,
        ...botHideDirs,
        ...botPrivateDirs,
        ...botDataDirs,
        ...botEmptyDirs,
        botTranscripts,
        ...credentials.dirs,
        ...botAgentDirs,
      ],
      ownerMemory: botHideDirs,
      credentials: [...credentials.dirs, ...credentials.files, ...botAgentDirs],
      data: [...botDataFiles, ...botDataDirs, botSessions, ...appRest, `${botImportBackups}*`],
      claudeState,
      transcripts: botTranscripts,
      containers: [
        ...new Set([
          ...[...containers.runtimeDirs, containers.systemDir].flatMap((dir) =>
            ["podman", "docker.sock"].map((name) => path.join(dir, name)),
          ),
          ...containers.dirs,
          ...containers.sockets,
        ]),
      ],
      desktop: [
        ...containers.runtimeDirs.flatMap((dir) =>
          DESKTOP_NAMES.filter((name) => name !== "bus").map((name) => path.join(dir, name)),
        ),
        containers.systemBus,
        path.join(containers.x11Dir, "X*"),
      ],
    }),
  };
}

const within = (root: string, file: string) => file === root || file.startsWith(root + path.sep);

/**
 * (#67) The paths a bot's session can't read, in the groups the Access tab names. A path goes to the first group that claims
 * it; one nothing claims is Kinbot's own (its keys, tokens and settings), which is most of them. The other bots' folders are one
 * pattern (`<botsRoot>/*`): the wrapper leaves only the session's own bot in `botsRoot`.
 */
function hiddenGroups({
  home,
  userdata,
  browsers,
  botsRoot,
  runtimeDir,
  files,
  dirs,
  ownerMemory,
  credentials,
  data,
  transcripts,
  claudeState,
  containers,
  desktop,
}: {
  home: string;
  transcripts: string;
  claudeState: string[];
  userdata: string;
  browsers: string[];
  botsRoot: string;
  runtimeDir?: string;
  files: string[];
  dirs: string[];
  ownerMemory: string[];
  credentials: string[];
  data: string[];
  containers: string[];
  desktop: string[];
}): HiddenGroup[] {
  const codex = path.join(home, ".codex");
  const groupOf = (file: string): HiddenGroupId => {
    if (credentials.includes(file)) return "credentials";
    if (data.includes(file)) return "kinbot-data";
    if (browsers.some((root) => within(root, file))) return "browsers";
    if (ownerMemory.some((root) => within(root, file))) return "owner-memory";
    if (within(codex, file) || within(transcripts, file) || claudeState.includes(file)) return "history";
    if (within(userdata, file)) return "t3-data";
    if (runtimeDir && within(runtimeDir, file)) return "session";
    return "kinbot-keys";
  };
  const groups = new Map<HiddenGroupId, string[]>();
  for (const file of new Set([...files, ...dirs])) {
    const id = groupOf(file);
    groups.set(id, [...(groups.get(id) ?? []), file]);
  }
  // a bot's session sees none of the other bots' folders (the wrapper makes `botsRoot` an empty folder and puts back its own
  // and `.botapp`), not just their tokens and Git history.
  groups.set("other-bots", [path.join(botsRoot, "*")]);
  groups.set("containers", containers);
  // (#168) Kept, with the containers, by a bot the owner allowed those.
  groups.set("desktop", desktop);
  const ORDER: HiddenGroupId[] = [
    "kinbot-keys",
    "t3-data",
    "other-bots",
    "kinbot-data",
    "browsers",
    "credentials",
    "history",
    "owner-memory",
    "session",
    "desktop",
    "containers",
  ];
  return ORDER.flatMap((id): HiddenGroup[] =>
    groups.has(id)
      ? [{ id, paths: groups.get(id)!, ...(id === "other-bots" ? { botFolderOnly: true as const } : {}) }]
      : [],
  );
}

const isInside = (parent: string, child: string) => child.startsWith(parent + path.sep);

/**
 * (#116) a folder the wrapper may count as a bot's worktree. The list is the switch between the owner's
 * session and a bot's: a bot that had `$HOME` put on it (a `gitdir` it wrote in its `.git/worktrees`) would have every session of
 * the owner's run as a bot's, their memory and hooks gone. So only a folder inside `botWorktreeRoots`, never one of them, and never
 * one that holds the home folder, the bots' folder or a project a bot was made from. Paths resolved through their links.
 */
export function botWorktreeAllowed(plan: IsolationPlan, dir: string): boolean {
  if (!path.isAbsolute(dir) || /[\r\n]/.test(dir)) return false;
  const at = canonicalPath(dir);
  if (!plan.botWorktreeRoots.some((root) => isInside(canonicalPath(root), at))) return false;
  const held = [plan.home, plan.botsRoot, ...plan.adoptedProjects].map((folder) => canonicalPath(folder));
  return !held.some((folder) => folder === at || isInside(at, folder));
}

/**
 * (#116) Writes the worktrees of the bots' repositories the gateway knows of for the wrapper (`BOT_WORKTREES_NAME`),
 * resolved, one a line: the worktree, a tab, and the bot's folder (#101 review: so a session there keeps its own bot's files and
 * not its siblings'). A path with a tab or a line break in it is left out (the wrapper reads lines), and so is a worktree
 * `botWorktreeAllowed` refuses or a bot's folder that isn't one in the bots' folder: one from an older list too. A worktree of a project
 * a bot was made from is marked as that (#166), so a session there is treated as one in the project.
 */
const listable = (dir: string) => path.isAbsolute(dir) && !/[\t\r\n]/.test(dir);
export async function writeBotWorktrees(plan: IsolationPlan, worktrees: Map<string, string>): Promise<string[]> {
  const projects = real(plan.adoptedProjects);
  const lines = [...worktrees]
    .map(([worktree, bot]) => [canonicalPath(worktree), canonicalPath(bot)] as const)
    .flatMap(([worktree, bot]) => {
      if (!listable(worktree) || !botWorktreeAllowed(plan, worktree)) return [];
      if (projects.includes(bot)) return [`${worktree}\t${PROJECT_WORKTREE}`];
      return listable(bot) && path.dirname(bot) === canonicalPath(plan.botsRoot) ? [`${worktree}\t${bot}`] : [];
    });
  const sorted = [...new Set(lines)].toSorted();
  await fs.mkdir(path.dirname(plan.botWorktrees), { recursive: true });
  await replaceFile(plan.botWorktrees, sorted.map((line) => line + "\n").join(""), 0o644);
  return sorted;
}

/**
 * The usual browser profile folders: Kinbot's session cookie (and every other site's) is in them while the browser is
 * signed in. Native, Flatpak and Snap installs. Any other Chromium or Electron app in `~/.config` loses its cookies and
 * site storage too (`APP_PROFILE_STORES`); a Firefox-style browser not named here, or a profile kept elsewhere, stays
 * readable.
 */
function browserProfiles(home: string, configDir: string): string[] {
  return [
    ...[".mozilla", ".librewolf", ".waterfox", ".floorp", ".zen"].map((name) => path.join(home, name)),
    ...[
      "google-chrome",
      "google-chrome-beta",
      "google-chrome-unstable",
      "chromium",
      "BraveSoftware",
      "microsoft-edge",
      "microsoft-edge-beta",
      "microsoft-edge-dev",
      "vivaldi",
      "opera",
      "thorium",
      "net.imput.helium",
    ].map((name) => path.join(configDir, name)),
    ...[
      "org.mozilla.firefox",
      "io.gitlab.librewolf-community",
      "one.ablaze.floorp",
      "app.zen_browser.zen",
      "com.google.Chrome",
      "org.chromium.Chromium",
      "io.github.ungoogled_software.ungoogled_chromium",
      "com.brave.Browser",
      "com.microsoft.Edge",
      "com.vivaldi.Vivaldi",
      "com.opera.Opera",
    ].map((id) => path.join(home, ".var", "app", id)),
    ...["firefox", "chromium", "brave"].map((name) => path.join(home, "snap", name)),
  ];
}

/**
 * (#168) Writes the folders of the bots the owner lets use Podman and Docker, for the wrapper to read when a session starts. A bot's
 * own folder in the bots' one, or the folder of a project a bot was made from; anything else is left out.
 */
export async function writeContainerBots(plan: IsolationPlan, folders: readonly string[]): Promise<string[]> {
  const projects = real(plan.adoptedProjects);
  const bots = canonicalPath(plan.botsRoot);
  const lines = real([...folders]).filter(
    (dir) => listable(dir) && (path.dirname(dir) === bots || projects.includes(dir)),
  );
  const sorted = [...new Set(lines)].toSorted();
  await fs.mkdir(path.dirname(plan.containers.allowed), { recursive: true });
  await replaceFile(plan.containers.allowed, sorted.map((line) => line + "\n").join(""), 0o644);
  return sorted;
}

/**
 * (#167) Writes your T3 projects' folders for the wrapper (`OWNER_REPOS_NAME`), resolved, one a line. A bot's own folder in the bots'
 * one is left out (the wrapper empties that folder for a bot's session), and so is one that holds the home folder or the bots' one.
 */
export async function writeOwnerRepos(plan: IsolationPlan, folders: readonly string[]): Promise<string[]> {
  const bots = canonicalPath(plan.botsRoot);
  const held = [canonicalPath(plan.home), bots];
  const lines = real([...folders]).filter(
    (dir) =>
      listable(dir) &&
      dir !== path.parse(dir).root &&
      !within(bots, dir) &&
      !held.some((folder) => folder === dir || isInside(dir, folder)),
  );
  const sorted = [...new Set(lines)].toSorted();
  await fs.mkdir(path.dirname(plan.ownerRepos), { recursive: true });
  await replaceFile(plan.ownerRepos, sorted.map((line) => line + "\n").join(""), 0o644);
  return sorted;
}

// ---- the wrapper ----------------------------------------------------------------------------------------------

/** What marks an app folder as a Chromium or Electron profile: its `Local State`, or its cookie store. */
const APP_PROFILE_MARKS = ["Local State", "Cookies", "Network/Cookies", "Partitions"];
/** In such a folder, what holds cookies and sites' stored tokens: files read as empty, folders as empty folders. */
export const APP_PROFILE_STORES = {
  files: ["Cookies", "Cookies-journal"],
  dirs: ["Network", "Partitions", "Local Storage", "Session Storage", "IndexedDB", "Default", "Profile *"],
};

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * The path with every link in it resolved; a part that isn't there yet is kept as written. (#78 second review) As the system resolves it
 * (`realpath(3)`, what `readlink -f` gives): on a Mac each name comes back in the case and Unicode form it has on disk, which the profile's
 * rules and the wrapper's checks compare with.
 */
export function canonicalPath(file: string): string {
  const rest: string[] = [];
  let dir = path.resolve(file);
  for (;;) {
    try {
      return path.join(realpathSync.native(dir), ...rest.toReversed());
    } catch {
      if (dir === path.dirname(dir)) return path.resolve(file);
      rest.push(path.basename(dir));
      dir = path.dirname(dir);
    }
  }
}

const real = (list: string[]) => list.map(canonicalPath);

/** Every name in a folder, for a shell `for`: `.[!.]*` alone misses `..x`, so `..?*` takes those. */
const every = (dir: string) => `"${dir}"/* "${dir}"/.[!.]* "${dir}"/..?*`;

const canWrite = (dir: string) => {
  try {
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * The folders above `targets` that something could rename: those whose own folder is writable. The wrapper binds each
 * onto itself, which makes it a mount point inside the sandbox, and a mount point can't be renamed (EBUSY). Without
 * that, `mv .botapp .botapp.old` moves the hidden file out from under its mount. Shallowest first: a bind covers what
 * was mounted below it before, so the parents go in before anything inside them.
 */
export function parentsToPin(targets: string[], writable: (dir: string) => boolean = canWrite): string[] {
  const found = new Set<string>();
  for (const target of targets)
    for (let dir = path.dirname(target); dir !== path.dirname(dir); dir = path.dirname(dir))
      if (writable(path.dirname(dir))) found.add(dir);
  return [...found].toSorted((a, b) => a.split(path.sep).length - b.split(path.sep).length || a.localeCompare(b));
}

/**
 * (#166) The shell that hides one place of the owner's credentials (`word`, a shell word): a folder, or a file (a folder's name may
 * hold a file too). What runs first mounts last: the SSH socket of gpg-agent back in, then what the links in the folder lead to (a
 * dotfiles repository keeps its own copy at its own path), then the folder. `holds`, `spare` and `keep` are the wrapper's own
 * functions. `refuse`: a folder that can't be hidden stops the session; without it, it is left alone.
 */
const hideCredential = (word: string, refuse = true) =>
  `p=$(readlink -f -- ${word}) || p=; if [ -f "$p" ]; then spare "$p" || { keep "$p"; set -- --dev-bind /dev/null "$p" "$@"; }; elif [ -d "$p" ]; then ` +
  (refuse
    ? `holds "$p" && fail "$p can't be hidden from a bot: your home folder, the bots' folder or this session's is inside it. Move it, or turn off bot isolation in Settings."; `
    : "") +
  `spare "$p" || { keep "$p"; for f in "$p"/S.gpg-agent.ssh "\${SSH_AUTH_SOCK:-}"; do [ -S "$f" ] && ct=$(readlink -f -- "$f") && case "$ct" in "$p"/S.gpg-agent.ssh | "$p"/*/S.gpg-agent.ssh) set -- --bind "$ct" "$ct" "$@" ;; esac; done; ` +
  `for f in ${every("$p")} "$p"/*/*; do [ -L "$f" ] && ct=$(readlink -f -- "$f") && [ -O "$ct" ] && [ "\${ct##*/}" != S.gpg-agent.ssh ] && ! spare "$ct" || continue; keep "$ct"; if [ -d "$ct" ]; then set -- --tmpfs "$ct" "$@"; else set -- --dev-bind /dev/null "$ct" "$@"; fi; done; set -- --tmpfs "$p" "$@"; }; fi;`;
/** A variable's path, which may start with `~/`. */
const hideFile = (word: string) =>
  `f=${word}; case "$f" in "~/"*) f=$HOME/\${f#"~/"} ;; esac; [ -d "$f" ] || { ${hideCredential('"$f"')} };`;

/** What the wrapper runs between T3 and a bot's session: Kinbot's runtime, the relay, what it reads, and where a pipe can be made. */
export type T3Relay = { runtime: string; script: string; info: string; dir: string };

/**
 * T3 hands a session its own tools, with a bearer that reaches every thread, on the session's stdin. In a bot's session (`k`) that
 * stdin goes through the relay, which runs out here and gives the session Kinbot's address instead. It is a named pipe, removed once
 * open, so `bwrap` is still what T3 launched (its process id, exit code and signals). Without the relay (Kinbot's runtime gone, or not starting), `sed`
 * empties every bearer in that message: the session starts all the same, without the tools. `--mcp-config`, which T3 doesn't pass
 * today, would show a bearer on the command line, so it is dropped. The relay runs with nothing of the session's: not its folder (Bun
 * runs a `bunfig.toml` it finds where it starts), its variables or its `HOME`.
 */
export const relayStep = (
  { runtime, script, info, dir }: T3Relay,
  attachments: string,
  { timeout = "timeout", mark = 'set -- --setenv KINBOT_T3_TOOLS 1 "$@"' }: { timeout?: string; mark?: string } = {},
) => `if [ -n "$k" ]; then
  c=$#; j=; s=
  while [ "$c" -gt 0 ]; do
    a=$1; shift; c=$((c - 1))
    if [ -n "$s" ]; then s=; continue; fi
    case "$a" in --mcp-config) s=1; continue ;; --mcp-config=*) continue ;; --input-format | --input-format=stream-json) j=1 ;; esac
    set -- "$@" "$a"
  done
  if [ -n "$j" ]; then
    f=$(mktemp -d ${quote(path.join(dir, "t3-relay.XXXXXX"))}) && mkfifo -m 600 "$f/in" || fail "a pipe for T3's tools couldn't be made."
    exec 3<&0
    if ( cd / && exec ${timeout} 5 env -i HOME=/nonexistent PATH=/usr/bin:/bin ${quote(runtime)} ${quote(script)} --check ) </dev/null >/dev/null 2>&1 3<&-; then
      ( cd / && exec env -i HOME=/nonexistent PATH=/usr/bin:/bin ${quote(runtime)} ${quote(script)} ${quote(info)} "$w" "\${T3CODE_THREAD_ID:-}" ${quote(attachments)} "\${V:-}" "\${rk:-}" ) <&3 >"$f/in" 2>/dev/null 3<&- &
      ${mark}
    else
      sed -u '/mcp_set_servers/s/"\\([Aa]uthorization\\)":"[^"]*"/"\\1":""/g' <&3 >"$f/in" 2>/dev/null 3<&- &
    fi
    exec 0<"$f/in" 3<&-
    rm -rf -- "$f"
  fi
fi`;

/**
 * (#168) The shell that hides the container sockets in the runtime folders. `full` (`$S`): the folder is an empty one with everything
 * put back but what `CONTAINER_NAMES` names, so a socket made, or made again, while the session runs isn't there either. `simple`: only
 * what is there now is covered. `probe` (the wrapper's own function) runs it alone first, so one that can't be done here is dropped
 * rather than stop a session. The user's folder only when it is the user's and holds nothing a session lives in; the system's only
 * when the user could use a socket there (it is theirs to write, or a group says so).
 */
const CONTAINER_CASE = [...CONTAINER_NAMES, ...DESKTOP_NAMES].join("|");
// The SSH agent's socket goes back where it was, after what covers it (`DESKTOP_NAMES`: `gcr/ssh`, `keyring/ssh`).
const sshAgentBack = `[ -n "\${SSH_AUTH_SOCK:-}" ] && xs=$(readlink -f -- "$SSH_AUTH_SOCK") && [ -S "$xs" ] && case "$xs" in "$r"/?*) set -- --dev-bind-try "$xs" "$xs" "$@" ;; esac; `;
const hideInFolder = (perms: string) =>
  sshAgentBack +
  `if [ "$S" = full ]; then for f in ${every("$r")}; do case "\${f##*/}" in ${CONTAINER_CASE}) continue ;; esac; ` +
  `if [ -L "$f" ]; then set -- --symlink "$(readlink -- "$f")" "$f" "$@"; elif [ -e "$f" ]; then set -- --dev-bind-try "$f" "$f" "$@"; fi; done; ` +
  `set -- --perms ${perms} --tmpfs "$r" "$@"; `;
const hideRuntimeSockets = (c: ContainerPaths) =>
  `D=$N; for r in ${c.runtimeDirs.map(quote).join(" ")} "\${XDG_RUNTIME_DIR:-}" ${quote(c.systemDir)}/user/"$(id -u)"; do r=$(readlink -f -- "$r") && [ -d "$r" ] && [ -O "$r" ] && [ "$r" != ${quote(canonicalPath(c.systemDir))} ] && ! holds "$r" || continue; case "$D" in *"$N$r$N"*) continue ;; esac; D=$D$r$N; ` +
  hideInFolder("0700") +
  `else [ -e "$r/podman" ] || mkdir -m 700 -- "$r/podman" 2>/dev/null; for f in ${every("$r")}; do case "\${f##*/}" in ${CONTAINER_CASE}) if [ -L "$f" ]; then :; elif [ -d "$f" ]; then set -- --tmpfs "$f" "$@"; elif [ -e "$f" ]; then set -- --dev-bind /dev/null "$f" "$@"; fi ;; esac; done; fi; done`;
const hideSystemSockets = (c: ContainerPaths) =>
  `r=$(readlink -f -- ${quote(c.systemDir)}) && [ -d "$r" ] && { [ -w "$r/docker.sock" ] || [ -w "$r/podman/podman.sock" ] || case " $(id -nG) " in *" docker "* | *" podman "*) true ;; *) false ;; esac; } && { ` +
  hideInFolder("0755") +
  `else for f in "$r/docker.sock" "$r/podman/podman.sock"; do [ -w "$f" ] && set -- --dev-bind /dev/null "$f" "$@"; done; fi; }`;

/**
 * (#168) With the container sockets, the desktop's doors outside the user's runtime folder: the system bus (where `DBUS_SYSTEM_BUS_ADDRESS`
 * says, and the usual place), the X server of the session's `DISPLAY` and the key X clients sign in with (`XAUTHORITY`, else
 * `~/.Xauthority`); and the variables that point at them, so a client looks nowhere else. Another X display, such as a virtual screen the
 * owner set up for the bots (Settings › Computer), stays: it is never the session's `DISPLAY`, and doesn't take the owner's key.
 */
const hideDesktop = (c: ContainerPaths) =>
  `for f in "\${DBUS_SYSTEM_BUS_ADDRESS:-}" ${quote(`unix:path=${c.systemBus}`)}; do case "$f" in unix:path=/*) f=\${f#unix:path=}; f=\${f%%,*}; f=$(readlink -f -- "$f") && [ -S "$f" ] && set -- --dev-bind /dev/null "$f" "$@" ;; esac; done; ` +
  `case "\${DISPLAY:-}" in :[0-9]* | unix:[0-9]*) xn=\${DISPLAY#*:}; xn=\${xn%%.*}; f=$(readlink -f -- ${quote(c.x11Dir)}/X"$xn") && [ -S "$f" ] && set -- --dev-bind /dev/null "$f" "$@" ;; esac; ` +
  `f=$(readlink -f -- "\${XAUTHORITY:-$HOME/.Xauthority}") && [ -f "$f" ] && ! holds "$f" && set -- --dev-bind /dev/null "$f" "$@"; ` +
  `set -- --unsetenv DISPLAY --unsetenv WAYLAND_DISPLAY --unsetenv XAUTHORITY --unsetenv DBUS_SESSION_BUS_ADDRESS --unsetenv PULSE_SERVER "$@"`;

/**
 * (#167) The entries at the top of the home folder (`$xh`) that a step already in `$@` mounts over whole (bound, held, hidden or emptied),
 * into `mm` (its own names: `ma`, `ms`, `md`): `homeStep` leaves them to it, since each mount makes the next ones slower (bubblewrap reads every mount for each).
 */
const laterTop = `mm=; ms=0; md=; for ma in "$@"; do if [ "$ms" -gt 0 ]; then ms=$((ms - 1)); [ "$ms" -eq 0 ] && [ -n "$md" ] && case "$ma" in "$xh"/*) case "\${ma#"$xh"/}" in */* | "") ;; *) mm=$mm$ma$N ;; esac ;; esac; continue; fi; case "$ma" in --bind | --ro-bind | --dev-bind | --symlink) ms=2; md=1 ;; --tmpfs) ms=1; md=1 ;; --setenv | --bind-try | --ro-bind-try | --dev-bind-try | --file | --bind-data | --ro-bind-data | --chmod) ms=2; md= ;; --unsetenv | --perms | --remount-ro | --dir | --proc | --dev) ms=1; md= ;; esac; done;`;

/**
 * (#167) In a bot's session the home folder is an empty one with everything in it put back: a file it makes at the top of your home
 * (a `~/.zlogin`, a `~/.xinitrc`, any start-up file that doesn't exist yet) stays in the session and is gone with it, and none is ever
 * made in your home to hold it. The files that are there go back read-only, and so do the folders programs look for on the way up
 * (`homeHeld`). `probe` tries it first, with the container sockets; where it can't be done, the session starts without
 * it and says so. What it puts back goes in with one `set --` (a few hundred one at a time would copy `$@` each time).
 */
const homeStep = (home: string) =>
  `xh=$(readlink -f -- ${quote(home)}) && [ -d "$xh" ] && [ "$xh" != / ] && [ -O "$xh" ] && { ${laterTop} xe=; for f in ${every("$xh")}; do case "$N$mm" in *"$N$f$N"*) continue ;; esac; if [ -L "$f" ]; then set -- --symlink "$(readlink -- "$f")" "$f" "$@"; elif [ -e "$f" ]; then case "$f" in *"$N"*) set -- --ro-bind-try "$f" "$f" "$@" ;; *) if ${homeHeld}; then xe=$xe--ro-bind-try$N$f$N$f$N; else xe=$xe--dev-bind-try$N$f$N$f$N; fi ;; esac; fi; done; set -f; IFS=$N; set -- $xe "$@"; unset IFS; set +f; set -- --tmpfs "$xh" "$@"; }`;

/**
 * (#78 second review) The session's own `.claude`, `.codex` and `.pi` (`yh`, from `ownHold`), each bound to itself to hold it in place.
 * Bubblewrap binds from the real filesystem, so a bind undoes every mount at or under its path that went in before it: put last, it
 * opened again what is read-only or hidden in that folder (a project adopted as the whole home folder held `~/.claude` and `~/.codex`,
 * and the session wrote their settings, hooks and plugins). Each goes in right after the last mount that covers it from above (a folder
 * bound again, the bot's own), or first when none does, so every mount at or under it still goes on top. When that last mount is
 * read-only or hides the folder (a `--tmpfs`, a link), the folder is held already, or isn't the real one: nothing is added. `--` ends
 * bubblewrap's options. A flag it doesn't know stops it all (no hold rather than a wrong one). Its own names start with `y`.
 */
const holdStep = `if [ -n "$yh" ]; then
  ym=0; set -f; IFS=$N; for yf in $yh; do ym=$((ym + 1)); eval "yf$ym=\\$yf; yp$ym=0; yr$ym="; done; unset IFS; set +f
  yx=0; ys=0; yt=; for ya in "$@"; do
    yx=$((yx + 1))
    if [ "$ys" -gt 0 ]; then
      ys=$((ys - 1)); [ "$ys" -eq 0 ] && [ "$yt" != - ] || continue
      yj=0; while [ "$yj" -lt "$ym" ]; do yj=$((yj + 1)); eval "yf=\\$yf$yj"; case "$yf" in "$ya"/?*) eval "yp$yj=$yx; yr$yj=$yt" ;; esac; done
      continue
    fi
    case "$ya" in
      --) break ;;
      --bind | --dev-bind | --bind-try | --dev-bind-try) ys=2; yt=w ;;
      --ro-bind | --ro-bind-try | --symlink | --file | --bind-data | --ro-bind-data) ys=2; yt=r ;;
      --tmpfs | --proc | --dev | --mqueue) ys=1; yt=r ;;
      --setenv | --chmod) ys=2; yt=- ;;
      --unsetenv | --perms | --remount-ro | --dir) ys=1; yt=- ;;
      *) echo "kinbot-claude: $ya is new to this wrapper, so .claude, .codex and .pi aren't held in place in this session." >&2; ym=0; break ;;
    esac
  done
  yc='set --'; yx=0
  while :; do
    yj=0; while [ "$yj" -lt "$ym" ]; do yj=$((yj + 1)); eval "yq=\\$yp$yj; yt=\\$yr$yj"; [ "$yq" = "$yx" ] && [ "$yt" != r ] && yc="$yc --bind \\"\\$yf$yj\\" \\"\\$yf$yj\\""; done
    [ "$yx" -lt $# ] || break
    yx=$((yx + 1)); yc="$yc \\"\\\${$yx}\\""
  done
  eval "$yc"
fi`;

/** (#159) Over this many links in one PATH folder, the one folder they all lead into is locked instead (or none, and it says so). */
const PATH_LINKS_MAX = 200;

/** (#159) In `pathStep`: whether `$pa` is in the home folder, holds nothing a session lives in, and isn't locked already. */
const lockable = `case "$pa/" in "$H"/?*) true ;; *) false ;; esac && ! holds "$pa" && ! covered "$pa"`;

/**
 * (#159) The PATH folders in the home folder (the session's PATH and `botPathDirs`, all resolved by one `resolve`), read-only: your
 * shell runs what is there when you type a name. Its `store` (pnpm's, in its PATH folder) stays writable; the rest of what is in it
 * (pnpm's global packages, a dotnet tool's files) is a program too. What a link in one leads to is read-only, as in `~/.local/bin`, when
 * it is in the home folder: once, and not when something already locked holds it (`covered`, `XC`); the links of every folder are
 * resolved together. A folder with more than `PATH_LINKS_MAX` (Homebrew's `bin`) is resolved alone, and the one folder all of them in the
 * home folder lead into is locked (its `Cellar`), or, when that would be the home folder, none, and the session says so: one bind, and
 * no test for each link. A folder already read-only,
 * inside one locked here or by `lockStep`, or one that holds the home folder, the bots' folder or the session's, is left alone. Its own
 * names: `pp`, `pq`, `pl`, `pb`, `pa`, `pk`, `px`, `pn`, `pc`.
 */
const pathStep = (dirs: string[], readOnly: string[]) =>
  `${readOnly.map((dir) => `XC=$XC${quote(dir)}$N;`).join(" ")} pp=; set -f; IFS=:; for pa in \${PATH:-}; do case "$pa" in /?*) pp=$pp$pa$N ;; esac; done; IFS=$N; for pa in ${dirs.map(quote).join(" ")}; do pp=$pp$pa$N; done; ` +
  `pp=$(printf %s "$pp" | resolve | LC_ALL=C sort -u); pq=; pl=; ` +
  `for px in $pp; do pa=$px; [ -d "$pa" ] && [ -O "$pa" ] && ${lockable} || continue; case "$pa/" in "$d"/* | "$w"/*) continue ;; esac; XC=$XC$pa$N; pq=$pq$pa$N; ` +
  `pk=0; pb=; set +f; for f in ${every("$pa")}; do [ -L "$f" ] && pk=$((pk + 1)) && pb=$pb$f$N; done; set -f; [ "$pk" -gt ${PATH_LINKS_MAX} ] || { pl=$pl$pb; continue; }; ` +
  `pb=$(printf %s "$pb" | resolve | LC_ALL=C sort -u); pn=0; pc=; for pa in $pb; do case "$pa/" in "$H"/?*) ;; *) continue ;; esac; pn=$((pn + 1)); if [ -z "$pc" ]; then pc=\${pa%/*}; else while [ -n "$pc" ]; do case "$pa/" in "$pc"/*) break ;; esac; pc=\${pc%/*}; done; fi; done; ` +
  `[ "$pn" -gt 0 ] || continue; pa=$pc; if [ -n "$pa" ] && ${lockable}; then XC=$XC$pa$N; set -- --ro-bind "$pa" "$pa" "$@"; else echo "kinbot-claude: $pn programs in $px lead elsewhere in your home folder; what they lead to stays writable in this session." >&2; fi; done; ` +
  `pl=$(printf %s "$pl" | resolve | LC_ALL=C sort -u); for pa in $pl; do [ -e "$pa" ] && ${lockable} && set -- --ro-bind "$pa" "$pa" "$@"; done; ` +
  `for pa in $pq; do f=$pa/store; [ -d "$f" ] && [ ! -L "$f" ] && set -- --bind "$f" "$f" "$@"; set -- --ro-bind "$pa" "$pa" "$@"; done; unset IFS; set +f`;

/**
 * (#279) The bot's own repository, in its session (`o`) and in a worktree's: its settings and hooks are read-only, and `.git` is held in place
 * (`yh`), or it could be renamed away and made again. A folder for the hooks is made where there is none, as `toolsStep` makes its own. So is
 * the `.git` file of the worktree the session starts in, which says whose it is, and what leads each worktree outside the bot's folder (T3's)
 * to its settings; the bot's own worktrees it must be able to remove. What bubblewrap can't hold is a name that isn't there yet
 * (docs/design/ISOLATION.md).
 */
const ownRepoLock =
  `rg=$o/.git; if [ -n "$o" ] && [ -d "$rg" ] && [ ! -L "$rg" ]; then case "$rg" in *"$N"*) ;; *) yh=$yh$rg$N ;; esac; ` +
  `[ -e "$rg/hooks" ] || [ -L "$rg/hooks" ] || "$BWRAP" --die-with-parent --ro-bind / / --bind "$o" "$o" -- mkdir -- "$rg/hooks" 2>/dev/null; ` +
  `[ -d "$rg/hooks" ] && [ ! -L "$rg/hooks" ] && set -- --ro-bind "$rg/hooks" "$rg/hooks" "$@"; ` +
  `for f in "$rg/config" "$rg/config.worktree"; do [ -f "$f" ] && [ ! -L "$f" ] && set -- --ro-bind "$f" "$f" "$@"; done; ` +
  `for f in "$rg"/worktrees/*/commondir; do [ -f "$f" ] && [ ! -L "$f" ] && rt= && { IFS= read -r rt < "\${f%/*}/gitdir" || :; } 2>/dev/null && case "$rt" in "$o"/*) ;; /*) [ -e "$rt" ] && set -- --ro-bind "$f" "$f" "$@" ;; esac; done; fi;`;

/**
 * (#159) A bot's own global installs, now that the PATH folders of your home and the version managers' programs are read-only for it:
 * they go to `BOT_TOOLS_DIR` in its folder (a project's, for a bot made from one), whose `bin` comes first on its PATH. Made here, as you,
 * only where nothing on the way is a link. Only where it changes nothing else: npm's prefix not with nvm (which turns itself off then, and
 * the bot would lose `node`); pnpm's home never (its store is there: a project's `node_modules` would no longer match it). There a
 * global install fails, as it does in a version manager's folder. (#78 second review) The `mkdir` runs in a bubblewrap where only the
 * session's folder is writable, as on a Mac: a link swapped in between the tests and the `mkdir` makes nothing elsewhere. In a
 * conversation with people (`R`) they go to `PEOPLE_DIR`, and the owner's are only read, after them. Its own names: `td`, `tb`, `tt`, `to`.
 */
const toolsStep = () =>
  `td=; if [ -n "$k" ]; then td=$o; elif [ -n "$xj" ]; then td=$xj; fi; tb=$td/${path.dirname(BOT_TOOLS_DIR)}; to=; [ -n "$R" ] && { to=$td/${BOT_TOOLS_DIR}/bin; tb=$td/${PEOPLE_DIR}; }; tt=$tb/${path.basename(BOT_TOOLS_DIR)}; ` +
  `[ -n "$td" ] && [ -d "$tb" ] && [ ! -L "$tb" ] && [ ! -L "$tt" ] && [ ! -L "$tt/bin" ] && "$BWRAP" --die-with-parent --ro-bind / / --bind "$td" "$td" --setenv PATH /usr/bin:/bin -- mkdir -p -m 700 -- "$tt/bin" 2>/dev/null && [ -d "$tt/bin" ] && [ ! -L "$tt/bin" ] && { ` +
  `{ [ -n "\${NVM_DIR:-}" ] || [ -e "$H/.nvm/nvm.sh" ] || [ -e "\${XDG_CONFIG_HOME:-$H/.config}/nvm/nvm.sh" ]; } || set -- --setenv NPM_CONFIG_PREFIX "$tt" "$@"; ` +
  `set -- --setenv BUN_INSTALL_BIN "$tt/bin" --setenv BUN_INSTALL_GLOBAL_DIR "$tt/bun" --setenv CARGO_INSTALL_ROOT "$tt" --setenv GOBIN "$tt/bin" --setenv DENO_INSTALL_ROOT "$tt" --setenv UV_TOOL_DIR "$tt/uv" --setenv UV_TOOL_BIN_DIR "$tt/bin" --setenv PIPX_HOME "$tt/pipx" --setenv PIPX_BIN_DIR "$tt/bin" --setenv PIPX_MAN_DIR "$tt/man" --setenv PATH "$tt/bin:\${to:+$to:}\${PATH:-/usr/bin:/bin}" "$@"; };`;

/**
 * (#167) In a bot's session and one of a bot made from a project: `botMadeDirs` made (empty, yours) where they aren't there, then
 * `botLockedDirs` and `botLockedFiles` read-only where they are (`~/.ssh` keeps its `known_hosts` writable, so ssh can still learn a
 * host), each folder added to `XC` for `pathStep`. And the `.git` of each of your T3 projects it doesn't start in (`OWNER_REPOS_NAME`,
 * resolved by the gateway): a hook, or a `core.fsmonitor` or `core.hooksPath` in its config, would run when you commit there. A worktree of
 * the project counts as the project (`xw`, the folder its `.git` leads to, from `inBot`). A process only for a path that is a link. Its
 * own names: `kr`, `kg`.
 */
const lockStep = (list: string, dirs: string[], files: string[], made: string[]) =>
  made
    .map(
      (dir) =>
        `[ -e ${quote(dir)} ] || [ -L ${quote(dir)} ] || { [ -d ${quote(path.dirname(dir))} ] && [ ! -L ${quote(path.dirname(dir))} ] && mkdir -m 700 -- ${quote(dir)} 2>/dev/null; };`,
    )
    .join(" ") +
  ` XC=; for kr in ${dirs.map(quote).join(" ")}; do [ -L "$kr" ] && { kr=$(readlink -f -- "$kr") || continue; }; [ -d "$kr" ] && ! holds "$kr" || continue; XC=$XC$kr$N; [ -f "$kr/known_hosts" ] && [ ! -L "$kr/known_hosts" ] && set -- --bind "$kr/known_hosts" "$kr/known_hosts" "$@"; set -- --ro-bind "$kr" "$kr" "$@"; done; ` +
  `set -f; IFS=$N; for kr in ${files.map(quote).join(" ")}; do [ -L "$kr" ] && { kr=$(readlink -f -- "$kr") || continue; }; [ -f "$kr" ] && ! holds "$kr" && ! covered "$kr" && set -- --ro-bind "$kr" "$kr" "$@"; done; unset IFS; set +f; ` +
  `[ -f ${quote(list)} ] && while IFS= read -r kr || [ -n "$kr" ]; do case "$kr" in /?*) ;; *) continue ;; esac; [ -L "$kr" ] && { kr=$(readlink -f -- "$kr") || continue; }; kg=$kr/.git; [ -d "$kg" ] && [ ! -L "$kg" ] && ! holds "$kr" || continue; case "$xw/" in "$kg"/*) continue ;; esac; set -- --ro-bind "$kg" "$kg" "$@"; done < ${quote(list)};`;

/**
 * (#164) In a bot's session the whole of each browser or app profile reads empty, not only its cookies: a Firefox-style one (a folder with
 * a `profiles.ini`, at the top of your home or one below, or in a Flatpak's home), and a Chromium or Electron one (`APP_PROFILE_MARKS`)
 * in `~/.config` or a Flatpak's `config`, at the first or second level. A profile kept anywhere else (`--user-data-dir`) stays readable.
 */
const profilesStep = (configDirs: string[]) =>
  `for fb in "$H" "$H"/.var/app/*; do [ -d "$fb" ] && [ ! -L "$fb" ] || continue; for f in "$fb"/.[!.]*/profiles.ini "$fb"/..?*/profiles.ini "$fb"/.[!.]*/*/profiles.ini; do [ -f "$f" ] || continue; fa=\${f%/profiles.ini}; [ ! -L "$fa" ] && ! holds "$fa" && XP=$XP$fa$N && set -- --tmpfs "$fa" "$@"; done; done; ` +
  `for fb in ${configDirs.map(quote).join(" ")} "$H"/.var/app/*/config; do fb=$(readlink -f -- "$fb") && [ -d "$fb" ] || continue; for fa in "$fb"/*/ "$fb"/*/*/; do fa=\${fa%/}; [ -d "$fa" ] && [ ! -L "$fa" ] || continue; { ${[...APP_PROFILE_MARKS, "profiles.ini"].map((mark) => `[ -e "$fa"/${quote(mark)} ]`).join(" || ")}; } || continue; holds "$fa" || { XP=$XP$fa$N; set -- --tmpfs "$fa" "$@"; }; done; done;`;

const claudeOf = ([dir, ...others]: string[]): AboveTops["claude"] => {
  const { dirs, files } = claudeLockedPaths({ dir: dir!, config: "", others });
  // One may be a link (`~/.claude/skills`), with a project where it leads.
  return { accounts: [dir!, ...others], dirs: [...new Set([...dirs, ...real(dirs)])], files };
};
/** The folders above, as they resolve: above where a project really is, which is where Claude looks. */
const canonicalAbove = (plan: IsolationPlan): AboveTops => ({
  home: canonicalPath(plan.home),
  own: real(plan.above.own),
  tops: [canonicalPath(plan.botsRoot), ...real(plan.adoptedProjects).map((dir) => path.dirname(dir))],
  claude: claudeOf(plan.above.claude.accounts.map(canonicalPath)),
});

/** The plan with every path as the wrapper sees it: resolved where it is fixed now, as given where it is resolved when a session starts. */
export function canonicalPlan(plan: IsolationPlan): IsolationPlan {
  const realHome = canonicalPath(plan.home);
  const inRealHome = (file: string) =>
    within(plan.home, file) ? path.join(realHome, path.relative(plan.home, file)) : canonicalPath(file);
  return {
    hideFiles: real(plan.hideFiles),
    hideDirs: real(plan.hideDirs),
    hideChildFiles: real(plan.hideChildFiles),
    readOnlyFiles: real(plan.readOnlyFiles),
    readOnlyDirs: real(plan.readOnlyDirs),
    writableDirs: real(plan.writableDirs),
    toolLockedFiles: real(plan.toolLockedFiles),
    appDataDirs: real(plan.appDataDirs),
    noSwappableLinks: plan.noSwappableLinks.map((file) => path.resolve(file)),
    noLinkFiles: plan.noLinkFiles.map((file) => path.resolve(file)),
    required: real(plan.required),
    botsRoot: canonicalPath(plan.botsRoot),
    appDir: canonicalPath(plan.appDir),
    adoptedProjects: real(plan.adoptedProjects),
    botHideDirs: real(plan.botHideDirs),
    botCredentialDirs: plan.botCredentialDirs.map((dir) => path.resolve(dir)), // resolved when a session starts
    botCredentialFiles: plan.botCredentialFiles.map((file) => path.resolve(file)),
    botAgentDirs: plan.botAgentDirs.map((dir) => path.resolve(dir)),
    botHideFiles: real(plan.botHideFiles),
    botPrivateDirs: real(plan.botPrivateDirs),
    botDataFiles: real(plan.botDataFiles),
    botDataDirs: real(plan.botDataDirs),
    botImportBackups: inRealHome(plan.botImportBackups), // a start of names, not a path that is there
    botEmptyDirs: real(plan.botEmptyDirs),
    botKeepDirs: plan.botKeepDirs.map((keep) => ({ ...keep, dir: canonicalPath(keep.dir) })),
    botSessions: canonicalPath(plan.botSessions),
    botClaude: plan.botClaude, // resolved when a session starts
    botClaudeFiles: plan.botClaudeFiles, // for Claude's own sandbox and rules
    botAppFiles: plan.botAppFiles.map((file) => path.join(canonicalPath(plan.appDir), path.basename(file))),
    botTranscripts: canonicalPath(plan.botTranscripts),
    userSettings: canonicalPath(plan.userSettings),
    botUserSettings: canonicalPath(plan.botUserSettings),
    peopleSettings: canonicalPath(plan.peopleSettings),
    ownerConversations: canonicalPath(plan.ownerConversations),
    memoryApart: canonicalPath(plan.memoryApart),
    ownSettings: canonicalPath(plan.ownSettings),
    botWorktrees: canonicalPath(plan.botWorktrees),
    botWorktreeRoots: real(plan.botWorktreeRoots),
    home: canonicalPath(plan.home),
    above: canonicalAbove(plan),
    containers: plan.containers, // resolved when a session starts
    // In the home folder as it resolves; a link among them is followed when a session starts, so it is its target as it is then.
    botLockedDirs: plan.botLockedDirs.map(inRealHome),
    botLockedFiles: plan.botLockedFiles.map(inRealHome),
    botMadeDirs: plan.botMadeDirs.map(inRealHome),
    botPathDirs: plan.botPathDirs,
    ownerRepos: canonicalPath(plan.ownerRepos),
    hiddenGroups: plan.hiddenGroups, // (#67) For the Access tab; the wrapper doesn't read it
  };
}

/**
 * Who a session is, from where it starts (`$w`) and the bots' folder (`$d`): `k` a bot's (its folder `o`, the worktree `v` it starts in),
 * `q` one in a project a bot was made from (`xj` that project). Shell for both wrappers; it uses the wrapper's `holds` and `$N`.
 */
export function sessionKindSteps(
  c: IsolationPlan,
  {
    strict = false,
  }: {
    /**
     * (#78) For the macOS wrapper, whose profile turns these folders into rules: a project is its path as written when the wrapper was
     * (`c` is canonical), never what it resolves to now, and a session in a project that has since become a link stops (a bot that
     * swapped one for a link to the home folder would have the whole of it). A worktree of a project also gets its folder (`xt`: the
     * gateway's list, or the one whose `.git` file leads into the project's) and the project's `.git` (`xg`), so it can commit.
     */
    strict?: boolean;
  } = {},
): { inBot: string; projectSession: string } {
  // A session that starts in a project a bot was made from (and isn't in the bots' folder): the owner's own sessions start there too,
  // so only what no session of theirs needs is held back. A git worktree of the project is the same: the gateway's list says so, and,
  // until it does, its `.git` (`xw`, from `inBot`).
  const projectSession = c.adoptedProjects
    .map((dir) =>
      strict
        ? `p=${quote(dir)}; r=$(readlink -f -- "$p") && [ "$r" != "$p" ] && case "$w/" in "$r"/*) fail "$p, a project a bot was made from, now leads to $r, so it is not clear what this session may write. Make it a real folder again, or turn off \\"Isolate bots from Kinbot's secrets\\" in Settings." ;; esac; case "$w/" in "$p"/*) [ -z "$k" ] && q=1 && xj=$p ;; esac; case "$xw/" in "$p"/.git/worktrees/?*/) [ -z "$k" ] && q=1 && xt=\${xt:-$g} && xg=$p/.git ;; esac;`
        : `p=$(readlink -f -- ${quote(dir)}) && case "$w/" in "$p"/*) [ -z "$k" ] && q=1 && xj=$p ;; esac; p=$(readlink -f -- ${quote(path.join(dir, ".git"))}) && case "$xw/" in "$p"/worktrees/?*/) [ -z "$k" ] && q=1 ;; esac;`,
    )
    .join(" ");
  // (#205) a worktree whose `.git` leads to no git folder (`u`; a bot can write that file) fails closed: a bot's session with no bot
  // folder, only where it starts being writable. Only under T3's worktrees, and not when a real repository is nearer (`y`): the
  // owner's sessions anywhere else, in a folder with no `.git` or in a worktree of theirs that works, stay theirs.
  const brokenUnder = c.botWorktreeRoots
    .filter((root) => root !== c.botsRoot)
    .map(
      (root) =>
        `p=$(readlink -f -- ${quote(root)}) && case "$u/" in "$p"/?*/) k=1; v=$w; echo "kinbot-claude: $u/.git leads to no repository, so this session runs as a bot's." >&2 ;; esac;`,
    )
    .join(" ");
  const inBot = [
    `case "$w/" in "$d"/?*/) k=1; r=\${w#"$d"/}; o="$d/\${r%%/*}" ;; esac`,
    `if [ -z "$k" ] && [ -f ${quote(c.botWorktrees)} ]; then T=$(printf '\\t'); while IFS= read -r l || [ -n "$l" ]; do m=\${l%%"$T"*}; n=\${l#*"$T"}; [ "$n" != "$l" ] || continue; case "$m" in /?*) case "$w/" in "$m"/*) if [ "$n" = ${PROJECT_WORKTREE} ]; then q=1;${strict ? " xt=$m;" : ""} else k=1; o=$n; v=$m; fi ;; esac ;; esac; done < ${quote(c.botWorktrees)}; fi`,
    `if [ -z "$k" ]; then y=; u=; g=$w; while [ -n "$g" ]; do if [ -f "$g/.git" ]; then l=; xw=; IFS= read -r l < "$g/.git" || :; case "$l" in "gitdir: "*) l=\${l#gitdir: }; case "$l" in /*) ;; *) l="$g/$l" ;; esac; xw=$(readlink -f -- "$l") && case "$xw/" in "$d"/?*/.git/worktrees/?*/) k=1; v=$g ;; esac ;; esac; [ -n "$xw" ] && [ -e "$xw/HEAD" ] || u=\${u:-$g}; break; elif [ -d "$g/.git" ]; then [ -n "$u" ] || ! [ -e "$g/.git/HEAD" ] || y=1; elif [ -e "$g/.git" ] || [ -L "$g/.git" ]; then u=\${u:-$g}; fi; g=\${g%/*}; done; if [ -z "$k$y" ] && [ -n "$u" ]; then ${brokenUnder} fi; fi`,
  ].join("; ");
  return { inBot, projectSession };
}

/**
 * The wrapper's checks before anything runs: a part of KINBOT_HOME's or the keys' folder's path that a bot could swap, a hidden file
 * the gateway reads that is a link a bot could swap, and a folder the gateway always keeps that is gone or became a link.
 */
export function safetyChecks(c: IsolationPlan): { swappable: string[]; links: string[]; checks: string[] } {
  // Each part of these paths, from the root down: a link (or a file) in a folder the user can write is one a bot could
  // swap, which would hand the gateway a KINBOT_HOME or a keys' folder of the bot's own after its next start.
  const parts = new Map<string, string>();
  for (const file of c.noSwappableLinks)
    for (let dir = file; dir !== path.dirname(dir); dir = path.dirname(dir)) parts.set(dir, path.dirname(dir));
  const swappable = [...parts]
    .toSorted(([a], [b]) => a.length - b.length)
    .map(
      ([dir, parent]) =>
        `{ [ -L ${quote(dir)} ] || { [ -e ${quote(dir)} ] && [ ! -d ${quote(dir)} ]; }; } && [ -w ${quote(parent)} ] && fail ${quote(`${dir} is a link (or not a folder) a bot could swap. Make it a real folder, or turn off "Isolate bots from Kinbot's secrets" in Settings (or \`kinbot isolation off\`).`)}`,
    );
  const links = c.noLinkFiles.map(
    (file) =>
      `[ -L ${quote(file)} ] && [ -w ${quote(path.dirname(file))} ] && fail ${quote(linkedSecretMessage(file))}`,
  );
  const checks = c.required.map(
    (file) =>
      `{ [ -e ${quote(file)} ] && [ ! -L ${quote(file)} ]; } || fail ${quote(`${file} is missing or became a link, so it is not clear what to hide. Restart Kinbot, or turn off "Isolate bots from Kinbot's secrets" in Settings.`)}`,
  );
  return { swappable, links, checks };
}

/** Finds the Claude a wrapper runs (`$CLAUDE`), as T3 names it, and refuses one that leads back to a wrapper of Kinbot's. */
export const CLAUDE_LOOKUP = `# A name, as T3 has it: found on T3's own PATH, never in a folder that depends on where the session starts.
case "$CLAUDE" in
  /*) [ -x "$CLAUDE" ] || fail "Claude Code is not at $CLAUDE." ;;
  */*) fail "T3 Code's Binary path for this Claude, $CLAUDE, is not a full path. Set the full path in T3 Code's settings." ;;
  *)
    C=
    set -f; IFS=:
    for a in $PATH; do case "$a" in /*) [ -f "$a/$CLAUDE" ] && [ -x "$a/$CLAUDE" ] && C=$a/$CLAUDE && break ;; esac; done
    unset IFS; set +f
    [ -n "$C" ] || fail "T3 Code's Binary path for this Claude, $CLAUDE, was not found on T3 Code's PATH. Install it or set its full path in T3 Code's settings. No other Claude was started, since it could be another account."
    CLAUDE=$C
    ;;
esac
a=$(readlink -f -- "$0")
case "$(readlink -f -- "$CLAUDE")" in "\${a%/*}"/${WRAPPER_NAME}*) fail "T3 Code's Binary path for this Claude leads back to Kinbot's own wrapper. Set it to your Claude in T3 Code's settings." ;; esac
`;

/**
 * The wrapper script. It builds bubblewrap's arguments in `$@` and `exec`s it, so the real binary's arguments and
 * stdio pass untouched. A shell function can't change the caller's `$@`, so each step is one line that puts its flags
 * in front of what is already there; the lines run last step first, which leaves the flags in plan order (a later
 * mount wins over an earlier one). Paths are resolved when the wrapper is written (`canonicalPath`) and again when it
 * runs, since bubblewrap can't mount onto a link.
 */
export function renderWrapper({
  bwrap,
  claude,
  plan,
  relay,
  gitFirst,
  writable,
}: {
  bwrap: string;
  claude: string;
  plan: IsolationPlan;
  /** (#279) The folder of the `git` a bot's session finds first (`bot-repos.mts`). */
  gitFirst?: string;
  /** The program that keeps T3's own address and bearer from a bot's session (`t3-tools-relay.mts`): see `relayStep`. */
  relay?: T3Relay;
  writable?: (dir: string) => boolean;
}): string {
  const c = canonicalPlan(plan);
  const TARGET = "\0target";
  const steps: { target: string; test: "-e" | "-d"; flags: string[] }[] = [
    ...c.readOnlyDirs.map((target) => ({ target, test: "-d" as const, flags: ["--ro-bind", TARGET, TARGET] })),
    ...c.readOnlyFiles.map((target) => ({ target, test: "-e" as const, flags: ["--ro-bind", TARGET, TARGET] })),
    ...c.writableDirs.map((target) => ({ target, test: "-d" as const, flags: ["--bind", TARGET, TARGET] })),
    ...c.hideFiles.map((target) => ({ target, test: "-e" as const, flags: ["--dev-bind", "/dev/null", TARGET] })),
    ...c.hideDirs.map((target) => ({ target, test: "-d" as const, flags: ["--tmpfs", TARGET] })),
  ];
  const pinned = parentsToPin(
    [
      ...steps.map((step) => step.target),
      ...c.hideChildFiles,
      ...c.required,
      ...c.botHideDirs,
      ...c.botDataFiles,
      ...c.botDataDirs,
      ...c.botEmptyDirs,
      c.botTranscripts,
    ],
    writable,
  );
  // (#167) The home folder emptied in a bot's session (`homeStep`) is a mount point itself, and holds its own in place: it goes after
  // the folders above it and before the ones in it, and isn't bound over again.
  const holdsHome = (dir: string) => dir === c.home || isInside(dir, c.home);
  const above = foldersAbove(c.above);
  const pin = (dir: string) => {
    const held = heldAbove(above, dir);
    return `[ -L ${quote(dir)} ] && fail ${quote(`${dir} became a link.`)}; ${dir === c.home ? '[ -z "$HL" ] && ' : ""}${held && `! ${held} && `}[ -d ${quote(dir)} ] && set -- --bind ${quote(dir)} ${quote(dir)} "$@"`;
  };
  const pinsAbove = pinned.filter(holdsHome).map(pin);
  const pins = pinned.filter((dir) => !holdsHome(dir)).map(pin);
  // (#166) The folders above the credentials a bot's session hides, as they resolve when it starts (`K`, from `keep`): pinned too, and
  // after the ones above, which they never cover. Parents first: sorted backwards, since each goes in front of the last.
  const credentialPins = `if [ -n "$K" ]; then set -f; IFS=$N; for a in $(printf %s "$K" | LC_ALL=C sort -ru); do s=; for b in ${pinned.map(quote).join(" ")}; do case "$b/" in "$a"/*) s=1 ;; esac; done; ${heldAboveStep(above, '"$a"')} [ -n "$HL" ] && case "$H/" in "$a"/*) s=1 ;; esac; [ -n "$s" ] || set -- --bind "$a" "$a" "$@"; done; unset IFS; set +f; fi`;
  // A link in a locked folder still writes through to its target (`~/.config/fish` into a dotfiles repo, a tool in
  // `~/.local/bin` into its install). Its target is locked too, unless it would take the whole home or the root.
  const linked = c.readOnlyDirs.map(
    (dir) =>
      `ld=$(readlink -f -- ${quote(dir)}) && [ -d "$ld" ] && for f in ${every("$ld")}; do [ -L "$f" ] && lt=$(readlink -f -- "$f") && [ -e "$lt" ] && [ "$lt" != / ] && case "$HOME/" in "$lt"/*) ;; *) set -- --ro-bind "$lt" "$lt" "$@" ;; esac; done`,
  );
  // Each bot's `.mcp.json`, and the one where Claude starts (an adopted bot's project), and every other bot's `.claude`
  // (hooks run outside Claude's sandbox; its hardening is there) and `.agents` (the skills Codex, Pi and OpenCode of that bot
  // read, made when a bot has none, so one can't be planted first; the whole folder, since a folder holding a mount can still be
  // renamed away and remade): read-only, the bot's folder held in place (bound once,
  // before them) so it can't be renamed away and remade. A link is skipped: it can't be held, and the gateway refuses to
  // write through one, so Claude starts only the gateway's servers by name (`GATEWAY_MCP_SERVERS`).
  // (#178) `.botapp` as an empty folder with the memory the bots share put back (`botAppFiles`); `botOnly` makes it read-only last.
  // (#306) No shared file at all with two organizations or more: `.botapp` is only the empty folder.
  const appFiles = c.botAppFiles.length
    ? `for f in ${c.botAppFiles.map(quote).join(" ")}; do [ -f "$f" ] && [ ! -L "$f" ] && set -- --ro-bind "$f" "$f" "$@"; done; `
    : "";
  const appShared = `a=${quote(c.appDir)}; [ -d "$a" ] && [ ! -L "$a" ] && { ${appFiles}set -- --tmpfs "$a" "$@"; };`;
  const botFiles = [
    // in a bot's session (`k`, set by `botOnly`, which runs first) `botsRoot` is an empty folder with two things put
    // back in it: the bot's own folder (writable) and `.botapp` (read-only). In a session of a bot made from a project (`q`)
    // only `.botapp` is (#306: the other bots' folders are the owner's to see there). The other bots' folders aren't there (nor are the ones made after the session
    // started), and nothing can be made in `botsRoot` itself (it is remounted read-only once both are in): a helper bot is made by
    // the gateway (`bot_create`), never by a bot writing a folder here. Each flag goes in front of the ones before it, so the
    // order they end in is: the empty folder, `.botapp`, the bot's folder, then read-only.
    // (#178) `.botapp` is an empty folder too, with the memory the bots share put back (`appShared`); `botOnly` makes it read-only last,
    // since other steps mount on paths in it. (#306) In a project's session too: no session of the owner's there needs the rest. In a project's session the other bots' bearers read empty: that is all of theirs no
    // session of the owner's needs. The bot's own folder is held in place, so
    // it can't be renamed away and remade, with its `.mcp.json` locked in it.
    `d=$(readlink -f -- ${quote(c.botsRoot)}) && [ -d "$d" ] && w=$(readlink -f -- "$PWD") && { if [ -n "$q" ]; then for b in "$d"/*/; do b=\${b%/}; [ ! -L "$b" ] || continue; for f in ${[...BOT_LOCKED_FILES, ...BOT_SECRET_FILES].map((name) => `"$b"/${quote(name)}`).join(" ")}; do [ -f "$f" ] && [ "$(readlink -f -- "$f")" = "$f" ] && set -- --dev-bind /dev/null "$f" "$@"; done; done; fi; for b in "$d"/*/; do b=\${b%/}; [ -d "$b" ] && [ ! -L "$b" ] || continue; [ -n "$k" ] && [ "$b" != "$o" ] && continue; s=; for f in ${BOT_LOCKED_FILES.map((name) => `"$b"/${quote(name)}`).join(" ")}; do [ -f "$f" ] && [ ! -L "$f" ] && s=1 && set -- --ro-bind "$f" "$f" "$@"; done; f="$b"/.claude; [ "$b" != "$w" ] && [ -d "$f" ] && [ ! -L "$f" ] && s=1 && set -- --ro-bind "$f" "$f" "$@"; f="$b"/.agents; [ "$b" != "$w" ] && [ ! -L "$f" ] && { [ -d "$f" ] || mkdir "$f" 2>/dev/null; } && [ -d "$f" ] && s=1 && set -- --ro-bind "$f" "$f" "$@"; [ -n "$s" ] && set -- --bind "$b" "$b" "$@"; done; if [ -n "$k" ]; then set -- --remount-ro "$d" "$@"; ${appShared} [ -d "$o" ] && [ ! -L "$o" ] && set -- --bind "$o" "$o" "$@"; set -- --tmpfs "$d" "$@"; elif [ -n "$q" ]; then ${appShared} fi; }`,
    ...BOT_LOCKED_FILES.map(
      (name) => `f="$PWD"/${quote(name)}; [ -f "$f" ] && [ ! -L "$f" ] && set -- --ro-bind "$f" "$f" "$@"`,
    ),
    // A bot made from a project keeps its `.claude` (hooks, hardening) in the project, outside the bots' folder.
    ...c.adoptedProjects.map(
      (dir) =>
        `w=$(readlink -f -- "$PWD"); b=$(readlink -f -- ${quote(dir)}) && [ "$b" != "$w" ] && f="$b"/.claude && [ -d "$f" ] && [ ! -L "$f" ] && set -- --ro-bind "$f" "$f" "$@"; f="$b"/.agents; [ -n "$b" ] && [ "$b" != "$w" ] && [ -d "$f" ] && [ ! -L "$f" ] && set -- --ro-bind "$f" "$f" "$@"`,
    ),
  ];
  // Chromium and Electron apps keep cookies (often unencrypted for Electron) and sites' tokens in their app folder.
  const inAppFolder = (names: string[]) =>
    names.map((name) => `"$a"/${name.endsWith(" *") ? `${quote(name.slice(0, -1))}*` : quote(name)}`).join(" ");
  const appProfiles = c.appDataDirs.map(
    (dir) =>
      `ad=$(readlink -f -- ${quote(dir)}) && [ -d "$ad" ] && for a in "$ad"/*/; do a=\${a%/}; [ -d "$a" ] && [ ! -L "$a" ] || continue; case "$N$XP" in *"$N$a$N"*) continue ;; esac; { ${APP_PROFILE_MARKS.map((mark) => `[ -e "$a"/${quote(mark)} ]`).join(" || ")}; } || continue; for f in ${inAppFolder(APP_PROFILE_STORES.files)}; do [ -f "$f" ] && [ ! -L "$f" ] && set -- --dev-bind /dev/null "$f" "$@"; done; for f in ${inAppFolder(APP_PROFILE_STORES.dirs)}; do [ -d "$f" ] && [ ! -L "$f" ] && set -- --tmpfs "$f" "$@"; done; done`,
  );
  const children = c.hideChildFiles.map(
    (dir) =>
      `hd=$(readlink -f -- ${quote(dir)}) && [ -d "$hd" ] && for f in ${every("$hd")}; do [ -f "$f" ] && [ ! -L "$f" ] && set -- --dev-bind /dev/null "$f" "$@"; done`,
  );
  const step = ({ target, test, flags }: (typeof steps)[number]) => {
    const words = flags.map((flag) => (flag === TARGET ? '"$p"' : quote(flag))).join(" ");
    return `p=$(readlink -f -- ${quote(target)}) && [ ${test} "$p" ] && set -- ${words} "$@"`;
  };
  // (#111, #116) In a bot's session, the owner's ai-memory store is hidden and their Claude settings read as `{}`, so their
  // hooks don't run. A bot's session is one that starts in its folder under the bots' one, or in a git worktree of that
  // folder's repository (T3 puts those under `~/.t3/worktrees`). A worktree is known by the list the gateway keeps where no bot
  // writes (`BOT_WORKTREES_NAME`), and, for one made since the gateway last looked, by its `.git` file pointing into
  // `<bots>/<bot>/.git/worktrees` (a hint only: the bot can rewrite that file, never the list). The hint makes it a bot's session
  // and nothing more (#169 review): the bot's folder is the one the list names, never one a `.git` file does, or a bot could point its
  // worktree at a sibling's folder and have it mounted writable; until the list has the worktree (up to 45 s) the session has no bot folder.
  // Last, so these mounts go over the read-only ones of the same paths.
  // (#116) T3's worktrees are read-only in a bot's session but for its own (`v`, found below), and the
  // `.mcp.json` where it starts is locked again over that: a bot can't rewrite another worktree's `.git` to claim it as its own.
  const worktreeLock = [
    `[ -n "$v" ] && f="$PWD"/${quote(BOT_LOCKED_FILES[0]!)} && [ -f "$f" ] && [ ! -L "$f" ] && set -- --ro-bind "$f" "$f" "$@";`,
    ...c.botWorktreeRoots
      .filter((root) => root !== c.botsRoot)
      .map(
        (root) =>
          `p=$(readlink -f -- ${quote(root)}) && [ -d "$p" ] && { case "$v/" in "$p"/?*/) [ -f "$v/.git" ] && [ ! -L "$v/.git" ] && set -- --ro-bind "$v/.git" "$v/.git" "$@"; set -- --bind "$v" "$v" "$@" ;; esac; set -- --ro-bind "$p" "$p" "$@"; };`,
      ),
  ].join(" ");
  // `o` is the bot the session is (#101 review): its own files stay, its siblings' tool config and `.git` read as empty (`botFiles`).
  // (#101) Whole folders a bot's session sees empty (`botEmptyDirs`), what it needs put back after them
  // (`botKeepDirs`; each `set --` goes in front, so what runs first mounts last), and Claude's transcripts but its own: the folder
  // Claude names after where it starts (`claudeFolderStep`), made first so it can be bound.
  const emptied = [
    ...c.botKeepDirs.map(({ dir, view }) => threadViewStep(dir, view)),
    ...c.botEmptyDirs.map((dir) => `p=$(readlink -f -- ${quote(dir)}) && [ -d "$p" ] && set -- --tmpfs "$p" "$@";`),
    accountsStep(c.botClaude, '"$us"', relay),
    tempStep,
  ].join(" ");
  // Kinbot's database and logs, which a bot has no use for (`botDataFiles`, `botDataDirs`), and the import's backups (`botImportBackups`),
  // hidden in a bot's session and in one of a bot made from a project. A file that isn't there is left alone.
  const dataHides = [
    ...c.botDataFiles.map(
      (file) => `p=$(readlink -f -- ${quote(file)}) && [ -e "$p" ] && set -- --dev-bind /dev/null "$p" "$@";`,
    ),
    ...c.botDataDirs.map((dir) => `p=$(readlink -f -- ${quote(dir)}) && [ -d "$p" ] && set -- --tmpfs "$p" "$@";`),
    // (#306) Before the home folder is emptied (`homeStep`), which then leaves these out.
    `for f in ${quote(c.botImportBackups)}*; do [ -d "$f" ] && [ ! -L "$f" ] && p=$(readlink -f -- "$f") && set -- --tmpfs "$p" "$@"; done;`,
  ].join(" ");
  // (#166) `hideCredential`, `hideFile`. Where a link led when this was written is hidden too: a bot could have replaced the link since. A folder that isn't there is made (empty, the owner's alone), through a link too, so one made
  // while the session runs doesn't show.
  const credentialHides = [
    ...[...c.botCredentialDirs, ...c.botCredentialFiles]
      .map(canonicalPath)
      .filter((at) => isInside(c.home, at) && !c.botCredentialDirs.includes(at) && !c.botCredentialFiles.includes(at))
      .map((at) => hideCredential(quote(at), false)),
    ...c.botCredentialFiles.map((file) => hideFile(quote(file))),
    ...["AWS_SHARED_CREDENTIALS_FILE", "AWS_CONFIG_FILE"].map(
      (name) => `[ -n "\${${name}:-}" ] && { ${hideFile(`"$${name}"`)} };`,
    ),
    ...[...c.botCredentialDirs, ...c.botAgentDirs].map(
      (dir) =>
        `[ -e ${quote(dir)} ] || { l=$(readlink -f -- ${quote(dir)}) && mkdir -m 700 -- "$l" 2>/dev/null; }; ${hideCredential(quote(dir))}`,
    ),
    `[ -n "\${GNUPGHOME:-}" ] && { ${hideCredential('"$GNUPGHOME"')} };`,
  ].join(" ");
  const { inBot, projectSession } = sessionKindSteps(c);
  // (#168) `A`: this session is a bot's, and no line of the gateway's list is its folder. A worktree of a project's is never on it: only
  // its `.git`, which the bot writes, says whose it is. The variables go too, so a client looks nowhere else.
  const containerHides = [
    `A=; S=; [ -n "$k$q" ] && { A=1; if [ -f ${quote(c.containers.allowed)} ]; then while IFS= read -r l || [ -n "$l" ]; do case "$l" in /?*) if [ -n "$k" ]; then [ "$o" = "$l" ] && A=; else case "$w/" in "$l"/*) A= ;; esac; fi ;; esac; done < ${quote(c.containers.allowed)}; fi; };`,
    `[ -n "$A" ] && { for f in "\${DOCKER_HOST:-}" "\${CONTAINER_HOST:-}" ${c.containers.sockets.map((file) => quote(`unix://${file}`)).join(" ")}; do case "$f" in unix:///*) f=$(readlink -f -- "\${f#unix://}") && [ -S "$f" ] && set -- --dev-bind /dev/null "$f" "$@" ;; esac; done; set -- --unsetenv DOCKER_HOST --unsetenv CONTAINER_HOST "$@";`,
    `[ -d "$HOME/.docker" ] && [ -O "$HOME/.docker" ] && mkdir -p -- "$HOME/.docker/run" "$HOME/.docker/desktop" 2>/dev/null;`,
    ...c.containers.dirs.map(
      (dir) =>
        `p=$(readlink -f -- ${quote(dir)}) && [ -d "$p" ] && [ -O "$p" ] && ! spare "$p" && { keep "$p"; set -- --tmpfs "$p" "$@"; };`,
    ),
    `};`,
    // (#167) What `probe` finds, worked out in the background while the wrapper goes on (`probed` takes it, before the first step that
    // needs `S` or `HL`): one `bwrap` for the sockets and the home folder emptied (`HL`, a bot's session) in the usual case, the sockets
    // alone when that fails. Its exit code says which: 0 full, 1 simple, 2 and 3 the same without `HL`, 4 neither; 5 and 6 the home
    // folder alone, done or not.
    `PJ=; if [ -n "$A" ]; then ( probe full && exit 0; probe simple && exit 1; [ -n "$HL" ] || exit 4; HL=; probe full && exit 2; probe simple && exit 3; exit 4 ) </dev/null & PJ=$!; elif [ -n "$HL" ]; then ( probe "" && exit 5; exit 6 ) </dev/null & PJ=$!; fi;`,
  ].join(" ");
  const probed = `if [ -n "$PJ" ]; then wait "$PJ"; case $? in 0) S=full ;; 1) S=simple ;; 2) S=full; HL= ;; 3) S=simple; HL= ;; 5) ;; 6) HL= ;; *) S=; HL= ;; esac; [ -n "$A" ] && [ -z "$S" ] && echo "kinbot-claude: the Podman and Docker sockets couldn't be hidden in this session." >&2; [ -n "$k" ] && [ -z "$HL" ] && echo "kinbot-claude: files made at the top of your home folder couldn't be kept out of it in this session." >&2; fi`;
  // (#78 review) Where the session starts (Claude reads its project settings there) and its own worktree: `.claude`, `.codex` and `.pi`
  // held in place (a folder that is a mount point can't be renamed; one holding a mounted file can). Without it `mv .claude .c2` took the
  // hardening, and its deny list for T3's tools, out of the next session. What is in them stays writable, as before: Claude and the
  // gateway write there, and Claude's own sandbox and the `Edit` rules hold the hardening. Only listed here (`yh`); `holdStep` puts them
  // in once every other mount is known. Not in a folder locked read-only, which a bind would open again.
  const ownHold = `rv=$v; [ "$rv" = "$w" ] && rv=; [ -n "$k$q" ] && for r in "$w" "$rv"; do [ -n "$r" ] && [ -d "$r" ] || continue; case "$r/" in ${
    [...c.readOnlyDirs, ...c.botLockedDirs, ...c.botPathDirs].map((dir) => `${quote(dir)}/*`).join(" | ") ||
    "/nonexistent/*"
  }) continue ;; esac; for f in ${OWN_HELD_DIRS.map(quote).join(" ")}; do f="$r"/$f; [ -d "$f" ] && [ ! -L "$f" ] && case "$f" in *"$N"*) ;; *) yh=$yh$f$N ;; esac; done; done;`;
  const ownGit = gitFirst
    ? `[ -n "$k" ] && [ -x ${quote(gitFirst)}/git ] && { rg=\${v:-$o}; [ -n "$rg" ] && PATH=${quote(gitFirst)}:\${PATH:-/usr/bin:/bin} && export PATH && set -- --setenv ${GIT_ROOT_KEY} "$rg" "$@"; };`
    : "";
  const botOnly = [
    `R=; ri=; xv=; k=; o=; v=; q=; xw=; K=; xj=; HL=; XC=; XP=; yh=; w=$(readlink -f -- "$PWD"); d=$(readlink -f -- ${quote(c.botsRoot)}) && [ -d "$d" ] && { ${inBot}; ${projectSession} [ -n "$q" ] && [ -n "$xw" ] && xv=$g; us=${quote(c.botUserSettings)}; [ -n "$k" ] && { ${whoseStep(c.ownerConversations, c.memoryApart, relay)} ${claudeFolderStep(relay)} ${roomsStep(c.botSessions)} }; ${ownHold} ${ownGit} a=${quote(c.appDir)}; [ -n "$k$q" ] && [ -d "$a" ] && [ ! -L "$a" ] && set -- --remount-ro "$a" "$@"; [ -n "$k$q" ] && { ${whoseAnswer} ${ownStep(c.ownSettings)} ${holdInstructions(c.peopleSettings)} ${dataHides} ${credentialHides} ${lockStep(c.ownerRepos, c.botLockedDirs, c.botLockedFiles, c.botMadeDirs)} ${profilesStep(c.appDataDirs)} ${toolsStep()} }; [ -n "$k" ] && HL=1; ${containerHides} [ -n "$k" ] && { [ -f ${quote(c.botUserSettings)} ] || fail ${quote(`${c.botUserSettings} is missing, so a bot would run your own Claude hooks. Restart Kinbot, or turn off "Isolate bots from Kinbot's secrets" in Settings.`)}; p=$(readlink -f -- ${quote(c.userSettings)}) && [ -f "$p" ] && set -- --ro-bind "$us" "$p" "$@"; ${c.botHideDirs.map((dir) => `p=$(readlink -f -- ${quote(dir)}) && [ -d "$p" ] && set -- --tmpfs "$p" "$@";`).join(" ")} ${emptied} ${worktreeLock} ${ownRepoLock} }; }`,
  ];
  const readOnly = c.readOnlyDirs.length + c.readOnlyFiles.length;
  const lines = [
    // The system's runtime folder holds whatever else is mounted under it, so it goes in before everything; the user's own after the
    // folders held in place, which could cover it.
    `[ -n "$S" ] && ${hideSystemSockets(c.containers)}`,
    ...pinsAbove,
    // (#167) Before everything in the home folder, which it would cover.
    `[ -n "$HL" ] && { ${homeStep(c.home)}; }`,
    ...aboveSteps(above, { projects: c.adoptedProjects, worktrees: c.botWorktrees, mark: PROJECT_WORKTREE }),
    ...pins,
    credentialPins,
    homeFilesStep(c.home, c.botClaude.dir),
    `[ -n "$S" ] && { ${hideRuntimeSockets(c.containers)}; }`,
    `[ -n "$S" ] && { ${hideDesktop(c.containers)}; }`,
    probed,
    // (#159) After the folders held in place, which would make one writable again; before what is hidden or locked inside one.
    `[ -n "$k$q" ] && { ${pathStep(c.botPathDirs, c.readOnlyDirs)}; }`,
    ...botFiles,
    ...steps.slice(0, readOnly).map(step),
    ...linked,
    // After `~/.config` goes read-only, before the browsers' whole folders are hidden over them.
    ...appProfiles,
    ...steps.slice(readOnly).map(step),
    ...children,
    ...botOnly,
  ].toReversed();
  const { swappable, links, checks } = safetyChecks(c);
  const script = (claudeBinary: string, setup: string) => `#!/bin/sh
# Written by Kinbot (server/isolation.mts); rewritten whenever "Isolate bots from Kinbot's secrets" is turned on.
# Runs Claude Code inside bubblewrap: the filesystem as it is, except what Kinbot hides or locks (docs/design/ISOLATION.md).
BWRAP=${quote(bwrap)}
CLAUDE=${quote(claudeBinary)}
SETUP=${quote(setup)}
fail() { echo "kinbot-claude: $1" >&2; exit 126; }
# Whether $1 holds the home folder, the session's folder ($w) or the bots' one ($d).
holds() { [ "$1" = / ] && return 0; for h in "$H" "$w" "$d"; do case "$h/" in "$1"/*) return 0 ;; esac; done; return 1; }
# Whether $1, one of the owner's credentials, is left alone: hiding it would take more with it, it is ~/.ssh, or it is in the bots' folder
# a bot's session (its own folder is $o) doesn't see.
spare() {
  holds "$1" && return 0
  s=$(readlink -f -- "$HOME/.ssh") && case "$1/" in "$s"/*) return 0 ;; esac
  [ -n "$k" ] || return 1
  case "$1/" in "$d"/*) ;; *) return 1 ;; esac
  [ -n "$o" ] && case "$1/" in "$o"/*) return 1 ;; esac
  return 0
}
# Makes the folder $1, and says whether it is one and no link.
room() { mkdir -p -m 700 -- "$1" 2>/dev/null; [ -d "$1" ] && [ ! -L "$1" ]; }
# Adds the folders above $1 that could be renamed, one a line, to $K.
N='
'
# (#159) Each line of stdin resolved as \`readlink -f\` does, one line each (a path that can't be is left out): one process for them all.
resolve() { if command -v realpath >/dev/null 2>&1; then tr '\\n' '\\0' | xargs -0 -r realpath -- 2>/dev/null; else while IFS= read -r x; do readlink -f -- "$x"; done; fi; }
# (#159) Whether $1 is in a folder already locked read-only for this session (\`XC\`, one a line). Called with IFS=$N and \`set -f\`.
covered() { for cz in $XC; do case "$1/" in "$cz"/*) return 0 ;; esac; done; return 1; }
keep() { case "$1" in *"$N"*) return ;; esac; a=\${1%/*}; while [ -n "$a" ]; do g=\${a%/*}; [ -w "\${g:-/}" ] && K=$K$a$N; a=$g; done; }
# Whether hiding the container sockets the way $1 says ($S) works on this machine.
# (#167) And, in a bot's session ($HL), whether the home folder can be emptied with what is in it put back (\`homeStep\`): \`probe ""\` alone.
probe() {
  S=$1
  set --
  [ -n "$S" ] && { ${hideRuntimeSockets(c.containers)}; }
  [ -n "$HL" ] && { ${homeStep(c.home)}; }
  [ -n "$S" ] && ${hideSystemSockets(c.containers)}
  "$BWRAP" --die-with-parent --dev-bind / / --unshare-pid --proc /proc "$@" -- true >/dev/null 2>&1
}
${aboveFunctions}
H=$(readlink -f -- "$HOME")
[ -x "$BWRAP" ] || fail "bubblewrap is not at $BWRAP. Install it or turn off \\"Isolate bots from Kinbot's secrets\\" in Settings."
command -v readlink >/dev/null 2>&1 || fail "readlink is missing, and the wrapper can't tell which files to lock without it."
${CLAUDE_LOOKUP}${swappable.join("\n")}
${links.join("\n")}
${checks.join("\n")}
"$BWRAP" --die-with-parent --dev-bind / / --unshare-pid --proc /proc -- true >/dev/null 2>&1 \\
  || fail "bubblewrap cannot start here (unprivileged user namespaces may be off). Turn off \\"Isolate bots from Kinbot's secrets\\" in Settings."
${sessionIdStep}
set -- -- "$CLAUDE" "$@"
${lines.join("\n")}
${holdStep}
${relay ? relayStep(relay, c.botKeepDirs.find(({ view }) => view === "attachments")!.dir) : ""}
set -- --die-with-parent --dev-bind / / --unshare-pid --proc /proc --setenv KINBOT_ISOLATED 1 --setenv ${SETUP_MARK} "$SETUP/\${k:+bot}\${q:+project}/\${S:+hidden}\${R:+/held.$ri}" "$@"
exec "$BWRAP" "$@"
`;
  // Not which Claude it runs: an update of Claude hides nothing more. The relay's own text too, which changes with Kinbot.
  const text = [script("", ""), relay && existsSync(relay.script) ? readFileSync(relay.script, "utf8") : ""];
  return script(claude, createHash("sha256").update(text.join("\0")).digest("hex").slice(0, 16));
}

/**
 * (#160) What a session started with, on bubblewrap's own command line, where the kernel keeps it and no bot inside can change it:
 * `<which setup>/<bot|project|>/<hidden|>[/held.<files>]`: whether Podman's and Docker's sockets were hidden, and whether the bot's instructions
 * are read-only, with which files are held (`filesMark`). Read by `bot-sessions.mts`.
 */
export const SETUP_MARK = "KINBOT_SETUP";
/** The setup a wrapper on disk starts sessions with, or null when it is one from before the mark. */
export const setupOf = (wrapper: string): string | null => /^SETUP='([0-9a-f]{16})'$/m.exec(wrapper)?.[1] ?? null;

const linkedSecretMessage = (file: string) =>
  `${file} is a link, and a bot could swap it for a file of its own. Replace the link with the file it points to, or turn off "Isolate bots from Kinbot's secrets" (\`kinbot isolation off\`).`;

/** A hidden file the gateway reads that is a link a bot could swap (`noLinkFiles`), as a sentence, or null. */
export function linkedSecret(plan: IsolationPlan, writable: (dir: string) => boolean = canWrite): string | null {
  return linkedSecretError(plan, writable)?.message ?? null;
}

/** `linkedSecret` as an error, with the command that fixes it (`fix`, #161). */
export function linkedSecretError(
  plan: IsolationPlan,
  writable: (dir: string) => boolean = canWrite,
): FixableError | null {
  for (const file of plan.noLinkFiles) {
    let link = false;
    try {
      link = lstatSync(file).isSymbolicLink();
    } catch {}
    if (link && writable(path.dirname(file)))
      return withFix(
        linkedSecretMessage(file),
        linkFix(file, { kinbotHome: plan.noSwappableLinks[0]!, file: true }) /* KINBOT_HOME comes first */,
      );
  }
  return null;
}

/**
 * What a hidden file holds when the gateway makes it, read by its reader as "nothing set". The wrapper hides only what
 * exists, so one that isn't there yet would be the bot's to make (a `profiles.json` naming a gateway of its own).
 */
const HIDDEN_PLACEHOLDERS: Record<string, string> = {
  ".env": "# Kinbot settings (docs/self-hosting.md)\n",
  "profiles.json": "[]\n",
  "personal-profile.json": '{"name":"Personal"}\n',
};

/**
 * (#88) Bun reads `bunfig.toml` from the folder it runs in, and its `preload` runs code before the program does. The gateway's
 * service runs in KINBOT_HOME, so a `bunfig.toml` a bot wrote there would run outside the wrapper at the next start. An empty one
 * is made first and the wrapper makes it read-only: it exists, so a bot has nothing to create, and it can't be written.
 */
const READ_ONLY_PLACEHOLDERS: Record<string, string> = {
  "bunfig.toml":
    "# Kinbot: Bun reads this file from the folder the gateway runs in. Kept empty and read-only for bots.\n",
};

/**
 * Makes each hidden file and folder the gateway reads that a bot could otherwise create first: before the switch goes
 * on, and when the gateway starts with it on, so every wrapped session finds them there and hides them. Never replaces
 * what is there, a link included.
 */
export async function makeHiddenPaths(p: IsolationPaths) {
  const dirs = [
    path.join(p.kinbotHome, "profiles"),
    path.join(p.secretsDir ?? path.dirname(p.vaultKeyFile), "bot-secrets"),
    path.join(p.kinbotHome, BOT_SESSIONS_DIR), // (#178)
    path.join(p.kinbotHome, "memory"), // (#112) Kinbot's own ai-memory, so a bot can't make it first
    // (#85) The guarded update's database copies, hidden only if the folder exists when a session starts (`hideDirs`).
    path.join(p.kinbotHome, "runtime", "backups", "update"),
    // (#88) The wrapper hides or locks a folder only if it exists when a session starts, so these are made first. A bot that
    // could make `~/.portless` itself would plant the CA that Kinbot's setup then trusts, and one that could make
    // `~/.local/share/kinbot` would plant the program the proxy's service runs. Always the literal paths, as the plan names them.
    path.join(p.home, ".portless"),
    path.join(p.home, ".local", "share", "kinbot"),
  ];
  for (const dir of dirs) await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  // (#120) `~/.agents` is read-only in the wrapper only where it exists; an absent one a bot made first would be a global skills folder of its own.
  await fs.mkdir(path.join(p.home, ".agents"), { recursive: true });
  // (#120) The skills store's cache is read-only in the wrapper only where it exists, so it is made before a bot can make it.
  await fs.mkdir(path.join(p.kinbotHome, "skills-cache"), { recursive: true });
  // Its worker clones into `skills-cache/tmp`, never the shared `/tmp`, where a bot could rewrite a clone mid-install.
  await fs.mkdir(path.join(p.kinbotHome, "skills-cache", "tmp"), { recursive: true, mode: 0o700 });
  for (const [name, text] of Object.entries(HIDDEN_PLACEHOLDERS))
    await createFileOnce(path.join(p.kinbotHome, name), text, 0o600);
  // (#88) read-only, not hidden (see READ_ONLY_PLACEHOLDERS).
  for (const [name, text] of Object.entries(READ_ONLY_PLACEHOLDERS))
    await createFileOnce(path.join(p.kinbotHome, name), text, 0o644);
}

/**
 * The first `bwrap` on `searchPath`, then /usr/bin, that no bot can change: the wrapper runs it on every session, so one
 * in a PATH folder a bot writes (`~/.bun/bin`) would be the bot's sandbox (`findBinary`, strict).
 */
export function findBwrap(searchPath: string = process.env.PATH ?? ""): string | null {
  return findBinary("bwrap", { pathEnv: searchPath, strict: true });
}

export type BwrapStatus = { ok: true; bwrap: string } | { ok: false; reason: string };
const BWRAP_HELP =
  "Install bubblewrap (Fedora: `sudo dnf install bubblewrap`, Debian and Ubuntu: `sudo apt install bubblewrap`, " +
  "Arch: `sudo pacman -S bubblewrap`). Where it is installed but cannot start (`bwrap: setting up uid map: " +
  "Permission denied`), unprivileged user namespaces are off: Ubuntu 24.04 needs " +
  "`sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`.";

/** Whether this machine can run the wrapper: Linux, `bwrap` there, and it starts with the wrapper's own flags. */
export function bwrapStatus(platform: NodeJS.Platform = process.platform, searchPath?: string): BwrapStatus {
  if (platform !== "linux") return { ok: false, reason: "The wrapper needs bubblewrap, which is Linux only." };
  const bwrap = findBwrap(searchPath);
  if (!bwrap) return { ok: false, reason: `bwrap is not installed. ${BWRAP_HELP}` };
  let run: ReturnType<typeof spawnSync>;
  try {
    run = spawnSync(
      bwrap,
      ["--die-with-parent", "--dev-bind", "/", "/", "--unshare-pid", "--proc", "/proc", "--", "true"],
      { encoding: "utf8" },
    );
  } catch (error) {
    // A process that may not start another one (Node's permission model) can't run the wrapper either.
    return { ok: false, reason: `${bwrap} could not be started (${(error as Error).message}).` };
  }
  if (run.status === 0) return { ok: true, bwrap };
  const said = String(run.stderr || run.error?.message || `exit ${run.status}`).trim();
  return { ok: false, reason: `${bwrap} cannot start a sandbox (${said}). ${BWRAP_HELP}` };
}

/**
 * What the wrapper runs for an instance. One with a Binary path of its own in T3 gets that and nothing else, even where it isn't
 * there: another Claude may be another account. A bare name stays one, for the wrapper to find on the PATH T3 gives each session.
 * With none (or T3's own default, `claude`), the first `claude` on PATH or in the usual folders, as a path that survives
 * updates: the link is kept, never the versioned folder it points into.
 */
export function resolveClaude({
  configured,
  searchPath = process.env.PATH ?? "",
  home,
}: {
  configured?: string | null;
  searchPath?: string;
  home: string;
}): string | null {
  const set = configured?.trim();
  if (set && set !== "claude") return set.startsWith("~/") ? path.join(home, set.slice(2)) : set;
  const dirs = [
    ...searchPath.split(path.delimiter),
    path.join(home, ".local", "bin"),
    "/usr/local/bin",
    "/opt/homebrew/bin",
    "/usr/bin",
  ];
  for (const dir of dirs) {
    const candidate = path.join(dir, "claude");
    if (dir && path.isAbsolute(dir) && existsSync(candidate)) return candidate;
  }
  return null;
}

/** The wrapper for one T3 instance: `kinbot-claude` for the default one, `kinbot-claude-<id>` for each other (`<id>+<hash>` when the id had to be cleaned up). */
export function wrapperName(instanceId: string): string {
  if (instanceId === "claudeAgent") return WRAPPER_NAME;
  const safe = instanceId.replaceAll(/[^\w.-]/g, "_");
  if (safe === instanceId) return `${WRAPPER_NAME}-${safe}`;
  // `+` never survives the cleanup, so an id that needed it can't name the wrapper of one that didn't (`a b`, `a_b`).
  return `${WRAPPER_NAME}-${safe}+${createHash("sha256").update(instanceId).digest("hex").slice(0, 12)}`;
}

/** Writes a wrapper atomically (mode 0755) and returns its path. */
export function installWrapper({
  binDir,
  script,
  name = WRAPPER_NAME,
  profile,
  people,
  own,
}: {
  binDir: string;
  script: string;
  /** Claude's settings in a conversation with people (`peopleSettings`). */
  people?: string;
  /** Claude's settings in the owner's conversations with a bot whose memory is in two parts (`ownSettings`). */
  own?: string;
  name?: string;
  /** (#78) On macOS, the `sandbox-exec` profile the wrapper runs its sessions in, written beside it first (`<name>.sb`). */
  profile?: string;
}): string {
  mkdirSync(binDir, { recursive: true });
  const target = path.join(binDir, name);
  // The wrapper refuses a bot's session without it.
  replaceFileSync(path.join(binDir, BOT_SETTINGS_NAME), "{}\n", 0o644);
  if (people !== undefined) replaceFileSync(path.join(binDir, PEOPLE_SETTINGS_NAME), people, 0o644);
  if (own !== undefined) replaceFileSync(path.join(binDir, OWN_SETTINGS_NAME), own, 0o644);
  if (profile !== undefined) replaceFileSync(`${target}.sb`, profile, 0o644);
  replaceFileSync(target, script, 0o755);
  chmodSync(target, 0o755);
  return target;
}

/** Copies the T3 tool guard next to the wrapper, where bots can't change it. */
export function installGuard(binDir: string): string {
  mkdirSync(binDir, { recursive: true });
  const target = path.join(binDir, GUARD_NAME);
  replaceFileSync(target, readFileSync(new URL("./isolation-guard.mts", import.meta.url)));
  return target;
}

/** Copies the T3 tools relay next to the wrapper, where bots can't change it. */
export function installRelay(binDir: string): string {
  mkdirSync(binDir, { recursive: true });
  const target = path.join(binDir, RELAY_NAME);
  replaceFileSync(target, readFileSync(new URL("./t3-tools-relay.mts", import.meta.url)));
  return target;
}

/**
 * The hook command that runs the guard. Anything but a clean exit refuses the call: Claude lets a call through when a hook fails any
 * other way, so the guard runs in a subshell (an `exec` that fails ends it, not the hook, with 127) and `|| exit 2` catches the rest.
 * Like the relay, it runs with nothing of the session's: Claude runs a hook in the session's folder, where Bun reads a `bunfig.toml`
 * whose `preload` would run first and could exit 0 for it, and with the session's variables (`NODE_OPTIONS`, `BUN_OPTIONS`) and `HOME`
 * (`.bunfig.toml`). Only the two the guard reads are passed on. Bun also gets `--config=/dev/null` and no `.env` (`BUN_FLAGS`).
 * `outsideFor`: a bot's folder, for the hook over the MCP servers that don't go through the gateway.
 */
export const guardCommand = (runtime: string, kinbotHome: string, outsideFor?: string) => {
  const bun = /^bun(?:\.exe)?$/i.test(path.basename(runtime));
  const flags = bun ? " --no-env-file --config=/dev/null" : "";
  return `( cd / && exec env -i HOME=/nonexistent PATH=/usr/bin:/bin T3CODE_THREAD_ID="\${T3CODE_THREAD_ID:-}" KINBOT_T3_TOOLS="\${KINBOT_T3_TOOLS:-}" ${quote(runtime)}${flags} ${quote(path.join(kinbotHome, "bin", GUARD_NAME))}${outsideFor === undefined ? "" : ` --outside ${quote(path.join(outsideFor, ".mcp.json"))}`} ) || exit 2`;
};

/**
 * The hook command that gives a conversation of the owner's the part of the bot's memory only those hear (`isolation-guard.mts --memory`).
 * It says nothing in a session with no key (`ownStep`); one that has a key and gets no answer tells the bot so.
 */
export const ownMemoryCommand = (runtime: string, binDir: string, mcpFile: string) => {
  const flags = /^bun(?:\.exe)?$/i.test(path.basename(runtime)) ? " --no-env-file --config=/dev/null" : "";
  return (
    `[ -z "\${${CONVERSATION_KEY}:-}" ] || ( cd / && exec env -i HOME=/nonexistent PATH=/usr/bin:/bin T3CODE_THREAD_ID="\${T3CODE_THREAD_ID:-}" ${CONVERSATION_KEY}="$${CONVERSATION_KEY}" ` +
    `${quote(runtime)}${flags} ${quote(path.join(binDir, GUARD_NAME))} --memory ${quote(mcpFile)} ) || printf %s ${quote(OWN_MEMORY_MISSING)}`
  );
};

// ---- Claude's own sandbox -------------------------------------------------------------------------------------

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
/** Lists hold strings and, for hooks, objects: an entry is the same when it reads the same. */
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const isEmpty = (value: unknown) =>
  Array.isArray(value) ? value.length === 0 : isRecord(value) && Object.keys(value).length === 0;

/**
 * A path in Claude's permission rules: `//` and then the path from the filesystem root, as the rules spell an absolute one. On Windows
 * Claude matches `C:\\Users\\u` as `/c/Users/u`, so a rule that says `//C:/Users/u` denies nothing.
 */
export const ruleAbsolute = (file: string) => {
  const slashed = file
    .replaceAll("\\", "/")
    .replace(/^([a-z]):(?=\/)/i, (_, drive: string) => `/${drive.toLowerCase()}`);
  return slashed.startsWith("/") ? `/${slashed}` : `//${slashed}`;
};

export type HardeningOptions = {
  plan: IsolationPlan;
  botDir: string;
  /** Folders a sandboxed command may write besides the bot's own: none, from the gateway (#169). */
  allowWrite?: string[];
  /** The servers in this bot's own `.mcp.json` (`own`), and the ones in an `.mcp.json` above its folder (`above`), which don't start. */
  servers?: { own: readonly string[]; above: readonly string[] };
  /** The hook command for T3's tools (`guardCommand`), which lets only the ones it lists through; without it they are all denied. */
  guard?: string;
  /** The hook command for the MCP servers that don't go through the gateway (`guardCommand` with the bot's folder). */
  outsideGuard?: string;
  /**
   * Whether Claude runs a sandboxed Bash command without asking (`sandbox.autoAllowBashIfSandboxed`). A bot with a Never rule on
   * commands needs it off: a command Claude allows by itself never reaches T3's approval, so the gateway would never see it.
   */
  autoAllowBash?: boolean;
  /**
   * (#168) The owner lets this bot use Podman and Docker. Claude's own sandbox on Linux lets a command open no Unix socket at all, or
   * any, so the switch needs any.
   */
  containers?: boolean;
  /**
   * Isolation is off: only what keeps the owner's ai-memory out of the bot (#111), none of the sandbox. With no wrapper to take
   * the owner's settings away, every file hook is off (`disableAllHooks`): Kinbot puts none in while isolation is off, and T3's
   * own hooks are SDK callbacks, which that setting leaves running.
   */
  privacyOnly?: boolean;
  /**
   * (#111) Whether the owner's ai-memory is kept out (`memoryDenied`, the store denied to Read). False for a bot made from a
   * project: the owner's own sessions there read the same file, and keep their memory.
   */
  privacy?: boolean;
  /**
   * (#78) On macOS the wrapper's `sandbox-exec` profile is the sandbox, and Claude's own can't start inside it (nested
   * `sandbox_apply` fails, so every Bash command would), so `sandbox.enabled` is off there. The rules stay.
   */
  platform?: NodeJS.Platform;
};

/** What was at a key before Kinbot wrote it; `had` is false when the key wasn't there. */
type Slot = { had: boolean; before?: unknown };

/**
 * Exactly what Kinbot put in one bot's `.claude/settings.local.json`, so turning isolation off takes that out and
 * nothing else. Keys are dotted paths (`sandbox.filesystem.denyRead`). The gateway keeps it outside the bot's folder.
 */
export type HardeningRecord = {
  /** Kinbot made the file, so it goes once nothing else is left in it. */
  createdFile: boolean;
  /** The settings Kinbot set, with what the user had there. */
  values: Record<string, Slot & { value: unknown }>;
  /** The entries Kinbot added to each list; an entry the user already had is not here. */
  added: Record<string, unknown[]>;
  /** The objects and lists Kinbot made where there was none (or something else), with what was there. */
  made: Record<string, Slot>;
};

/**
 * The hardening as data: Claude's sandbox on with no way out of it, and the secrets and the bot's own settings denied
 * to its tools. Network is left as Claude has it (open through its proxy). The folder the bot works in sits inside
 * KINBOT_HOME unless BOTS_ROOT is set, so the secrets are denied by path rather than the whole data folder, which
 * would take the bot's own files with it.
 */
/**
 * T3's tools that make another agent act or change what runs outside this sandbox: start, move or reconfigure
 * a thread (which may run Codex, or on another machine), add an MCP server or a project script (T3 runs both itself),
 * link a machine; and `tool_call`, which runs any of them by name. A bot calls them as `mcp__t3-code__<name>`. Denied by name so
 * they leave its tool list even should no hook run; the guard (`isolation-guard.mts`) lets through only the ones it lists.
 */
export const T3_ESCAPE_TOOLS = [
  "create_threads",
  "t3_thread_launch",
  "t3_thread_send_attachments",
  "t3_thread_configure",
  "t3_thread_transfer",
  "t3_thread_handoff",
  "t3_worktree_handoff",
  "t3_project_create",
  "t3_project_update",
  "t3_project_clone",
  "t3_mcp_server_update",
  "t3_environment_link",
  "t3_environment_preferences_update",
  "tool_call",
  "tool_search",
];
const t3Tool = (name: string) => `mcp__t3-code__${name}`;
/** Every tool of T3's server, as Claude's permission rules name a whole server. */
const T3_SERVER = "mcp__t3-code";

/**
 * (#111) The owner's ai-memory server, denied by name in every bot in the bots' folder, isolated or not. `deniedMcpServers`
 * keeps Claude from connecting to it at all (checked with Claude Code 2.1.337, from `settings.local.json`); the permission rule
 * also holds its tools back should a Claude read that setting from managed settings only.
 */
const memoryDenied = () => ({
  deniedMcpServers: OWNER_MEMORY_SERVERS.map((serverName) => ({ serverName })),
  "permissions.deny": OWNER_MEMORY_SERVERS.map((name) => `mcp__${name}`),
});

/**
 * (#116) The bots' `.git` folders, which the gateway runs git in as the owner (`server/safe-git.mts` keeps what is
 * in them from running anything; this keeps the Write and Edit tools out of them too). Bash still reaches the bot's own.
 */
const gitDenied = (plan: IsolationPlan, botDir: string) => [
  `Edit(${ruleAbsolute(path.join(botDir, ".git"))}/**)`,
  `Edit(${ruleAbsolute(plan.botsRoot)}/*/.git/**)`,
  // (#101) And the bots' tool config and history, which hold their bearers, are not the Read tool's to show (its
  // own included: Claude reads its `.mcp.json` itself). The wrapper hides the other bots' from Bash too.
  ...[...BOT_LOCKED_FILES, ...BOT_SECRET_FILES].map((name) => `Read(${ruleAbsolute(plan.botsRoot)}/*/${name})`),
  `Read(${ruleAbsolute(plan.botsRoot)}/*/.git/**)`,
  // (#116) And a T3 worktree's `.git`, which a bot rewrote to claim a sibling's worktree or the owner's.
  ...plan.botWorktreeRoots
    .filter((root) => root !== plan.botsRoot)
    .flatMap((root) => [`Edit(${ruleAbsolute(root)}/**/.git)`, `Edit(${ruleAbsolute(root)}/**/.git/**)`]),
];

/**
 * A bot's instructions come from its own root: the files Claude would load as such from the folders inside are left out. What the bot's own
 * (`CLAUDE.md`, `.claude`) import goes on loading, but for a file with one of these names: the exclusion is for imports too, so it names
 * files and not all there is in a subfolder. Claude offers no skill of a subfolder while its sandbox is on.
 */
function nestedInstructions(botDir: string): string[] {
  const dirs = [...new Set([botDir, canonicalPath(botDir)])];
  return dirs.flatMap((dir) => {
    const root = dir.replaceAll(path.sep, "/").replace(/[[\](){}!*?+@|\\]/g, "\\$&");
    // `*(*/)` for any folders between: `**` stops at a line break in a name. And `!(.claude)` leaves out every name that begins so.
    return ["CLAUDE.md", "CLAUDE.local.md", ".claude/*(*/)*"].flatMap((name) =>
      ["!(.claude)", ".claude?*"].map((folder) => `${root}/${folder}/*(*/)${name}`),
    );
  });
}

/** Nor what is above its folder, as the paths are written and as they resolve (`above-folders.mts`). */
function aboveRules(plan: IsolationPlan, botDir: string): string[] {
  const written = [plan.botsRoot, ...plan.above.own, ...plan.adoptedProjects];
  const globs = [
    ...aboveGlobs(plan.above, botDir, written),
    ...aboveGlobs(canonicalAbove(plan), canonicalPath(botDir), real(written)),
  ];
  return [...new Set(globs)].map((glob) => `Edit(${ruleAbsolute(glob)})`);
}

/**
 * The helpers a bot's Claude starts run on the bot's own model. Without this, the owner's instructions for their own coding sessions (a
 * CLAUDE.md, a plugin's skill) send them to another, and so does Claude's reader of web pages. Not in a project: the owner's own sessions
 * there read the same file.
 */
const OWN_MODEL = { "env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE": "1" };

function hardening(options: HardeningOptions): { values: Record<string, unknown>; lists: Record<string, unknown[]> } {
  if (options.privacyOnly) {
    const memory = memoryDenied();
    const deny = [
      ...memory["permissions.deny"],
      ...(options.privacy === false ? [] : gitDenied(options.plan, options.botDir)),
    ];
    return {
      values: { disableAllHooks: true, ...(options.privacy === false ? {} : OWN_MODEL) },
      lists: { ...memory, "permissions.deny": deny },
    };
  }
  const {
    plan,
    botDir,
    allowWrite = [],
    servers = { own: GATEWAY_MCP_SERVERS, above: [] },
    guard,
    outsideGuard,
    autoAllowBash = true,
    privacy = true,
    containers = false,
  } = options;
  const memory = privacy
    ? { ...memoryDenied(), "permissions.deny": [...memoryDenied()["permissions.deny"], ...gitDenied(plan, botDir)] }
    : { deniedMcpServers: [], "permissions.deny": [] };
  const botFiles = BOT_LOCKED_FILES.map((name) => path.join(botDir, name));
  const secrets = [
    ...plan.hideFiles,
    ...plan.hideDirs,
    ...plan.botHideFiles,
    ...plan.botPrivateDirs,
    ...plan.botDataFiles,
    ...plan.botDataDirs,
    ...plan.botCredentialFiles,
    ...plan.botCredentialDirs,
    ...(privacy ? [...plan.botHideDirs, ...plan.botClaudeFiles] : []),
  ];
  // Only in the bots' folder: in a project, the owner's own sessions read the same rules.
  const account = privacy ? claudeLockedPaths(plan.botClaude) : { dirs: [], files: [] };
  // Only there too: the owner's own sessions in a project resume by the same files.
  const conversations = privacy
    ? claudeConversationRules(plan.botClaude, canonicalPath)
    : { hidden: [], unread: [], unwritten: [] };
  const folders = new Set([
    ...plan.hideDirs,
    ...plan.botHideDirs,
    ...plan.botPrivateDirs,
    ...plan.botDataDirs,
    ...plan.botCredentialDirs,
  ]);
  // The Write and Edit tools run outside Claude's sandbox. The wrapper holds what exists; these rules also hold a file
  // that doesn't exist yet in a folder the bot may write (`~/.zlogin`). A folder with a writable one inside is left to
  // the wrapper, since a deny can't be undone for a subfolder.
  const lockedFiles = [
    ...plan.readOnlyFiles,
    ...plan.hideFiles,
    ...plan.toolLockedFiles,
    ...plan.botCredentialFiles,
    ...plan.botLockedFiles,
    ...account.files,
    ...account.dirs, // the name itself, which may be a link
  ];
  // The credentials among them (#166): a `credential_process` a bot wrote in `~/.aws/config` would run in the owner's own AWS tools.
  // (#167, #159) `~/.ssh`, the other places something runs from and the PATH folders too, which the wrapper holds only in a bot's
  // session (and where they exist).
  const lockedDirs = [
    ...plan.readOnlyDirs,
    ...plan.hideDirs,
    ...plan.botCredentialDirs,
    ...plan.botLockedDirs,
    ...account.dirs,
    ...plan.botPathDirs.filter((dir) => within(plan.home, dir) && dir !== plan.home),
  ].filter((dir) => !plan.writableDirs.some((inside) => inside.startsWith(dir + path.sep)));
  return {
    values: {
      "sandbox.enabled": (options.platform ?? process.platform) !== "darwin",
      "sandbox.allowUnsandboxedCommands": false,
      "sandbox.autoAllowBashIfSandboxed": autoAllowBash,
      // A stdio server in `.mcp.json` runs outside this sandbox: only the gateway's own servers start.
      enableAllProjectMcpServers: false,
      // Claude's own notes from every conversation, read into the next one: what a bot remembers is Kinbot's memory, which the owner sees.
      ...(privacy ? { autoMemoryEnabled: false, ...OWN_MODEL } : {}),
      ...(containers ? { "sandbox.network.allowAllUnixSockets": true } : {}),
    },
    lists: {
      "sandbox.filesystem.denyRead": [...secrets, ...conversations.hidden],
      // Bash in Claude's sandbox writes only under its working folder and what is listed here. The gateway lists nothing (#169): a
      // helper bot is made by `bot_create`, and `.botapp` holds what the gateway trusts (the registry of bots made from projects, the
      // settings, the default access level), so a bot reads it and writes none of it.
      "sandbox.filesystem.allowWrite": allowWrite,
      // Exact paths: the sandbox on Linux ignores globs here.
      "sandbox.filesystem.denyWrite": [...botFiles, ...plan.toolLockedFiles],
      enabledMcpjsonServers: GATEWAY_MCP_SERVERS.filter((name) => servers.own.includes(name)),
      // As T3 runs Claude, every server in an `.mcp.json` starts, on that list or not (measured with 2.1.346): these don't. By name, so
      // one the bot's own file has too stays; Claude takes the nearest file's.
      disabledMcpjsonServers: [...new Set([...GATEWAY_MCP_SERVERS, ...servers.above])].filter(
        (name) => !servers.own.includes(name),
      ),
      "permissions.deny": [
        "Edit(/.claude/**)",
        `Edit(${ruleAbsolute(path.join(botDir, ".claude"))}/**)`,
        ...BOT_LOCKED_FILES.map((name) => `Edit(/${name})`),
        ...botFiles.map((file) => `Edit(${ruleAbsolute(file)})`),
        // The other bots' too: a bot's Write reaches every folder in the bots' one.
        ...BOT_LOCKED_FILES.map((name) => `Edit(${ruleAbsolute(plan.botsRoot)}/*/${name})`),
        // Another bot's hooks run as that bot, and its hardening is there.
        `Edit(${ruleAbsolute(plan.botsRoot)}/*/.claude/**)`,
        ...plan.adoptedProjects.map((dir) => `Edit(${ruleAbsolute(dir)}/.claude/**)`),
        ...secrets.map((secret) => `Read(${ruleAbsolute(secret)}${folders.has(secret) ? "/**" : ""})`),
        // A search would find what other conversations left in `tool-results`. The Claude installed here (2.1.346) has neither; Bash has both.
        ...(privacy ? ["Grep", "Glob"] : []),
        ...conversations.unread.map((files) => `Read(${ruleAbsolute(files)})`),
        ...conversations.unwritten.map((files) => `Edit(${ruleAbsolute(files)})`),
        ...lockedFiles.map((file) => `Edit(${ruleAbsolute(file)})`),
        ...lockedDirs.map((dir) => `Edit(${ruleAbsolute(dir)}/**)`),
        ...aboveRules(plan, botDir),
        // The guard lets T3's tools through by a list of its own; these also leave the tool list. Without it, none of them runs.
        ...(guard ? T3_ESCAPE_TOOLS.map(t3Tool) : [T3_SERVER]),
        ...memory["permissions.deny"],
      ],
      deniedMcpServers: memory.deniedMcpServers,
      // Not in a project, whose folders have instructions of the owner's.
      claudeMdExcludes: privacy ? nestedInstructions(botDir) : [],
      "hooks.PreToolUse": [
        ...(guard ? [{ matcher: T3_TOOL_MATCHER, hooks: [{ type: "command", command: guard }] }] : []),
        // Not in a project, whose file the owner's own sessions read: a bot made from one never works for anybody else.
        ...(outsideGuard && privacy
          ? [{ matcher: OUTSIDE_TOOL_MATCHER, hooks: [{ type: "command", command: outsideGuard }] }]
          : []),
      ],
    } as Record<string, unknown[]>,
  };
}

const slotOf = (node: Json, name: string): Slot => (name in node ? { had: true, before: node[name] } : { had: false });

/** The object that holds `key`'s last part, or null where a part on the way is missing or isn't an object. */
function find(settings: Json, key: string): [Json, string] | null {
  const parts = key.split(".");
  let node = settings;
  for (const name of parts.slice(0, -1)) {
    if (!isRecord(node[name])) return null;
    node = node[name];
  }
  return [node, parts.at(-1)!];
}

/** The same, making each missing part on the way (and recording it in `made`). */
function make(settings: Json, key: string, made: Record<string, Slot>): [Json, string] {
  const parts = key.split(".");
  let node = settings;
  parts.slice(0, -1).forEach((name, index) => {
    if (!isRecord(node[name])) {
      made[parts.slice(0, index + 1).join(".")] ??= slotOf(node, name);
      node[name] = {};
    }
    node = node[name] as Json;
  });
  return [node, parts.at(-1)!];
}

/** `current` with the hardening in, and the record of what went in. The user's keys stay; their lists keep their entries. */
export function applyClaudeHardening(
  current: Json,
  options: HardeningOptions,
): { settings: Json; record: HardeningRecord } {
  const settings = structuredClone(current);
  const record: HardeningRecord = { createdFile: false, values: {}, added: {}, made: {} };
  const { values, lists } = hardening(options);
  for (const [key, value] of Object.entries(values)) {
    const [node, name] = make(settings, key, record.made);
    record.values[key] = { ...slotOf(node, name), value };
    node[name] = value;
  }
  for (const [key, entries] of Object.entries(lists)) {
    if (!entries.length) continue;
    const [node, name] = make(settings, key, record.made);
    if (!Array.isArray(node[name])) {
      record.made[key] = slotOf(node, name);
      node[name] = [];
    }
    const list = node[name] as unknown[];
    const added = entries.filter(
      (entry, index) =>
        !list.some((had) => same(had, entry)) && entries.findIndex((other) => same(other, entry)) === index,
    );
    list.push(...added);
    if (added.length) record.added[key] = added;
  }
  return { settings, record };
}

/**
 * `current` without what `record` says Kinbot put in. What the user changed since stays theirs: a setting no longer
 * holding Kinbot's value is kept, and an object or list Kinbot made is removed only when nothing else is in it.
 */
export function removeClaudeHardening(current: Json, record: HardeningRecord): Json {
  const settings = structuredClone(current);
  for (const [key, added] of Object.entries(record.added)) {
    const found = find(settings, key);
    if (!found || !Array.isArray(found[0][found[1]])) continue;
    const [node, name] = found;
    node[name] = (node[name] as unknown[]).filter((entry) => !added.some((ours) => same(ours, entry)));
  }
  const putBack = (node: Json, name: string, slot: Slot) => {
    if (slot.had) node[name] = slot.before;
    else delete node[name];
  };
  for (const [key, slot] of Object.entries(record.values)) {
    const found = find(settings, key);
    if (found && JSON.stringify(found[0][found[1]]) === JSON.stringify(slot.value)) putBack(...found, slot);
  }
  // Deepest first, so an object Kinbot made inside another it made is gone before the outer one is checked.
  const made = Object.entries(record.made).toSorted(([a], [b]) => b.split(".").length - a.split(".").length);
  for (const [key, slot] of made) {
    const found = find(settings, key);
    if (found && isEmpty(found[0][found[1]])) putBack(...found, slot);
  }
  return settings;
}

/** Where the gateway keeps a bot's record: outside every bot's folder, in the folder the wrapper makes read-only. */
export const hardeningRecordFile = (kinbotHome: string, botDir: string) =>
  path.join(
    kinbotHome,
    "bin",
    "claude-hardening",
    `${createHash("sha256").update(path.resolve(botDir)).digest("hex").slice(0, 32)}.json`,
  );

const absent = (error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT") return null;
  throw error;
};

/**
 * (#167) Whether Claude's own sandbox is on in a bot's `.claude/settings.local.json`, as Kinbot put it there: its record says so and
 * the file still does. False for a file git tracks (the gateway leaves it alone), one that isn't JSON, or one whose sandbox was turned off.
 */
export async function hardeningActive(
  kinbotHome: string,
  botDir: string,
  platform: NodeJS.Platform = process.platform,
  /** (#78) Whether T3 starts the wrapper for this bot: on macOS the bot is hardened only then. */
  wrapped?: () => Promise<boolean>,
): Promise<boolean> {
  // (#78) On macOS the hardening turns Claude's own sandbox off (the wrapper's profile is the sandbox there), so that alone says nothing:
  // a bot whose Claude T3 starts without the wrapper (its Binary path changed) would have no sandbox at all.
  const want = platform !== "darwin";
  try {
    const record = JSON.parse(await fs.readFile(hardeningRecordFile(kinbotHome, botDir), "utf8")) as HardeningRecord;
    if (record.values?.["sandbox.enabled"]?.value !== want) return false;
    const settings: unknown = JSON.parse(
      await fs.readFile(path.join(botDir, ".claude", "settings.local.json"), "utf8"),
    );
    if (!(isRecord(settings) && isRecord(settings.sandbox) && settings.sandbox.enabled === want)) return false;
    return want || ((await wrapped?.()) ?? false);
  } catch {
    return false;
  }
}

/** The names in a folder's `.mcp.json`. The bot's own (`own`) is Kinbot's only while it is no link, which a bot could have made. */
async function serversIn(dir: string, own = false): Promise<string[]> {
  try {
    const file = path.join(dir, ".mcp.json");
    const handle = own ? await openNoLink(file) : await fs.open(file);
    const text = await handle.readFile("utf8").finally(() => handle.close());
    return Object.keys((JSON.parse(text) as { mcpServers?: object } | null)?.mcpServers ?? {});
  } catch {
    return [];
  }
}
async function serversAround(plan: IsolationPlan, botDir: string) {
  const dirs = [plan.home, ...plan.above.claude.accounts, ...foldersAbove(canonicalAbove(plan)).map(({ dir }) => dir)];
  const above = await Promise.all(dirs.filter((dir) => dir !== canonicalPath(botDir)).map((dir) => serversIn(dir)));
  return { own: await serversIn(botDir, true), above: above.flat() };
}

/**
 * Puts the hardening in a bot's `.claude/settings.local.json` (`enabled`), or only the ai-memory part (`privacy`), or takes
 * out exactly what Kinbot put there and forgets the record. Converges: run again, nothing changes; run after the plan or the
 * user's file changed, the old hardening comes out and the new goes in. With neither and no record, the file is not even read. A file
 * that isn't a JSON object is left alone (the wrapper still holds), and the answer says so.
 */
export async function syncClaudeHardening({
  enabled,
  privacy = false,
  recordFile,
  fresh = false,
  repair = false,
  ...options
}: HardeningOptions & {
  enabled: boolean;
  /**
   * (#111) `HardeningOptions.privacy`, false here unless asked: with it, a bot keeps the owner's ai-memory out even
   * while isolation is off (`privacyOnly`); without it, isolation on leaves the owner's ai-memory as it is (an adopted project).
   */
  privacy?: boolean;
  recordFile: string;
  /**
   * The gateway just made this bot, so nothing in its `settings.local.json` is the user's: a session that started
   * before the folder existed could write there (hooks, a status line, an `env`), and hardening keeps what it doesn't
   * own. The file starts over.
   */
  fresh?: boolean;
  /**
   * (#116) a `settings.local.json` that isn't a JSON object is the gateway's to rewrite (a bot in the bots' folder: the
   * file is a bot's own scratch, and one a bot broke on purpose would otherwise switch the hardening off). What was there is kept
   * beside it as `settings.local.json.invalid`. Without it the file is left alone, as a project's own file must be.
   */
  repair?: boolean;
}): Promise<"done" | "repaired" | "not an object"> {
  const prior: HardeningRecord | null = await fs
    .readFile(recordFile, "utf8")
    .then((text) => JSON.parse(text) as HardeningRecord, absent);
  const wanted = enabled || privacy;
  if (!wanted && !prior) return "done";
  const file = path.join(options.botDir, ".claude", "settings.local.json");
  const text = await fs.readFile(file, "utf8").catch(absent);
  let parsed: unknown = {};
  try {
    if (text !== null && !(wanted && fresh)) parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  let repaired = false;
  let current: Json;
  if (isRecord(parsed)) current = parsed;
  else {
    if (!(repair && wanted && text !== null)) return "not an object";
    await writeInside(options.botDir, `${file}.invalid`, text, 0o600);
    current = {};
    repaired = true;
  }
  const base = prior ? removeClaudeHardening(current, prior) : current;
  const write = async (settings: Json) => {
    const next = JSON.stringify(settings, null, 2) + "\n";
    if (next !== text) await writeInside(options.botDir, file, next, 0o600);
  };
  if (wanted) {
    const servers = enabled ? await serversAround(options.plan, options.botDir) : undefined;
    const { settings, record } = applyClaudeHardening(base, {
      ...(servers && { servers }),
      ...options,
      privacy,
      privacyOnly: !enabled,
    });
    record.createdFile = text === null || fresh || repaired || (prior?.createdFile ?? false);
    // The record goes first, so a crash between the two still knows what to take out.
    await fs.mkdir(path.dirname(recordFile), { recursive: true });
    await replaceFile(recordFile, JSON.stringify(record, null, 2) + "\n", 0o600);
    await write(settings);
    return repaired ? "repaired" : "done";
  }
  if (prior!.createdFile && isEmpty(base)) await removeInside(options.botDir, file);
  else if (text !== null) await write(base);
  await fs.rm(recordFile, { force: true });
  return "done";
}
