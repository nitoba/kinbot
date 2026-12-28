// The Settings page's data shape (delivery 8, "07 · Settings" in docs/design). Thirteen sections in four groups,
// and for each one the rows a person can find in it. The components draw these rows with this copy, so a row that is
// here is a row on the page, and search reads the same words the page shows. Nothing here knows React.
import { t } from "../i18n.ts";
import type { MessageKey } from "../../../../shared/i18n/index.mts";
import { queryTerms, fold } from "./chatSearch.ts";

export type SectionId =
  | "account"
  | "organization"
  | "people"
  | "roles"
  | "team-usage"
  | "log"
  | "general"
  | "appearance"
  | "notifications"
  | "voice"
  | "bots"
  | "permissions"
  | "models"
  | "usage"
  | "room-router"
  | "connectors"
  | "vault"
  | "machines"
  | "remote-access"
  | "channels"
  | "computer"
  | "updates"
  | "usage-stats"
  | "beta";

export type GroupId = "you" | "bots" | "access" | "system" | "advanced";

/** What a row needs from the device or the server before it exists. A row that needs nothing is always there. */
export type Need =
  | "fullscreen"
  | "t3-transcription"
  | "main-profile"
  | "cloud-provider"
  | "cloud-model"
  | "router"
  | "account" // the install has an account
  | "no-account" // it is from before accounts, and nothing asked for one yet
  | "reserve" // (#423) somebody chose a reserve model: until then its part of the page is one card
  | "sign-out"; // there is a session to leave: the account's, or the app password's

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
const groupOfId = (id: GroupId) => ({
  id,
  get label() {
    return t(`settings.group.${id}`);
  },
});
/** The groups of the nav, in order. "advanced" is the last one: closed until a section in it is open or a search lands there. */
export const GROUPS: readonly { id: GroupId; label: string }[] = [
  groupOfId("you"),
  groupOfId("bots"),
  groupOfId("access"),
  groupOfId("system"),
  groupOfId("advanced"),
];

/** The sections a closed "Advanced" group holds. Search still finds their rows. */
export const ADVANCED_SECTIONS: readonly SectionId[] = ["room-router", "machines", "computer", "usage-stats", "beta"];

/** A row whose label and helper are in the catalog (`settings.row.<id>` and `.help`), read when asked. */
function row(
  id: string,
  label: MessageKey,
  helper: MessageKey,
  need?: Need,
  more?: { tag: MessageKey; caution: MessageKey },
): SettingRow {
  return {
    id,
    get label() {
      return t(label);
    },
    get helper() {
      return t(helper);
    },
    need,
    ...(more
      ? {
          get tag() {
            return t(more.tag);
          },
          get caution() {
            return t(more.caution);
          },
        }
      : {}),
  };
}

type SectionKeys = {
  id: SectionId;
  group: GroupId;
  label: MessageKey;
  subtitle: MessageKey;
  rows: readonly SettingRow[];
};
const build = ({ id, group, label, subtitle, rows }: SectionKeys): SettingsSection => ({
  id,
  group,
  get label() {
    return t(label);
  },
  get subtitle() {
    return t(subtitle);
  },
  rows,
});

