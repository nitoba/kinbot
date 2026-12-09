// The two panels at the top of Home (board "28 · Home"): Needs you, the newest request as its full card and the next ones
// as rows, and Working now, what each bot is doing and what finished today. Both are drawn from `HomeModel`.
// Answering from here is allowed: the card is the same one the chat and the Needs you page draw, with the command in
// full view above Approve. Nothing on Home takes ↵ for Approve: this page gives no key to the card (the message box has
// the focus), so only a press on its own button answers.
import { clsx } from "clsx";
import { BotIcon, HeartPulseIcon, KeyRoundIcon, TriangleAlertIcon, XIcon, type IconComponent } from "../../icons";
import { t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import type { HomeFinished, HomeModel, HomeNeedExtra, HomeWorking, NeedExtraKind } from "../../lib/kinbot/home";
import { requestInfo, type NeedsItem } from "../../lib/kinbot/needsYou";
import { timeAgo } from "../../lib/projects";
import { openNeeds, openWork, selectThread, useApp } from "../../store";
import { PendingThreadCards } from "../RunControls";
import { Face, botName, Panel, SeeAll } from "./HomeParts";
import { DEFAULT_TITLE, KindFace } from "./NeedsParts";
import { DrawnCheck } from "./OptionRow";
import { Receipt } from "./Receipt";
import { Settle } from "./RichCard";
import { StatusFace } from "./StatusFace";
import { useNow } from "./useNeedsYou";
import { useRecentReceipt, useTrackResolved } from "./useResolved";

/** The request that gets the full card: one this machine can answer in place. A failure or a missed run is a row. */
const answerable = (item: NeedsItem | undefined): item is NeedsItem =>
  !!item && !!item.requestId && item.inApp && (item.kind === "approval" || item.kind === "question");

const EXTRA: Record<NeedExtraKind, { icon: IconComponent; label: () => string }> = {
  signin: { icon: KeyRoundIcon, label: () => t("home.needs.kind.signin") },
  limit: { icon: TriangleAlertIcon, label: () => t("home.needs.kind.limit") },
  health: { icon: HeartPulseIcon, label: () => t("home.needs.kind.health") },
  helper: { icon: BotIcon, label: () => t("home.needs.kind.helper") },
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
            <span className="shrink-0">{botName(item.bot)}</span>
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
      <button type="button" onClick={() => openNeeds()} className="home-row-main">
        <span aria-hidden="true" className="home-row-tile">
          <Icon size={18} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14.5px] font-medium">{label()}</span>
          {extra.bot && <span className="block truncate text-[12.5px] text-muted">{botName(extra.bot)}</span>}
        </span>
      </button>
      <button type="button" onClick={() => openNeeds()} className="home-row-action">
        {t("home.needs.view")}
      </button>
    </li>
  );
}

/** The card, answered, as one row for a few seconds; the next request rises under it. */
function AnsweredReceipt() {
  const receipt = useRecentReceipt();
  const bot = useApp((state) => (receipt ? state.bots[receipt.botSlug] : undefined));
  if (!receipt) return null;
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

/** The main bot asleep: a panel with nothing in it says so with a face, not a blank. */
function Resting({ bot, size }: { bot: HomeModel["bots"][number]["bot"] | undefined; size: number }) {
  if (!bot) return null;
  return (
    <span aria-hidden="true" style={botTokens(bot.color)} className="home-resting">
      <StatusFace bot={bot} status="sleeping" size={size} badge={false} />
    </span>
  );
}

export function NeedsPanel({ model }: { model: HomeModel }) {
  useTrackResolved(model.needs);
  const receipt = useRecentReceipt();
  const [first, ...others] = model.needs;
  // While the answered card is a receipt, the next request is a row: the card rises when the receipt has gone.
  const featured = answerable(first) && !receipt ? first : null;
  const rows = featured ? others : model.needs;
  const slots = featured ? 2 : 3;
  const shown = rows.slice(0, slots);
  const room = slots - shown.length;
  const extras = model.extras.slice(0, Math.max(room, 0));
  const hidden = rows.length + model.extras.length - shown.length - extras.length;
  const empty = model.needsCount === 0;
  return (
    <Panel
      title={t("needs.title")}
      count={model.needsCount || undefined}
      tone="warn"
      aside={<SeeAll label={t("home.seeAll")} onClick={() => openNeeds()} />}
      className="home-needs"
      data-home-needs={model.needsCount}
    >
      <AnsweredReceipt />
      {featured && (
        <div
          key={featured.id}
          data-home-featured={featured.id}
          className="home-featured"
          style={botTokens(featured.bot.color)}
        >
          <Settle stateKey={featured.id}>
            <PendingThreadCards bot={featured.bot} threadId={featured.id} requestId={featured.requestId!} />
          </Settle>
        </div>
      )}
      {(shown.length > 0 || extras.length > 0) && (
        <ul className="home-rows">
          {shown.map((item) => (
            <NeedRow key={item.id} item={item} />
          ))}
          {extras.map((extra, index) => (
            <ExtraRow key={`${extra.kind}:${index}`} extra={extra} />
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
          <Resting bot={model.bots[0]?.bot} size={56} />
          <p className="text-[15px] font-medium">{t("home.needs.clearTitle")}</p>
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
        <Face bot={entry.bot} mood="working" size={40} live />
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
          <Resting bot={model.bots[0]?.bot} size={model.finished.length > 0 ? 40 : 56} />
          <p className="text-[15px] font-medium">{t("home.working.clearTitle")}</p>
          <p className="text-[13px] text-muted">{t("home.working.clearText")}</p>
        </div>
      )}
      {model.finished.length > 0 && (
        <section aria-label={t("home.finished.title")} className="home-finished">
          <h3 className="px-0.5 pb-1 text-[13px] font-medium text-muted">{t("home.finished.title")}</h3>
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
