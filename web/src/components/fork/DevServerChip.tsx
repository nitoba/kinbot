// fork (#89): the dev server pill in the conversation header. Threebot's header showed `:3000` (or "2 servers") when a bot has
// a dev server running on this machine, and a tap opened the sheet with its addresses and logs. The fork's header had the
// server and the Details row but not the pill; this is it, drawn as the header's other chips (frame 01 · Conversation): the
// same height, radius and type, arriving and leaving with the server, the count changing in place, the dot pulsing while
// it runs. The data, the polling and the sheet are the ones the Details row already uses (DevServers.tsx).
import { useState } from "react";
import { usePresence } from "../../lib/fork/presence";
import type { Bot } from "../../lib/types";
import { DevServersSheet, runningServers, useDevServers } from "../DevServers";

/** What the chip says: the port of the one server, else how many are running. */
export const devServerLabel = (ports: readonly number[]) => (ports.length === 1 ? `:${ports[0]}` : `${ports.length} servers`);

export function DevServerChip({ bot }: { bot: Bot }) {
  const state = useDevServers(bot);
  const running = runningServers(state);
  const [open, setOpen] = useState(false);
  const label = devServerLabel(running.map((server) => server.port));
  // While the chip leaves, it keeps the last thing it said.
  const [shown, setShown] = useState(label);
  if (running.length > 0 && label !== shown) setShown(label);
  const { mounted, leaving } = usePresence(running.length > 0);
  return (
    <>
      {mounted && (
        <button
          type="button"
          data-leaving={leaving ? "" : undefined}
          data-dev-server-chip
          aria-label={`${shown}, open dev servers status`}
          aria-haspopup="dialog"
          title="Dev servers running for this bot"
          onClick={() => setOpen(true)}
          className="kin-chip kin-dev-chip inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md bg-fill-1 px-2 text-[12px] leading-none whitespace-nowrap text-muted hover:bg-hover hover:text-fg pointer-coarse:min-h-11"
        >
          <span aria-hidden="true" className="kin-dev-dot size-1.5 rounded-full bg-success" />
          <span key={shown} className="kin-count">
            {shown}
          </span>
        </button>
      )}
      {open && <DevServersSheet state={state} onClose={() => setOpen(false)} />}
    </>
  );
}
