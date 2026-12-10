// "Memory settings", the sheet behind the mode pill (issue #66, board `17 · Memory · State sheet`): Save on its own, Ask me first
// for everything, Off, and whether "Remembered" shows in the chat. Each choice is saved where it stands. Kept in the keys' folder on the
// gateway, where the bot can't change it.
import { clsx } from "clsx";
import { XIcon } from "../../icons";
import { useState } from "react";
import type { MemoryMode, MemorySettings } from "../../../../shared/memory-review.mts";
import { IconButton, Modal, Switch } from "../ui";
import { t } from "../../lib/i18n";

const CHOICES: { mode: MemoryMode; title: string; body: string }[] = [
  {
    mode: "auto",
    get title() {
      return t("memSettings.autoTitle");
    },
    get body() {
      return t("memSettings.autoBody");
    },
  },
  {
    mode: "ask-all",
    get title() {
      return t("memSettings.askTitle");
    },
    get body() {
      return t("memSettings.askBody");
    },
  },
  {
    mode: "off",
    get title() {
      return t("words.off");
    },
    get body() {
      return t("memSettings.offBody");
    },
  },
];

export function MemorySettingsSheet({
  name,
  settings,
  onChange,
  onClose,
}: {
  name: string;
  settings: MemorySettings;
  onChange: (patch: Partial<MemorySettings>) => Promise<void>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async (patch: Partial<MemorySettings>) => {
    setBusy(true);
    setError("");
    try {
      await onChange(patch);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("words.saveThatFailed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal bare onClose={onClose} label={t("words.memorySettings")} className="w-[min(440px,100%)]">
      <div className="flex items-center gap-2 px-4 pt-3.5 pb-2">
        <h2 className="min-w-0 flex-1 font-display text-[17px] font-semibold">{t("words.memorySettings")}</h2>
        <IconButton onClick={onClose} aria-label={t("words.close")}>
          <XIcon size={16} />
        </IconButton>
      </div>
      <p className="px-4 pb-3 text-[12.5px] text-muted">{t("memSettings.forName", { name })}</p>
      <div role="radiogroup" aria-label={t("memSettings.howSaved")} className="flex flex-col gap-2 px-4">
        {CHOICES.map((choice) => {
          const chosen = settings.mode === choice.mode;
          return (
            <button
              key={choice.mode}
              type="button"
              role="radio"
              aria-checked={chosen}
              disabled={busy}
              onClick={() => void save({ mode: choice.mode })}
              className={clsx(
                "kin-mr-choice flex items-start gap-3 rounded-xl border px-3.5 py-3 text-left",
                chosen ? "border-2 border-success bg-fill-1" : "border-line bg-card hover:bg-hover",
              )}
            >
              <span
                aria-hidden="true"
                className={clsx(
                  "mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border-2",
                  chosen ? "border-success" : "border-line-strong",
                )}
              >
                {chosen && <span className="kin-mr-dot size-2.5 rounded-full bg-success" />}
              </span>
              <span className="min-w-0">
                <span className="block text-[14px] font-medium">{choice.title}</span>
                <span className="block text-[12.5px] text-muted">{choice.body}</span>
              </span>
            </button>
          );
        })}
      </div>
      <div className="mx-4 mt-3 flex min-h-12 items-center gap-3 rounded-xl border border-line bg-card px-3.5">
        <span id="memory-chip-label" className="min-w-0 flex-1 text-[13.5px]">
          {t("memSettings.showLine")}
        </span>
        <Switch
          checked={settings.showInChat}
          labelledBy="memory-chip-label"
          busy={busy}
          onChange={(value) => void save({ showInChat: value })}
        />
      </div>
      {error && (
        <p role="alert" className="px-4 pt-2 text-[12.5px] text-danger">
          {error}
        </p>
      )}
      <p className="px-4 pt-3 pb-4 text-[12px] text-text-subtle">{t("memSettings.showLineHint")}</p>
    </Modal>
  );
}
