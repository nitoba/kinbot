// The filter bar of the All chats page: Bot, State, Period and Sort, each a small menu, and the button that
// turns on selecting several. On a phone the bar scrolls sideways and every control is 44 px tall.
import { createPortal } from "react-dom";
import { ScrollStrip } from "./ScrollStrip";
import { clsx } from "clsx";
import {
  ArrowUpDownIcon,
  CalendarDaysIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleDotIcon,
  ListChecksIcon,
} from "../../icons";
import { useState, type ReactNode } from "react";
import {
  PERIOD_OPTIONS,
  SORT_OPTIONS,
  STATE_OPTIONS,
  type Filters,
  type PeriodFilter,
  type SortKey,
  type StateFilter,
} from "../../lib/kinbot/allChats";
import type { Bot } from "../../lib/types";
import { Avatar } from "../Avatar";
import { Menu, type MenuItem } from "../ui";
import { t } from "../../lib/i18n";

type Option<T extends string> = { id: T; label: string };

function FilterButton({
  name,
  value,
  active,
  faces,
  items,
  narrow,
  quiet = false,
  trailing,
}: {
  name: string;
  value: string;
  active: boolean;
  faces?: ReactNode;
  items: MenuItem[];
  narrow: boolean;
  /** No border: a control that reads as text until the pointer is on it (Sort). */
  quiet?: boolean;
  trailing?: ReactNode;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={!!menu}
        aria-label={`${name}: ${value}`}
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          setMenu(menu ? null : { x: box.left, y: box.bottom + 4 });
        }}
        className={clsx(
          "flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-[12.5px] whitespace-nowrap",
          narrow ? "h-11" : "h-[30px]",
          quiet
            ? "border-transparent hover:bg-hover"
            : active
              ? "border-line-strong bg-active"
              : "border-line hover:bg-hover",
        )}
      >
        {faces}
        <span className="text-muted">{name}</span>
        <span className="font-medium text-fg">{value}</span>
        {trailing ?? <ChevronDownIcon size={12} aria-hidden="true" className="kin-chevron text-text-subtle" />}
      </button>
      {/* Out of the strip: its fade is a mask, which would fade the menu too. */}
      {menu && createPortal(<Menu items={items} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />, document.body)}
    </>
  );
}

const labelOf = <T extends string>(options: readonly Option<T>[], id: T) =>
  options.find((option) => option.id === id)!.label;

const check = (on: boolean) => <CheckIcon size={14} className={on ? "" : "opacity-0"} aria-hidden="true" />;

function choices<T extends string>(options: readonly Option<T>[], current: T, pick: (id: T) => void): MenuItem[] {
  return options.map((option) => ({
    label: option.label,
    icon: check(option.id === current),
    onSelect: () => pick(option.id),
  }));
}

export function AllChatsFilters({
  bots,
  filters,
  onChange,
  narrow,
  selecting,
  chosen,
  onSelecting,
}: {
  bots: readonly Bot[];
  filters: Filters;
  onChange: (filters: Filters) => void;
  narrow: boolean;
  selecting: boolean;
  /** How many chats are ticked: the bar at the bottom ends the selection then, so the button steps aside. */
  chosen: number;
  onSelecting: (on: boolean) => void;
}) {
  const only = bots.find((bot) => filters.bots[0] === bot.slug);
  const botItems: MenuItem[] = [
    {
      label: t("words.allCount", { count: bots.length }),
      icon: check(filters.bots.length === 0),
      onSelect: () => onChange({ ...filters, bots: [] }),
    },
    "divider",
    ...bots.map((bot): MenuItem => ({
      label: bot.name,
      icon: check(filters.bots[0] === bot.slug),
      onSelect: () => onChange({ ...filters, bots: [bot.slug] }),
    })),
  ];
  return (
    <ScrollStrip role="group" aria-label={t("filters.filters")} className="items-center gap-2 px-4 py-2 md:px-5">
      <FilterButton
        narrow={narrow}
        name={t("words.bot")}
        value={only ? only.name : t("words.allCount", { count: bots.length })}
        active={filters.bots.length > 0}
        items={botItems}
        faces={
          <span className="flex -space-x-1.5" aria-hidden="true">
            {(only ? [only] : bots.slice(0, 3)).map((bot) => (
              <Avatar key={bot.slug} shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={16} />
            ))}
          </span>
        }
      />
      <FilterButton
        narrow={narrow}
        name={t("allChats.filter.state")}
        faces={<CircleDotIcon size={13} aria-hidden="true" className="text-text-subtle" />}
        value={labelOf(STATE_OPTIONS, filters.state)}
        active={filters.state !== "open"}
        items={choices<StateFilter>(STATE_OPTIONS, filters.state, (state) => onChange({ ...filters, state }))}
      />
      <FilterButton
        narrow={narrow}
        name={t("allChats.filter.period")}
        faces={<CalendarDaysIcon size={13} aria-hidden="true" className="text-text-subtle" />}
        value={labelOf(PERIOD_OPTIONS, filters.period)}
        active={filters.period !== "any"}
        items={choices<PeriodFilter>(PERIOD_OPTIONS, filters.period, (period) => onChange({ ...filters, period }))}
      />
      <span className="min-w-2 flex-1" />
      <FilterButton
        narrow={narrow}
        name={t("allChats.filter.sort")}
        value={labelOf(SORT_OPTIONS, filters.sort)}
        active={false}
        quiet
        trailing={<ArrowUpDownIcon size={12} aria-hidden="true" className="text-text-subtle" />}
        items={choices<SortKey>(SORT_OPTIONS, filters.sort, (sort) => onChange({ ...filters, sort }))}
      />
      {chosen === 0 && (
        <button
          type="button"
          aria-pressed={selecting}
          onClick={() => onSelecting(!selecting)}
          className={clsx(
            "kin-select-toggle flex shrink-0 items-center gap-1.5 rounded-lg border border-transparent px-2.5 text-[12.5px] whitespace-nowrap text-muted hover:bg-hover hover:text-fg",
            narrow ? "h-11" : "h-[30px]",
            selecting && "bg-active text-fg",
          )}
        >
          <ListChecksIcon size={14} aria-hidden="true" /> {t("words.select")}
        </button>
      )}
    </ScrollStrip>
  );
}
