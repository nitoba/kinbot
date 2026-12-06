// fork: the blocks of the Home page: the stat cards, Continue where you left off, today's routines, the bot cards, the
// calm strip and the first-time welcome. Each one is drawn from `HomeModel`; none reads the store but the faces of a bot (they read its main thread).
import { clsx } from "clsx";
import {
  CircleAlert,
  CircleCheck,
  Clock,
  Hand,
  Info,
  MessagesSquare,
  Plus,
  Sparkles,
  Timer,
  Zap,
  type LucideIcon,
} from "lucide-react";
import type { CSSProperties } from "react";
import { botTokens } from "../../lib/fork/botTokens";
import type {
  HomeBot,
  HomeChat,
  HomeModel,
  HomeRoutine,
  HomeStat,
  LineTone,
  Mood,
  RoutineStatus,
} from "../../lib/fork/home";
import type { Bot } from "../../lib/types";
import { botStatus, useApp } from "../../store";
import { faceStatusOf } from "../../lib/fork/faceBadge";
import { ActivityAvatar } from "../ActivityAvatar";
import { Avatar } from "../Avatar";
import { StatusFace } from "./StatusFace";

/**
 * A bot's face. The badge says what the bot is doing: working "…", waiting for you (the amber hand), asleep, failed.
 * A face for a bot (`live`: the cards and the crew) reads its main thread, so it can sleep, fail and cheer too, and acts
 * out any work in the full working pose: the engine's folded effects shrink the body to a dot. A chat row's face only
 * acts out the chat's mood.
 */
export function Face({
  bot,
  mood = "idle",
  size,
  badge = true,
  live = false,
  threadId,
}: {
  bot: Bot;
  mood?: Mood;
  size: number;
  badge?: boolean;
  live?: boolean;
  /** A chat row's thread, so its face cheers only for a run that completed. */
  threadId?: string;
}) {
  const own = useApp((s) => (live ? botStatus(bot, s) : null));
  if (live && bot.mainThreadId)
    return (
      <ActivityAvatar
        threadId={bot.mainThreadId}
        status={mood === "idle" ? own : mood}
        shape={bot.shape}
        color={bot.color}
        material={bot.material}
        picture={bot.avatarImage}
        size={size}
        badge={badge}
        workPose
      />
    );
  return <StatusFace bot={bot} status={faceStatusOf(mood)} size={size} badge={badge} threadId={threadId} />;
}

const botName = (bot: Bot) => (
  <span className="font-display font-semibold text-bot-text" style={botTokens(bot.color)}>
    {bot.name}
  </span>
);

/** The colour of a status line: amber when it waits on you, the bot's own colour while it works, quiet otherwise. */
const TONE: Record<LineTone, string> = { warn: "text-warn-text", live: "kin-bot-live", muted: "text-muted" };

