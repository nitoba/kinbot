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
import { Pill } from "../ui";
import { BoneList, Loading } from "./finish";
import { SceneFace } from "./Scene";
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
  const total = rows.reduce((sum, { edge }) => sum + edge.count, 0);
  const busiest = Math.max(1, ...rows.map(({ edge }) => edge.count));
  return (
    <aside
      aria-label={t("mapPanel.selected", { name: bot.name })}
      className="kin-map-panel flex min-h-0 flex-col"
      style={botTokens(bot.color)}
    >
      <div className="map-panel-head">
        <span className="map-panel-face">
          <StatusFace bot={bot} status={faceStatusOf(status)} size={92} threadId={bot.mainThreadId} />
        </span>
        <div>
          <h2 className="font-display text-[23px] leading-7 font-semibold text-balance">{bot.name}</h2>
          {facts.length > 0 && (
            <p className="mt-1 text-[13px] leading-[19px] text-balance text-muted">{facts.join(" · ")}</p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Pill
            onClick={() => select(bot.slug)}
            aria-label={t("words.openNamedBot", { name: bot.name })}
            className="px-5 max-md:h-11"
          >
            {t("words.open")}
          </Pill>
          <Pill
            variant="soft"
            aria-label={t("mapPanel.settings", { name: bot.name })}
            onClick={() => {
              select(bot.slug);
              setDetailsOpen(true);
            }}
            className="kin-square"
          >
            <SettingsIcon size={17} aria-hidden="true" />
          </Pill>
        </div>
        {!lead && (
          <label className="flex items-center gap-2 text-[12.5px] text-muted">
            {t("words.section")}
            <Select
              value={bot.section ?? ""}
              onChange={(section) => onMove(bot.slug, section || null)}
              className="settings-select max-md:h-11"
              options={[
                { value: "", label: t("words.noSection") },
                ...sections.map((name) => ({ value: name, label: name })),
              ]}
            />
          </label>
        )}
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <div className="mb-3 flex items-baseline justify-between gap-3">
          <h3 className="text-[14px] font-semibold">{phrase[0].toUpperCase() + phrase.slice(1)}</h3>
          {!loading && total > 0 && (
            <span key={total} className="kin-count tabular text-[12.5px] text-muted">
              {t("mapPanel.exchanges", { count: total })}
            </span>
          )}
        </div>
        <Loading loading={loading} skeleton={<BoneList rows={3} />}>
          {rows.length === 0 ? (
            <div className="map-quiet">
              <SceneFace bot={bot} mood="sleeping" size={44} />
              <p>{t("mapPanel.noExchanges", { range: phrase })}</p>
            </div>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {rows.map(({ edge, other }) => (
                <li key={other.slug} style={botTokens(other.color)}>
                  <button type="button" data-other={other.slug} onClick={() => onPick(other.slug)} className="map-pair">
                    <Avatar shape={other.shape} color={other.color} picture={other.avatarImage} size={34} still />
                    <span className="min-w-0 flex-1">
                      <span data-part="name" className="block font-display text-[13.5px] font-semibold text-bot-text">
                        {other.name}
                      </span>
                      <span data-part="about" className="block truncate text-[12.5px] text-muted">
                        {edge.lastTitle ?? SOURCE_LABEL[edge.lastSource]} · {timeAgo(edge.lastAt, now)}
                      </span>
                    </span>
                    <span
                      data-part="count"
                      className="kf-badge"
                      aria-label={t("mapPanel.exchanges", { count: edge.count })}
                    >
                      {edge.count}
                    </span>
                    <span
                      aria-hidden="true"
                      className="map-pair-bar"
                      style={{ transform: `scaleX(${edge.count / busiest})` }}
                    />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Loading>
      </div>
    </aside>
  );
}
