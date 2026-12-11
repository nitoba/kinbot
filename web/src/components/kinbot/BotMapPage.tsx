// The Bot map as an org chart in sections (delivery 7; "06 · Bot map" in docs/design). Leads on top, teams in their
// sections below, a line for each pair that talked with how often, and a side panel for the selected bot. The structure
// comes from the roster and `settings.sections` (`lib/kinbot/botMap.ts`), the lines from real exchanges over the chosen range
// (`lib/kinbot/botTalk.ts`). Replaces Kinbot's `components/BotMap.tsx`, which stays untouched and unused.
import { useMemo, useState } from "react";
import { clsx } from "clsx";
import { NetworkIcon, PlusIcon } from "../../icons";
import { buildBotMapModel, modelBots, reportLines } from "../../lib/kinbot/botMap";
import { addSection, deleteSection, moveBot, moveSection } from "../../lib/kinbot/botMapActions";
import { mapLines } from "../../lib/kinbot/botMapLayout";
import { edgesOf, rangeOf, talkEdges, TALK_RANGES, type TalkRange } from "../../lib/kinbot/botTalk";
import { botTokens } from "../../lib/kinbot/botTokens";
import type { Bot } from "../../lib/types";
import { archivedInT3, openDialog, toast, useApp } from "../../store";
import { Pill } from "../ui";
import { Note } from "./finish";
import { PageBar, RangeSwitch } from "./PageBar";
import { ScenePage } from "./Scene";
import { BotMapOrbit, ORBIT_LIMIT } from "./BotMapOrbit";
import { ShimmerText } from "./Shimmer";
import { BotMapChart, type SectionEdit } from "./BotMapChart";
import { BotMapPanel } from "./BotMapPanel";
import { useBotTalk } from "./useBotTalk";
import { t } from "../../lib/i18n";

const report = (operation: Promise<unknown>) =>
  operation.catch((error: unknown) => toast(error instanceof Error ? error.message : t("mapPage.updateFailed")));

/** A map needs a team: with one bot or two there is nobody to draw lines between. */
const MIN_BOTS = 3;

