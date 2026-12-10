// The Routines page before there is one ("30 · Routines · First time" in docs/design): what a routine is, ideas to start
// from (each a row that fills the form in), each with the face of the bot it would go to, and the way to a blank one.
import { PlusIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import { ROUTINE_IDEAS, type RoutineIdea } from "../../lib/kinbot/routineDraft";
import type { Bot } from "../../lib/types";
import { Avatar } from "../Avatar";
import { OptionRow } from "./OptionRow";

export function RoutinesFirstTime({
  bots,
  onNew,
  onIdea,
}: {
  bots: Bot[];
  onNew: () => void;
  onIdea: (idea: RoutineIdea, bot: Bot) => void;
}) {
  const first = bots[0];
  return (
    <div className="scroll-thin flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-5 py-10 text-center">
      {first && (
        <span style={botTokens(first.color)}>
          <Avatar
            shape={first.shape}
            color={first.color}
            material={first.material}
            picture={first.avatarImage}
            size={80}
            state="happy"
          />
        </span>
      )}
      <h2 className="font-display mt-5 text-[24px] leading-8 font-semibold">{t("routines.first.title")}</h2>
      <p className="mt-2 max-w-[520px] text-[14px] leading-[1.5] text-muted">{t("routines.first.body")}</p>
      {first ? (
        <>
          <div className="mt-6 flex w-full max-w-[560px] flex-col gap-2 text-left">
            {ROUTINE_IDEAS.map((idea, index) => {
              const bot = bots[index % bots.length];
              return (
                <span key={idea.id} style={botTokens(bot.color)} className="rich-tokens block">
                  <OptionRow
                    lead={
                      <Avatar
                        shape={bot.shape}
                        color={bot.color}
                        material={bot.material}
                        picture={bot.avatarImage}
                        size={24}
                        still
                      />
                    }
                    title={idea.label}
                    description={`${bot.name} · ${idea.when}`}
                    trailing={<PlusIcon size={16} aria-hidden="true" />}
                    onClick={() => onIdea(idea, bot)}
                    className="routine-idea"
                  />
                </span>
              );
            })}
          </div>
          <button
            type="button"
            onClick={onNew}
            style={botTokens(first.color)}
            className="routines-new routines-new-solid mt-6"
          >
            <PlusIcon size={17} aria-hidden="true" />
            {t("routines.first.blank")}
          </button>
        </>
      ) : (
        <p className="mt-6 text-[13px] text-muted">{t("routines.needBot")}</p>
      )}
    </div>
  );
}
