// The two panels at the top of Home (board "28 · Home"): Needs you, one request as its full card and the others as rows,
// and Working now, what each bot is doing and what finished today. Both are drawn from `HomeModel`.
// Answering from here is allowed: the card is the same one the chat and the Needs you page draw, with the command in
// full view above Approve. Nothing on Home takes ↵ for Approve: this page gives no key to the card (the message box has
// the focus), so only a press on its own button answers, and the card under the pointer never changes (`useFeatured`,
// `useClickGuard`).
import { clsx } from "clsx";
import { useRef } from "react";
import { BotIcon, GaugeIcon, HeartPulseIcon, PlugIcon, XIcon, type IconComponent } from "../../icons";
import { t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import type { HomeFinished, HomeModel, HomeNeedExtra, HomeWorking, NeedExtraKind } from "../../lib/kinbot/home";
import { requestInfo, requestKey, type NeedsItem } from "../../lib/kinbot/needsYou";
import type { Resolved } from "../../lib/kinbot/resolvedToday";
import { timeAgo } from "../../lib/projects";
import { openNeeds, openWork, selectThread, useApp } from "../../store";
import { Avatar } from "../Avatar";
import { PendingThreadCards } from "../RunControls";
import { Face, botName, Panel, SeeAll } from "./HomeParts";
import { DEFAULT_TITLE, KindFace } from "./NeedsParts";
import { DrawnCheck } from "./OptionRow";
import { Receipt } from "./Receipt";
import { Settle } from "./RichCard";
import { useClickGuard } from "./useClickGuard";
import { useFeatured } from "./useFeatured";
import { useNow } from "./useNeedsYou";
import { useRecentReceipt, useTrackResolved } from "./useResolved";

const EXTRA: Record<NeedExtraKind, { icon: IconComponent; label: () => string }> = {
  signin: { icon: PlugIcon, label: () => t("home.needs.kind.signin") },
  limit: { icon: GaugeIcon, label: () => t("home.needs.kind.limit") },
  health: { icon: HeartPulseIcon, label: () => t("home.needs.kind.health") },
  helper: { icon: BotIcon, label: () => t("home.needs.kind.helper") },
  approvals: { icon: PlugIcon, label: () => t("home.needs.kind.approvals") },
  homes: { icon: BotIcon, label: () => t("home.needs.kind.homes") },
};

function NeedRow({ item }: { item: NeedsItem }) {
  const items = useApp((state) => state.threadData[item.id]?.items);
  const info = requestInfo(items, item.requestId);
  const title = info?.title ?? DEFAULT_TITLE[item.kind];
  return (
    <li style={botTokens(item.bot.color)} data-need-row={item.kind} className="home-row">
      <button
        type="button"
        onClick={() => openNeeds(item.id)}
        aria-label={t("home.needs.open", { title })}
        className="home-row-main"
      >
        <KindFace item={item} size={36} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14.5px] font-medium">{title}</span>
          <span className="flex min-w-0 items-baseline gap-1.5 text-[12.5px] leading-[18px] text-muted">
            <span className="max-w-[65%] shrink-0 truncate">{botName(item.bot)}</span>
            <span className="min-w-0 flex-1 truncate">· {item.thread}</span>
          </span>
        </span>
      </button>
      <button type="button" onClick={() => openNeeds(item.id)} className="home-row-action">
        {item.kind === "question" ? t("home.needs.answer") : t("home.needs.view")}
      </button>
    </li>
  );
}

function ExtraRow({ extra }: { extra: HomeNeedExtra }) {
  const { icon: Icon, label } = EXTRA[extra.kind];
  return (
    <li data-need-row={extra.kind} className="home-row">
      <button type="button" onClick={() => openNeeds(extra.id)} className="home-row-main">
        <span aria-hidden="true" className="home-row-tile">
          <Icon size={18} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14.5px] font-medium">{label()}</span>
          {extra.bot && <span className="block truncate text-[12.5px] text-muted">{botName(extra.bot)}</span>}
        </span>
      </button>
      <button type="button" onClick={() => openNeeds(extra.id)} className="home-row-action">
        {t("home.needs.view")}
      </button>
    </li>
  );
}

/** The card, answered, as one row for a few seconds; the next request rises under it. */
function AnsweredReceipt({ receipt }: { receipt: Resolved }) {
  const bot = useApp((state) => state.bots[receipt.botSlug]);
  return (
    <Receipt
      key={`${receipt.id}:${receipt.at}`}
      data-home-receipt=""
      color={bot?.color}
      tone={receipt.good ? "success" : "neutral"}
      icon={receipt.good ? <DrawnCheck size={18} /> : <XIcon size={18} />}
      title={receipt.outcome}
      subtitle={receipt.title}
      className="home-receipt"
    />
  );
}

/** A panel with nothing in it says so with the main bot's face, not a blank: happy when all is clear, asleep at rest. */
function Resting({
  bot,
  size,
  mood,
}: {
  bot: HomeModel["bots"][number]["bot"] | undefined;
  size: number;
  mood: "happy" | "sleeping";
}) {
  if (!bot) return null;
  return (
    <span aria-hidden="true" style={botTokens(bot.color)} className="home-resting">
      <Avatar
        shape={bot.shape}
        color={bot.color}
        material={bot.material}
        picture={bot.avatarImage}
        state={mood}
        size={size}
      />
    </span>
  );
}

