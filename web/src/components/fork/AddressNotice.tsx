// fork: "Kinbot has a new address" (issue #88). A card for someone who opened Kinbot at http://127.0.0.1:3780 while Kinbot also
// answers at a name (https://kinbot.localhost). It says what changed and what to do, in plain words: open the new address, then
// install the app and turn on notifications there again, because both belong to the address they were set up on. The old address
// keeps working. "Not now" is remembered per address (lib/fork/address.ts). It arrives like the update notice, its globe turns
// a little on hover and focus, and its arrow nudges toward the new address.
import { useEffect } from "react";
import { ArrowUpRight, Globe, X } from "lucide-react";
import { addressWatcher, useAddress } from "../../lib/fork/address";
import { usePresence } from "../../lib/fork/presence";
import { RoundButton } from "../ui";

export function AddressNotice() {
  useEffect(() => void addressWatcher.load(), []);
  const { url, dismissed } = useAddress();
  return <AddressNoticeView url={url} open={!!url && !dismissed} onDismiss={() => addressWatcher.dismiss()} />;
}

/** The card for a state; `AddressNotice` feeds it the live one. */
export function AddressNoticeView({
  url,
  open,
  onDismiss,
}: {
  url: string | null;
  open: boolean;
  onDismiss: () => void;
}) {
  const { mounted, leaving } = usePresence(open);
  if (!mounted || !url) return null;
  return (
    <div
      role="status"
      aria-label="Kinbot has a new address"
      data-leaving={leaving || undefined}
      className="kin-address-notice pop-in fixed z-[70] flex w-[min(360px,calc(100vw-32px))] items-start gap-3 rounded-2xl border border-line bg-elevated p-3.5 text-fg shadow-[var(--shadow-pop)]"
    >
      <span className="kin-address-icon grid size-9 shrink-0 place-items-center rounded-xl bg-pill-soft text-muted">
        <Globe size={18} aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1 text-[13px] leading-[18px]">
        <p className="text-[13.5px] font-semibold">Kinbot has a new address</p>
        <p className="mt-0.5 break-words text-muted">
          It now opens at <span className="font-medium text-fg">{url.replace(/^https?:\/\//, "")}</span>, with a lock in
          the browser. This address keeps working too.
        </p>
        <p className="mt-1.5 text-muted">
          If you installed the app or turned on notifications here, do both again at the new address: they belong to the
          address they were set up on.
        </p>
        <div className="mt-2.5 flex items-center gap-2">
          <a
            href={url}
            data-pill="primary"
            className="kin-address-open inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-pill px-3.5 text-[13px] font-medium text-pill-fg hover:opacity-90"
          >
            Open new address
            <ArrowUpRight size={14} aria-hidden="true" />
          </a>
          <button
            type="button"
            onClick={onDismiss}
            className="h-9 shrink-0 whitespace-nowrap rounded-lg px-3 text-[13px] font-medium text-muted hover:bg-hover hover:text-fg"
          >
            Not now
          </button>
        </div>
      </div>
      <RoundButton
        className="-mt-1 -mr-1 size-7 shrink-0 border-0 bg-transparent"
        title="Not now"
        aria-label="Close"
        onClick={onDismiss}
      >
        <X size={14} aria-hidden="true" />
      </RoundButton>
    </div>
  );
}
