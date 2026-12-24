// The dialogs of a bot's memory in two parts: making a memory common (who gets to know), keeping one only for you (what was said stays
// said), and adding one, which starts as only yours. The first two are also asked from a room (OwnMemoryHint.tsx).
import { useState } from "react";
import { KeyRoundIcon, LockIcon, TriangleAlertIcon, UsersIcon, XIcon } from "../../icons";
import { MEMORY_TEXT_MAX, type MemoryEntry } from "../../../../shared/memory-review.mts";
import { fmt, t } from "../../lib/i18n";
import { MemoryChangeError, memoryReviewApi } from "../../lib/kinbot/memoryReview";
import { whole, type MemoryReader, type MemorySide } from "../../lib/kinbot/memoryTwo";
import { botTokens } from "../../lib/kinbot/botTokens";
import type { Bot } from "../../lib/types";
import { openSettings } from "../../store";
import { IconButton, Modal, Pill } from "../ui";
import { Inset, Note } from "./finish";
import { MaskedText } from "./SecretMark";
import { People, SIDE_ICON, StateCard } from "./MemoryTwoParts";
import { Choice } from "./SettingsKit";

function Dialog({
  bot,
  title,
  onClose,
  children,
}: {
  bot: Pick<Bot, "color">;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <Modal onClose={onClose} bare label={title} className="mem2-dialog w-[480px] max-w-full">
      <div style={botTokens(bot.color)} className="mem2-dialog-body">
        <header className="flex items-start gap-3">
          <h2 className="mem2-dialog-title">{title}</h2>
          <IconButton onClick={onClose} aria-label={t("modal.close")} className="mem2-dialog-close">
            <XIcon size={16} />
          </IconButton>
        </header>
        {children}
      </div>
    </Modal>
  );
}

/** Asks before a memory changes sides. `onMove` closes it when it went, and says why when it didn't. */
export function MoveDialog({
  bot,
  entries,
  to,
  readers,
  onClose,
  onMove,
}: {
  bot: Pick<Bot, "color" | "name">;
  entries: readonly Pick<MemoryEntry, "id" | "text">[];
  to: MemorySide;
  readers: MemoryReader[];
  onClose: () => void;
  onMove: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const { name } = bot;
  const many = entries.length > 1;
  const Icon = SIDE_ICON[to];
  const rooms = [...new Set(readers.flatMap((reader) => reader.rooms))];
  const title =
    to === "common"
      ? many
        ? t("memTwo.ask.commonMany", { count: entries.length })
        : t("memTwo.ask.common")
      : many
        ? t("memTwo.ask.mineMany", { count: entries.length })
        : t("memTwo.ask.mine");
  const go = async () => {
    setBusy(true);
    await onMove();
  };
  return (
    <Dialog bot={bot} title={title} onClose={onClose}>
      <div className="mem2-quotes scroll-thin">
        {entries.map((entry) => (
          <Inset key={entry.id} className="mem2-quote">
            <MaskedText text={whole(entry.text)} interactive={false} />
          </Inset>
        ))}
      </div>
      {to === "common" ? (
        <>
          <div>
            <h3 className="mem2-label">{t("memTwo.ask.who")}</h3>
            <People readers={readers} />
          </div>
          <p className="mem2-quiet">{t("memTwo.ask.later", { name })}</p>
        </>
      ) : (
        <Note tone="warn" icon={<TriangleAlertIcon size={16} />} title={t("memTwo.ask.said")}>
          {rooms.length
            ? t("memTwo.ask.saidIn", { rooms: fmt.list(rooms), name })
            : t("memTwo.ask.saidRooms", { name })}
        </Note>
      )}
      <div className="mem2-foot">
        <Pill variant="soft" onClick={onClose} disabled={busy}>
          {t("words.cancel")}
        </Pill>
        <Pill variant={to === "common" ? "primary" : "tonal"} onClick={() => void go()} loading={busy}>
          <Icon size={15} aria-hidden="true" /> {t(to === "common" ? "memTwo.makeCommon" : "memTwo.keepMine")}
        </Pill>
      </div>
    </Dialog>
  );
}

export function AddDialog({
  bot,
  onClose,
  onAdded,
}: {
  bot: Bot;
  onClose: () => void;
  onAdded: (entry: MemoryEntry) => void;
}) {
  const [text, setText] = useState("");
  const [side, setSide] = useState<MemorySide>("mine");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [secret, setSecret] = useState(false);
  const { name } = bot;
  const save = async () => {
    const words = text.replace(/\s+/gu, " ").trim();
    if (!words || busy) return;
    setBusy(true);
    setError("");
    try {
      onAdded(await memoryReviewApi.add(bot.slug, { text: words, side }));
    } catch (cause) {
      setBusy(false);
      if (cause instanceof MemoryChangeError && cause.code === "secret") setSecret(true);
      else setError(cause instanceof Error && cause.message ? cause.message : t("words.saveThatFailed"));
    }
  };
  if (secret)
    return (
      <Dialog bot={bot} title={t("memTwo.add.title", { name })} onClose={onClose}>
        <StateCard
          icon={KeyRoundIcon}
          tone="danger"
          title={t("memTwo.secret.title")}
          actions={
            <>
              <Pill
                variant="tonal"
                onClick={() => {
                  onClose();
                  openSettings("vault");
                }}
              >
                {t("memTwo.secret.vault")}
              </Pill>
              <Pill variant="soft" onClick={() => setSecret(false)}>
                {t("memTwo.secret.edit")}
              </Pill>
            </>
          }
        >
          {t("memTwo.secret.body")}
        </StateCard>
      </Dialog>
    );
  return (
    <Dialog bot={bot} title={t("memTwo.add.title", { name })} onClose={onClose}>
      <textarea
        autoFocus
        value={text}
        rows={3}
        maxLength={MEMORY_TEXT_MAX}
        placeholder={t("memTwo.add.placeholder")}
        aria-label={t("memTwo.add.title", { name })}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            void save();
          }
        }}
        className="kf-input !h-auto block w-full resize-none px-4 py-3 !text-[15px] leading-6"
      />
      <div>
        <h3 className="mem2-label" id="mem2-who">
          {t("memTwo.add.who")}
        </h3>
        <div role="radiogroup" aria-labelledby="mem2-who" className="flex flex-col gap-2">
          <Choice
            icon={<LockIcon size={17} />}
            title={t("memTwo.mine")}
            checked={side === "mine"}
            onSelect={() => setSide("mine")}
          >
            {t("memTwo.add.mine.body", { name })}
          </Choice>
          <Choice
            icon={<UsersIcon size={17} />}
            title={t("memTwo.common")}
            checked={side === "common"}
            onSelect={() => setSide("common")}
          >
            {t("memTwo.add.common.body")}
          </Choice>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-[13px] text-danger">
          {error}
        </p>
      )}
      <div className="mem2-foot">
        <Pill variant="soft" onClick={onClose} disabled={busy}>
          {t("words.cancel")}
        </Pill>
        <Pill onClick={() => void save()} loading={busy} disabled={!text.trim()}>
          {t("memTwo.add.save")}
        </Pill>
      </div>
    </Dialog>
  );
}
