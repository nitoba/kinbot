// The pieces of the Settings page that choose a section: the search box, the side navigation (a wide screen) and
// the list of sections (a phone). Both lists are the same groups of `lib/kinbot/settingsModel.ts`, narrowed by the search.
import { clsx } from "clsx";
import {
  ActivityIcon,
  BellIcon,
  BotIcon,
  ChevronRightIcon,
  CircleUserIcon,
  CpuIcon,
  DownloadIcon,
  FlaskConicalIcon,
  GlobeIcon,
  MonitorIcon,
  NetworkIcon,
  PaletteIcon,
  PlugIcon,
  SearchIcon,
  Settings2Icon,
  ShieldIcon,
  SplitIcon,
  UserRoundIcon,
  KeyRoundIcon,
  MicIcon,
  XIcon,
  type IconComponent,
} from "../../icons";
import { useEffect, useRef, useState, type Ref } from "react";
import { GROUPS, type SectionId, type SettingsSection } from "../../lib/kinbot/settingsModel";
import { SETTINGS_SEARCH_EVENT } from "../../lib/kinbot/settingsShortcut";
import { t } from "../../lib/i18n";
import { useUpdateNotice } from "../RemoteAccess";

export const SECTION_ICON: Record<SectionId, IconComponent> = {
  account: CircleUserIcon,
  general: UserRoundIcon,
  appearance: PaletteIcon,
  notifications: BellIcon,
  voice: MicIcon,
  bots: BotIcon,
  permissions: ShieldIcon,
  models: CpuIcon,
  "room-router": SplitIcon,
  connectors: PlugIcon,
  vault: KeyRoundIcon,
  machines: NetworkIcon,
  "remote-access": GlobeIcon,
  computer: MonitorIcon,
  updates: DownloadIcon,
  "usage-stats": ActivityIcon,
  beta: FlaskConicalIcon,
};

/** "New" beside Updates while a newer version waits. Only Updates mounts it: it asks the gateway on a timer. */
function NewBadge() {
  const notice = useUpdateNotice();
  if (!notice) return null;
  return (
    <span
      data-badge="new"
      className="rounded-md bg-bot-bg px-1.5 py-0.5 text-[11px] font-medium text-bot-text"
      title={t("settings.updateAvailable", { version: notice.version })}
    >
      {t("settings.new")}
    </span>
  );
}

export function SearchBox({
  query,
  onChange,
  wide,
  summary,
}: {
  query: string;
  onChange: (query: string) => void;
  wide: boolean;
  summary: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  // ⌘, on the page comes here.
  useEffect(() => {
    const focus = () => input.current?.focus();
    window.addEventListener(SETTINGS_SEARCH_EVENT, focus);
    return () => window.removeEventListener(SETTINGS_SEARCH_EVENT, focus);
  }, []);
  return (
    <div
      className={clsx(
        "flex items-center gap-2 rounded-lg border border-line bg-fill-1 px-2.5",
        wide ? "h-[34px]" : "h-[42px] rounded-xl border-transparent px-3",
      )}
    >
      <SearchIcon size={wide ? 14 : 16} aria-hidden="true" className="shrink-0 text-text-placeholder" />
      <input
        ref={input}
        type="search"
        data-settings-search
        aria-label={t("settings.search")}
        placeholder={t("settings.search")}
        value={query}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && query) {
            event.stopPropagation();
            onChange("");
          }
        }}
        className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-text-placeholder [&::-webkit-search-cancel-button]:hidden"
      />
      <span role="status" aria-live="polite" data-search-summary className="sr-only">
        {summary}
      </span>
      {query ? (
        <button
          type="button"
          aria-label={t("settings.clearSearch")}
          onClick={() => onChange("")}
          className="grid size-5 shrink-0 place-items-center rounded text-text-subtle hover:bg-hover"
        >
          <XIcon size={13} aria-hidden="true" />
        </button>
      ) : (
        wide && (
          <kbd className="shrink-0 rounded border border-line px-1.5 text-[11px] leading-[18px] text-text-subtle">
            ⌘,
          </kbd>
        )
      )}
    </div>
  );
}

