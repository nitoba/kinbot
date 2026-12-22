// The pieces of the Settings page that choose a section: the search box, the side navigation (a wide screen) and
// the list of sections (a phone). Both lists are the same groups of `lib/kinbot/settingsModel.ts`, narrowed by the search.
import { clsx } from "clsx";
import {
  ActivityIcon,
  BellIcon,
  BotIcon,
  BriefcaseBusinessIcon,
  ChartColumnIcon,
  ScrollIcon,
  ChevronRightIcon,
  CircleUserIcon,
  CpuIcon,
  DownloadIcon,
  FlaskConicalIcon,
  GaugeIcon,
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
  UsersIcon,
  KeyRoundIcon,
  MessageCircleIcon,
  MicIcon,
  XIcon,
  CrownIcon,
  type IconComponent,
} from "../../icons";
import { useEffect, useRef, useState, type Ref } from "react";
import { GROUPS, type SectionId, type SettingRow, type SettingsSection } from "../../lib/kinbot/settingsModel";
import { SETTINGS_SEARCH_EVENT } from "../../lib/kinbot/settingsShortcut";
import { t } from "../../lib/i18n";
import { useUpdateNotice } from "../RemoteAccess";
import { Badge, Chip, Row, Rows, Tile, useListMotion } from "./finish";
import { useThumb } from "./finish/useThumb";
import { Highlight } from "./Highlight";
import { ROW_ICON } from "./settingIcons";

export const SECTION_ICON: Record<SectionId, IconComponent> = {
  account: CircleUserIcon,
  organization: BriefcaseBusinessIcon,
  people: UsersIcon,
  roles: CrownIcon,
  "team-usage": ChartColumnIcon,
  log: ScrollIcon,
  general: UserRoundIcon,
  appearance: PaletteIcon,
  notifications: BellIcon,
  voice: MicIcon,
  bots: BotIcon,
  permissions: ShieldIcon,
  models: CpuIcon,
  usage: GaugeIcon,
  "room-router": SplitIcon,
  connectors: PlugIcon,
  vault: KeyRoundIcon,
  machines: NetworkIcon,
  "remote-access": GlobeIcon,
  channels: MessageCircleIcon,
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
    <span data-badge="new" className="kin-swap flex" title={t("settings.updateAvailable", { version: notice.version })}>
      <Chip tone="bot" className="kin-new-chip">
        {t("settings.new")}
      </Chip>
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
    <div className={clsx("kf-search", !wide && "h-[44px] rounded-[14px] px-3")}>
      <SearchIcon size={wide ? 14 : 16} aria-hidden="true" className="shrink-0" />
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
        className="text-[13px]"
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
          <kbd className="shrink-0 rounded-md border border-line px-1.5 text-[11px] leading-[18px] text-text-subtle">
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
  hits,
}: {
  section: SettingsSection;
  active: boolean;
  onPick: (id: SectionId) => void;
  /** How many of its rows the search found. */
  hits?: number;
}) {
  const Icon = SECTION_ICON[section.id];
  return (
    <button
      type="button"
      data-section={section.id}
      data-id={section.id}
      aria-current={active ? "page" : undefined}
      onClick={() => onPick(section.id)}
      className={clsx("kin-nav-item kin-set-nav-item", !active && "hover:bg-hover")}
    >
      <Icon size={17} aria-hidden="true" className="kin-set-nav-icon" />
      <span className="min-w-0 flex-1 truncate">{section.label}</span>
      {hits ? (
        <span aria-hidden="true" className="kin-set-nav-hits">
          <Badge>{hits}</Badge>
        </span>
      ) : (
        section.id === "updates" && <NewBadge />
      )}
    </button>
  );
}

export function SideNav({
  sections,
  active,
  onPick,
  search,
  searching,
  hits,
  ref,
}: {
  sections: readonly SettingsSection[];
  active: SectionId | null;
  onPick: (id: SectionId) => void;
  search: React.ReactNode;
  /** A search is narrowing the list: a section it keeps in "Advanced" opens that group. */
  searching: boolean;
  /** What the search found in each section. */
  hits?: ReadonlyMap<SectionId, ReadonlySet<string>>;
  ref?: Ref<HTMLElement>;
}) {
  const advanced = sections.filter((section) => section.group === "advanced");
  const inside = advanced.some((section) => section.id === active);
  const { open, toggle } = useAdvancedOpen(searching, inside);
  // One pill behind the open section, that slides to the next one.
  const list = useRef<HTMLDivElement>(null);
  const thumb = useThumb(list, active ?? "", sections.length);
  const item = (section: SettingsSection) => (
    <NavItem
      key={section.id}
      section={section}
      active={active === section.id}
      onPick={onPick}
      hits={searching ? hits?.get(section.id)?.size : undefined}
    />
  );
  return (
    <nav
      ref={ref}
      aria-label={t("settings.sections")}
      className="kin-settings-nav scroll-thin flex w-[256px] shrink-0 flex-col overflow-y-auto border-r border-line p-3 pb-6"
    >
      <h2 className="px-2 pt-1 pb-3 font-display text-[20px] leading-7 font-semibold">{t("settings.title")}</h2>
      {search}
      <div ref={list} className="relative flex flex-col">
        {thumb && active && (
          <span
            aria-hidden="true"
            className="kin-set-nav-thumb"
            data-off={inside && !open ? "" : undefined}
            style={thumb}
          />
        )}
        {groupsOf(sections).map((group) =>
          group.id === "advanced" ? (
            <div key={group.id} role="group" aria-label={group.label} className="mt-3 flex flex-col gap-0.5">
              <button
                type="button"
                data-advanced-toggle
                aria-expanded={open}
                aria-controls="kin-advanced-sections"
                disabled={searching}
                onClick={toggle}
                className="kin-nav-item kin-set-nav-item hover:bg-hover"
              >
                <Settings2Icon size={17} aria-hidden="true" className="kin-set-nav-icon" />
                <span className="min-w-0 flex-1 truncate">{group.label}</span>
                <ChevronRightIcon
                  size={16}
                  aria-hidden="true"
                  className="kin-advanced-chevron shrink-0 text-muted"
                  data-open={open || undefined}
                />
              </button>
              <div id="kin-advanced-sections" className="kin-advanced" data-open={open || undefined}>
                <div className="kin-advanced-inner flex flex-col gap-0.5" inert={!open || undefined}>
                  {group.sections.map(item)}
                </div>
              </div>
            </div>
          ) : (
            <div key={group.id} role="group" aria-label={group.label} className="flex flex-col gap-0.5">
              <div className="kin-set-nav-head">{group.label}</div>
              {group.sections.map(item)}
            </div>
          ),
        )}
      </div>
    </nav>
  );
}

