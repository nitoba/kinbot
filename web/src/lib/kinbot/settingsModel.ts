// The Settings page's data shape (delivery 8, "07 · Settings" in docs/design). Thirteen sections in four groups,
// and for each one the rows a person can find in it. The components draw these rows with this copy, so a row that is
// here is a row on the page, and search reads the same words the page shows. Nothing here knows React.
import { t } from "../i18n.ts";
import { queryTerms, fold } from "./chatSearch.ts";
import { HELPER_BOTS_COPY } from "../../../../shared/helper-bots.mts";

export type SectionId =
  | "general"
  | "appearance"
  | "notifications"
  | "voice"
  | "bots"
  | "permissions"
  | "models"
  | "room-router"
  | "connectors"
  | "vault"
  | "machines"
  | "remote-access"
  | "computer"
  | "updates"
  | "usage-stats"
  | "beta";

export type GroupId = "you" | "bots" | "access" | "system";

/** What a row needs from the device or the server before it exists. A row that needs nothing is always there. */
export type Need = "fullscreen" | "t3-transcription" | "main-profile" | "cloud-provider" | "cloud-model" | "router";

/** `tag` is a pill beside the label ("Experimental"), and `caution` one sentence under the label, before the helper. */
export type SettingRow = { id: string; label: string; helper: string; need?: Need; tag?: string; caution?: string };

export type SettingsSection = {
  id: SectionId;
  group: GroupId;
  label: string;
  subtitle: string;
  rows: readonly SettingRow[];
};

// Words looked up when read, not when this file loads: the language can change while the app runs.
const group = (id: GroupId) => ({
  id,
  get label() {
    return t(`settings.group.${id}`);
  },
});
export const GROUPS: readonly { id: GroupId; label: string }[] = [
  group("you"),
  group("bots"),
  group("access"),
  group("system"),
];

const row = (id: string, label: string, helper: string, need?: Need): SettingRow => ({ id, label, helper, need });

