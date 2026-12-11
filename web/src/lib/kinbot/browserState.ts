// What the Browser view says about itself (#119, the state sheet). One function turns what is known (the link to the
// stream, who holds control, whether the Bot is working, whether it is recording) into the pill at the top, the chip in
// the bar, and the overlay over the picture, so every place the view lives in says the same thing.
import { t } from "../i18n.ts";

export type StreamLink = "connecting" | "live" | "reconnecting" | "gone" | "unavailable" | "failed";
export type Controller = "agent" | "you" | "another-viewer" | "unclaimed";
export type Tone = "live" | "accent" | "warn" | "danger" | "mute";
export type Overlay = "connecting" | "reconnecting" | "paused" | "closed" | "unavailable" | "failed" | null;
export type Holder = "agent" | "you" | "other" | "readonly" | "nobody";

export type BrowserStatus = {
  pill: { label: string; tone: Tone } | null;
  chip: { label: string; tone: Tone };
  overlay: Overlay;
  holder: Holder;
};

export function browserStatus({
  link,
  control,
  readOnly,
  paused,
  working,
  ended,
  recording,
  name,
}: {
  link: StreamLink;
  control: { controller: Controller } | null;
  /** This device may not act: T3 told a control stream `canOperate: false` (a view stream always says so, so it proves nothing). */
  readOnly: boolean;
  paused: boolean;
  /** The Bot is working on something right now. */
  working: boolean;
  /** The run that used the browser has finished. */
  ended: boolean;
  /** The timer of a recording in progress ("01:42"), or null. */
  recording: string | null;
  name: string;
}): BrowserStatus {
  const holder: Holder = readOnly
    ? "readonly"
    : !control
      ? "nobody"
      : control.controller === "you"
        ? "you"
        : control.controller === "agent"
          ? "agent"
          : control.controller === "another-viewer"
            ? "other"
            : "nobody";
  if (link === "connecting")
    return {
      pill: { label: t("words.connectingShort"), tone: "mute" },
      chip: { label: t("words.connectingMore"), tone: "mute" },
      overlay: "connecting",
      holder,
    };
  if (link === "reconnecting")
    return {
      pill: { label: t("words.reconnectingShort"), tone: "warn" },
      chip: { label: t("words.reconnectingShort"), tone: "warn" },
      overlay: "reconnecting",
      holder,
    };
  if (link === "gone")
    return {
      pill: { label: t("words.closed"), tone: "mute" },
      chip: { label: t("bstate.noTab"), tone: "mute" },
      overlay: "closed",
      holder: "nobody",
    };
  if (link === "unavailable")
    return {
      pill: null,
      chip: { label: t("words.notAvailable"), tone: "mute" },
      overlay: "unavailable",
      holder: "nobody",
    };
  if (link === "failed")
    return {
      pill: null,
      chip: { label: t("words.notConnected"), tone: "danger" },
      overlay: "failed",
      holder: "nobody",
    };
  const chip: BrowserStatus["chip"] =
    holder === "you"
      ? { label: t("bstate.youHave"), tone: "accent" }
      : holder === "other"
        ? { label: t("bstate.otherHas"), tone: "mute" }
        : holder === "readonly"
          ? { label: "Read-only", tone: "mute" }
          : holder === "agent"
            ? { label: t("bstate.has", { name }), tone: "live" }
            : ended
              ? { label: t("bstate.finished", { name }), tone: "mute" }
              : { label: t("words.watching"), tone: "mute" };
  const overlay: Overlay = paused ? "paused" : null;
  if (recording)
    return { pill: { label: t("bstate.rec", { time: recording }), tone: "danger" }, chip, overlay, holder };
  if (holder === "you") return { pill: { label: t("bstate.youreIn"), tone: "accent" }, chip, overlay, holder };
  if (paused) return { pill: { label: t("words.paused"), tone: "mute" }, chip, overlay, holder };
  if (holder === "other") return { pill: { label: t("words.watching"), tone: "mute" }, chip, overlay, holder };
  if (ended && !working)
    return {
      pill: { label: t("words.doneState"), tone: "mute" },
      chip: holder === "agent" ? { label: t("bstate.finished", { name }), tone: "mute" } : chip,
      overlay,
      holder,
    };
  return { pill: { label: t("words.live"), tone: "live" }, chip, overlay, holder };
}

/** "01:42" from a start time, for the Rec pill. */
export function recTimer(since: string | null, now: number): string | null {
  const start = since ? Date.parse(since) : NaN;
  if (!Number.isFinite(start)) return null;
  const seconds = Math.max(0, Math.floor((now - start) / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Where the picture sits inside a box that letterboxes it (`object-fit: contain`), in the box's own pixels. */
export function fitBox(box: { width: number; height: number }, natural: { width: number; height: number }) {
  if (box.width <= 0 || box.height <= 0 || natural.width <= 0 || natural.height <= 0) return null;
  const ratio = Math.min(box.width / natural.width, box.height / natural.height);
  const width = natural.width * ratio,
    height = natural.height * ratio;
  return { left: (box.width - width) / 2, top: (box.height - height) / 2, width, height };
}

/** A point of the page (CSS px of the viewport) as a point of the picture's box. */
export function pagePoint(
  point: { x: number; y: number },
  viewport: { width: number; height: number },
  fit: { left: number; top: number; width: number; height: number },
) {
  return {
    x: fit.left + (point.x / viewport.width) * fit.width,
    y: fit.top + (point.y / viewport.height) * fit.height,
  };
}
