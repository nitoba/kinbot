import { useEffect } from "react";
import { ArrowLeftIcon } from "../icons";
import { ActivityAvatar } from "./ActivityAvatar";
import { botStatus, openDialog, useApp } from "../store";
import type { Bot } from "../lib/types";
import { BrowserFull } from "./kinbot/BrowserPlaces"; // The full screen is the Browser view (#119)
import { useDesktop } from "./Computer";
import { t } from "../lib/i18n";

/** The full-page computer view, backed by T3's browser. */
export function ComputerOverlay({ slug }: { slug: string }) {
  const bot = useApp((s) => s.bots[slug]);
  const selected = useApp((s) => (s.selected === slug ? s.selectedThreadId : null));
  const threadId = selected ?? bot?.mainThreadId;
  const desktop = useDesktop();
  if (bot && desktop) return <DesktopView bot={bot} url={desktop.url} />;
  if (!bot || !threadId) return null;
  // (#119) The full screen is the Browser view, with the timeline; a changed conversation remounts all local state.
  return <BrowserFull key={`${slug}:${threadId}`} bot={bot} threadId={threadId} onBack={() => openDialog(null)} />;
}

/** The full-page remote desktop. Its own page (noVNC, say) handles watching and control. */
function DesktopView({ bot, url }: { bot: Bot; url: string }) {
  const status = useApp((s) => botStatus(bot, s));
  const close = () => openDialog(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("overlay.remoteOf", { name: bot.name })}
      className="fixed inset-0 z-50 flex flex-col bg-black text-white"
      style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      <header className="flex min-h-16 shrink-0 items-center gap-3 px-4 py-3">
        <button
          type="button"
          aria-label={t("overlay.back")}
          onClick={close}
          className="grid size-11 shrink-0 place-items-center rounded-full border border-white/15 bg-white/10"
        >
          <ArrowLeftIcon size={23} />
        </button>
        <ActivityAvatar
          threadId={bot.mainThreadId}
          status={status}
          shape={bot.shape}
          color={bot.color}
          picture={bot.avatarImage}
          size={28}
        />
        <span className="min-w-0 flex-1 truncate text-[18px]">{bot.name}</span>
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="shrink-0 rounded-full border border-white/15 bg-white/10 px-4 py-2 text-[13px]"
        >
          {t("overlay.openNewTab")}
        </a>
      </header>
      <iframe
        title={t("overlay.remoteOf", { name: bot.name })}
        src={url}
        allow="clipboard-read; clipboard-write; fullscreen"
        className="min-h-0 w-full flex-1 border-0 bg-black"
      />
    </div>
  );
}