/** The pinned request's full card. A click counts only once the card, and the request in it, has been there a moment. */
function Featured({ item }: { item: NeedsItem }) {
  const loaded = useApp((state) => !!state.threadData[item.id]?.loaded);
  const key = requestKey(item);
  const guard = useClickGuard(`${key}:${loaded}`);
  return (
    <div data-home-featured={item.id} className="home-featured" style={botTokens(item.bot.color)} {...guard}>
      <Settle stateKey={key}>
        <PendingThreadCards key={key} bot={item.bot} threadId={item.id} requestId={item.requestId!} />
      </Settle>
    </div>
  );
}

export function NeedsPanel({ model }: { model: HomeModel }) {
  useTrackResolved(model.needs);
  const receipt = useRecentReceipt();
  const panel = useRef<HTMLElement>(null);
  const receiptKey = receipt && requestKey(receipt);
  const { featured, pinned, watch } = useFeatured(model.needs, panel, (key) => key === receiptKey);
  const rows = featured ? model.needs.filter((item) => item !== featured) : model.needs;
  const slots = featured ? 2 : 3;
  const shown = rows.slice(0, slots);
  const room = slots - shown.length;
  const extras = model.extras.slice(0, Math.max(room, 0));
  const hidden = rows.length + model.extras.length - shown.length - extras.length;
  const empty = model.needsCount === 0;
  return (
    <Panel
      ref={panel}
      {...watch}
      title={t("needs.title")}
      count={model.needsCount || undefined}
      tone="warn"
      aside={<SeeAll label={t("home.seeAll")} onClick={() => openNeeds()} />}
      className="home-needs"
      data-home-needs={model.needsCount}
    >
      {receipt && receiptKey === pinned && <AnsweredReceipt receipt={receipt} />}
      {featured && <Featured item={featured} />}
      {/* Another request's receipt goes under the card: above, it would push the buttons about to be pressed. */}
      {receipt && receiptKey !== pinned && <AnsweredReceipt receipt={receipt} />}
      {(shown.length > 0 || extras.length > 0) && (
        <ul className="home-rows">
          {shown.map((item) => (
            <NeedRow key={requestKey(item)} item={item} />
          ))}
          {extras.map((extra) => (
            <ExtraRow key={extra.id} extra={extra} />
          ))}
        </ul>
      )}
      {hidden > 0 && (
        <button type="button" onClick={() => openNeeds()} className="home-more">
          {t("home.needs.more", { count: hidden })}
        </button>
      )}
      {empty && !receipt && (
        <div role="status" className="home-empty">
          <Resting bot={model.bots[0]?.bot} size={56} mood="happy" />
          <p className="font-display text-[16px] font-semibold">{t("home.needs.clearTitle")}</p>
          <p className="text-[13px] text-muted">{t("home.needs.clearText")}</p>
        </div>
      )}
    </Panel>
  );
}

function WorkingRow({ entry, now }: { entry: HomeWorking; now: number }) {
  const task = entry.task ?? t("home.working.generic");
  const open = () => (entry.threadId && entry.inApp ? selectThread(entry.bot, entry.threadId) : openWork());
  return (
    <li style={botTokens(entry.bot.color)} data-working={entry.bot.slug}>
      <button
        type="button"
        onClick={open}
        aria-label={t("home.working.open", { bot: entry.bot.name, task })}
        className="home-work"
      >
        {/* This run is at work, whatever else the bot waits on: its own thread, not the bot's, picks the pose. */}
        <Face bot={entry.bot} mood="working" size={40} threadId={entry.threadId ?? undefined} badge={false} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate">{botName(entry.bot)}</span>
            {entry.since && (
              <time dateTime={entry.since} className="tabular shrink-0 text-[12.5px] text-muted">
                {timeAgo(entry.since, now)}
              </time>
            )}
          </span>
          <span className="kin-swap block truncate text-[14.5px] font-medium" key={task}>
            {task}
          </span>
          {entry.progress && <span className="block truncate text-[12.5px] text-muted">{entry.progress}</span>}
        </span>
      </button>
    </li>
  );
}

function FinishedRow({ entry }: { entry: HomeFinished }) {
  return (
    <li style={botTokens(entry.bot.color)} className="home-done" data-finished={entry.id}>
      <Face bot={entry.bot} size={28} badge={false} />
      <span className="min-w-0 flex-1 truncate text-[14px]" title={entry.bot.name}>
        {entry.title}
      </span>
      <span className="tabular shrink-0 text-[12.5px] text-muted">{entry.time}</span>
    </li>
  );
}

export function WorkingPanel({ model }: { model: HomeModel }) {
  const now = useNow();
  return (
    <Panel
      title={t("home.working.title")}
      count={model.workingCount || undefined}
      className="home-working"
      data-home-working={model.workingCount}
    >
      {model.working.length > 0 ? (
        <ul className="home-rows">
          {model.working.map((entry) => (
            <WorkingRow key={entry.bot.slug} entry={entry} now={now} />
          ))}
        </ul>
      ) : (
        <div role="status" className={clsx("home-empty", model.finished.length > 0 && "home-empty-tight")}>
          <Resting bot={model.bots[0]?.bot} size={model.finished.length > 0 ? 40 : 56} mood="sleeping" />
          <p className="font-display text-[16px] font-semibold">{t("home.working.clearTitle")}</p>
          <p className="text-[13px] text-muted">{t("home.working.clearText")}</p>
        </div>
      )}
      {model.finished.length > 0 && (
        <section aria-label={t("home.finished.title")} className="home-finished">
          <h3 className="pb-1 text-[13px] font-medium text-muted">{t("home.finished.title")}</h3>
          <ul className="flex flex-col">
            {model.finished.map((entry) => (
              <FinishedRow key={entry.id} entry={entry} />
            ))}
          </ul>
        </section>
      )}
    </Panel>
  );
}