export function Card({
  title,
  aside,
  children,
  className,
}: {
  title: string;
  aside?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section aria-label={title} className={clsx("rounded-xl border border-line bg-fill-1 px-4 py-3.5", className)}>
      <div className="flex items-center gap-2 pb-2">
        <h2 className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function SeeAll({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="-mr-1.5 min-h-7 rounded-md px-1.5 text-[12.5px] text-muted hover:bg-hover hover:text-fg max-md:min-h-11"
    >
      {label}
    </button>
  );
}

const STAT_ICON: Record<HomeStat["id"], LucideIcon> = {
  needs: Hand,
  working: Zap,
  routine: Timer,
  chats: MessagesSquare,
};

export function StatCards({
  stats,
  narrow,
  onOpen,
}: {
  stats: readonly HomeStat[];
  narrow: boolean;
  onOpen: (stat: HomeStat) => void;
}) {
  return (
    <div
      className="grid gap-3"
      style={{ gridTemplateColumns: `repeat(${narrow ? 2 : stats.length}, minmax(0, 1fr))` } satisfies CSSProperties}
    >
      {stats.map((stat) => {
        const Icon = STAT_ICON[stat.id];
        const body = (
          <>
            <span className="flex w-full items-center">
              <span className="grid size-7 place-items-center rounded-[9px] bg-fill-2 text-muted">
                <Icon size={15} aria-hidden="true" />
              </span>
              <span className="flex-1" />
              {stat.faces.length > 0 && (
                <span className="flex -space-x-1.5" aria-hidden="true">
                  {stat.faces.map((bot) => (
                    <Face key={bot.slug} bot={bot} size={18} badge={false} />
                  ))}
                </span>
              )}
            </span>
            <span key={stat.value} className="kin-count font-display tabular text-[24px] leading-none font-semibold">
              {stat.value}
            </span>
            <span className={clsx("text-[12.5px]", stat.highlight ? "text-warn-text" : "text-muted")}>
              {stat.label}
            </span>
          </>
        );
        const className = clsx(
          "flex min-w-0 flex-col items-start gap-2.5 rounded-xl border p-4 text-left",
          stat.highlight ? "border-warn bg-warn-bg" : "border-line bg-fill-1",
        );
        return stat.target ? (
          <button
            key={stat.id}
            type="button"
            data-stat={stat.id}
            onClick={() => onOpen(stat)}
            className={clsx(
              className,
              "transition-colors hover:bg-fill-2 focus-visible:outline-2 focus-visible:outline-focus",
            )}
          >
            {body}
          </button>
        ) : (
          <div key={stat.id} data-stat={stat.id} className={className}>
            {body}
          </div>
        );
      })}
    </div>
  );
}

export function CalmStrip({ title, detail }: { title: string; detail: string }) {
  return (
    <div role="status" className="flex items-center gap-3.5 rounded-xl bg-success-bg px-4.5 py-4">
      <CircleCheck size={20} aria-hidden="true" className="shrink-0 text-success-text" />
      <div className="min-w-0">
        <p className="text-[14px] font-semibold text-success-text">{title}</p>
        <p className="text-[12.5px] text-muted">{detail}</p>
      </div>
    </div>
  );
}

export function RecentChats({
  chats,
  onOpen,
  onSeeAll,
}: {
  chats: readonly HomeChat[];
  onOpen: (chat: HomeChat) => void;
  onSeeAll: () => void;
}) {
  return (
    <Card
      title="Continue where you left off"
      aside={<SeeAll label="See all" onClick={onSeeAll} />}
      className="min-w-0 flex-1"
    >
      {chats.length === 0 ? (
        <p className="py-3 text-[13px] text-muted">No chats yet. Ask a bot above to start one.</p>
      ) : (
        <ul>
          {chats.map((chat) => (
            <li key={chat.threadId}>
              <button
                type="button"
                data-recent={chat.threadId}
                style={botTokens(chat.bot.color)}
                onClick={() => onOpen(chat)}
                className="flex min-h-[52px] w-full items-center gap-3 rounded-lg py-2 text-left hover:bg-hover"
              >
                <Face bot={chat.bot} mood={chat.mood} size={30} threadId={chat.threadId} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] font-medium">{chat.title}</span>
                  <span className="flex min-w-0 items-center gap-1.5 text-[12px]">
                    {botName(chat.bot)}
                    <span key={chat.line} className={clsx("kin-swap min-w-0 truncate", TONE[chat.tone])}>
                      · {chat.line}
                    </span>
                  </span>
                </span>
                <span className="tabular shrink-0 text-[12px] text-muted">{chat.time}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

const ROUTINE_ICON: Record<RoutineStatus, { icon: LucideIcon; className: string; label: string }> = {
  done: { icon: CircleCheck, className: "text-success-text", label: "Ran" },
  failed: { icon: CircleAlert, className: "text-danger-text", label: "Failed" },
  next: { icon: Clock, className: "text-success-text", label: "Next" },
  later: { icon: Clock, className: "text-muted", label: "Later" },
};

/** The time zone's note, out of the card's body: a tooltip on an info mark (the Routines page names it too). */
function ZoneHint({ note }: { note: string }) {
  return (
    <span
      data-zone
      role="img"
      tabIndex={0}
      title={note}
      aria-label={note}
      className="grid size-6 shrink-0 place-items-center rounded-md text-text-subtle hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
    >
      <Info size={14} aria-hidden="true" />
    </span>
  );
}

export function TodaysRoutines({
  title,
  rows,
  zoneNote,
  onSeeAll,
}: {
  title: string;
  rows: readonly HomeRoutine[];
  zoneNote: string | null;
  onSeeAll: () => void;
}) {
  return (
    <Card
      title={title}
      aside={
        <>
          {zoneNote && <ZoneHint note={`Times are in ${zoneNote}, the T3 server's time zone.`} />}
          <SeeAll label="See all" onClick={onSeeAll} />
        </>
      }
      className="w-full md:w-80 md:shrink-0"
    >
      {rows.length === 0 ? (
        <p className="py-3 text-[13px] text-muted">No routines today.</p>
      ) : (
        <ul>
          {rows.map((row) => {
            const { icon: Icon, className, label } = ROUTINE_ICON[row.status];
            return (
              <li key={row.id} data-routine={row.status} className="flex min-h-[50px] items-center gap-2.5 py-2">
                <Icon size={16} aria-label={label} role="img" className={clsx("shrink-0", className)} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px]">{row.title}</span>
                  <span className="block text-[11.5px]">{botName(row.bot)}</span>
                </span>
                <span
                  className={clsx(
                    "tabular shrink-0 font-mono text-[12px]",
                    row.status === "next" ? "text-success-text" : "text-muted",
                  )}
                >
                  {row.time}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

export function BotCards({
  bots,
  narrow,
  onOpen,
  onMap,
}: {
  bots: readonly HomeBot[];
  narrow: boolean;
  onOpen: (bot: Bot) => void;
  onMap: () => void;
}) {
  return (
    <section aria-label="Your bots" className="flex flex-col gap-2.5">
      <div className="flex items-center gap-2">
        <h2 className="flex-1 text-[13.5px] font-semibold">Your bots</h2>
        <SeeAll label="Bot map" onClick={onMap} />
      </div>
      <ul className={clsx("grid gap-3", narrow ? "grid-cols-2" : "grid-cols-[repeat(auto-fill,minmax(150px,1fr))]")}>
        {bots.map((card) => (
          <li key={card.bot.slug}>
            <button
              type="button"
              data-bot={card.bot.slug}
              style={botTokens(card.bot.color)}
              onClick={() => onOpen(card.bot)}
              className="kin-lift flex h-full w-full flex-col items-center gap-2.5 rounded-xl border border-line bg-fill-1 px-3 py-3.5 text-center transition-colors hover:bg-fill-2 focus-visible:outline-2 focus-visible:outline-focus"
            >
              <Face bot={card.bot} mood={card.mood} size={44} live />
              <span className="block max-w-full truncate text-[14px]">{botName(card.bot)}</span>
              <span key={card.line} data-tone={card.tone} className={clsx("kin-swap text-[11.5px]", TONE[card.tone])}>
                {card.line}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The crew beside the greeting: a few faces, the biggest for the first (the one that most needs you). */
export function Crew({ crew }: { crew: HomeModel["crew"] }) {
  if (!crew.length) return null;
  return (
    <span className="flex shrink-0 items-end -space-x-2.5" aria-hidden="true">
      {crew.map(({ bot, mood }, index) => (
        <Face key={bot.slug} bot={bot} mood={mood} size={index === 1 ? 60 : 40} live />
      ))}
    </span>
  );
}

const TEMPLATES = [
  {
    id: "assistant",
    name: "Assistant",
    about: "Plans your day, email, calendar, errands",
    shape: "sphere",
    color: "green",
  },
  { id: "coder", name: "Coder", about: "Works in your repos, opens PRs, runs tests", shape: "squircle", color: "blue" },
  {
    id: "researcher",
    name: "Researcher",
    about: "Reads papers and the web, writes briefs",
    shape: "tablet",
    color: "violet",
  },
] as const;

/** No bot yet: what a bot is, and the way to make the first one ("Home · First time"). */
export function FirstTime({ onCreate, narrow }: { onCreate: () => void; narrow: boolean }) {
  return (
    <div className="mx-auto flex w-full max-w-[760px] flex-col items-center gap-5 text-center">
      <span className="flex items-end -space-x-3.5 pb-2" aria-hidden="true">
        <Avatar shape="squircle" color="blue" size={56} />
        <Avatar shape="sphere" color="green" size={96} state="happy" />
        <Avatar shape="tablet" color="violet" size={56} />
      </span>
      <h1 className="font-display text-[30px] leading-tight font-semibold">Meet your first bot</h1>
      <p className="max-w-[560px] text-[14.5px] text-muted">
        A bot is a long-lived assistant with a face, a memory and its own chats. It runs on the AI subscriptions T3 Code
        already has.
      </p>
      <ul className={clsx("grid w-full gap-3.5 pt-3", narrow ? "grid-cols-1" : "grid-cols-3")}>
        {TEMPLATES.map((template, index) => (
          <li key={template.id}>
            <button
              type="button"
              onClick={onCreate}
              className={clsx(
                "kin-lift flex h-full w-full flex-col items-center gap-2.5 rounded-2xl bg-fill-1 p-[18px] text-center transition-colors hover:bg-fill-2 focus-visible:outline-2 focus-visible:outline-focus",
                index === 0 ? "border-2 border-success-text" : "border border-line",
              )}
            >
              <Avatar shape={template.shape} color={template.color} size={52} />
              <span className="font-display text-[16px] font-semibold">{template.name}</span>
              <span className="text-[12.5px] text-muted">{template.about}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
        <button
          type="button"
          onClick={onCreate}
          className="inline-flex h-10 items-center gap-2 rounded-xl bg-success-text px-[18px] text-[14px] font-semibold text-[var(--on-bot)] hover:opacity-90 focus-visible:outline-2 focus-visible:outline-focus"
        >
          <Sparkles size={16} aria-hidden="true" />
          Create Assistant
        </button>
        <button
          type="button"
          onClick={onCreate}
          className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-line px-3.5 text-[13px] font-medium hover:bg-hover"
        >
          <Plus size={14} aria-hidden="true" />
          Start from blank
        </button>
      </div>
      <p className="text-[12px] text-muted">You can rename it, change its face and give it instructions after.</p>
    </div>
  );
}
