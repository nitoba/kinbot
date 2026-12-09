// The Bot map as an org chart in sections (delivery 7; "06 · Bot map" in docs/design). Leads on top, teams in their
// sections below, a line for each pair that talked with how often, and a side panel for the selected bot. The structure
// comes from the roster and `settings.sections` (`lib/kinbot/botMap.ts`), the lines from real exchanges over the chosen range
// (`lib/kinbot/botTalk.ts`). Replaces Kinbot's `components/BotMap.tsx`, which stays untouched and unused.
import { useMemo, useState } from "react";
import { clsx } from "clsx";
import { ArrowLeftIcon, NetworkIcon, PlusIcon } from "../../icons";
import { buildBotMapModel, modelBots, reportLines } from "../../lib/kinbot/botMap";
import { addSection, deleteSection, moveBot, moveSection } from "../../lib/kinbot/botMapActions";
import { mapLines } from "../../lib/kinbot/botMapLayout";
import { edgesOf, rangeOf, talkEdges, TALK_RANGES, type TalkRange } from "../../lib/kinbot/botTalk";
import { botTokens } from "../../lib/kinbot/botTokens";
import type { Bot } from "../../lib/types";
import { archivedInT3, openDialog, toast, useApp } from "../../store";
import { Avatar } from "../Avatar";
import { ShimmerText } from "./Shimmer";
import { BotMapChart, type SectionEdit } from "./BotMapChart";
import { BotMapPanel } from "./BotMapPanel";
import { useBotTalk } from "./useBotTalk";

const report = (operation: Promise<unknown>) =>
  operation.catch((error: unknown) => toast(error instanceof Error ? error.message : "Couldn't update the map"));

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

  return (
    <section aria-label="Bot map" className="flex min-h-0 min-w-0 flex-1 flex-col bg-chat">
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-3 py-2.5 sm:px-5">
        {narrow ? (
          <button
            type="button"
            aria-label="Back"
            onClick={onBack}
            className="grid size-11 shrink-0 place-items-center rounded-full hover:bg-hover"
          >
            <ArrowLeftIcon size={20} aria-hidden="true" />
          </button>
        ) : (
          <span
            aria-hidden="true"
            className="grid size-9 shrink-0 place-items-center rounded-[11px] bg-fill-2 text-muted"
          >
            <NetworkIcon size={18} />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-[20px] leading-6 font-semibold">Bot map</h1>
          <p className="truncate text-[12.5px] text-muted">
            Who works with whom · {phrase}
            {stillCounting && (
              <>
                {" · "}
                <ShimmerText>
                  <span role="status">
                    Still counting messages for {counting} {counting === 1 ? "bot" : "bots"}.
                  </span>
                </ShimmerText>
              </>
            )}
          </p>
        </div>
        {visible.length >= MIN_BOTS && (
          <>
            <div role="group" aria-label="Range" className="flex gap-0.5 rounded-lg bg-elevated p-[3px]">
              {TALK_RANGES.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={range === option.id}
                  onClick={() => setRange(option.id)}
                  className={clsx(
                    "h-7 rounded-md px-3 text-[12.5px] font-medium max-md:h-9",
                    range === option.id ? "bg-fill-2 text-fg" : "text-muted hover:text-fg",
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              aria-pressed={editing}
              onClick={() => setEditing((value) => !value)}
              className={clsx(
                "h-9 rounded-lg px-3.5 text-[13px] font-medium max-md:h-11",
                editing ? "bg-fg text-chat" : "bg-elevated text-fg hover:bg-hover",
              )}
            >
              {editing ? "Done" : "Edit sections"}
            </button>
          </>
        )}
      </header>

      {visible.length < MIN_BOTS ? (
        <TooFew bots={visible} />
      ) : (
        <>
          {(talk.status === "failed" || talk.status === "partial") && (
            <div role="status" className="shrink-0 border-b border-line px-5 py-2 text-[12.5px] text-muted">
              {talk.status === "failed" ? "Couldn't load exchanges" : "Couldn't load some exchanges"} ·{" "}
              <button
                type="button"
                onClick={talk.retry}
                className="font-medium text-fg underline-offset-2 hover:underline"
              >
                Retry
              </button>
            </div>
          )}
          <div className={clsx("min-h-0 flex-1", narrow ? "scroll-thin overflow-y-auto" : "flex")}>
            <div className={clsx("min-w-0", narrow ? "px-3 py-4" : "scroll-thin flex-1 overflow-auto px-5 py-6")}>
              <BotMapChart
                model={model}
                lines={
                  talk.status === "loading" || talk.status === "failed"
                    ? lines.filter((line) => line.kind === "reports")
                    : lines
                }
                edges={edges}
                active={active}
                selected={pinned}
                editing={editing}
                narrow={narrow}
                nameOf={(slug) => bySlug[slug]?.name ?? slug}
                headColor={model.head?.color}
                onPick={setSelected}
                onHover={setHovered}
                onMove={(slug, section) => report(moveBot(slug, section))}
                edit={edit}
              />
            </div>
            {panelBot && (
              <div className={clsx("shrink-0 border-line", narrow ? "border-t" : "flex w-[340px] flex-col border-l")}>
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
    <div className="grid flex-1 place-items-center px-6 py-10">
      <div className="flex max-w-sm flex-col items-center gap-2.5 text-center">
        <div className="flex items-center">
          {bots.map((bot, index) => (
            <span key={bot.slug} className={clsx(index > 0 && "-ml-2")}>
              <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={48} still />
            </span>
          ))}
          <span
            aria-hidden="true"
            className={clsx(
              "size-12 rounded-full border-[1.5px] border-dashed border-line-strong",
              bots.length > 0 && "-ml-2",
            )}
          />
        </div>
        <h2 className="text-[13.5px] font-semibold">The map shows up with a team</h2>
        <p className="text-[12.5px] text-muted">
          {bots[0]
            ? `Add a coder or a researcher and ${bots[0].name} can hand them work. Their talks show here.`
            : "Add a coder or a researcher and they can hand each other work. Their talks show here."}
        </p>
        <button
          type="button"
          onClick={() => openDialog("new-bot")}
          style={botTokens(bots[0]?.color)}
          className="mt-1 flex h-8 items-center gap-1.5 rounded-lg bg-bot px-3.5 text-[13px] font-semibold text-on-bot max-md:h-11"
        >
          <PlusIcon size={14} aria-hidden="true" />
          Add a bot
        </button>
      </div>
    </div>
  );
}
