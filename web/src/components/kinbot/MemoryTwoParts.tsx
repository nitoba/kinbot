// The pieces of a bot's memory in two parts (MemoryTwo.tsx): the mark of a memory's side, its row, the card of the split, the cards beside
// the list and the cards that say what happened.
import { clsx } from "clsx";
import { createElement, useEffect, useState, type ComponentType, type ReactNode } from "react";
import {
  ArchiveIcon,
  ChevronRightIcon,
  EllipsisIcon,
  FileTextIcon,
  GlobeIcon,
  HashIcon,
  LockIcon,
  MailIcon,
  MessageSquareIcon,
  PencilIcon,
  RepeatIcon,
  Settings2Icon,
  SparklesIcon,
  UsersIcon,
} from "../../icons";
import type { MemoryEntry } from "../../../../shared/memory-review.mts";
import { fmt, t } from "../../lib/i18n";
import {
  firstNames,
  originLine,
  reachLine,
  whole,
  type MemoryReader,
  type MemorySide,
  type MemorySplit,
} from "../../lib/kinbot/memoryTwo";
import { getInstalled } from "../../lib/kinbot/skillsStore";
import type { Bot } from "../../lib/types";
import { faceStatusOf } from "../../lib/kinbot/faceBadge";
import { botStatus, useApp } from "../../store";
import { SkillsDialog } from "../SkillsDialog";
import { Menu, Pill, type MenuItem } from "../ui";
import { Checkbox } from "./Checkbox";
import { Card, Count, Tile } from "./finish";
import { EditField, Evidence } from "./MemoryRecent";
import { PersonBadge } from "./people/PeopleParts";
import { MaskedText } from "./SecretMark";
import { StatusFace } from "./StatusFace";

export const SIDE_ICON = { mine: LockIcon, common: UsersIcon } as const;

export function SideChip({ side }: { side: MemorySide }) {
  const Icon = SIDE_ICON[side];
  return (
    <span key={side} className="mem2-chip" data-side={side}>
      <Icon size={13} aria-hidden="true" /> {t(side === "mine" ? "memTwo.mine" : "memTwo.common")}
    </span>
  );
}

function originIcon(entry: MemoryEntry, room: string | null): ComponentType<{ size?: number }> {
  const { kind, outside } = entry.source;
  if (kind === "owner") return PencilIcon;
  if (room !== null) return HashIcon;
  if (kind === "chat") return MessageSquareIcon;
  if (kind === "routine") return RepeatIcon;
  if (kind === "outside") return outside === "email" ? MailIcon : outside === "file" ? FileTextIcon : GlobeIcon;
  return ArchiveIcon;
}

const clock = (iso: string) => fmt.date(new Date(iso), "time");

/** A memory to mark: the split's list, and "Select". */
export function MarkRow({
  entry,
  room,
  checked,
  onChange,
  side,
}: {
  entry: MemoryEntry;
  room: string | null;
  checked: boolean;
  onChange: (on: boolean) => void;
  /** Its side is said too, where both are in the list. */
  side?: boolean;
}) {
  const from = originLine(entry, room);
  return (
    <li className="mem2-mark">
      <label>
        <Checkbox checked={checked} onChange={(event) => onChange(event.target.checked)} />
        <span className="min-w-0 flex-1">
          <span className="mem2-text">
            <MaskedText text={whole(entry.text)} interactive={false} />
          </span>
          <span className="mem2-from">
            {side && entry.side && <SideChip side={entry.side} />}
            <span className="min-w-0 truncate">
              {entry.source.kind === "earlier" || entry.source.kind === "unknown"
                ? from
                : `${from} · ${fmt.date(new Date(entry.createdAt), "monthDay")}`}
            </span>
          </span>
        </span>
      </label>
    </li>
  );
}

export type TwoOps = {
  move: (entry: MemoryEntry) => void;
  edit: (entry: MemoryEntry, text: string) => Promise<void>;
  forget: (entry: MemoryEntry) => void;
  openChat: (entry: MemoryEntry) => void;
};