export const SECTIONS: readonly SettingsSection[] = [
  build({
    id: "account",
    group: "you",
    label: "account.settings.title",
    subtitle: "account.settings.sub",
    rows: [
      row("account.name", "settings.row.general.name", "settings.row.general.name.help"),
      row("account.invite", "account.invite.title", "account.invite.text", "no-account"),
      row("account.email", "account.settings.email", "account.row.email.help", "account"),
      row("account.password", "account.settings.password", "account.row.password.help", "account"),
      row("account.two-steps", "account.settings.two", "account.settings.two.off", "account"),
      row("account.devices", "account.settings.devices", "account.settings.devices.sub", "account"),
      row("account.keys", "account.keys.title", "account.keys.sub"),
      row("account.sign-out", "settings.row.general.sign-out", "settings.row.general.sign-out.help", "sign-out"),
    ],
  }),
  // (#306) The current organization: its name, logo and colour, its AI account and data, what's in it, and deleting it.
  build({
    id: "organization",
    group: "you",
    label: "org.kind",
    subtitle: "org.settings.lead",
    rows: [
      row("organization.name", "org.name", "org.logo.hint"),
      row("organization.account", "org.ai.title", "org.data.lead"),
      row("organization.delete", "org.delete.row", "org.delete.empty"),
    ],
  }),
  // (organizations stage 2) Who is in the organization in view, the invites that wait, and what each person may do.
  build({
    id: "people",
    group: "you",
    label: "people.settings.title",
    subtitle: "people.settings.sub",
    rows: [
      row("people.list", "people.settings.title", "people.settings.sub"),
      row("people.invite", "people.invite", "people.invite.sheet.lead"),
    ],
  }),
  // (organizations stage 4) What each role of the organization in view may do, the ready-made ones and its own.
  build({
    id: "roles",
    group: "you",
    label: "people.roles.title",
    subtitle: "people.roles.sub",
    rows: [row("roles.list", "people.roles.title", "people.roles.sub")],
  }),
  // (organizations stage 3) What the organization used this month, by room and person, and its limits: admins and the owner.
  build({
    id: "team-usage",
    group: "you",
    label: "teamUsage.title",
    subtitle: "teamUsage.sub",
    rows: [
      row("team-usage.month", "teamUsage.title", "teamUsage.sub"),
      row("team-usage.limits", "teamUsage.setLimit", "teamUsage.editor.usd"),
    ],
  }),
  // (organizations stage 4) The action log, "Registro": who did what, and when. Admins and the owner.
  build({
    id: "log",
    group: "you",
    label: "orgLog.title",
    subtitle: "orgLog.sub",
    rows: [row("log.list", "orgLog.title", "orgLog.sub")],
  }),
  build({
    id: "general",
    group: "you",
    label: "settings.nav.general",
    subtitle: "settings.sub.general",
    rows: [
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
      row("general.timezone", "settings.row.general.timezone", "settings.row.general.timezone.help"),
      row("general.voice-language", "settings.row.general.voice-language", "settings.row.general.voice-language.help"),
      row(
        "general.cloud-transcription",
        "settings.row.general.cloud-transcription",
        "settings.row.general.cloud-transcription.help",
      ),
      row(
        "general.cloud-key",
        "settings.row.general.cloud-key",
        "settings.row.general.cloud-key.help",
        "cloud-provider",
      ),
      row(
        "general.cloud-model",
        "settings.row.general.cloud-model",
        "settings.row.general.cloud-model.help",
        "cloud-model",
      ),
      row("general.setup-guide", "settings.row.general.setup-guide", "settings.row.general.setup-guide.help"),
    ],
  }),
  build({
    id: "appearance",
    group: "you",
    label: "settings.nav.appearance",
    subtitle: "settings.sub.appearance",
    rows: [
      row("appearance.theme", "settings.row.appearance.theme", "settings.row.appearance.theme.help"),
      row("appearance.themes", "settings.row.appearance.themes", "settings.row.appearance.themes.help"),
      row("appearance.size", "settings.row.appearance.size", "settings.row.appearance.size.help"),
      row("appearance.corners", "settings.row.appearance.corners", "settings.row.appearance.corners.help"),
      row("appearance.font", "settings.row.appearance.font", "settings.row.appearance.font.help"),
      row("appearance.accent", "settings.row.appearance.accent", "settings.row.appearance.accent.help"),
      row("appearance.sides", "settings.row.appearance.sides", "settings.row.appearance.sides.help"),
      row(
        "appearance.link-previews",
        "settings.row.appearance.link-previews",
        "settings.row.appearance.link-previews.help",
      ), // #302
      row("appearance.width", "settings.row.appearance.width", "settings.row.appearance.width.help"),
      row("appearance.sidebar", "settings.row.appearance.sidebar", "settings.row.appearance.sidebar.help"),
      row("appearance.sidebar-all", "settings.row.appearance.sidebar-all", "settings.row.appearance.sidebar-all.help"),
      row(
        "appearance.fullscreen",
        "settings.row.appearance.fullscreen",
        "settings.row.appearance.fullscreen.help",
        "fullscreen",
      ),
    ],
  }),
  build({
    id: "notifications",
    group: "you",
    label: "settings.nav.notifications",
    subtitle: "notify.page.sub",
    rows: [
      row("notifications.device", "settings.row.notifications.device", "settings.row.notifications.device.help"),
      row("notifications.quiet", "notify.quiet.title", "notify.quiet.hint"), // #289
      row("notifications.kinds", "notify.kinds.title", "notify.kinds.help"),
      row("notifications.bots", "notify.bots.title", "notify.bots.help"),
    ],
  }),
  build({
    id: "voice",
    group: "you",
    label: "settings.nav.voice",
    subtitle: "settings.sub.voice",
    rows: [
      row("voice.hold", "settings.row.voice.hold", "settings.row.voice.hold.help"), // #298
      row("voice.hands-free", "settings.row.voice.hands-free", "settings.row.voice.hands-free.help"),
      row("voice.mic", "settings.row.voice.mic", "settings.row.voice.mic.help"),
      row("voice.send-as", "settings.row.voice.send-as", "settings.row.voice.send-as.help"),
      row("voice.language", "settings.row.voice.language", "settings.row.voice.language.help"),
      row("voice.try", "settings.row.voice.try", "settings.row.voice.try.help"),
      row("voice.voice", "settings.row.voice.voice", "settings.row.voice.voice.help"),
      row("voice.speed", "settings.row.voice.speed", "settings.row.voice.speed.help"),
      row("voice.read-aloud", "settings.row.voice.read-aloud", "settings.row.voice.read-aloud.help"),
      row("voice.preview", "settings.row.voice.preview", "settings.row.voice.preview.help"),
      row("voice.reply-voices", "settings.row.voice.reply-voices", "settings.row.voice.reply-voices.help"),
      row("voice.bot-voices", "settings.row.voice.bot-voices", "settings.row.voice.bot-voices.help"),
      row("voice.local", "settings.row.voice.local", "settings.row.voice.local.help", "t3-transcription"),
      row("voice.browser", "settings.row.voice.browser", "settings.row.voice.browser.help"),
      row("voice.service", "settings.row.voice.service", "settings.row.voice.service.help"),
    ],
  }),
  build({
    id: "bots",
    group: "bots",
    label: "settings.nav.bots",
    subtitle: "settings.sub.bots",
    rows: [
      row("bots.new", "settings.row.bots.new", "settings.row.bots.new.help"),
      row("bots.adopt", "settings.row.bots.adopt", "settings.row.bots.adopt.help"),
      row("bots.section", "settings.row.bots.section", "settings.row.bots.section.help"),
      row("bots.list", "settings.row.bots.list", "settings.row.bots.list.help"),
      row("bots.import", "settings.row.bots.import", "settings.row.bots.import.help"),
      row("bots.spending", "settings.row.bots.spending", "settings.row.bots.spending.help"),
      row("bots.skills", "settings.row.bots.skills", "settings.row.bots.skills.help"),
    ],
  }),
  build({
    id: "permissions",
    group: "bots",
    label: "settings.nav.permissions",
    subtitle: "settings.sub.permissions",
    rows: [
      row("permissions.default", "settings.row.permissions.default", "settings.row.permissions.default.help"),
      row("permissions.per-bot", "settings.row.permissions.per-bot", "settings.row.permissions.per-bot.help"),
      row("permissions.bot-rules", "settings.row.permissions.bot-rules", "settings.row.permissions.bot-rules.help"),
      row("permissions.always-ask", "settings.row.permissions.always-ask", "settings.row.permissions.always-ask.help"),
      row("permissions.allow", "settings.row.permissions.allow", "settings.row.permissions.allow.help"),
      {
        id: "permissions.helper-bots",
        get label() {
          return t("helperBots.label");
        },
        get helper() {
          return t("helperBots.helper");
        },
      },
      row(
        "permissions.chat-permissions",
        "settings.row.permissions.chat-permissions",
        "settings.row.permissions.chat-permissions.help",
      ),
      row(
        "permissions.isolation",
        "settings.row.permissions.isolation",
        "settings.row.permissions.isolation.help",
        undefined,
        { tag: "settings.row.permissions.isolation.tag", caution: "settings.row.permissions.isolation.caution" },
      ),
    ],
  }),
  build({
    id: "models",
    group: "bots",
    label: "settings.nav.models",
    subtitle: "settings.sub.models",
    rows: [
      row("models.default", "settings.row.models.default", "settings.row.models.default.help"),
      row("models.backup", "settings.row.models.backup", "settings.row.models.backup.help"),
      row("models.avatar", "settings.row.models.avatar", "settings.row.models.avatar.help"),
      row("models.providers", "settings.row.models.providers", "settings.row.models.providers.help"),
      row("models.usage", "settings.row.models.usage", "settings.row.models.usage.help"),
    ],
  }),
  build({
    id: "usage",
    group: "bots",
    label: "plan.nav",
    subtitle: "plan.sub",
    rows: [
      row("usage.forecast", "plan.row.forecast", "plan.row.forecast.help"),
      row("usage.reserve", "reserve.row.auto", "reserve.row.auto.help", "reserve"),
      row("usage.reservePlans", "reserve.title", "reserve.row.plans.help"),
      row("usage.reserveAt", "reserve.row.at", "reserve.row.at.help", "reserve"),
      row("usage.reserveBots", "reserve.row.bots", "reserve.hint", "reserve"),
      row("usage.prices", "plan.row.prices", "plan.row.prices.help"),
      row("usage.unit", "plan.row.unit", "plan.row.unit.help"),
      row("usage.warn", "plan.row.warn", "plan.row.warn.help"),
      row("usage.pause", "plan.row.pause", "plan.row.pause.help"),
      row("usage.top", "plan.row.top", "plan.row.top.help"),
    ],
  }),
  build({
    id: "connectors",
    group: "access",
    label: "connectors.section.label",
    subtitle: "connectors.section.subtitle",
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
  }),
  build({
    id: "vault",
    group: "access",
    label: "settings.nav.vault",
    subtitle: "settings.sub.vault",
    rows: [row("vault.items", "settings.row.vault.items", "settings.row.vault.items.help")],
  }),
  build({
    id: "remote-access",
    group: "access",
    label: "settings.nav.remote-access",
    subtitle: "settings.sub.remote-access",
    rows: [row("remote.ways", "settings.row.remote.ways", "settings.row.remote.ways.help")],
  }),
  // (#74) Talking to the bots from a messaging app: Telegram, and WhatsApp on the owner's own number.
  build({
    id: "channels",
    group: "access",
    label: "settings.nav.channels",
    subtitle: "settings.sub.channels",
    rows: [
      row("channels.telegram", "settings.row.channels.telegram", "settings.row.channels.telegram.help"),
      row("channels.answers", "settings.row.channels.answers", "settings.row.channels.answers.help"),
      row("channels.needsYou", "settings.row.channels.needsYou", "settings.row.channels.needsYou.help"),
      row("channels.voice", "settings.row.channels.voice", "settings.row.channels.voice.help"),
      row("channels.whatsapp", "settings.row.channels.whatsapp", "settings.row.channels.whatsapp.help"),
      row("channels.wa.answers", "settings.row.channels.answers", "settings.row.channels.wa.answers.help"),
      row("channels.wa.needsYou", "settings.row.channels.needsYou", "settings.row.channels.wa.needsYou.help"),
      row("channels.wa.voice", "settings.row.channels.voice", "settings.row.channels.voice.help"),
    ],
  }),
  build({
    id: "updates",
    group: "system",
    label: "settings.nav.updates",
    subtitle: "settings.sub.updates",
    rows: [
      row("updates.version", "settings.row.updates.version", "settings.row.updates.version.help"),
      row("updates.auto", "settings.row.updates.auto", "settings.row.updates.auto.help"),
      row("updates.t3", "settings.row.updates.t3", "settings.row.updates.t3.help"),
    ],
  }),
  build({
    id: "room-router",
    group: "advanced",
    label: "settings.nav.room-router",
    subtitle: "settings.sub.room-router",
    rows: [
      row("room-router.model", "settings.row.room-router.model", "settings.row.room-router.model.help"),
      row("room-router.limit", "settings.row.room-router.limit", "settings.row.room-router.limit.help", "router"),
    ],
  }),
  build({
    id: "machines",
    group: "advanced",
    label: "settings.nav.machines",
    subtitle: "settings.sub.machines",
    rows: [
      row("machines.linked", "settings.row.machines.linked", "settings.row.machines.linked.help"),
      row("machines.work", "settings.row.machines.work", "settings.row.machines.work.help"),
    ],
  }),
  build({
    id: "computer",
    group: "advanced",
    label: "settings.nav.computer",
    subtitle: "settings.sub.computer",
    rows: [
      row("computer.info", "settings.row.computer.info", "settings.row.computer.info.help"),
      row("computer.desktop", "settings.row.computer.desktop", "settings.row.computer.desktop.help"),
      row("computer.desktop-how", "settings.row.computer.desktop-how", "settings.row.computer.desktop-how.help"),
      row("computer.connectors", "settings.row.computer.connectors", "settings.row.computer.connectors.help"),
      row("computer.connect-apps", "settings.row.computer.connect-apps", "settings.row.computer.connect-apps.help"),
    ],
  }),
  build({
    id: "usage-stats",
    group: "advanced",
    label: "settings.nav.usage-stats",
    subtitle: "settings.sub.usage-stats",
    rows: [row("usage-stats.share", "settings.row.usage-stats.share", "settings.row.usage-stats.share.help")],
  }),
  build({
    id: "beta",
    group: "advanced",
    label: "settings.nav.beta",
    subtitle: "settings.sub.beta",
    rows: [
      row("beta.projects", "settings.row.beta.projects", "settings.row.beta.projects.help"),
      row("beta.roomFolder", "settings.row.beta.roomFolder", "settings.row.beta.roomFolder.help"),
      row("beta.settleBotThreads", "settings.row.beta.settleBotThreads", "settings.row.beta.settleBotThreads.help"),
      row("beta.profiles", "settings.row.beta.profiles", "settings.row.beta.profiles.help", "main-profile"),
    ],
  }),
];