export function BotMapPage({ narrow, onBack }: { narrow: boolean; onBack: () => void }) {
  const roster = useApp((state) => state.bots);
  const projects = useApp((state) => state.projects);
  const saved = useApp((state) => state.settings?.sections);
  const visible = useMemo(
    () => Object.values(roster).filter((bot) => !bot.hidden && !archivedInT3(bot, projects)),
    [roster, projects],
  );
  const model = useMemo(() => buildBotMapModel(visible, saved ?? []), [visible, saved]);
  const bySlug = useMemo(
    () => Object.fromEntries(visible.map((bot) => [bot.slug, bot])) as Record<string, Bot>,
    [visible],
  );
  const [range, setRange] = useState<TalkRange>("24h");
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const talk = useBotTalk(visible);

  const edges = useMemo(
    () => talkEdges(talk.exchanges, range, talk.now, new Set(visible.map((bot) => bot.slug))),
    [talk.exchanges, range, talk.now, visible],
  );
  const pinned = selected && bySlug[selected] ? selected : null;
  const active = hovered && bySlug[hovered] ? hovered : pinned;
  const all = useMemo(
    () => mapLines({ reports: reportLines(model), edges, head: model.head?.slug ?? null, active }),
    [model, edges, active],
  );
  // On a phone nothing is hovered and every line at once would be a tangle: only the pinned bot's lines are drawn.
  const lines = narrow ? (active ? all.filter((line) => !line.dim) : []) : all;
  const panelBot = (pinned && bySlug[pinned]) || model.head || modelBots(model)[0];
  const teamNames = model.teams.map((team) => team.name!);
  const counting = talk.unread.filter((slug) => bySlug[slug]).length;
  const phrase = rangeOf(range).phrase;
  // Still counting is not a failure: it is a quiet note in the header, with the sweep, and clears itself.
  const stillCounting = counting > 0 && talk.status !== "failed" && talk.status !== "partial";

  const edit: SectionEdit = {
    add: (name) => report(addSection(name)),
    move: (name, offset) => report(moveSection(teamNames, name, offset)),
    // Every bot that names the section leaves it, hidden and archived ones too, so the team doesn't come back with them.
    remove: (name) =>
      report(
        deleteSection(
          name,
          Object.values(roster).filter((bot) => bot.section === name),
        ),
      ),
  };

  // With no sections there are no teams to lay out in rows: the crew stands around the main bot.
  const orbit =
    !narrow && !editing && model.teams.length === 0 && model.leads.length + model.unsectioned.length <= ORBIT_LIMIT + 1;
  const chart = {
    model,
    lines:
      talk.status === "loading" || talk.status === "failed" ? lines.filter((line) => line.kind === "reports") : lines,
    edges,
    active,
    selected: pinned,
    nameOf: (slug: string) => bySlug[slug]?.name ?? slug,
    onPick: setSelected,
    onHover: setHovered,
  };

  return (
    <section aria-label={t("words.botMap")} className="map-page flex min-h-0 min-w-0 flex-1 flex-col bg-chat">
      <PageBar
        icon={NetworkIcon}
        title={t("words.botMap")}
        sub={
          <span className="truncate">
            {t("mapPage.who", { range: phrase })}
            {stillCounting && (
              <>
                {" · "}
                <ShimmerText>
                  <span role="status">
                    {t("mapPage.counting", { count: counting, noun: counting === 1 ? "bot" : "bots" })}
                  </span>
                </ShimmerText>
              </>
            )}
          </span>
        }
        narrow={narrow}
        onBack={onBack}
      >
        {visible.length >= MIN_BOTS && (
          <>
            <RangeSwitch label={t("mapPage.range")} options={TALK_RANGES} value={range} onChange={setRange} />
            <Pill
              variant="tonal"
              aria-pressed={editing}
              onClick={() => setEditing((value) => !value)}
              className="max-md:h-11"
            >
              {editing ? t("words.done") : t("mapPage.editSections")}
            </Pill>
          </>
        )}
      </PageBar>

      {visible.length < MIN_BOTS ? (
        <TooFew bots={visible} />
      ) : (
        <>
          {(talk.status === "failed" || talk.status === "partial") && (
            <div className="shrink-0 px-5 pt-3">
              <Note
                tone="warn"
                action={
                  <Pill variant="soft" onClick={talk.retry}>
                    {t("words.retry")}
                  </Pill>
                }
              >
                {talk.status === "failed" ? t("mapPage.loadFailed") : t("mapPage.loadSomeFailed")}
              </Note>
            </div>
          )}
          <div className={clsx("min-h-0 flex-1", narrow ? "scroll-thin overflow-y-auto" : "flex")}>
            <div
              className={clsx("map-sky min-w-0", narrow ? "px-3 py-4" : "flex-1")}
              style={botTokens(model.head?.color)}
            >
              <MapSky />
              <div className={clsx(!narrow && "scroll-thin map-scroll")}>
                {orbit ? (
                  <BotMapOrbit {...chart} headColor={model.head?.color ?? visible[0]?.color} />
                ) : (
                  <BotMapChart
                    {...chart}
                    editing={editing}
                    narrow={narrow}
                    headColor={model.head?.color}
                    onMove={(slug, section) => report(moveBot(slug, section))}
                    edit={edit}
                  />
                )}
              </div>
            </div>
            {panelBot && (
              <div className={clsx("shrink-0 border-line", narrow ? "border-t" : "flex w-[348px] flex-col border-l")}>
                <BotMapPanel
                  key={panelBot.slug}
                  bot={panelBot}
                  edges={edgesOf(edges, panelBot.slug)}
                  bots={bySlug}
                  range={range}
                  now={talk.now}
                  sections={teamNames}
                  loading={talk.status === "loading"}
                  onPick={setSelected}
                  onMove={(slug, section) => report(moveBot(slug, section))}
                />
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}

/** "ONE OR TWO BOTS" in the state sheet: the map waits for a team. */
function TooFew({ bots }: { bots: Bot[] }) {
  return (
    <ScenePage
      bots={bots}
      mood="idle"
      title={t("mapPage.team")}
      text={bots[0] ? t("mapPage.addOne", { name: bots[0].name }) : t("mapPage.addAny")}
      action={
        <Pill onClick={() => openDialog("new-bot")} className="max-md:h-11">
          <PlusIcon size={15} aria-hidden="true" />
          {t("mapPage.addBot")}
        </Pill>
      }
    />
  );
}

const STARS = Array.from({ length: 46 }, (_, index) => ({
  left: `${(index * 61.803 + 7) % 100}%`,
  top: `${(index * index * 2.9 + index * 17) % 100}%`,
  animationDelay: `${-((index * 0.83) % 5)}s`,
  scale: index % 6 === 0 ? "1.6" : "1",
}));

/** What the crew floats in: stars, and the main bot's light. It only draws. */
function MapSky() {
  return (
    <div aria-hidden="true" className="map-stars">
      {STARS.map((star) => (
        <i key={star.left} style={star} />
      ))}
    </div>
  );
}
