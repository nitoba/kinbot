// (#307; board "43 · Painel de cartões", "Fixar na conversa") The dashboard's places in a chat:
//   PinBar: under every card a bot drew, "Pin to dashboard". It opens a panel under it: which tab (or a new one), and "Keep up
//     to date" (on by default), which makes the bot's routine that asks the same question again every day at 8:00.
//   BotPinned: the bot pinned a card because the person asked; one line, with Undo and the way to the dashboard.
//   PinOffer: the bot offers to pin a card it keeps drawing; Pin and No. A No is remembered and the bot doesn't offer it again.
import { useId, useState } from "react";
import { CheckIcon, LayoutGridIcon, PinIcon, PinOffIcon, RepeatIcon } from "../../icons";
import { t } from "../../lib/i18n";
import {
  clockText,
  declineSuggestion,
  pinCard,
  pinnedFrom,
  restoreCard,
  unpinCard,
  useDashboard,
} from "../../lib/kinbot/dashboard";
import type { Entry } from "../../lib/transcript";
import type { Bot } from "../../lib/types";
import { openDashboard, toast, useApp } from "../../store";
import { cardTitle, DASHBOARD_LIMITS, DEFAULT_TIME, suggestionKey } from "../../../../shared/dashboard.mts";
import type { UiSpec } from "../../../../shared/ui-spec.mts";
import { Pill, Switch } from "../ui";
import { RowCard } from "./Receipt";
import { IconTile, Settle } from "./RichCard";
import { richButton } from "./richButton";
import { ModalFooter } from "./ModalFooter";
import { Select } from "./Select";

const failed = (error: unknown) => toast((error as Error | null)?.message || t("dash.failed"));
const NEW_TAB = "__new";

/** What the person asked before the card: the routine asks it again. */
function askBefore(threadId: string, ordinal: number): string {
  const items = Object.values(useApp.getState().threadData[threadId]?.items ?? {});
  const asked = items
    .filter((item) => item.type === "user_message" && item.ordinal < ordinal && (item.text ?? "").trim())
    .toSorted((a, b) => b.ordinal - a.ordinal)[0];
  return (asked?.text ?? "").replace(/\s+/g, " ").trim().slice(0, DASHBOARD_LIMITS.ask);
}

export function PinBar({
  entry,
  threadId,
  bot,
  readOnly,
}: {
  entry: Extract<Entry, { kind: "ui-card" }>;
  threadId: string;
  bot: Pick<Bot, "slug" | "name">;
  readOnly?: boolean;
}) {
  const title = cardTitle(entry.spec);
  const pinned = useDashboard((state) => pinnedFrom(state.cards, threadId, entry.id, title));
  const [open, setOpen] = useState(false);
  if (readOnly && !pinned) return null;
  return (
    <div className="dash-pinbar">
      {pinned ? (
        <button type="button" className="dash-pin-btn" data-pinned="" onClick={() => openDashboard(pinned.tabId)}>
          <CheckIcon size={14} aria-hidden="true" />
          {t("dash.pinned")}
          <span aria-hidden="true">·</span>
          <span className="dash-pin-open">{t("dash.openShort")}</span>
        </button>
      ) : (
        <button type="button" className="dash-pin-btn" aria-expanded={open} onClick={() => setOpen((on) => !on)}>
          <PinIcon size={14} aria-hidden="true" />
          {t("dash.pin")}
        </button>
      )}
      {open && !pinned && (
        <PinPanel
          spec={entry.spec}
          bot={bot}
          onCancel={() => setOpen(false)}
          onPin={(choice) =>
            pinCard({
              bot: bot.slug,
              threadId,
              itemId: entry.id,
              spec: entry.spec,
              ask: askBefore(threadId, entry.ordinal),
              ...choice,
            }).then(({ card, routineError }) => {
              setOpen(false);
              const tab = useDashboard.getState().tabs.find((one) => one.id === card.tabId)?.name ?? "";
              toast(routineError ? t("dash.pinNoRoutine", { why: routineError }) : t("dash.pinnedToast", { tab }));
            })
          }
        />
      )}
    </div>
  );
}

type Choice = { tabId?: string; tabName?: string; keep: boolean; time: string };