export function MemoryRow({
  entry,
  room,
  name,
  narrow,
  frozen,
  ops,
}: {
  entry: MemoryEntry;
  room: string | null;
  name: string;
  narrow: boolean;
  /** Without a connection what is here can be read, and nothing changed. */
  frozen: boolean;
  ops: TwoOps;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const icon = originIcon(entry, room);
  const side = entry.side ?? "mine";
  const other = side === "mine" ? ("common" as const) : ("mine" as const);
  const move = t(side === "mine" ? "memTwo.makeCommon" : "memTwo.keepMine");
  const MoveIcon = SIDE_ICON[other];
  const items: MenuItem[] = [
    ...(narrow
      ? ([
          { label: move, icon: <MoveIcon size={14} />, disabled: frozen, onSelect: () => ops.move(entry) },
          {
            label: t("words.edit"),
            icon: <PencilIcon size={14} />,
            disabled: frozen,
            onSelect: () => setEditing(true),
          },
        ] satisfies MenuItem[])
      : []),
    {
      label: t("words.copy"),
      onSelect: () => void navigator.clipboard?.writeText(entry.text).catch(() => {}),
    },
    ...(entry.source.threadId ? [{ label: t("words.openChat"), onSelect: () => ops.openChat(entry) }] : []),
    "divider",
    { label: t("memRecent.forgetThis"), danger: true, disabled: frozen, onSelect: () => ops.forget(entry) },
  ];
  return (
    <li
      className="mem2-row"
      data-key={entry.id}
      data-open={open ? "" : undefined}
      data-narrow={narrow ? "" : undefined}
    >
      {!narrow && (
        <span className="mem2-disc" aria-hidden="true">
          {createElement(icon, { size: 16 })}
        </span>
      )}
      {editing ? (
        <EditField
          entry={entry}
          name={name}
          onCancel={() => setEditing(false)}
          onSave={async (text) => {
            await ops.edit(entry, text);
            setEditing(false);
          }}
        />
      ) : (
        <>
          <div className="min-w-0 flex-1">
            <button
              type="button"
              className="mem2-open"
              aria-expanded={open}
              aria-label={t("memRecent.showSource", { text: entry.text })}
              onClick={() => setOpen((value) => !value)}
            >
              <span className="mem2-text">
                <MaskedText text={whole(entry.text)} interactive={false} />
              </span>
            </button>
            <div className="mem2-from">
              <SideChip side={side} />
              <span className="min-w-0 truncate">
                {originLine(entry, room)} · {clock(entry.createdAt)}
              </span>
              {narrow && <MoreButton entry={entry} onOpen={setMenu} />}
            </div>
            {open && <Evidence entry={entry} onOpenChat={() => ops.openChat(entry)} />}
          </div>
          {!narrow && (
            <div className="mem2-actions">
              <Pill variant="tonal" disabled={frozen} onClick={() => ops.move(entry)}>
                <MoveIcon size={15} aria-hidden="true" /> {move}
              </Pill>
              <Pill
                variant="tonal"
                className="!px-0 w-9"
                disabled={frozen}
                aria-label={t("memRecent.editQuoted", { text: entry.text })}
                onClick={() => setEditing(true)}
              >
                <PencilIcon size={14} aria-hidden="true" />
              </Pill>
              <MoreButton entry={entry} onOpen={setMenu} />
            </div>
          )}
        </>
      )}
      {menu && <Menu items={items} x={menu.x} y={menu.y} flipX={menu.x} onClose={() => setMenu(null)} />}
    </li>
  );
}

function MoreButton({ entry, onOpen }: { entry: MemoryEntry; onOpen: (at: { x: number; y: number }) => void }) {
  return (
    <Pill
      variant="tonal"
      className="mem2-more !px-0 w-9"
      aria-haspopup="menu"
      aria-label={t("memTwo.actionsFor", { text: entry.text })}
      onClick={(event) => {
        const box = event.currentTarget.getBoundingClientRect();
        onOpen({ x: box.right, y: box.bottom + 4 });
      }}
    >
      <EllipsisIcon size={16} aria-hidden="true" />
    </Pill>
  );
}

/** The bot and one line: what it knows, and that it is in two parts. */
export function TwoHero({ bot }: { bot: Bot }) {
  const status = useApp((state) => faceStatusOf(botStatus(bot, state)));
  return (
    <section className="mem2-hero kf-card" data-glow="" aria-label={t("memTwo.title", { name: bot.name })}>
      <StatusFace bot={bot} status={status} size={64} badge={false} threadId={bot.mainThreadId} />
      <div className="min-w-0">
        <h2 className="mem2-title">{t("memTwo.title", { name: bot.name })}</h2>
        <p className="mem2-lead">{t("memTwo.about", { name: bot.name })}</p>
      </div>
    </section>
  );
}

/** What the bot learned, or was put in its folder by hand, is there for whoever comes too; one from the store says so on its own page. */
function SplitSkills({ slug }: { slug: string }) {
  const [count, setCount] = useState(0);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let live = true;
    getInstalled(slug)
      .then((skills) => live && setCount(skills.filter((skill) => skill.origin === "hand").length))
      .catch(() => {}); // Can't tell now: the card says the rest
    return () => {
      live = false;
    };
  }, [slug]);
  if (!count) return null;
  return (
    <div className="mem2-skills">
      <SparklesIcon size={18} aria-hidden="true" />
      <span className="min-w-0 flex-1">{t("memTwo.split.skills", { count })}</span>
      <Pill variant="soft" onClick={() => setOpen(true)}>
        {t("memTwo.split.skills.see")}
      </Pill>
      {open && <SkillsDialog slug={slug} onClose={() => setOpen(false)} />}
    </div>
  );
}

