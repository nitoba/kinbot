// "What <bot> knows about you" as a page (issue #66, boards `17 · Memory · Desktop` and `Phone`): the breadcrumb "Atlas › Memory", then
// the view. On a phone the page is the view with a back arrow and the bot's name under "Memory".
import { ArrowLeftIcon, ChevronRightIcon } from "../../icons";
import type { Bot } from "../../lib/types";
import { botTokens } from "../../lib/kinbot/botTokens";
import { selectThread, useApp } from "../../store";
import { StatusFace } from "./StatusFace";
import { MemoryView } from "./MemoryView";
import { t } from "../../lib/i18n";

export function MemoryPage({ narrow, onBack }: { narrow: boolean; onBack: () => void }) {
  const slug = useApp((state) => state.selected);
  const bot: Bot | undefined = useApp((state) => (slug ? state.bots[slug] : undefined));
  if (!bot) return <div className="grid flex-1 place-items-center bg-chat text-muted">{t("memPage.pick")}</div>;
  const crumb = (detail: string) =>
    narrow ? (
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="-ml-2 grid size-11 shrink-0 place-items-center rounded-full hover:bg-hover"
          aria-label={t("words.back")}
          onClick={onBack}
        >
          <ArrowLeftIcon size={20} aria-hidden="true" />
        </button>
        {detail && <StatusFace bot={bot} status="idle" size={40} badge={false} threadId={bot.mainThreadId} />}
        <div className="min-w-0">
          <h1 className="font-display text-[17px] leading-5 font-semibold">{t("words.memory")}</h1>
          <p className="text-[12.5px] text-muted">
            <span className="font-medium text-bot-text">{bot.name}</span>
            {detail && ` · ${detail}`}
          </p>
        </div>
      </div>
    ) : (
      <nav aria-label={t("memPage.breadcrumb")} className="flex items-center gap-2 text-[14px]">
        <button
          type="button"
          className="rounded-md text-muted hover:text-fg"
          onClick={() => (bot.mainThreadId ? selectThread(bot, bot.mainThreadId) : onBack())}
        >
          {bot.name}
        </button>
        <ChevronRightIcon size={14} aria-hidden="true" className="text-text-subtle" />
        <h1 className="font-semibold" aria-current="page">
          {t("words.memory")}
        </h1>
      </nav>
    );
  return (
    <div className="kin-mr-page flex min-w-0 flex-1 flex-col bg-chat" style={botTokens(bot.color)}>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-5 pt-3 pb-24 max-[640px]:px-3">
        <div className="mx-auto w-full max-w-[1180px]">
          <MemoryView bot={bot} toolbarStart={crumb} />
        </div>
      </div>
    </div>
  );
}