/** Which tab, and whether to keep it up to date. */
function PinPanel({
  spec,
  bot,
  onCancel,
  onPin,
}: {
  spec: UiSpec;
  bot: Pick<Bot, "name">;
  onCancel: () => void;
  onPin: (choice: Choice) => Promise<void>;
}) {
  const tabs = useDashboard((state) => state.tabs);
  const [tab, setTab] = useState<string>(tabs[0]?.id ?? NEW_TAB);
  const [name, setName] = useState("");
  const [keep, setKeep] = useState(true);
  const [busy, setBusy] = useState(false);
  const keepId = useId();
  const tabId = useId();
  const fresh = tab === NEW_TAB;
  const title = String(spec.elements[spec.root]?.props.title ?? "");
  return (
    <section className="dash-pin-panel kf-card" aria-label={t("dash.pin")}>
      <header className="dash-pin-head">
        <IconTile>
          <PinIcon size={17} aria-hidden="true" />
        </IconTile>
        <div className="min-w-0">
          <h3 className="dash-pin-title">{t("dash.pin")}</h3>
          {title && <p className="dash-pin-sub">{title}</p>}
        </div>
      </header>
      <label className="dlg-label" htmlFor={tabId}>
        {t("dash.inTab")}
      </label>
      {tabs.length > 0 && (
        <Select
          id={tabId}
          value={tab}
          onChange={setTab}
          className="settings-select dash-pin-select"
          options={[
            ...tabs.map((entry) => ({ value: entry.id, label: entry.name })),
            ...(tabs.length < DASHBOARD_LIMITS.tabs ? [{ value: NEW_TAB, label: t("dash.newTab") }] : []),
          ]}
        />
      )}
      {fresh && (
        <input
          id={tabs.length ? undefined : tabId}
          className="settings-input dash-pin-select"
          aria-label={tabs.length ? t("dash.addTabLabel") : undefined}
          placeholder={t("dash.firstTab")}
          maxLength={DASHBOARD_LIMITS.tabName}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      )}
      <div className="dash-pin-keep">
        <span className="dash-pin-keep-icon" aria-hidden="true">
          <RepeatIcon size={16} />
        </span>
        <div className="min-w-0 flex-1">
          <p id={keepId} className="dash-pin-keep-title">
            {t("dash.keep")}
          </p>
          <p className="dash-pin-keep-hint">
            {keep ? t("dash.keepHint", { bot: bot.name, time: clockText(DEFAULT_TIME) }) : t("dash.keepOffHint")}
          </p>
        </div>
        <Switch checked={keep} onChange={setKeep} labelledBy={keepId} />
      </div>
      <ModalFooter className="dash-pin-foot">
        <Pill variant="soft" onClick={onCancel}>
          {t("dash.cancel")}
        </Pill>
        <Pill
          variant="primary"
          loading={busy}
          onClick={() => {
            setBusy(true);
            void onPin({
              ...(fresh ? { tabName: name.trim() || t("dash.firstTab") } : { tabId: tab }),
              keep,
              time: DEFAULT_TIME,
            })
              .catch(failed)
              .finally(() => setBusy(false));
          }}
        >
          <PinIcon size={14} aria-hidden="true" />
          {busy ? t("dash.pinning") : t("dash.pinAction")}
        </Pill>
      </ModalFooter>
    </section>
  );
}

