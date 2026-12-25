// "A SÓS" in a person's sidebar and in the phone's menu (boards "46 · Membro · A sós" and "46 · Celular · Menu com A sós"): under the
// rooms, with a lock, one row for each bot they may talk to alone; a row opens their newest conversation with it, or the first time.
// With more than six bots the section keeps six and offers "See all (9)" and a search. A Visitor has no section; neither does anyone
// the gateway lists no bot for. The lock sits where the rooms' mark does: the same box, the same left edge.
import { clsx } from "clsx";
import { useState } from "react";
import { LockIcon, SearchIcon } from "../../../icons";
import { PersonBotFace } from "../PauseCard";
import { t } from "../../../lib/i18n";
import { useOrganizations } from "../../../lib/kinbot/organizations";
import { permissionsOf } from "../../../lib/kinbot/people/model";
import { useMembership } from "../../../lib/kinbot/people/personStore";
import {
  SIDEBAR_BOTS,
  openingFor,
  orderBots,
  organizationOf,
  searchBots,
  usePrivate,
  type PrivateBotView,
} from "../../../lib/kinbot/people/privateChats";
import { selectRoom, useApp } from "../../../store";

export function PrivateSection({ large = false }: { large?: boolean }) {
  const membership = useMembership();
  const orgId = useOrganizations((state) => state.current);
  const home = usePrivate((state) => state.home);
  const page = useApp((state) => state.page);
  const selected = useApp((state) => state.selectedRoom);
  const open = usePrivate((state) => state.chat);
  const [all, setAll] = useState(false);
  const [query, setQuery] = useState("");
  const org = organizationOf(home, orgId);
  if (!membership || !permissionsOf(membership).bots.private || !org || org.bots.length === 0) return null;
  const bots = orderBots(org.bots, org.chats);
  const long = bots.length > SIDEBAR_BOTS;
  const shown = long && !all ? bots.slice(0, SIDEBAR_BOTS) : searchBots(bots, all ? query : "");
  const current = (bot: PrivateBotView) =>
    page === "room" &&
    !!selected &&
    (bot.chats.includes(selected) ||
      selected === `dm_new-${bot.slug}` ||
      (open?.id === selected && open.slug === bot.slug));
  return (
    <div className="room-list private-list-section mb-2" data-testid="private-section">
      <div className="bot-section-title flex h-7 items-center px-2.5 text-[12.5px] text-muted">
        <LockIcon size={12} aria-hidden="true" />
        <span className="ml-1.5 flex-1">
          {long ? t("private.section.count", { count: bots.length }) : t("private.section")}
        </span>
      </div>
      {all && (
        <label className="private-search">
          <SearchIcon size={13} aria-hidden="true" />
          <input
            type="search"
            value={query}
            placeholder={t("private.search")}
            aria-label={t("private.search")}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      )}
      {shown.map((bot) => (
        <button
          key={bot.slug}
          type="button"
          onClick={() => selectRoom(openingFor(bot))}
          aria-current={current(bot) ? "page" : undefined}
          aria-label={t("private.row.open", { name: bot.name })}
          title={bot.name}
          className={clsx(
            "bot-row private-row flex min-h-11 w-full items-center gap-3 rounded-[10px] px-2 py-[9px] text-left transition-colors",
            current(bot) ? "bg-active" : "hover:bg-hover",
          )}
          data-private-bot={bot.slug}
        >
          <span className="private-lock" style={{ width: large ? 44 : 36, height: large ? 44 : 36 }}>
            <LockIcon size={large ? 18 : 16} aria-hidden="true" />
          </span>
          <span className="bot-row-name min-w-0 flex-1 truncate text-[13.5px] leading-5 text-fg">{bot.name}</span>
          <PersonBotFace slug={bot.slug} shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={20} />
        </button>
      ))}
      {all && shown.length === 0 && <p className="private-quiet px-2.5 py-2 text-[13px]">{t("private.search.none")}</p>}
      {long && (
        <button
          type="button"
          className="private-all"
          onClick={() => {
            setAll((now) => !now);
            setQuery("");
          }}
        >
          {all ? t("private.seeLess") : t("private.seeAll", { count: bots.length })}
        </button>
      )}
    </div>
  );
}
