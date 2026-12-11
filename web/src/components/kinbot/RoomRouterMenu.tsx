// (#125) "When nobody is @mentioned" (`16 · Router · Room menu`): a pill in the room's header that says who answers
// when no @mention names a bot, and a menu under it with the four answers. "The router picks" is there only once a decision
// model is set up (Settings › Room router); while it is paused the room keeps its choice and says the lead answers for now.
// Nothing else about the router shows in the room. On a phone the same list opens as a sheet from the bottom.
import { clsx } from "clsx";
import {
  BellOffIcon,
  CheckIcon,
  ChevronDownIcon,
  CrownIcon,
  SplitIcon,
  UsersIcon,
  type IconComponent,
} from "../../icons";
import { useRef, useState } from "react";
import { PILL_WORDS, responderOptions, type Responder } from "../../lib/kinbot/router";
import { useRouterView } from "../../lib/kinbot/routerStore";
import { useNarrow } from "../../lib/kinbot/useNarrow";
import type { RoomView } from "../../lib/rooms";
import { saveRoom, toast } from "../../store";
import { Modal } from "../ui";
import { Popup } from "./Popup";
import { t } from "../../lib/i18n";

const ICON: Record<Responder, IconComponent> = {
  lead: CrownIcon,
  router: SplitIcon,
  everyone: UsersIcon,
  mentions: BellOffIcon,
};

function Options({
  room,
  chosen,
  onPick,
}: {
  room: Pick<RoomView, "members" | "settings">;
  chosen: Responder;
  onPick: (id: Responder) => void;
}) {
  const { view } = useRouterView();
  const leadName = room.members.find((member) => member.slug === room.settings.lead)?.name ?? t("words.theLead");
  const options = responderOptions({ leadName, router: view, current: room.settings.defaultResponder });
  return (
    <>
      {options.map((option) => {
        const Icon = ICON[option.id];
        return (
          <button
            key={option.id}
            type="button"
            role="menuitemradio"
            aria-checked={chosen === option.id}
            data-responder={option.id}
            onClick={() => onPick(option.id)}
            className={clsx(
              "kin-router-item flex w-full items-center gap-2.5 rounded-lg px-2.5 text-left max-md:min-h-12",
              option.sub ? "min-h-[46px] py-1.5" : "min-h-9",
              chosen === option.id ? "bg-active" : "hover:bg-hover",
            )}
          >
            <span aria-hidden="true" className="grid w-4 shrink-0 place-items-center text-text-subtle">
              <Icon size={15} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px]">{option.title}</span>
              {option.sub && (
                <span
                  className={clsx("block truncate text-[11.5px]", option.warn ? "text-warn-text" : "text-text-subtle")}
                >
                  {option.sub}
                </span>
              )}
            </span>
            {chosen === option.id && (
              <CheckIcon
                key="check"
                size={14}
                aria-hidden="true"
                className="kin-router-check shrink-0 text-success-text"
              />
            )}
          </button>
        );
      })}
    </>
  );
}

export function RoomRouterMenu({ room }: { room: Pick<RoomView, "id" | "members" | "settings"> }) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<Responder | null>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const narrow = useNarrow();
  const { reload } = useRouterView();
  const saved = room.settings.defaultResponder as Responder;
  const chosen = pending ?? saved;

  const pick = (id: Responder) => {
    setOpen(false);
    if (id === saved) return;
    setPending(id); // the check slides at once; a refused write puts it back
    saveRoom(room.id, { settings: { defaultResponder: id } })
      .catch(() => toast(t("routerMenu.changeFailed")))
      .finally(() => setPending(null));
  };

  const toggle = () => {
    setOpen((now) => !now);
    void reload(); // a pause may have ended since the page last asked
  };

  const list = (
    <div role="menu" aria-label={t("routerMenu.nobody")} className="flex flex-col gap-0.5">
      <div className="px-2.5 pt-1 pb-1 text-[11.5px] font-medium text-text-subtle max-md:text-[14px] max-md:text-fg">
        {t("routerMenu.nobody")}
      </div>
      <Options room={room} chosen={chosen} onPick={pick} />
    </div>
  );

  return (
    <>
      <button
        ref={anchor}
        type="button"
        data-router-pill
        data-responder={chosen}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t("routerMenu.whoAnswers")}
        onClick={toggle}
        className="kin-router-pill flex h-8 items-center gap-1.5 rounded-lg border border-line bg-fill-1 pr-2 pl-2.5 text-[12.5px] text-fg hover:bg-hover"
      >
        {(() => {
          const Icon = ICON[chosen];
          return <Icon key={chosen} size={13} aria-hidden="true" className="kin-swap shrink-0 text-text-subtle" />;
        })()}
        <span key={chosen} className="kin-swap max-sm:hidden">
          {PILL_WORDS[chosen]}
        </span>
        <ChevronDownIcon size={13} aria-hidden="true" className="text-text-subtle" />
      </button>
      {open &&
        (narrow ? (
          <Modal
            bare
            label={t("routerMenu.nobody")}
            onClose={() => setOpen(false)}
            className="kin-router-sheet w-[420px] max-w-full"
          >
            <div className="p-3 pb-5">{list}</div>
          </Modal>
        ) : (
          <Popup
            anchor={anchor}
            onClose={() => setOpen(false)}
            label={t("routerMenu.nobody")}
            autoFocus
            className="kin-router-menu w-[300px] rounded-xl border border-line bg-elevated p-1 shadow-[var(--shadow-pop)]"
          >
            {list}
          </Popup>
        ))}
    </>
  );
}
