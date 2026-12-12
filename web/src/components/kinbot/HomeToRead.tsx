// "To read" on Home (#292; board "41 · First wave", frames "Para ler"): what each routine found, as a card the person can read
// without opening the chat. A card is a text, a table or a figure; a dot says it is new; opening one (its chat) or the check
// reads it, and "Mark all as read" reads them all. A card read here stays a few seconds, dimmed and saying "Read", so the
// press is seen, then its room closes. With nothing new the whole block is not there: no empty box.
import { useEffect, useMemo, useRef, useState } from "react";
import { BookOpenIcon, CheckCheckIcon, CheckIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import { cardOf, markToRead, shownCards, useToRead, type ToReadItem } from "../../lib/kinbot/toRead";
import { clockTime } from "../../lib/messageTime";
import { selectThread, toast, useApp } from "../../store";
import type { Bot } from "../../lib/types";
import { Face, botName } from "./HomeParts";
import { Slot } from "./finish";

/** How long a card read here lingers, dimmed, before its room closes. */
const LINGER_MS = 5_000;

type Shown = { item: ToReadItem; bot: Bot; read: boolean };

export function ToReadPanel({ narrow }: { narrow: boolean }) {
  const items = useToRead((state) => state.items);
  const bots = useApp((state) => state.bots);
  // Read on this page: kept (dimmed) for a moment, then let go.
  const [lingering, setLingering] = useState<Map<string, ToReadItem>>(new Map());
  const timers = useRef(new Map<string, number>());
  const [all, setAll] = useState(false);
  useEffect(() => {
    const open = timers.current;
    return () => open.forEach((timer) => window.clearTimeout(timer));
  }, []);

  const shown = useMemo<Shown[]>(() => {
    const unread = items.flatMap((item) =>
      bots[item.bot] && !bots[item.bot]!.hidden ? [{ item, bot: bots[item.bot]!, read: false }] : [],
    );
    const gone = [...lingering.values()]
      .filter((item) => !unread.some((entry) => entry.item.id === item.id) && bots[item.bot])
      .map((item) => ({ item, bot: bots[item.bot]!, read: true }));
    return [...unread, ...gone].toSorted((a, b) => b.item.at.localeCompare(a.item.at));
  }, [items, lingering, bots]);
  const unread = shown.filter((entry) => !entry.read);
  // The count the block remembers while its last card leaves, so the number doesn't drop to 0 in front of the person.
  const [last, setLast] = useState(unread.length);
  if (unread.length && unread.length !== last) setLast(unread.length);

  const read = (ids: readonly string[] | "all") => {
    const taken =
      ids === "all"
        ? unread.map((entry) => entry.item)
        : unread.map((entry) => entry.item).filter((item) => ids.includes(item.id));
    if (!taken.length) return;
    setLingering((now) => new Map([...now, ...taken.map((item) => [item.id, item] as const)]));
    for (const item of taken) {
      window.clearTimeout(timers.current.get(item.id));
      timers.current.set(
        item.id,
        window.setTimeout(() => {
          timers.current.delete(item.id);
          setLingering((now) => {
            const next = new Map(now);
            next.delete(item.id);
            return next;
          });
        }, LINGER_MS),
      );
    }
    void markToRead(ids).catch(() => toast(t("toRead.failed")));
  };

  const limit = shownCards(narrow);
  const visible = all ? shown : shown.slice(0, limit);
  const more = shown.length - visible.length;
  return (
    <Slot open={shown.length > 0}>
      <section
        aria-label={t("toRead.title")}
        className="home-toread kf-card"
        data-glow=""
        data-narrow={narrow ? "" : undefined}
      >
        <div className="home-toread-head">
          <span className="home-toread-icon" aria-hidden="true">
            <BookOpenIcon size={15} />
          </span>
          <h2 className="home-panel-title">{t("toRead.title")}</h2>
          <span
            key={unread.length || last}
            className="home-count kin-count"
            data-tone="read"
            aria-label={t("toRead.count", { count: unread.length || last })}
          >
            {unread.length || last}
          </span>
          <span className="flex-1" />
          <button type="button" className="home-toread-all" disabled={!unread.length} onClick={() => read("all")}>
            <CheckCheckIcon size={15} aria-hidden="true" />
            {narrow ? t("toRead.markAllShort") : t("toRead.markAll")}
          </button>
        </div>
        <ul className="home-toread-grid">
          {visible.map(({ item, bot, read: done }) => (
            <li key={item.id}>
              <ToReadCard
                item={item}
                bot={bot}
                done={done}
                onOpen={() => {
                  read([item.id]);
                  selectThread(bot, item.threadId);
                }}
                onRead={() => read([item.id])}
              />
            </li>
          ))}
        </ul>
        {(more > 0 || all) && shown.length > limit && (
          <button type="button" className="home-toread-more" onClick={() => setAll((on) => !on)}>
            {all ? t("toRead.fewer") : t("toRead.more", { count: more })}
          </button>
        )}
      </section>
    </Slot>
  );
}

function ToReadCard({
  item,
  bot,
  done,
  onOpen,
  onRead,
}: {
  item: ToReadItem;
  bot: Bot;
  done: boolean;
  onOpen: () => void;
  onRead: () => void;
}) {
  const card = useMemo(() => cardOf(item.text), [item.text]);
  const label = t("toRead.openNamed", { routine: item.title, bot: bot.name });
  return (
    <article
      style={botTokens(bot.color)}
      className="home-toread-card kf-card"
      data-glow=""
      data-press={done ? undefined : ""}
      data-kind={card.kind}
      data-read={done ? "" : undefined}
      onClick={(event) => {
        if (!done && !(event.target as HTMLElement).closest("button")) onOpen();
      }}
    >
      <header className="home-toread-card-head">
        <Face bot={bot} size={30} badge={false} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14.5px] font-semibold">{item.title}</span>
          <span className="flex min-w-0 items-baseline gap-1.5 text-[12.5px] leading-[18px] text-muted">
            <span className="max-w-[60%] shrink-0 truncate">{botName(bot)}</span>
            <span className="tabular shrink-0">· {clockTime(new Date(item.at))}</span>
          </span>
        </span>
        {done ? (
          <span className="home-toread-check" aria-hidden="true">
            <CheckIcon size={14} />
          </span>
        ) : (
          <button
            type="button"
            className="home-toread-dot"
            aria-label={t("toRead.dismiss")}
            title={t("toRead.dismiss")}
            onClick={onRead}
          >
            <span aria-hidden="true" />
          </button>
        )}
      </header>
      <div className="home-toread-body">
        {card.kind === "text" && <p className="home-toread-text">{card.text}</p>}
        {card.kind === "figure" && (
          <>
            <p className="home-toread-figure">
              <strong>{card.figure}</strong>
              {card.aside && <span>{card.aside}</span>}
            </p>
            <p className="home-toread-text">{card.text}</p>
          </>
        )}
        {card.kind === "table" && (
          <table className="home-toread-table">
            <tbody>
              {card.rows.map((row) => (
                <tr key={row.label}>
                  <th scope="row">{row.label}</th>
                  <td>{row.value}</td>
                  {row.note && <td className="home-toread-note">{row.note}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <footer className="home-toread-foot">
        {done ? (
          <span className="home-toread-state">{t("toRead.read")}</span>
        ) : (
          <button type="button" className="home-toread-open" aria-label={label} onClick={onOpen}>
            {t("toRead.open")}
          </button>
        )}
      </footer>
    </article>
  );
}