export const SECTIONS: readonly SettingsSection[] = [
  {
    id: "general",
    group: "you",
    get label() {
      return t("settings.nav.general");
    },
    subtitle: "Who you are and how the app talks to you.",
    rows: [
      row("general.name", "Your name", "Your Bots use it when they talk to you."),
      {
        id: "general.language",
        get label() {
          return t("language.label");
        },
        get helper() {
          return t("language.helper");
        },
        need: undefined,
      },
      row(
        "general.timezone",
        "Time zone",
        "Set automatically from this computer. Routines run on the T3 server's clock.",
      ),
      row(
        "general.voice-language",
        "Voice language",
        "For voice calls. Dictation has its own in Voice. A language that isn't Portuguese or English also sets dictation. Only on this device.",
      ),
      row(
        "general.t3-transcription",
        "Transcribe on T3 Code",
        "Dictation records here and your T3 Code server transcribes it, then discards the audio. Used automatically when this browser has no voice input.",
        "t3-transcription",
      ),
      row(
        "general.cloud-transcription",
        "Cloud transcription",
        "Beta. Transcribe with OpenAI or Gemini: the gateway sends the audio to the provider you pick. Off keeps the browser or T3 Code.",
      ),
      row(
        "general.cloud-key",
        "API key",
        "Saved and encrypted on the gateway. Paste a new one to replace it.",
        "cloud-provider",
      ),
      row(
        "general.cloud-model",
        "Transcription model",
        "Which model the provider uses to write your words.",
        "cloud-model",
      ),
      row(
        "general.setup-guide",
        "Setup guide",
        "Walk through T3 Code, AI accounts, a new bot, the app and notifications again. What's done stays done.",
      ),
      row("general.sign-out", "Sign out", "Leave this device. Your Bots keep running."),
    ],
  },
  {
    id: "appearance",
    group: "you",
    get label() {
      return t("settings.nav.appearance");
    },
    subtitle: "Changes show right away. Theme and colours sync across your devices.",
    rows: [
      row("appearance.theme", "Theme", "Follow your system, or pick light or dark."),
      row(
        "appearance.themes",
        "Themes",
        "Pick a preset, make your own, or bring one in from T3 Code. Import, export and new theme.",
      ),
      row("appearance.size", "Interface size", "Makes everything bigger or smaller, like zoom."),
      row("appearance.corners", "Corners", "How round buttons, cards and fields are: sharp, soft or round."),
      row("appearance.font", "Font", "The app's text: Geist, Inter or the system's. Code stays monospace."),
      row("appearance.accent", "Accent", "Use each bot's colour for its buttons, or keep everything neutral."),
      row(
        "appearance.sidebar",
        "Sidebar",
        "Collapsed shows faces only; expanded shows names and live status. ⌘B toggles. Only on this device.",
      ),
      row(
        "appearance.fullscreen",
        "Full screen",
        "Hide the status bar on mobile. Comes back after a tap.",
        "fullscreen",
      ),
    ],
  },
  {
    id: "notifications",
    group: "you",
    get label() {
      return t("settings.nav.notifications");
    },
    subtitle: "Push to your devices when a bot needs you or finishes something you asked.",
    rows: [
      row(
        "notifications.device",
        "Push on this device",
        "Approvals, questions, failed routines and finished work reach you even with the tab closed.",
      ),
    ],
  },
  {
    id: "voice",
    group: "you",
    get label() {
      return t("settings.nav.voice");
    },
    subtitle: "Talk to your bots and hear them answer.",
    rows: [
      row("voice.language", "Language", "How the microphone listens."),
      row("voice.try", "Try it", "Say something with English words in it."),
      row("voice.voice", "Voice", "From this device. Other devices pick their own."),
      row("voice.speed", "Speed", "How fast replies are read."),
      row("voice.read-aloud", "Read new replies aloud", "Only while the chat is open and the phone isn't on silent."),
      row("voice.preview", "Preview", "Hear the voice and the speed you picked."),
      row("voice.device", "This device", "Free, private, works offline. Good for most people."),
      row(
        "voice.service",
        "An OpenAI-compatible service",
        "Better with mixed languages. Your audio goes to that service. Address, key and model; Test & save checks them first.",
      ),
    ],
  },
  {
    id: "bots",
    group: "bots",
    get label() {
      return t("settings.nav.bots");
    },
    subtitle: "Sections group bots in the sidebar and the bot map. Drag to reorder.",
    rows: [
      row("bots.new", "New bot", "Start a bot with its own face, name and model."),
      row(
        "bots.adopt",
        "From a project",
        "Pick one of this computer's T3 projects. The Bot works in its folder, and git never sees its files.",
      ),
      row("bots.section", "New section", "Add an empty section to put bots in. Drag a bot into it, or use its “…”."),
      row(
        "bots.list",
        "Your Bots",
        "Each bot, its folder and the section it is in. A bot made from a project can turn back into a plain project.",
      ),
      row(
        "bots.import",
        "Import Bot…",
        "Create a Bot from a ZIP exported from another Kinbot. You review its instructions, memory, skills and routines before anything is written.",
      ),
      row(
        "bots.spending",
        "Spending limits",
        "Cap what each bot may spend in a month. It warns at 80% and pauses at 100%, and you can continue anyway.",
      ),
      row("bots.skills", "Skills", "What your Bots know how to do, and the ones you add."),
    ],
  },
  {
    id: "permissions",
    group: "bots",
    get label() {
      return t("settings.nav.permissions");
    },
    subtitle:
      "How much each bot can do before it asks you. Never allow rules are enforced by Kinbot; your Always ask list goes to every bot as an instruction that T3 doesn't enforce.",
    rows: [
      row("permissions.default", "Approvals", "The default for new bots: provider approval checks before actions run."),
      row("permissions.per-bot", "Access per bot", "Ask first, Auto-review or Full access, one bot at a time."),
      row(
        "permissions.bot-rules",
        "Rules per bot",
        "Always allow and Never allow rules for each bot. Kinbot enforces them, Full access included.",
      ),
      row(
        "permissions.always-ask",
        "Always ask",
        "Bots are told to stop and ask when an action matches, even with full access.",
      ),
      row(
        "permissions.allow",
        "Allow without asking",
        "Bots are told they can go on without asking when an action matches.",
      ),
      row("permissions.helper-bots", HELPER_BOTS_COPY.settings.label, HELPER_BOTS_COPY.settings.helper),
      row(
        "permissions.chat-permissions",
        "Chats can give permissions",
        "Threads your Bots and other chats start or message act on those requests as if you'd typed them, without asking you to confirm again.",
      ),
      {
        ...row(
          "permissions.isolation",
          "Isolate bots from Kinbot's secrets",
          "Linux only, and needs a Kinbot password. Makes Kinbot's vault key and tokens harder for a bot to reach: Claude Code runs in a sandbox that hides them and keeps the files a bot could use to undo it read-only. While it's on, bots can't start or message other threads, Bots or machines, routines only post in the bot's own chat, new bots start on Claude, your config folders (~/.config, ~/.local/bin) are read-only for bots, and a bot's shell commands can't reach servers on this computer (localhost) and can only write inside their own folder. Kinbot asks for your password on this computer too, and common browsers' profile folders, and other apps' saved cookies, are hidden from bots. The internet stays on. It lowers the risk, it doesn't remove it: bots on Codex aren't isolated and can read what Claude bots leave in the bots folder, and every bot can still use the signed-in browser and your connected apps. Turning it off puts each bot's Claude settings back as they were.",
        ),
        tag: "Experimental",
        caution:
          "It lowers the risk of a bot reading Kinbot's secrets but doesn't remove it: a bot still runs as your user.",
      },
    ],
  },
  {
    id: "models",
    group: "bots",
    get label() {
      return t("settings.nav.models");
    },
    subtitle: "Defaults for new bots and chats. Each bot and routine can pick its own.",
    rows: [
      row("models.default", "Default model", "Used for new Bots. Each Bot can switch in its details."),
      row(
        "models.backup",
        "Backup model",
        "T3 uses it for new threads when the default model is out of usage. Routines in their own conversation keep their model.",
      ),
      row(
        "models.avatar",
        "Avatar drawing model",
        "Draws the avatars you describe in a Bot's avatar editor, under Drawn by your Bots.",
      ),
      row("models.providers", "Providers", "Sign in to a provider, or install it, so your bots can use it."),
      row("models.usage", "Plan usage", "How much of each provider's plan your Bots have used."),
    ],
  },
  {
    id: "room-router",
    group: "bots",
    get label() {
      return t("settings.nav.room-router");
    },
    subtitle:
      "Optional. In a room, when nobody is @mentioned, a small decision model picks which bot answers. Without it, the room's lead answers, as today.",
    rows: [
      row(
        "room-router.model",
        "Decision model",
        "A small model that reads the room's last few messages and picks one bot, or nobody. Bots never see its key.",
      ),
      row("room-router.limit", "Daily limit", "After it, the lead answers until tomorrow.", "router"),
    ],
  },
  {
    id: "connectors",
    group: "access",
    // Words looked up when read, not when this file loads: the language can change while the app runs.
    get label() {
      return t("connectors.section.label");
    },
    get subtitle() {
      return t("connectors.section.subtitle");
    },
    rows: [
      {
        id: "connectors.apps",
        get label() {
          return t("connectors.apps.title");
        },
        get helper() {
          return t("connectors.apps.subtitle");
        },
      },
      {
        id: "connectors.mcp",
        get label() {
          return t("connectors.tools.title");
        },
        // Where the old name still finds it: a search for "MCP servers" lands on the tools.
        get helper() {
          return t("connectors.tools.helper");
        },
      },
    ],
  },
  {
    id: "vault",
    group: "access",
    get label() {
      return t("settings.nav.vault");
    },
    subtitle:
      "Logins and contact info your bots can use. Encrypted on this machine; bots never see a password, only use it.",
    rows: [
      row(
        "vault.items",
        "Vault items",
        "Search, add, import from a CSV, reveal, copy and export your logins and contact info.",
      ),
    ],
  },
  {
    id: "machines",
    group: "access",
    get label() {
      return t("settings.nav.machines");
    },
    subtitle: "Computers linked to this Kinbot. Coding work runs where you choose.",
    rows: [
      row(
        "machines.linked",
        "Linked computers",
        "The computers your T3 Code links or Tailscale finds, and failover between Kinbot nodes.",
      ),
      row(
        "machines.work",
        "Where work runs",
        "Where coding work starts (repos, builds, tests), and where it goes while that computer is away. Each Bot can choose differently in its details.",
      ),
    ],
  },
  {
    id: "remote-access",
    group: "access",
    get label() {
      return t("settings.nav.remote-access");
    },
    subtitle: "Open Kinbot on your phone and other computers. Pick one way in; you can turn on more.",
    rows: [
      row(
        "remote.ways",
        "Ways in",
        "Tailscale, a Cloudflare link or your own domain, with its address, QR code and the password for a public link.",
      ),
    ],
  },
  {
    id: "computer",
    group: "access",
    get label() {
      return t("settings.nav.computer");
    },
    subtitle: "A remote desktop bots can see and control, for apps that have no API.",
    rows: [
      row(
        "computer.info",
        "Bot's computer",
        "All your Bots share this computer: its files, browser and sign-ins. Its connection, the Bots folder and the agent runtime.",
      ),
      row(
        "computer.desktop",
        "Remote desktop address",
        "Show a desktop your Bots share, such as noVNC on a virtual screen, in the Computer view instead of T3's browser.",
      ),
      row(
        "computer.desktop-how",
        "How Bots drive it",
        "A note for every Bot's instructions, such as Chrome over CDP at a local address, or xdotool with a display.",
      ),
      row(
        "computer.connectors",
        "MCP servers moved to Connectors",
        "The tools your Bots use, and their sign-ins, are in Settings › Connectors now, with your connected apps.",
      ),
      row("computer.connect-apps", "Connect apps", "Search plugins and connect the apps your Bots can use."),
    ],
  },
  {
    id: "updates",
    group: "system",
    get label() {
      return t("settings.nav.updates");
    },
    subtitle:
      "Kinbot checks for new versions every day. Installing restarts the service and rolls back if it doesn't start.",
    rows: [
      row("updates.version", "Version", "The version you run, what a newer one adds, and Install and restart."),
      row(
        "updates.auto",
        "Install automatically",
        "Installs new releases when no Bot is working or waiting on you, and restarts Kinbot.",
      ),
      row("updates.t3", "T3 Code", "The T3 Code server this app talks to."),
    ],
  },
  {
    id: "usage-stats",
    group: "system",
    get label() {
      return t("settings.nav.usage-stats");
    },
    subtitle: "Anonymous stats help the Kinbot project. Off unless you turn them on.",
    rows: [
      row("usage-stats.share", "Share anonymous usage stats", "Once a day. No messages, names, files or logins, ever."),
    ],
  },
  {
    id: "beta",
    group: "system",
    get label() {
      return t("settings.nav.beta");
    },
    subtitle: "Experimental features. They may change or go away.",
    rows: [
      row(
        "beta.projects",
        "Projects board",
        "A live board of your projects, to-dos, machines and what runs where, kept up to date by you and your Bots.",
      ),
      row(
        "beta.settleBotThreads",
        "Settle Bot threads in T3 Code",
        "Keeps T3 Code's sidebar for your own threads. Bot threads, their subagents and their routines are settled once they go quiet; a new message wakes one as usual.",
      ),
      row(
        "beta.profiles",
        "User profiles",
        "Separate profiles on this computer, each with its own Bots, rooms, settings and Vault. Profiles open only on this device.",
        "main-profile",
      ),
    ],
  },
];

