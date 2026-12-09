// The four places the Browser view lives in, and the full screen (#119). The same view in every one, a switch that
// moves it (the icons on its header, and the segmented control of the full screen), the place remembered on this device.
// A phone has one place, the card in the chat, which opens full screen with the timeline as a sheet.
import {
  ArrowLeftIcon,
  ExternalLinkIcon,
  Maximize2Icon,
  MessageSquareIcon,
  PanelRightIcon,
  PictureInPicture2Icon,
  XIcon,
} from "../../icons";
import { useEffect } from "react";
import { PLACES, placeFor, type Place } from "../../lib/kinbot/browserPlace";
import { choosePlace, closeSurface, useSurface, type BrowserTarget } from "../../lib/kinbot/browserSurface";
import { usePhone } from "../../lib/kinbot/usePhone";
import { openDialog, useApp } from "../../store";
import type { Bot } from "../../lib/types";
import { BrowserView } from "./BrowserView";
import { BrowserTimeline } from "./BrowserTimeline";
import { Segmented } from "./Segmented";
import { useBrowserWork } from "./useBrowserWork";

export const openFull = (target: BrowserTarget) => openDialog({ kind: "computer", slug: target.slug });

/** The icons of a place's header: move the view somewhere else, or expand it. */
export function PlaceIcons({
  place,
  target,
  bot,
  full = true,
  close,
}: {
  place: Place;
  target: BrowserTarget;
  bot: Bot;
  full?: boolean;
  close?: boolean;
}) {
  const move = (to: Place) => choosePlace(to, target);
  const icon = (to: Place, label: string, node: React.ReactNode) =>
    place === to ? null : (
      <button key={to} type="button" className="kin-bv-icon" aria-label={label} title={label} onClick={() => move(to)}>
        {node}
      </button>
    );
  return (
    <span className="kin-bv-places" role="group" aria-label={`Where ${bot.name}’s browser is shown`}>
      {icon("chat", "Back in the chat", <MessageSquareIcon size={14} />)}
      {icon("beside", "Beside the chat", <PanelRightIcon size={14} />)}
      {icon("floating", "Floating", <PictureInPicture2Icon size={14} />)}
      {icon("window", "Open in a window", <ExternalLinkIcon size={14} />)}
      {full && (
        <button
          type="button"
          className="kin-bv-icon"
          aria-label="Full screen"
          title="Full screen"
          onClick={() => openFull(target)}
        >
          <Maximize2Icon size={14} />
        </button>
      )}
      {close && (
        <button type="button" className="kin-bv-icon" aria-label="Close" title="Close" onClick={closeSurface}>
          <XIcon size={14} />
        </button>
      )}
    </span>
  );
}

/** Beside the chat: it takes the place of Details; what the Bot did goes under the picture. */
export function BrowserSide({ bot, threadId, width }: { bot: Bot; threadId: string; width: number }) {
  const target = { slug: bot.slug, threadId };
  const work = useBrowserWork(threadId);
  return (
    <aside
      className="kin-bv-side bot-details"
      style={{ width: Math.max(width, 440) }}
      aria-label={`${bot.name}’s browser`}
    >
      <header>
        <PanelRightIcon size={15} aria-hidden="true" />
        <h2>{bot.name}’s browser</h2>
        <PlaceIcons place="beside" target={target} bot={bot} close />
      </header>
      <div className="kin-bv-side-body">
        <BrowserView bot={bot} threadId={threadId} mode="panel" />
        <BrowserTimeline actions={work.actions} name={bot.name} threadId={threadId} showNote={false} />
      </div>
    </aside>
  );
}

/** Floating over the chat: the mini-player. */
export function BrowserFloat({ bot, threadId }: { bot: Bot; threadId: string }) {
  const target = { slug: bot.slug, threadId };
  return (
    <div className="kin-bv-float" role="region" aria-label={`${bot.name}’s browser, floating`}>
      <BrowserView
        bot={bot}
        threadId={threadId}
        mode="floating"
        headerActions={<PlaceIcons place="floating" target={target} bot={bot} close full={false} />}
      />
    </div>
  );
}

/** Full screen (and the separate window, which is the same page with no way back). */
export function BrowserFull({
  bot,
  threadId,
  onBack,
  windowed = false,
}: {
  bot: Bot;
  threadId: string;
  onBack?: () => void;
  windowed?: boolean;
}) {
  const phone = usePhone();
  const surface = useSurface();
  const target = { slug: bot.slug, threadId };
  const work = useBrowserWork(threadId);
  const thread = useThreadTitle(threadId);
  useEffect(() => {
    if (windowed || !onBack) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector(".kin-browser[data-control]"))
        onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onBack, windowed]);
  const current: Place = placeFor(surface.place, phone);
  const domain = work.run?.domain;
  return (
    <div
      className="kin-bv-full"
      role="dialog"
      aria-modal={windowed ? undefined : true}
      aria-label={`${bot.name}’s browser`}
      data-phone={phone ? "" : undefined}
    >
      <header>
        {onBack && (
          <button type="button" className="kin-bv-back" aria-label="Back to the chat" onClick={onBack}>
            <ArrowLeftIcon size={16} />
            {phone ? null : "Back to the chat"}
          </button>
        )}
        <div>
          <h2>
            {bot.name}’s browser{!phone && thread ? <small> · {thread}</small> : null}
          </h2>
          {phone && domain && <small>{domain}</small>}
        </div>
        {!phone && !windowed && (
          <Segmented
            className="kin-bv-switch"
            label="Where the browser is shown"
            value={current}
            onChange={(place) => {
              choosePlace(place, target);
              if (place !== "window") onBack?.();
            }}
            items={PLACES.map((entry) => ({ id: entry.id, label: entry.label }))}
          />
        )}
      </header>
      <BrowserView bot={bot} threadId={threadId} mode={windowed ? "window" : "full"} phone={phone} />
    </div>
  );
}

const useThreadTitle = (threadId: string): string => useApp((s) => s.threads[threadId]?.title ?? "");