function groupsOf(sections: readonly SettingsSection[]) {
  return GROUPS.map((group) => ({
    ...group,
    sections: sections.filter((section) => section.group === group.id),
  })).filter((group) => group.sections.length > 0);
}

/**
 * "Advanced" holds what most people never open (room router, computers, computer control, usage stats, beta). It is closed
 * until a person opens it or a section in it becomes the open one (`inside`); its button always closes and opens it. While a
 * search runs it stays open, since the search may have found something in it.
 */
function useAdvancedOpen(searching: boolean, inside = false) {
  const [own, setOwn] = useState(inside);
  const [was, setWas] = useState(inside);
  if (was !== inside) {
    setWas(inside);
    if (inside) setOwn(true);
  }
  return { open: own || searching, toggle: () => setOwn(!own) };
}

function NavItem({
  section,
  active,
  onPick,
  tab,
}: {
  section: SettingsSection;
  active: boolean;
  onPick: (id: SectionId) => void;
  tab?: boolean;
}) {
  const Icon = SECTION_ICON[section.id];
  return (
    <button
      type="button"
      data-section={section.id}
      aria-current={active ? "page" : undefined}
      tabIndex={tab === false ? -1 : undefined}
      onClick={() => onPick(section.id)}
      className={clsx(
        "kin-nav-item flex h-9 w-full items-center gap-2.5 rounded-xl px-2.5 text-left text-[14px] font-medium",
        active ? "text-fg" : "text-text-subtle hover:bg-hover hover:text-fg",
      )}
    >
      <Icon size={16} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0 flex-1 truncate">{section.label}</span>
      {section.id === "updates" && <NewBadge />}
    </button>
  );
}