export const SECTION_IDS = SECTIONS.map((section) => section.id);

export const sectionOf = (id: string | null | undefined): SettingsSection | null =>
  SECTIONS.find((section) => section.id === id) ?? null;

export const isSectionId = (value: unknown): value is SectionId => SECTIONS.some((section) => section.id === value);

/** Where the modal's panes went. The modal's `settingsPane` is what every old call site still sets before it opens Settings. */
const LEGACY_PANES: Record<string, SectionId | null> = {
  overview: null,
  general: "general",
  account: "general",
  timezone: "general",
  bots: "bots",
  appearance: "appearance",
  computer: "computer",
  machines: "machines",
  mcp: "connectors",
  permissions: "permissions",
  notifications: "notifications",
  vault: "vault",
  access: "remote-access",
  updates: "updates",
  beta: "beta",
  "usage-stats": "usage-stats",
  usage: "models",
  models: "models",
};

/** The section a legacy pane id (or a section id) names; null for the modal's overview, which a phone shows as its list. */
export function sectionForPane(pane: string | null | undefined): SectionId | null {
  if (!pane) return null;
  return isSectionId(pane) ? pane : (LEGACY_PANES[pane] ?? null);
}

/** What the device and the server allow right now, so a row that needs one isn't searched for in vain. */
export type Env = Partial<Record<Need, boolean>>;