export const SECTION_IDS = SECTIONS.map((section) => section.id);

export const sectionOf = (id: string | null | undefined): SettingsSection | null =>
  SECTIONS.find((section) => section.id === id) ?? null;

export const isSectionId = (value: unknown): value is SectionId => SECTIONS.some((section) => section.id === value);

/** Where the modal's panes went. The modal's `settingsPane` is what every old call site still sets before it opens Settings. */
const LEGACY_PANES: Record<string, SectionId | null> = {
  overview: null,
  general: "general",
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
  usage: "usage",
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

/** Whether the query is the start of a group's name ("Adv", "Advanced"): the group's sections all stay then. */
const namesGroup = (id: GroupId, query: string) => {
  const typed = fold(query.trim()).text;
  return typed.length > 2 && fold(t(`settings.group.${id}`)).text.startsWith(typed);
};

/** A query of nothing keeps the whole nav. Otherwise a section stays when its name, its group's name or any of its rows matches. */
export function searchSettings(query: string, env: Env): SearchResult {
  const rows = new Map<SectionId, Set<string>>();
  if (!query.trim()) return { sections: [...SECTIONS], rows };
  const sections = SECTIONS.filter((section) => {
    const hits = rowsOf(section, env).filter((entry) => rowMatches(entry, query));
    if (hits.length) rows.set(section.id, new Set(hits.map((hit) => hit.id)));
    return hits.length > 0 || matches(section.label, query) || namesGroup(section.group, query);
  });
  return { sections, rows };
}

/** What a screen reader hears as the search narrows: "3 settings in 2 sections". Nothing with no query or no result. */
export function searchSummary(query: string, result: SearchResult): string {
  if (!query.trim() || result.sections.length === 0) return "";
  const rows = [...result.rows.values()].reduce((sum, hits) => sum + hits.size, 0);
  return rows
    ? t("settings.summary.rows", { rows, sections: result.sections.length })
    : t("settings.summary.sections", { count: result.sections.length });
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
  facts: { fullAccessBots: number; remoteWay?: string | null; theme?: "system" | "dark" | "light"; bots?: number },
): { text: string; tone?: "warn" } | null {
  if (id === "appearance" && facts.theme) return { text: t(`settings.appearance.theme.${facts.theme}`) };
  if (id === "bots" && facts.bots) return { text: t("sidebar.botCount", { count: facts.bots }) };
  if (id === "permissions" && facts.fullAccessBots > 0)
    return { text: t("settings.value.fullAccess", { count: facts.fullAccessBots }), tone: "warn" };
  if (id === "remote-access" && facts.remoteWay) return { text: facts.remoteWay };
  return null;
}
