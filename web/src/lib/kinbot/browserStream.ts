// T3's browser stream as the page reads it (#119): what each JSON message means (T3's
// packages/client-runtime serverBrowserStream.ts is the contract) and the state they add up to. The picture itself (binary
// frames) is not here: the surface paints it. Pure, so every state of the sheet can be reached from a test.
import type { Controller, StreamLink } from "./browserState.ts";
import { t } from "../i18n.ts";

export type StreamDialog = {
  dialogId?: string;
  type: string;
  message: string;
  defaultValue: string;
  authChallengeId?: string;
};
export type StreamControl = {
  canOperate: boolean;
  controller: Controller;
  generation: number;
  dialog: StreamDialog | null;
};
export type SelectMenu = {
  id: string;
  options: { label: string; disabled: boolean }[];
  selectedIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type StreamMessage =
  | { type: "viewport"; width: number; height: number }
  | ({ type: "control" } & StreamControl)
  | { type: "pointer"; phase: "move" | "click"; x: number; y: number; sequence: number }
  | { type: "download"; id: string; fileName: string; sizeBytes: number }
  | { type: "fileChooser"; id: string; multiple: boolean; accept: string }
  | { type: "fileChooserClosed"; id: string }
  | ({ type: "selectMenu" } & SelectMenu)
  | { type: "selectMenuClosed"; id: string }
  | { type: "clipboard"; text: string }
  | { type: "popup"; tabId: string }
  | { type: "probe"; x: number; y: number; editable: boolean }
  | { type: "hostSetup"; need: "sandbox" | "libraries"; command: string }
  | { type: "unavailable"; message: string };

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const num = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const str = (value: unknown): value is string => typeof value === "string";

function dialogOf(value: unknown): StreamDialog | null | undefined {
  if (value === null) return null;
  if (!isObject(value) || !str(value.type) || !str(value.message) || !str(value.defaultValue)) return undefined;
  return {
    type: value.type,
    message: value.message,
    defaultValue: value.defaultValue,
    ...(str(value.dialogId) ? { dialogId: value.dialogId } : {}),
    ...(str(value.authChallengeId) ? { authChallengeId: value.authChallengeId } : {}),
  };
}

/** One JSON message of the stream, or null for anything this page does not know (T3's protocol moves fast). */
export function parseStreamMessage(raw: string): StreamMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObject(value)) return null;
  const m = value;
  switch (m.type) {
    case "viewport":
      return num(m.width) && num(m.height) && m.width > 0 && m.height > 0
        ? { type: "viewport", width: m.width, height: m.height }
        : null;
    case "control": {
      const dialog = dialogOf(m.dialog === undefined ? null : m.dialog);
      const controller = m.controller;
      if (typeof m.canOperate !== "boolean" || dialog === undefined) return null;
      if (
        controller !== "agent" &&
        controller !== "you" &&
        controller !== "another-viewer" &&
        controller !== "unclaimed"
      )
        return null;
      return {
        type: "control",
        canOperate: m.canOperate,
        controller,
        generation: num(m.generation) ? m.generation : 0,
        dialog,
      };
    }
    case "pointer":
      return (m.phase === "move" || m.phase === "click") && num(m.x) && num(m.y) && num(m.sequence)
        ? { type: "pointer", phase: m.phase, x: m.x, y: m.y, sequence: m.sequence }
        : null;
    case "download":
      return str(m.id) && str(m.fileName) && num(m.sizeBytes)
        ? { type: "download", id: m.id, fileName: m.fileName, sizeBytes: m.sizeBytes }
        : null;
    case "fileChooser":
      return str(m.id) && typeof m.multiple === "boolean" && str(m.accept)
        ? { type: "fileChooser", id: m.id, multiple: m.multiple, accept: m.accept }
        : null;
    case "fileChooserClosed":
      return str(m.id) ? { type: "fileChooserClosed", id: m.id } : null;
    case "selectMenu":
      return str(m.id) &&
        Array.isArray(m.options) &&
        m.options.every((o) => isObject(o) && str(o.label) && typeof o.disabled === "boolean") &&
        num(m.selectedIndex) &&
        num(m.x) &&
        num(m.y) &&
        num(m.width) &&
        num(m.height)
        ? {
            type: "selectMenu",
            id: m.id,
            options: (m.options as { label: string; disabled: boolean }[]).map((o) => ({
              label: o.label,
              disabled: o.disabled,
            })),
            selectedIndex: m.selectedIndex,
            x: m.x,
            y: m.y,
            width: m.width,
            height: m.height,
          }
        : null;
    case "selectMenuClosed":
      return str(m.id) ? { type: "selectMenuClosed", id: m.id } : null;
    case "clipboard":
      return str(m.text) ? { type: "clipboard", text: m.text } : null;
    case "popup":
      return str(m.tabId) ? { type: "popup", tabId: m.tabId } : null;
    case "probe":
      return num(m.x) && num(m.y) && typeof m.editable === "boolean"
        ? { type: "probe", x: m.x, y: m.y, editable: m.editable }
        : null;
    case "hostSetup":
      return (m.need === "sandbox" || m.need === "libraries") && str(m.command)
        ? { type: "hostSetup", need: m.need, command: m.command }
        : null;
    case "unavailable":
      return str(m.message) ? { type: "unavailable", message: m.message } : null;
    default:
      return null;
  }
}

