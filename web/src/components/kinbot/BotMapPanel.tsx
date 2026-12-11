// The side panel of the Bot map (delivery 7): the selected bot's big face, what it is, "Open <bot>", and who it
// worked with in the range, from the same edges the lines draw. What an exchange was about is its real title, or the
// kind of exchange when nothing names it; the panel never writes a summary no source gave.
import { SettingsIcon } from "../../icons";
import { SOURCE_LABEL, rangeOf, type TalkEdge, type TalkRange } from "../../lib/kinbot/botTalk";
import { botTokens } from "../../lib/kinbot/botTokens";
import { botRole } from "../../lib/botRoles";
import { timeAgo } from "../../lib/projects";
import type { Bot } from "../../lib/types";
import { botStatus, select, setDetailsOpen, useApp } from "../../store";
import { faceStatusOf } from "../../lib/kinbot/faceBadge";
import { StatusFace } from "./StatusFace";
import { Avatar } from "../Avatar";
import { modelDisplayName } from "../ModelPicker";
import { Select } from "./Select";
import { t } from "../../lib/i18n";

export function BotMapPanel({
  bot,
  edges,
  bots,
  range,
  now,
  sections,
  loading,
  onPick,
  onMove,
}: {
  bot: Bot;
  /** The edges that touch `bot`, busiest first. */
  edges: (TalkEdge & { other: string })[];
  bots: Record<string, Bot>;
  range: TalkRange;
  now: number;
  /** Team names, for the section picker. */
  sections: string[];
  /** The exchanges haven't been read yet: no list, no "nothing happened". */
  loading: boolean;
  onPick: (slug: string) => void;
  onMove: (slug: string, section: string | null) => void;
}) {
  const providers = useApp((state) => state.providers);
  const status = useApp(() => botStatus(bot));
  const lead = botRole(bot);
  const phrase = rangeOf(range).phrase;
  const facts = [
    bot.label,
    lead ? t("words.lead") : null,
    bot.model ? modelDisplayName(bot.model, providers) : null,
  ].filter(Boolean);
  const rows = edges.flatMap((edge) => (bots[edge.other] ? [{ edge, other: bots[edge.other] }] : []));
  return (
    <aside
      aria-label={t("mapPanel.selected", { name: bot.name })}
      className="kin-map-panel flex min-h-0 flex-col"
      style={botTokens(bot.color)}
    >
      <div className="flex flex-col items-center gap-3 border-b border-line px-5 pt-6 pb-4 text-center">
        <StatusFace bot={bot} status={faceStatusOf(status)} size={72} threadId={bot.mainThreadId} still />
        <h2 className="font-display text-[20px] leading-6 font-semibold">{bot.name}</h2>
        {facts.length > 0 && <p className="text-[12.5px] text-muted">{facts.join(" · ")}</p>}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => select(bot.slug)}
            aria-label={t("words.openNamedBot", { name: bot.name })}
            className="flex h-9 items-center rounded-lg bg-bot px-3.5 text-[13px] font-semibold text-on-bot hover:opacity-90 max-md:h-11"
          >
            {t("words.open")}
          </button>
          <button
            type="button"
            aria-label={t("mapPanel.settings", { name: bot.name })}
            onClick={() => {
              select(bot.slug);
              setDetailsOpen(true);
            }}
            className="grid size-9 place-items-center rounded-lg border border-line-strong text-muted hover:bg-hover max-md:size-11"
          >
            <SettingsIcon size={16} aria-hidden="true" />
          </button>
        </div>
        {!lead && (
          <label className="flex items-center gap-2 text-[12.5px] text-muted">
            {t("words.section")}
            <Select
              value={bot.section ?? ""}
              onChange={(section) => onMove(bot.slug, section || null)}
              className="h-8 rounded-lg border border-line bg-chat px-2 text-[12.5px] text-fg max-md:h-10"
              options={[
                { value: "", label: t("words.noSection") },
                ...sections.map((name) => ({ value: name, label: name })),
              ]}
            />
          </label>
        )}
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <h3 className="mb-2.5 text-[11.5px] font-semibold text-muted">{phrase[0].toUpperCase() + phrase.slice(1)}</h3>
        {loading ? (
          <div className="flex flex-col gap-3" aria-busy="true">
            {[0, 1, 2].map((key) => (
              <span key={key} className="kin-skeleton h-8" />
            ))}
          </div>
        ) : rows.length === 0 ? (
          <p className="text-[12.5px] text-text-subtle">{t("mapPanel.noExchanges", { range: phrase })}</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {rows.map(({ edge, other }) => (
              <li key={other.slug} style={botTokens(other.color)}>
                <button
                  type="button"
                  data-other={other.slug}
                  onClick={() => onPick(other.slug)}
                  className="flex w-full items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left hover:bg-hover"
                >
                  <Avatar shape={other.shape} color={other.color} picture={other.avatarImage} size={24} still />
                  <span className="min-w-0 flex-1">
                    <span data-part="name" className="block font-display text-[12.5px] font-semibold text-bot-text">
                      {other.name}
                    </span>
                    <span data-part="about" className="block truncate text-[12px] text-muted">
                      {edge.lastTitle ?? SOURCE_LABEL[edge.lastSource]} · {timeAgo(edge.lastAt, now)}
                    </span>
                  </span>
                  <span
                    data-part="count"
                    className="font-mono text-[12px] text-muted tabular"
                    aria-label={t("mapPanel.exchanges", { count: edge.count })}
                  >
                    {edge.count}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}
