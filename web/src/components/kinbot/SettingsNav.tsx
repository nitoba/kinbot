// The pieces of the Settings page that choose a section: the search box, the side navigation (a wide screen) and
// the list of sections (a phone). Both lists are the same groups of `lib/kinbot/settingsModel.ts`, narrowed by the search.
import { clsx } from "clsx";
import {
  ActivityIcon,
  AudioLinesIcon,
  BellIcon,
  BotIcon,
  ChevronRightIcon,
  CpuIcon,
  DownloadIcon,
  FlaskConicalIcon,
  GlobeIcon,
  MonitorIcon,
  NetworkIcon,
  PaletteIcon,
  PlugIcon,
  SearchIcon,
  SettingsIcon as Gear,
  ShieldIcon,
  SplitIcon,
  VaultIcon,
  XIcon,
  type IconComponent,
} from "../../icons";
import { useEffect, useRef, type Ref } from "react";
import { GROUPS, type SectionId, type SettingsSection } from "../../lib/kinbot/settingsModel";
import { SETTINGS_SEARCH_EVENT } from "../../lib/kinbot/settingsShortcut";
import { t } from "../../lib/i18n";
import { useUpdateNotice } from "../RemoteAccess";

export const SECTION_ICON: Record<SectionId, IconComponent> = {
  general: Gear,
  appearance: PaletteIcon,
  notifications: BellIcon,
  voice: AudioLinesIcon,
  bots: BotIcon,
  permissions: ShieldIcon,
  models: CpuIcon,
  "room-router": SplitIcon,
  connectors: PlugIcon,
  vault: VaultIcon,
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

export function SideNav({
  sections,
  active,
  onPick,
  search,
  ref,
}: {
  sections: readonly SettingsSection[];
  active: SectionId | null;
  onPick: (id: SectionId) => void;
  search: React.ReactNode;
  ref?: Ref<HTMLElement>;
}) {
  return (
    <nav
      ref={ref}
      aria-label={t("settings.sections")}
      className="scroll-thin flex w-[248px] shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-line p-3 pb-6"
    >
      <h2 className="px-2 pt-1 pb-2.5 font-display text-[17px] font-semibold">{t("settings.title")}</h2>
      {search}
      {groupsOf(sections).map((group) => (
        <div key={group.id} role="group" aria-label={group.label} className="flex flex-col gap-0.5">
          <div className="px-2.5 pt-3.5 pb-1 text-[11.5px] font-medium text-text-subtle">{group.label}</div>
          {group.sections.map((section) => {
            const Icon = SECTION_ICON[section.id];
            return (
              <button
                key={section.id}
                type="button"
                data-section={section.id}
                aria-current={active === section.id ? "page" : undefined}
                onClick={() => onPick(section.id)}
                className={clsx(
                  "kin-nav-item flex h-[34px] w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13.5px] font-medium",
                  active !== section.id && "hover:bg-hover",
                )}
              >
                <Icon size={15} aria-hidden="true" className="shrink-0 text-text-subtle" />
                <span className="min-w-0 flex-1 truncate">{section.label}</span>
                {section.id === "updates" && <NewBadge />}
              </button>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

/** The phone's list: groups of sections as rows, with a value on the right where the app has one. */
export function SectionList({
  sections,
  onPick,
  value,
}: {
  sections: readonly SettingsSection[];
  onPick: (id: SectionId) => void;
  value: (id: SectionId) => { text: string; tone?: "warn" } | null;
}) {
  return (
    <div className="flex flex-col gap-1">
      {groupsOf(sections).map((group) => (
        <section key={group.id} aria-label={group.label} className="mb-3">
          <h3 className="mb-1.5 pl-1 text-[12.5px] font-semibold text-text-subtle">{group.label}</h3>
          <div className="overflow-hidden rounded-[14px] border border-line bg-card">
            {group.sections.map((section) => {
              const Icon = SECTION_ICON[section.id];
              const shown = value(section.id);
              return (
                <button
                  key={section.id}
                  type="button"
                  data-section={section.id}
                  onClick={() => onPick(section.id)}
                  className="flex min-h-[50px] w-full items-center gap-3 border-b border-line px-3.5 text-left text-[15px] last:border-b-0 hover:bg-hover"
                >
                  <span className="grid size-[30px] shrink-0 place-items-center rounded-[9px] bg-fill-2 text-text-subtle">
                    <Icon size={16} aria-hidden="true" />
                  </span>
                  <span className="min-w-0 flex-1 truncate">{section.label}</span>
                  {section.id === "updates" && <NewBadge />}
                  {shown && (
                    <span
                      className={clsx(
                        "shrink-0 text-[13px]",
                        shown.tone === "warn" ? "text-warn-text" : "text-text-subtle",
                      )}
                    >
                      {shown.text}
                    </span>
                  )}
                  <ChevronRightIcon size={17} aria-hidden="true" className="shrink-0 text-text-subtle" />
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