/** A search on a phone (state sheet "34 · Busca"): each setting found, with the section it is in under its name. */
function Results({
  sections,
  hits,
  query,
  onPick,
}: {
  sections: readonly SettingsSection[];
  hits: ReadonlyMap<SectionId, ReadonlySet<string>>;
  query: string;
  onPick: (id: SectionId) => void;
}) {
  const found = sections.flatMap((section): { section: SettingsSection; entry: SettingRow | null }[] => {
    const rows = section.rows.filter((entry) => hits.get(section.id)?.has(entry.id));
    // The section itself comes first when it is what the words name; its settings follow.
    return [{ section, entry: null }, ...rows.map((entry) => ({ section, entry }))];
  });
  const list = useListMotion<HTMLDivElement>();
  return (
    <div ref={list} className="kf-rows settings-card">
      {found.map(({ section, entry }) => {
        const Icon = (entry && ROW_ICON[entry.id]) || SECTION_ICON[section.id];
        const key = entry?.id ?? section.id;
        return (
          <Row
            key={key}
            data-key={key}
            data-section={entry ? undefined : section.id}
            data-result={entry?.id}
            onClick={() => onPick(section.id)}
            lead={
              <Tile>
                <Icon size={19} />
              </Tile>
            }
            title={<Highlight text={entry?.label ?? section.label} query={query} />}
            detail={entry ? section.label : undefined}
          />
        );
      })}
    </div>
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
  hits,
  query = "",
}: {
  sections: readonly SettingsSection[];
  onPick: (id: SectionId) => void;
  value: (id: SectionId) => { text: string; tone?: "warn" } | null;
  searching: boolean;
  /** The "you" card at the top (name, picture); left out while searching. */
  profile?: React.ReactNode;
  /** What the search found in each section, and its words. */
  hits?: ReadonlyMap<SectionId, ReadonlySet<string>>;
  query?: string;
}) {
  const advanced = sections.filter((section) => section.group === "advanced");
  const { open, toggle } = useAdvancedOpen(searching);
  if (searching && hits) return <Results sections={sections} hits={hits} query={query} onPick={onPick} />;
  const row = (section: SettingsSection, tab = true) => {
    const Icon = SECTION_ICON[section.id];
    const shown = value(section.id);
    return (
      <Row
        key={section.id}
        data-section={section.id}
        tabIndex={tab ? undefined : -1}
        onClick={() => onPick(section.id)}
        className="kin-set-phone-row"
        lead={
          <Tile>
            <Icon size={19} />
          </Tile>
        }
        title={section.label}
        detail={shown?.text}
        detailTone={shown?.tone}
        end={section.id === "updates" ? <NewBadge /> : undefined}
      />
    );
  };
  return (
    <div className="kf-enter flex flex-col gap-3.5">
      {profile}
      {groupsOf(sections)
        .filter((group) => group.id !== "advanced")
        .map((group) => (
          <section key={group.id} aria-label={group.label}>
            <h3 className="sr-only">{group.label}</h3>
            <Rows>{group.sections.map((section) => row(section))}</Rows>
          </section>
        ))}
      {advanced.length > 0 && (
        <section aria-label={t("settings.group.advanced")}>
          <Rows>
            <button
              type="button"
              data-advanced-toggle
              data-press=""
              aria-expanded={open}
              aria-controls="kin-advanced-sections-phone"
              disabled={searching}
              onClick={toggle}
              className="kf-row kin-set-phone-row"
            >
              <span className="kf-row-main">
                <Tile>
                  <Settings2Icon size={19} />
                </Tile>
                <span className="kf-row-copy">
                  <span className="kf-row-title">{t("settings.group.advanced")}</span>
                </span>
              </span>
              <span className="kf-row-end">
                <ChevronRightIcon
                  size={18}
                  aria-hidden="true"
                  className="kin-advanced-chevron shrink-0 text-muted"
                  data-open={open || undefined}
                />
              </span>
            </button>
            <div id="kin-advanced-sections-phone" className="kin-advanced" data-open={open || undefined}>
              <div className="kin-advanced-inner" inert={!open || undefined}>
                <div className="kf-rows kin-set-phone-sub">{advanced.map((section) => row(section, open))}</div>
              </div>
            </div>
          </Rows>
        </section>
      )}
    </div>
  );
}