/** The bot pinned a card when asked: what it is now, and Undo while the card is on the dashboard. */
export function BotPinned({
  entry,
  bot,
  readOnly,
}: {
  entry: Extract<Entry, { kind: "dash-pinned" }>;
  bot: Pick<Bot, "color">;
  readOnly?: boolean;
}) {
  const card = useDashboard((state) => state.cards.find((one) => one.id === entry.cardId) ?? null);
  const loaded = useDashboard((state) => state.loaded);
  const [busy, setBusy] = useState(false);
  const gone = loaded && !card;
  return (
    <Settle stateKey={gone ? "gone" : "pinned"}>
      <RowCard
        color={bot.color}
        data-dash-pinned=""
        tile={
          <IconTile>
            {gone ? <PinOffIcon size={18} aria-hidden="true" /> : <PinIcon size={18} aria-hidden="true" />}
          </IconTile>
        }
        title={gone ? t("dash.botUnpinned", { title: entry.title }) : t("dash.botPinned", { title: entry.title })}
        subtitle={
          card
            ? card.routine
              ? t("dash.botPinnedKeep", { time: clockText(card.routine.time) })
              : t("dash.botPinnedStill")
            : undefined
        }
        aside={
          gone ? (
            !readOnly && (
              <button
                type="button"
                className={richButton("outline")}
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  void restoreCard(entry.cardId)
                    .catch(failed)
                    .finally(() => setBusy(false));
                }}
              >
                {t("dash.undo")}
              </button>
            )
          ) : (
            <span className="dash-row-actions">
              <button
                type="button"
                className={richButton("outline")}
                onClick={() => openDashboard(card?.tabId ?? null)}
              >
                <LayoutGridIcon size={14} aria-hidden="true" />
                {t("dash.openDashboard")}
              </button>
              {!readOnly && card && (
                <button
                  type="button"
                  className={richButton("outline")}
                  disabled={busy}
                  onClick={() => {
                    setBusy(true);
                    void unpinCard(entry.cardId)
                      .catch(failed)
                      .finally(() => setBusy(false));
                  }}
                >
                  {t("dash.undo")}
                </button>
              )}
            </span>
          )
        }
      />
    </Settle>
  );
}

/** "Want me to pin this and keep it up to date?" Pin pins it (on the first tab, every day at 8:00); No is remembered. */
export function PinOffer({
  entry,
  threadId,
  bot,
  readOnly,
}: {
  entry: Extract<Entry, { kind: "dash-suggest" }>;
  threadId: string;
  bot: Pick<Bot, "slug" | "name" | "color">;
  readOnly?: boolean;
}) {
  const pinned = useDashboard((state) => pinnedFrom(state.cards, threadId, entry.id, entry.title));
  const declined = useDashboard((state) => state.declined.includes(`${bot.slug}:${suggestionKey(entry.title)}`));
  const [busy, setBusy] = useState<"pin" | "no" | null>(null);
  const settled = pinned ? "pinned" : declined ? "declined" : "open";
  return (
    <Settle stateKey={settled}>
      <RowCard
        color={bot.color}
        data-dash-offer={settled}
        tile={
          <IconTile>
            {pinned ? <CheckIcon size={18} aria-hidden="true" /> : <PinIcon size={18} aria-hidden="true" />}
          </IconTile>
        }
        title={pinned ? t("dash.botPinned", { title: entry.title }) : t("dash.suggestTitle")}
        subtitle={
          declined
            ? t("dash.suggestDeclined", { bot: bot.name })
            : pinned
              ? t("dash.botPinnedKeep", { time: clockText(pinned.routine?.time ?? DEFAULT_TIME) })
              : t("dash.suggestDetail", { title: entry.title, time: clockText(DEFAULT_TIME) })
        }
        aside={
          pinned ? (
            <button type="button" className={richButton("outline")} onClick={() => openDashboard(pinned.tabId)}>
              <LayoutGridIcon size={14} aria-hidden="true" />
              {t("dash.openDashboard")}
            </button>
          ) : declined || readOnly ? undefined : (
            <span className="dash-row-actions">
              <button
                type="button"
                className={richButton("outline")}
                disabled={busy !== null}
                onClick={() => {
                  setBusy("no");
                  void declineSuggestion(bot.slug, entry.title)
                    .catch(failed)
                    .finally(() => setBusy(null));
                }}
              >
                {t("dash.suggestNo")}
              </button>
              <button
                type="button"
                className={richButton("primary")}
                disabled={busy !== null}
                aria-busy={busy === "pin" || undefined}
                onClick={() => {
                  setBusy("pin");
                  void pinCard({
                    bot: bot.slug,
                    threadId,
                    itemId: entry.id,
                    spec: entry.spec,
                    ask: entry.ask,
                    keep: true,
                    time: DEFAULT_TIME,
                  })
                    .then(({ routineError }) => routineError && toast(t("dash.pinNoRoutine", { why: routineError })))
                    .catch(failed)
                    .finally(() => setBusy(null));
                }}
              >
                <PinIcon size={14} aria-hidden="true" />
                {busy === "pin" ? t("dash.pinning") : t("dash.suggestPin")}
              </button>
            </span>
          )
        }
      />
    </Settle>
  );
}