/** Once, when somebody came in: what went to each side. */
export function SplitCard({ bot, split, narrow }: { bot: Bot; split: MemorySplit; narrow: boolean }) {
  const who = split.who.length
    ? t("memTwo.split.title", { who: fmt.list(split.who), count: split.who.length })
    : t("memTwo.split.titleNoOne");
  return (
    <section className="mem2-split kf-card" data-glow="" aria-label={who}>
      <div className="flex items-center gap-5">
        {!narrow && <StatusFace bot={bot} status="idle" size={64} badge={false} threadId={bot.mainThreadId} />}
        <div className="min-w-0">
          <h2 className="mem2-title">{who}</h2>
          <p className="mem2-lead">{t("memTwo.split.body", { name: bot.name })}</p>
        </div>
      </div>
      <div className="mem2-halves">
        {(["mine", "common"] as const).map((side) => {
          const Icon = SIDE_ICON[side];
          const count = split.counts[side];
          return (
            <div key={side} className="mem2-half" data-side={side}>
              <Icon size={22} aria-hidden="true" />
              <div className="min-w-0">
                <p className="text-[15px] leading-5 font-semibold">
                  {narrow
                    ? t(side === "mine" ? "memTwo.split.mine.short" : "memTwo.split.common.short", { count })
                    : t(side === "mine" ? "memTwo.split.mine" : "memTwo.split.common", { count })}
                </p>
                <p className="mem2-quiet">
                  {t(side === "mine" ? "memTwo.split.mine.body" : "memTwo.split.common.body")}
                </p>
              </div>
            </div>
          );
        })}
      </div>
      <SplitSkills slug={bot.slug} />
    </section>
  );
}

export function ReadersCard({ name, readers }: { name: string; readers: MemoryReader[] }) {
  if (!readers.length) return null;
  return (
    <Card as="section" pad aria-label={t("memTwo.readers", { name })}>
      <h3 className="mem2-head">{t("memTwo.readers", { name })}</h3>
      <People readers={readers} />
      <p className="mem2-green">
        <UsersIcon size={16} aria-hidden="true" />
        <span>{t("memTwo.readers.hear", { name })}</span>
      </p>
    </Card>
  );
}

