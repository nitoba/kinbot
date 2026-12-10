// The context meter in the chat header (#65): a ring and a number that say how full the chat is, opening a popover on a
// wide screen and a bottom sheet on a phone. `ChatContextMeter` reads one chat; `RoomContextMeter` shows the fullest bot of a
// room and breaks it down per bot. Both are always there once a chat is open (an empty grey ring before the first reply), so
// the header never jumps when the first number arrives.
import { useRef, useState } from "react";
import { summarizeChat, startFreshFrom, useContextInFlight } from "../../lib/kinbot/contextActions";
import { fullest, tokensLabel, type ContextReading } from "../../lib/kinbot/contextUsage";
import { modelChip } from "../../lib/kinbot/chatStatus";
import { useChatContext } from "../../lib/kinbot/useChatContext";
import { useMobileChat } from "../../lib/useMobileChat";
import type { Bot } from "../../lib/types";
import { useApp } from "../../store";
import { Modal } from "../ui";
import { ContextPanel, RoomContextPanel } from "./ContextPanel";
import { ContextRing, useRingLabel } from "./ContextRing";
import { Popup } from "./Popup";
import { t } from "../../lib/i18n";

function titleOf(reading: ContextReading, name: string) {
  switch (reading.kind) {
    case "ok":
      return t("ctxMeter.full", {
        name,
        pct: reading.pct,
        used: tokensLabel(reading.used),
        max: tokensLabel(reading.max),
      });
    case "tokens":
      return `${tokensLabel(reading.used)} tokens used; this model's size is unknown`;
    case "unreadable":
      return t("words.noUsage");
    default:
      return t("words.nothingUsed");
  }
}

/** The button: ring and number. Its colour follows the band; the popover or sheet is the caller's. */
function MeterButton({
  reading,
  label,
  open,
  onClick,
  buttonRef,
}: {
  reading: ContextReading;
  label: string;
  open: boolean;
  onClick: () => void;
  buttonRef: React.RefObject<HTMLButtonElement | null>;
}) {
  const text = useRingLabel(reading);
  return (
    <button
      ref={buttonRef}
      type="button"
      className="kin-ctx-chip"
      data-band={reading.kind === "ok" ? reading.band : "calm"}
      data-kind={reading.kind}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <ContextRing reading={reading} />
      <span className="kin-ctx-num">{text}</span>
    </button>
  );
}

/** The panel's usual height, for Popup's flip above the button (its width is the CSS's, `.kin-ctx-pop`). */
const POP_HEIGHT = 360;

/** Where the panel opens: a popover under the button, or a sheet on a phone. */
function Surface({
  open,
  onClose,
  anchor,
  children,
  label,
}: {
  open: boolean;
  onClose: () => void;
  anchor: React.RefObject<HTMLButtonElement | null>;
  children: React.ReactNode;
  label: string;
}) {
  const phone = useMobileChat();
  if (!open) return null;
  if (phone)
    return (
      <Modal bare label={label} onClose={onClose} className="kin-ctx-sheet">
        {children}
      </Modal>
    );
  return (
    <Popup anchor={anchor} onClose={onClose} role="dialog" label={label} want={POP_HEIGHT} className="kin-ctx-pop">
      {children}
    </Popup>
  );
}

export function ChatContextMeter({ bot, threadId }: { bot: Bot; threadId: string | null | undefined }) {
  const { reading, summarizing, busy, stale } = useChatContext(threadId);
  const offline = useApp((state) => state.offline) || stale;
  const providers = useApp((state) => state.providers);
  const shell = useApp((state) => (threadId ? state.threads[threadId] : undefined));
  const [open, setOpen] = useState(false);
  const asking = useContextInFlight((state) => (threadId ? !!state.summarize[threadId] : false));
  const fresh = useContextInFlight((state) => (threadId ? !!state.fresh[threadId] : false));
  const button = useRef<HTMLButtonElement>(null);
  if (!threadId) return null;
  const label = titleOf(reading, bot.name);
  return (
    <>
      <MeterButton
        reading={reading}
        label={label}
        open={open}
        onClick={() => setOpen((value) => !value)}
        buttonRef={button}
      />
      <Surface open={open} onClose={() => setOpen(false)} anchor={button} label={t("ctxMeter.context")}>
        <ContextPanel
          botName={bot.name}
          reading={reading}
          model={modelChip(shell?.modelSelection, providers)}
          busy={busy}
          summarizing={summarizing.state === "running" || asking}
          offline={offline}
          freshBusy={fresh}
          onSummarize={() => {
            setOpen(false);
            void summarizeChat(threadId);
          }}
          onFresh={() => {
            void startFreshFrom(bot, threadId).then((made) => {
              if (made) setOpen(false);
            });
          }}
        />
      </Surface>
    </>
  );
}

export type RoomMemberRow = { slug: string; name: string; reading: ContextReading };

/** A room's meter: the fullest bot's ring; the panel lists each bot's own. `rows` is read by the caller from the member threads. */
export function RoomContextMeter({ rows }: { rows: RoomMemberRow[] }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const top = fullest(rows);
  const reading: ContextReading = top?.reading ?? { kind: "none" };
  const label = top
    ? t("ctxMeter.fullest", { name: top.name, title: titleOf(reading, top.name) })
    : t("words.nothingUsed");
  return (
    <>
      <MeterButton
        reading={reading}
        label={label}
        open={open}
        onClick={() => setOpen((value) => !value)}
        buttonRef={button}
      />
      <Surface open={open} onClose={() => setOpen(false)} anchor={button} label={t("ctxMeter.perBot")}>
        <RoomContextPanel rows={rows} />
      </Surface>
    </>
  );
}