/** The rows of a section that exist in this environment. */
export function rowsOf(section: SettingsSection, env: Env): SettingRow[] {
  return section.rows.filter((entry) => !entry.need || env[entry.need] === true);
}

export const rowMatches = (entry: SettingRow, query: string) =>
  matches([entry.label, entry.tag, entry.caution, entry.helper].filter(Boolean).join(" "), query);

function matches(text: string, query: string) {
  const folded = fold(text).text;
  const terms = queryTerms(query);
  return terms.length > 0 && terms.every((term) => folded.includes(term));
}

export type SearchResult = {
  /** The sections still in the nav, in nav order. */
  sections: SettingsSection[];
  /** Per section, the rows that match. A section that matched by its name alone has none and shows everything. */
  rows: ReadonlyMap<SectionId, ReadonlySet<string>>;
};

/** A query of nothing keeps the whole nav. Otherwise a section stays when its name or any of its rows matches. */
export function searchSettings(query: string, env: Env): SearchResult {
  const rows = new Map<SectionId, Set<string>>();
  if (!query.trim()) return { sections: [...SECTIONS], rows };
  const sections = SECTIONS.filter((section) => {
    const hits = rowsOf(section, env).filter((entry) => rowMatches(entry, query));
    if (hits.length) rows.set(section.id, new Set(hits.map((hit) => hit.id)));
    return hits.length > 0 || matches(section.label, query);
  });
  return { sections, rows };
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** What a screen reader hears as the search narrows: "3 settings in 2 sections". Nothing with no query or no result. */
export function searchSummary(query: string, result: SearchResult): string {
  if (!query.trim() || result.sections.length === 0) return "";
  const rows = [...result.rows.values()].reduce((sum, hits) => sum + hits.size, 0);
  const sections = count(result.sections.length, "section");
  return rows ? `${count(rows, "setting")} in ${sections}` : sections;
}

/** The section's first matching row, for the page to scroll to. */
export function firstMatch(result: SearchResult, section: SectionId, env: Env): string | null {
  const hits = result.rows.get(section);
  const found = rowsOf(sectionOf(section)!, env).find((entry) => hits?.has(entry.id));
  return found?.id ?? null;
}

/** The right-hand value a section shows in the phone's list (board "07 · Settings · Mobile list"), from facts the app already holds. */
export function sectionValue(
  id: SectionId,
  facts: { fullAccessBots: number; remoteWay?: string | null },
): { text: string; tone?: "warn" } | null {
  if (id === "permissions" && facts.fullAccessBots > 0)
    return { text: `${facts.fullAccessBots} full access`, tone: "warn" };
  if (id === "remote-access" && facts.remoteWay) return { text: facts.remoteWay };
  return null;
}
