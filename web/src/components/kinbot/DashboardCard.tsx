// (#307; board "43 · Painel de cartões") One card of the dashboard: the bot's face and the card's title, the card the bot drew
// (only to look at), and a footer that says how fresh it is (updating, why it didn't update, pinned as it is) with the way back
// to its chat. Its menu refreshes it, changes its time, moves it to another tab, puts it on Home, opens its chat and unpins it.
// In edit mode it has a grip to drag it (or the arrow keys), its size, and an × that unpins it.
import { clsx } from "clsx";
import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import {
  ArrowLeftRightIcon,
  ChevronRightIcon,
  ClockIcon,
  EllipsisIcon,
  GripVerticalIcon,
  HomeIcon,
  MessageSquareIcon,
  PinIcon,
  PinOffIcon,
  RefreshCwIcon,
  RepeatIcon,
  TriangleAlertIcon,
  XIcon,
} from "../../icons";
import { t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import {
  cardStatus,
  changeCard,
  clockText,
  refreshCard,
  type DashboardCard as Card,
  type DashboardTab,
} from "../../lib/kinbot/dashboard";
import { useNow } from "../../lib/kinbot/useNow";
import { selectThread, toast, useApp } from "../../store";
import { DEFAULT_TIME } from "../../../../shared/dashboard.mts";
import { Pill } from "../ui";
import { TimeField } from "./DateField";
import { Face } from "./HomeParts";
import { ModalFooter } from "./ModalFooter";
import { Popup } from "./Popup";
import { RangeSwitch } from "./PageBar";
import { MenuPopup, type MenuItem } from "./SettingsKit";
import { Bone } from "./finish";
import { UiShowSlot } from "./UiCardSlot";

const failed = (error: unknown) =>
  toast((error as { message?: string } | null)?.message?.trim() ? (error as Error).message : t("dash.failed"));

/** The card's shapes while json-render loads: a figure and two lines. */
export function CardBones() {
  return (
    <div className="dash-bones" aria-hidden="true">
      <Bone width="46%" height={26} radius={8} />
      <Bone width="70%" height={10} />
      <Bone width="100%" height={54} radius={12} />
    </div>
  );
}

export function DashboardCardView({
  card,
  tabs,
  editing = false,
  dragging = false,
  compact = false,
  onUnpin,
  onGrip,
  onGripKey,
}: {
  card: Card;
  tabs: readonly DashboardTab[];
  editing?: boolean;
  dragging?: boolean;
  /** Home's strip: no menu of its own beyond the way to the chat. */
  compact?: boolean;
  onUnpin: (card: Card) => void;
  onGrip?: (event: PointerEvent<HTMLButtonElement>, card: Card) => void;
  onGripKey?: (event: KeyboardEvent<HTMLButtonElement>, card: Card) => void;
}) {
  const bot = useApp((state) => state.bots[card.bot]);
  const now = useNow(true, 30_000);
  const status = cardStatus(card, now);
  const menuButton = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<"main" | "move" | "time" | null>(null);
  const value = card.spec.elements[card.spec.root]?.props.value;

  const items: MenuItem[] = [
    ...(card.routine
      ? [
          {
            label: t("dash.refresh"),
            icon: <RefreshCwIcon size={15} />,
            onSelect: () => void refreshCard(card.id).catch(failed),
          },
          { label: t("dash.changeTime"), icon: <ClockIcon size={15} />, onSelect: () => setMenu("time") },
        ]
      : [{ label: t("dash.keep"), icon: <RepeatIcon size={15} />, onSelect: () => setMenu("time") }]),
    ...(tabs.length > 1
      ? [{ label: t("dash.move"), icon: <ArrowLeftRightIcon size={15} />, onSelect: () => setMenu("move") }]
      : []),
    {
      label: card.home ? t("dash.hideHome") : t("dash.showHome"),
      icon: <HomeIcon size={15} />,
      onSelect: () => void changeCard(card.id, { home: !card.home }).catch(failed),
    },
    {
      label: t("dash.openChat"),
      icon: <MessageSquareIcon size={15} />,
      onSelect: () => bot && selectThread(bot, card.threadId),
    },
    {
      label: t("dash.unpin"),
      icon: <PinOffIcon size={15} />,
      danger: true,
      separated: true,
      onSelect: () => onUnpin(card),
    },
  ];

  return (
    <article
      style={bot ? botTokens(bot.color) : undefined}
      className="dash-card rich-tokens kf-card"
      data-glow=""
      data-size={card.size}
      data-editing={editing ? "" : undefined}
      data-dragging={dragging ? "" : undefined}
      data-tone={card.stale ? "warn" : undefined}
      data-key={card.id}
      aria-label={t("dash.cardLabel", { title: card.title, bot: bot?.name ?? card.bot })}
    >
      <header className="dash-card-head">
        {editing && (
          <button
            type="button"
            className="dash-grip"
            aria-label={t("dash.drag", { title: card.title })}
            aria-describedby="dash-drag-hint"
            onPointerDown={(event) => onGrip?.(event, card)}
            onKeyDown={(event) => onGripKey?.(event, card)}
          >
            <GripVerticalIcon size={15} aria-hidden="true" />
          </button>
        )}
        <span className="dash-card-face" aria-hidden="true">
          {bot ? <Face bot={bot} size={24} badge={false} /> : <span className="dash-card-noface" />}
        </span>
        <h3 className="dash-card-title">{card.title}</h3>
        {typeof value === "string" && value && <span className="dash-card-value">{value}</span>}
        {editing ? (
          <button
            type="button"
            className="kf-icon-btn dash-card-x"
            aria-label={t("dash.unpin")}
            onClick={() => onUnpin(card)}
          >
            <XIcon size={15} aria-hidden="true" />
          </button>
        ) : (
          !compact && (
            <button
              ref={menuButton}
              type="button"
              className="kf-icon-btn dash-card-menu"
              aria-label={t("dash.menu", { title: card.title })}
              aria-haspopup="menu"
              aria-expanded={menu !== null}
              onClick={() => setMenu((open) => (open ? null : "main"))}
            >
              <EllipsisIcon size={16} aria-hidden="true" />
            </button>
          )
        )}
      </header>

      <div className="dash-card-body">
        <UiShowSlot spec={card.spec} fallback={<CardBones />} />
      </div>

      <footer className="dash-card-foot">
        {editing ? (
          <RangeSwitch
            label={t("dash.size")}
            value={card.size}
            options={[
              { id: "small", label: t("dash.small") },
              { id: "wide", label: t("dash.wide") },
            ]}
            onChange={(size) => void changeCard(card.id, { size }).catch(failed)}
            className="dash-size"
          />
        ) : (
          <StatusLine status={status} />
        )}
        <button
          type="button"
          className="dash-chat"
          disabled={!bot}
          aria-label={t("dash.chatLabel", { title: card.title })}
          onClick={() => bot && selectThread(bot, card.threadId)}
        >
          {t("dash.chat")}
          <ChevronRightIcon size={14} aria-hidden="true" />
        </button>
      </footer>

      {menu === "main" && (
        <MenuPopup
          anchor={menuButton}
          label={t("dash.menu", { title: card.title })}
          items={items}
          onClose={() => setMenu((open) => (open === "main" ? null : open))}
        />
      )}
      {menu === "move" && (
        <MenuPopup
          anchor={menuButton}
          label={t("dash.moveTitle")}
          items={tabs.map((tab) => ({
            label: tab.name,
            checked: tab.id === card.tabId,
            onSelect: () => tab.id !== card.tabId && void changeCard(card.id, { tabId: tab.id }).catch(failed),
          }))}
          onClose={() => setMenu(null)}
        />
      )}
      {menu === "time" && (
        <TimePopup card={card} botName={bot?.name ?? card.bot} anchor={menuButton} onClose={() => setMenu(null)} />
      )}
    </article>
  );
}

function StatusLine({ status }: { status: ReturnType<typeof cardStatus> }) {
  const icon: Record<typeof status.icon, ReactNode> = {
    refresh: <RefreshCwIcon size={13} aria-hidden="true" />,
    pin: <PinIcon size={13} aria-hidden="true" />,
    alert: <TriangleAlertIcon size={13} aria-hidden="true" />,
  };
  return (
    <p className="dash-status" data-tone={status.tone} role={status.tone === "busy" ? "status" : undefined}>
      {status.tone === "busy" ? <span className="dash-busy-dot" aria-hidden="true" /> : icon[status.icon]}
      <span className="dash-status-text">{status.text}</span>
    </p>
  );
}

/** When the card updates, or (pinned as it is) whether to keep it up to date from now on. */
function TimePopup({
  card,
  botName,
  anchor,
  onClose,
}: {
  card: Card;
  botName: string;
  anchor: React.RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const [time, setTime] = useState(card.routine?.time ?? DEFAULT_TIME);
  const [busy, setBusy] = useState(false);
  return (
    <Popup anchor={anchor} onClose={onClose} role="dialog" label={t("dash.timeTitle")} autoFocus className="dash-time">
      <p className="dash-time-title">{card.routine ? t("dash.timeTitle") : t("dash.keep")}</p>
      <TimeField value={time} onChange={setTime} aria-label={t("dash.timeTitle")} className="settings-input" />
      <p className="dash-time-hint">{t("dash.keepHint", { bot: botName, time: clockText(time || DEFAULT_TIME) })}</p>
      <ModalFooter className={clsx("dash-time-foot")}>
        {card.routine && (
          <Pill
            variant="ghost"
            onClick={() => {
              setBusy(true);
              void changeCard(card.id, { keep: false })
                .then(onClose, failed)
                .finally(() => setBusy(false));
            }}
          >
            {t("dash.stopKeeping")}
          </Pill>
        )}
        <span className="flex-1" />
        <Pill variant="soft" onClick={onClose}>
          {t("dash.cancel")}
        </Pill>
        <Pill
          variant="primary"
          loading={busy}
          disabled={!time}
          onClick={() => {
            setBusy(true);
            void changeCard(card.id, { keep: true, time })
              .then(onClose, failed)
              .finally(() => setBusy(false));
          }}
        >
          {t("dash.save")}
        </Pill>
      </ModalFooter>
    </Popup>
  );
}
