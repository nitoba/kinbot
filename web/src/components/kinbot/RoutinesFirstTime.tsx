// The Routines page before there is one ("06 · Routines · First time" in docs/design): what a routine is, four
// ideas to start from, each with the face of a bot it would go to, and the way to a blank one.
import { PlusIcon } from "../../icons";
import { botTokens } from "../../lib/kinbot/botTokens";
import { ROUTINE_IDEAS, type RoutineIdea } from "../../lib/kinbot/routineDraft";
import type { Bot } from "../../lib/types";
import { Avatar } from "../Avatar";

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
      <h2 className="font-display mt-5 text-[24px] leading-8 font-semibold">Let your bots work on a schedule</h2>
      <p className="mt-2 max-w-[520px] text-[14px] leading-[1.5] text-muted">
        A routine is a message a bot gets on its own, every day, week or when something happens. It answers in its own
        chat and pings you only if you want.
      </p>
      {first ? (
        <>
          <div className="mt-6 grid w-full max-w-[620px] gap-2 text-left sm:grid-cols-2">
            {ROUTINE_IDEAS.map((idea, index) => {
              const bot = bots[index % bots.length];
              return (
                <button
                  key={idea.id}
                  type="button"
                  style={botTokens(bot.color)}
                  onClick={() => onIdea(idea, bot)}
                  className="kin-lift flex items-center gap-3 rounded-xl border border-line bg-fill-1 px-3 py-3 hover:bg-fill-2"
                >
                  <Avatar
                    shape={bot.shape}
                    color={bot.color}
                    material={bot.material}
                    picture={bot.avatarImage}
                    size={28}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[12px] text-bot-text">{idea.when}</span>
                    <span className="block text-[13px]">{idea.label}</span>
                  </span>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={onNew}
            className="mt-6 flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[13px] font-semibold text-on-bot"
          >
            <PlusIcon size={14} aria-hidden="true" />
            New routine
          </button>
        </>
      ) : (
        <p className="mt-6 text-[13px] text-muted">Create a bot first, then give it routines.</p>
      )}
    </div>
  );
}