/** Everybody a common memory reaches, with how. */
export function People({ readers }: { readers: MemoryReader[] }) {
  return (
    <ul className="mem2-people">
      {readers.map((reader) => (
        <li key={reader.id}>
          <PersonBadge name={reader.name} color={reader.color} size={36} />
          <span className="min-w-0">
            <span className="block truncate text-[14px] leading-5 font-medium">{reader.name}</span>
            <span className="mem2-quiet block text-pretty">{reachLine(reader)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The same in one line, over the list on a phone. */
export function ReadersLine({ name, readers }: { name: string; readers: MemoryReader[] }) {
  if (!readers.length) return null;
  return (
    <p className="mem2-green !mt-0">
      <UsersIcon size={18} aria-hidden="true" />
      <span>{t("memTwo.readers.short", { first: readers[0]!.name, count: readers.length - 1, name })}</span>
    </p>
  );
}

export function WhereCard({ name, onSettings }: { name: string; onSettings: () => void }) {
  const rows = [
    { icon: MessageSquareIcon, title: t("memTwo.where.chats"), body: t("memTwo.where.chats.body") },
    { icon: HashIcon, title: t("memTwo.where.rooms"), body: t("memTwo.where.rooms.body") },
    { icon: GlobeIcon, title: whole(t("memTwo.where.outside")), body: t("memTwo.where.outside.body", { name }) },
  ];
  return (
    <Card as="section" pad aria-label={t("memTwo.where")}>
      <h3 className="mem2-head">{t("memTwo.where")}</h3>
      <ul className="flex flex-col gap-3.5">
        {rows.map(({ icon: Icon, title, body }) => (
          <li key={title} className="flex items-start gap-3">
            <Tile>
              <Icon size={16} aria-hidden="true" />
            </Tile>
            <div className="min-w-0">
              <p className="text-[14px] leading-5 font-medium">{title}</p>
              <p className="mem2-quiet">{body}</p>
            </div>
          </li>
        ))}
      </ul>
      <Pill variant="tonal" className="group mt-4 w-full !justify-start" onClick={onSettings}>
        <Settings2Icon size={15} aria-hidden="true" className="text-muted" />
        <span className="flex-1 text-left">{t("words.memorySettings")}</span>
        <ChevronRightIcon
          size={15}
          aria-hidden="true"
          className="text-muted transition-transform group-hover:translate-x-[3px]"
        />
      </Pill>
    </Card>
  );
}

/** What happened and what to do about it: an icon, a title, a line and its buttons. */
export function StateCard({
  icon: Icon,
  tone,
  title,
  children,
  actions,
  bar,
}: {
  icon: ComponentType<{ size?: number; className?: string }>;
  tone?: "warn" | "danger" | "success";
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  /** It is on its way: a bar that moves. */
  bar?: boolean;
}) {
  return (
    <div
      className={clsx("mem2-state kf-card")}
      data-tone={tone === "success" ? undefined : tone}
      data-ok={tone === "success" ? "" : undefined}
      role={tone === "danger" ? "alert" : "status"}
    >
      <Tile>
        <Icon size={18} />
      </Tile>
      <div className="min-w-0 flex-1">
        <h3 className="text-[16px] leading-6 font-semibold text-balance">{title}</h3>
        {children && <p className="mt-0.5 text-[13.5px] leading-5 text-pretty text-muted">{children}</p>}
        {bar && <span className="mem2-bar" aria-hidden="true" />}
      </div>
      {actions && <div className="mem2-state-actions">{actions}</div>}
    </div>
  );
}

/** The bar under a list being marked: how many, who will know, and the two ways to go. */
export function MarkedBar({
  count,
  total,
  to,
  readers,
  busy,
  onLeave,
  leave,
  onMove,
}: {
  count: number;
  total: number;
  to: MemorySide;
  readers: MemoryReader[];
  busy: boolean;
  leave: string;
  onLeave: () => void;
  onMove: () => void;
}) {
  const Icon = SIDE_ICON[to];
  return (
    <div className="mem2-marked">
      <p className="mem2-marked-copy">
        <strong>
          <Count value={count} format={(shown) => t("memTwo.split.marked", { count: shown, total })} />
        </strong>
        {to === "common" && readers.length > 0 && (
          <span className="mem2-quiet min-w-0">
            {t("memTwo.split.willKnow", { who: firstNames(readers), count: readers.length })}
          </span>
        )}
      </p>
      <Pill variant="soft" onClick={onLeave} disabled={busy}>
        {leave}
      </Pill>
      <Pill onClick={onMove} loading={busy} disabled={!count}>
        <Icon size={15} aria-hidden="true" />{" "}
        {t(to === "common" ? "memTwo.split.makeCommon" : "memTwo.split.keepMine", { count })}
      </Pill>
    </div>
  );
}