export type StreamState = {
  link: StreamLink;
  control: StreamControl | null;
  viewport: { width: number; height: number } | null;
  /** The Bot's cursor: the last move, and the sequence of the last click (a new sequence is a new ring). */
  pointer: { x: number; y: number; sequence: number; click: number } | null;
  download: { id: string; fileName: string; sizeBytes: number } | null;
  chooser: { id: string; multiple: boolean; accept: string } | null;
  menu: SelectMenu | null;
  popup: string | null;
  clipboard: { text: string; n: number } | null;
  setup: { need: "sandbox" | "libraries"; command: string } | null;
  reason: string | null;
  /** When the last picture arrived (ms), and how many have. */
  lastFrameAt: number | null;
  frames: number;
  /** Connections that closed in a row without a picture in between. */
  failures: number;
  /** Why the page is not live: what failed, said once the checks ran. */
  checked: { network: boolean } | null;
};
export const initialStream: StreamState = {
  link: "connecting",
  control: null,
  viewport: null,
  pointer: null,
  download: null,
  chooser: null,
  menu: null,
  popup: null,
  clipboard: null,
  setup: null,
  reason: null,
  lastFrameAt: null,
  frames: 0,
  failures: 0,
  checked: null,
};

export type StreamAction =
  | { kind: "message"; message: StreamMessage }
  | { kind: "frame"; at: number }
  | { kind: "closed"; code: number; reason: string; online: boolean }
  | { kind: "connecting" };

/** Close codes (T3 and this gateway): 4404 the tab closed, 4403 refused, 4503 the host needs setup. */
export const CLOSE = { gone: 4404, refused: 4403, setup: 4503 } as const;
/** After this many connections in a row with no picture, the page stops retrying and says what it checked. */
export const GIVE_UP_AFTER = 3;

export function reduceStream(state: StreamState, action: StreamAction): StreamState {
  switch (action.kind) {
    case "connecting":
      return {
        ...state,
        link: state.frames > 0 ? "reconnecting" : "connecting",
        control: null,
        menu: null,
        chooser: null,
      };
    case "frame":
      return {
        ...state,
        link: state.link === "connecting" || state.link === "reconnecting" ? "live" : state.link,
        lastFrameAt: action.at,
        frames: state.frames + 1,
        failures: 0,
        checked: null,
      };
    case "message": {
      const m = action.message;
      switch (m.type) {
        case "viewport":
          return { ...state, viewport: { width: m.width, height: m.height } };
        case "control": {
          const { type: _type, ...control } = m;
          return { ...state, control };
        }
        case "pointer":
          return {
            ...state,
            pointer: {
              x: m.x,
              y: m.y,
              sequence: m.sequence,
              click: m.phase === "click" ? m.sequence : (state.pointer?.click ?? 0),
            },
          };
        case "download":
          return { ...state, download: { id: m.id, fileName: m.fileName, sizeBytes: m.sizeBytes } };
        case "fileChooser":
          return { ...state, chooser: { id: m.id, multiple: m.multiple, accept: m.accept } };
        case "fileChooserClosed":
          return state.chooser?.id === m.id ? { ...state, chooser: null } : state;
        case "selectMenu": {
          const { type: _type, ...menu } = m;
          return { ...state, menu };
        }
        case "selectMenuClosed":
          return state.menu?.id === m.id ? { ...state, menu: null } : state;
        case "clipboard":
          return { ...state, clipboard: { text: m.text, n: (state.clipboard?.n ?? 0) + 1 } };
        case "popup":
          return { ...state, popup: m.tabId };
        case "hostSetup":
          return { ...state, setup: { need: m.need, command: m.command } };
        case "unavailable":
          return { ...state, reason: m.message };
        case "probe":
          return state;
      }
      return state;
    }
    case "closed": {
      const cleared = { control: null, menu: null, chooser: null };
      if (action.code === CLOSE.gone) return { ...state, ...cleared, link: "gone" };
      if (action.code === CLOSE.refused)
        return {
          ...state,
          ...cleared,
          link: "failed",
          reason: action.reason || t("bstream.cantWatch"),
        };
      if (action.code === CLOSE.setup)
        return { ...state, ...cleared, link: "unavailable", setup: state.setup ?? setupFrom(action.reason) };
      // T3 says "unavailable" (its browser cannot start) in a message, then closes the stream.
      if (state.reason) return { ...state, ...cleared, link: "unavailable" };
      const failures = state.failures + 1;
      // A page that has shown a picture keeps trying; one that never did gives up and says what it checked.
      if (state.frames === 0 && failures >= GIVE_UP_AFTER)
        return { ...state, ...cleared, link: "failed", failures, checked: { network: action.online } };
      return {
        ...state,
        ...cleared,
        link: state.frames > 0 ? "reconnecting" : "connecting",
        failures,
        checked: { network: action.online },
      };
    }
  }
}

function setupFrom(reason: string): { need: "sandbox" | "libraries"; command: string } {
  try {
    const value = JSON.parse(reason) as { need?: unknown; command?: unknown };
    if ((value.need === "sandbox" || value.need === "libraries") && typeof value.command === "string")
      return { need: value.need, command: value.command };
  } catch {
    /* the default below */
  }
  return { need: "sandbox", command: "sudo npx t3 browser setup" };
}

/** How long to wait before the next try: 0.5 s, doubling, never more than 10 s. */
export const retryDelay = (failures: number) => Math.min(500 * 2 ** Math.max(0, failures - 1), 10_000);

/** The three checks of "Couldn’t reach the browser": your connection, T3 Code, the browser itself. */
export function checks({ network, t3 }: { network: boolean; t3: boolean }): { label: string; ok: boolean }[] {
  return [
    { label: t("bstream.yourConnection"), ok: network },
    { label: t("words.engine"), ok: t3 },
    { label: t("bstream.theBrowser"), ok: false },
  ];
}
