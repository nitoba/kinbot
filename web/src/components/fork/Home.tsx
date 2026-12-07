// fork: the Home page (delivery 7; "06 · Home" in docs/design). What is going on with the bots and what needs you, at a
// glance, and one box to start a chat with any bot. It draws `useHomeModel()` and does nothing else: the stat cards,
// the chats and the bot cards are doors to pages and chats that already exist.
import { clsx } from "clsx";
import { ArrowLeft } from "lucide-react";
import { useHomeModel } from "../../lib/fork/useHome";
import type { HomeStat } from "../../lib/fork/home";
import {
  openAllChats,
  openBotMap,
  openDialog,
  openNeeds,
  openRoutines,
  openWork,
  select,
  selectThread,
} from "../../store";
import { HomeAsk } from "./HomeAsk";
import { FinishSetup, useGuidePaused } from "./FinishSetup";
import { NotificationsNudge } from "./NotificationsNudge";
import { QuotaRings } from "./QuotaRings";
import { BotCards, CalmStrip, Crew, FirstTime, RecentChats, StatCards, TodaysRoutines } from "./HomeParts";

const OPEN = {
  needs: openNeeds,
  work: openWork,
  chats: openAllChats,
} satisfies Record<Exclude<HomeStat["target"], "routines" | null>, () => void>;

/** A stat card's page; the next-routine card opens Routines on the routine it names. */
function openStat(stat: HomeStat) {
  if (stat.target === "routines") openRoutines(stat.routine ?? null);
  else if (stat.target) OPEN[stat.target]();
}

export function HomePage({ narrow, onBack }: { narrow: boolean; onBack?: () => void }) {
  const { model, bots } = useHomeModel();
  const firstTime = model.mode === "first-time";
  const paused = useGuidePaused(); // fork: the setup guide waits, so its card stands in for the notifications nudge
  return (
    <section aria-label="Home" className="flex min-w-0 flex-1 flex-col bg-chat">
      {narrow && (
        <header className="flex h-[52px] shrink-0 items-center gap-1 border-b border-line px-2">
          <button
            type="button"
            aria-label="Back"
            onClick={onBack}
            className="grid size-11 place-items-center rounded-full text-muted hover:bg-hover"
          >
            <ArrowLeft size={20} aria-hidden="true" />
          </button>
          <h1 className="text-[17px] font-medium">Home</h1>
        </header>
      )}
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div
          className={clsx(
            narrow ? "flex flex-col gap-6 px-4 py-6" : "mx-auto flex w-full max-w-[960px] flex-col gap-7 p-10",
            // "Meet your first bot" sits in the middle of the page, as in the frame.
            firstTime && "min-h-full justify-center",
          )}
        >
          {firstTime && paused && <FinishSetup />}
          {firstTime ? (
            <FirstTime narrow={narrow} onCreate={() => openDialog("new-bot")} />
          ) : (
            <>
              <div className="flex items-end gap-[18px] max-md:flex-col max-md:items-start max-md:gap-3">
                <Crew crew={model.crew} />
                <div className="flex min-w-0 flex-col gap-1">
                  <h1 className="font-display text-[30px] leading-tight font-semibold max-md:text-[24px]">
                    {model.greeting.text}
                  </h1>
                  <p className="text-[14px] text-muted">{model.greeting.summary}</p>
                </div>
              </div>
              <HomeAsk bots={bots} narrow={narrow} />
              {paused ? <FinishSetup /> : <NotificationsNudge />}
              {model.calm ? (
                <CalmStrip {...model.calm} />
              ) : (
                <StatCards stats={model.stats} narrow={narrow} onOpen={openStat} />
              )}
              <QuotaRings />
              <div className="flex items-start gap-4 max-md:flex-col">
                <RecentChats
                  chats={model.recent}
                  onOpen={(chat) => selectThread(chat.bot, chat.threadId)}
                  onSeeAll={openAllChats}
                />
                <TodaysRoutines {...model.routines} onSeeAll={() => openRoutines()} />
              </div>
              <BotCards bots={model.bots} narrow={narrow} onOpen={(bot) => select(bot.slug)} onMap={openBotMap} />
            </>
          )}
        </div>
      </div>
    </section>
  );
}
