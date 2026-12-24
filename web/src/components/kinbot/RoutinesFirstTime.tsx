// The Routines page before there is one ("30 · Routines · First time" in docs/design): what a routine is, ideas to start
// from (each a row that fills the form in), each with the face of the bot it would go to, and the way to a blank one.
import { PlusIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import { ROUTINE_IDEAS, type RoutineIdea } from "../../lib/kinbot/routineDraft";
import type { Bot } from "../../lib/types";
import { botColor } from "../../lib/character";
import { Pill } from "../ui";
import { Card } from "./finish";
import { SceneFace, ScenePage } from "./Scene";

const ROLE_IDEAS: ReadonlySet<string> = new Set(["price"]);

export function RoutinesFirstTime({
  bots,
  role = false,
  onNew,
  onIdea,
}: {
  bots: Bot[];
  /** (custom roles) Somebody whose role manages routines: nothing of the owner's mail or calendar is suggested. */
  role?: boolean;
  onNew: () => void;
  onIdea: (idea: RoutineIdea, bot: Bot) => void;
}) {
  const first = bots[0];
  const ideas = role ? ROUTINE_IDEAS.filter((idea) => ROLE_IDEAS.has(idea.id)) : ROUTINE_IDEAS;
  return (
    <div className="scroll-thin flex min-h-0 flex-1 flex-col overflow-y-auto">
      <ScenePage
        bots={bots}
        mood="happy"
        title={t(role ? "roleRoutines.first.title" : "routines.first.title")}
        text={t(role ? "roleRoutines.first.body" : "routines.first.body")}
        action={
          first ? undefined : (
            <p className="text-[13px] text-muted">{t(role ? "roleRoutines.first.noBots" : "routines.needBot")}</p>
          )
        }
      >
        {first && (
          <>
            <div className="routine-ideas">
              {ideas.map((idea, index) => {
                const bot = bots[index % bots.length]!;
                return (
                  <Card
                    key={idea.id}
                    tint={botColor(bot.color)}
                    style={botTokens(bot.color)}
                    onClick={() => onIdea(idea, bot)}
                    className="routine-idea"
                  >
                    <SceneFace bot={bot} mood="idle" size={40} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14px] leading-5 font-medium text-pretty">{idea.label}</span>
                      <span className="mt-0.5 block truncate text-[12.5px] leading-[18px] text-muted">
                        <span className="font-display font-semibold text-bot-text">{bot.name}</span> · {idea.when}
                      </span>
                    </span>
                    <PlusIcon size={16} aria-hidden="true" className="routine-idea-plus" />
                  </Card>
                );
              })}
            </div>
            <Pill onClick={onNew} className="mt-5">
              <PlusIcon size={16} aria-hidden="true" />
              {t("routines.first.blank")}
            </Pill>
          </>
        )}
      </ScenePage>
    </div>
  );
}
