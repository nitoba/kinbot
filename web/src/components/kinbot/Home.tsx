// The Home page (delivery 7; boards "28 · Home" in docs/design). What is going on with the bots and what needs you, at a
// glance, and one box to start a chat with any bot. It draws `useHomeModel()` and does nothing else: the panels, the
// chats and the bot cards are doors to pages and chats that already exist, and a request can be answered from the
// panel (its card is the chat's own).
import { clsx } from "clsx";
import { ArrowLeftIcon, WifiOffIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import { useHomeModel } from "../../lib/kinbot/useHome";
import { openAllChats, openBotMap, openDialog, select, selectThread, useApp } from "../../store";
import { resumeGatewayEvents } from "../../store/events";
import { HomeAsk } from "./HomeAsk";
import { FinishSetup, useGuidePaused } from "./FinishSetup";
import { AccountInvitation } from "./account/Invitation"; // (#240) An install from before accounts is invited to make one
import { NotificationsNudge } from "./NotificationsNudge";
import { PhoneNudge } from "./OnboardingPhone";
import { NeedsPanel, WorkingPanel } from "./HomePanels";
import { BotCards, Crew, FirstTime, RecentChats } from "./HomeParts";
import { ToReadPanel } from "./HomeToRead"; // (#292) What the routines found, to read here
import { TodayPanel } from "./HomeToday";
import { AccountUsage } from "./HomeUsage";
import { Strip } from "./Strip";
import { Pill } from "../ui";

export function HomePage({ narrow, onBack }: { narrow: boolean; onBack?: () => void }) {
  const { model, bots } = useHomeModel();
  const firstTime = model.mode === "first-time";
  const paused = useGuidePaused(); // The setup guide waits, so its card stands in for the notifications nudge
  const offline = useApp((state) => state.offline);
  return (
    <section aria-label={t("home.title")} className="home-page flex min-w-0 flex-1 flex-col bg-chat">
      {narrow && (
        <header className="flex h-[52px] shrink-0 items-center gap-1 border-b border-line px-2">
          <button
            type="button"
            aria-label={t("home.back")}
            onClick={onBack}
            className="grid size-11 place-items-center rounded-full text-muted hover:bg-hover"
          >
            <ArrowLeftIcon size={20} aria-hidden="true" />
          </button>
          <h1 className="text-[17px] font-medium">{t("home.title")}</h1>
        </header>
      )}
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div
          className={clsx(
            "home-flow kf-enter",
            narrow ? "flex flex-col gap-7 px-4 py-5" : "mx-auto flex w-full flex-col gap-6 px-10 py-9",
            !narrow && !firstTime && "max-w-[960px]",
            // "Meet your first bot" has the whole page: its scene reaches the foot of it.
            firstTime && "home-flow-first min-h-full",
          )}
        >
          <AccountInvitation quiet={firstTime} />
          {firstTime && paused && <FinishSetup />}
          {firstTime ? (
            <FirstTime onCreate={() => openDialog("new-bot")} />
          ) : (
            <>
              <div className="home-hero" style={botTokens(model.crew[0]?.bot.color)}>
                <Crew crew={model.crew} narrow={narrow} />
                <div className="flex min-w-0 flex-col gap-1">
                  <h1 className="home-greeting">{model.greeting.text}</h1>
                  <p key={model.greeting.summary} className="kin-swap home-summary">
                    {model.greeting.summary}
                  </p>
                </div>
              </div>
              <HomeAsk bots={bots} narrow={narrow} />
              {paused ? <FinishSetup /> : <PhoneNudge fallback={<NotificationsNudge />} />}
              {offline && (
                <Strip
                  tone="warn"
                  role="status"
                  icon={<WifiOffIcon size={14} />}
                  action={
                    <Pill variant="soft" onClick={() => resumeGatewayEvents()}>
                      {t("needs.retry")}
                    </Pill>
                  }
                >
                  {t("home.offline")}
                </Strip>
              )}
              <ToReadPanel narrow={narrow} />
              <div className="home-grid home-grid-even">
                <NeedsPanel model={model} />
                <WorkingPanel model={model} />
              </div>
              <TodayPanel routines={model.routines} narrow={narrow} />
              <div className="home-grid">
                <RecentChats
                  chats={model.recent}
                  onOpen={(chat) => selectThread(chat.bot, chat.threadId)}
                  onSeeAll={openAllChats}
                />
                <AccountUsage />
              </div>
              <BotCards
                bots={model.bots}
                narrow={narrow}
                onOpen={(bot) => select(bot.slug)}
                onMap={openBotMap}
                onNew={() => openDialog("new-bot")}
              />
            </>
          )}
        </div>
      </div>
    </section>
  );
}