export function SideNav({
  sections,
  active,
  onPick,
  search,
  searching,
  ref,
}: {
  sections: readonly SettingsSection[];
  active: SectionId | null;
  onPick: (id: SectionId) => void;
  search: React.ReactNode;
  /** A search is narrowing the list: a section it keeps in "Advanced" opens that group. */
  searching: boolean;
  ref?: Ref<HTMLElement>;
}) {
  const advanced = sections.filter((section) => section.group === "advanced");
  const inside = advanced.some((section) => section.id === active);
  const { open, toggle } = useAdvancedOpen(searching, inside);
  return (
    <nav
      ref={ref}
      aria-label={t("settings.sections")}
      className="kin-settings-nav scroll-thin flex w-[256px] shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-line p-3 pb-6"
    >
      <h2 className="px-2 pt-1 pb-3 font-display text-[20px] leading-7 font-semibold">{t("settings.title")}</h2>
      {search}
      {groupsOf(sections).map((group) =>
        group.id === "advanced" ? (
          <div key={group.id} role="group" aria-label={group.label} className="mt-2 flex flex-col gap-0.5">
            <button
              type="button"
              data-advanced-toggle
              aria-expanded={open}
              aria-controls="kin-advanced-sections"
              disabled={searching}
              onClick={toggle}
              className="kin-nav-item flex h-9 w-full items-center gap-2.5 rounded-xl px-2.5 text-left text-[14px] font-medium text-text-subtle hover:bg-hover hover:text-fg"
            >
              <Settings2Icon size={16} aria-hidden="true" className="shrink-0" />
              <span className="min-w-0 flex-1 truncate">{group.label}</span>
              <ChevronRightIcon
                size={16}
                aria-hidden="true"
                className="kin-advanced-chevron shrink-0 text-text-subtle"
                data-open={open || undefined}
              />
            </button>
            <div id="kin-advanced-sections" className="kin-advanced" data-open={open || undefined}>
              <div className="kin-advanced-inner flex flex-col gap-0.5" inert={!open || undefined}>
                {group.sections.map((section) => (
                  <NavItem key={section.id} section={section} active={active === section.id} onPick={onPick} />
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div key={group.id} role="group" aria-label={group.label} className="flex flex-col gap-0.5">
            <div className="px-2.5 pt-4 pb-1 text-[12px] font-medium text-text-subtle">{group.label}</div>
            {group.sections.map((section) => (
              <NavItem key={section.id} section={section} active={active === section.id} onPick={onPick} />
            ))}
          </div>
        ),
      )}
    </nav>
  );
}

/**
 * The phone's list ("34 · Settings · Phone"): your card first, then the sections as rows in cards, with a value on the right
 * where the app has one. "Advanced" is one more row that opens its own list.
 */
export function SectionList({
  sections,
  onPick,
  value,
  searching,
  profile,
}: {
  sections: readonly SettingsSection[];
  onPick: (id: SectionId) => void;
  value: (id: SectionId) => { text: string; tone?: "warn" } | null;
  searching: boolean;
  /** The "you" card at the top (name, picture); left out while searching. */
  profile?: React.ReactNode;
}) {
  const advanced = sections.filter((section) => section.group === "advanced");
  const { open, toggle } = useAdvancedOpen(searching);
  const row = (section: SettingsSection, tab = true) => {
    const Icon = SECTION_ICON[section.id];
    const shown = value(section.id);
    return (
      <button
        key={section.id}
        type="button"
        data-section={section.id}
        tabIndex={tab ? undefined : -1}
        onClick={() => onPick(section.id)}
        className="flex min-h-[56px] w-full items-center gap-3 border-b border-line px-3.5 text-left text-[15px] last:border-b-0 hover:bg-hover active:bg-hover"
      >
        <span className="grid size-9 shrink-0 place-items-center rounded-[10px] bg-fill-2 text-text-subtle">
          <Icon size={18} aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{section.label}</span>
          {shown && (
            <span
              className={clsx(
                "block truncate text-[13px]",
                shown.tone === "warn" ? "text-warn-text" : "text-text-subtle",
              )}
            >
              {shown.text}
            </span>
          )}
        </span>
        {section.id === "updates" && <NewBadge />}
        <ChevronRightIcon size={17} aria-hidden="true" className="shrink-0 text-text-subtle" />
      </button>
    );
  };
  return (
    <div className="flex flex-col gap-3">
      {profile}
      {groupsOf(sections)
        .filter((group) => group.id !== "advanced")
        .map((group) => (
          <section key={group.id} aria-label={group.label}>
            <h3 className="sr-only">{group.label}</h3>
            <div className="kin-settings-card overflow-hidden rounded-[20px] border border-line bg-surface-raised">
              {group.sections.map((section) => row(section))}
            </div>
          </section>
        ))}
      {advanced.length > 0 && (
        <section aria-label={t("settings.group.advanced")}>
          <div className="kin-settings-card overflow-hidden rounded-[20px] border border-line bg-surface-raised">
            <button
              type="button"
              data-advanced-toggle
              aria-expanded={open}
              aria-controls="kin-advanced-sections-phone"
              disabled={searching}
              onClick={toggle}
              className="flex min-h-[56px] w-full items-center gap-3 px-3.5 text-left text-[15px] hover:bg-hover active:bg-hover"
            >
              <span className="grid size-9 shrink-0 place-items-center rounded-[10px] bg-fill-2 text-text-subtle">
                <Settings2Icon size={18} aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1 truncate font-medium">{t("settings.group.advanced")}</span>
              <ChevronRightIcon
                size={17}
                aria-hidden="true"
                className="kin-advanced-chevron shrink-0 text-text-subtle"
                data-open={open || undefined}
              />
            </button>
            <div id="kin-advanced-sections-phone" className="kin-advanced" data-open={open || undefined}>
              <div className="kin-advanced-inner" inert={!open || undefined}>
                <div className="border-t border-line">{advanced.map((section) => row(section, open))}</div>
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
