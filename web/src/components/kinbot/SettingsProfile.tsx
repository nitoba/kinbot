// "You" at the top of Settings (board "34 · Settings · General"): your initial in the lead bot's colour, your name and the line
// that says what it is for. On a wide screen the card is the "Your name" row: the name is a field that reads as the card's title,
// "Change name" puts the cursor in it, and it saves on Enter or when it loses focus (Escape puts the saved name back), saying
// "Saved" or why not beside it. On a phone the card is a link to General. Nothing changes the name just by opening the page.
import { clsx } from "clsx";
import { useContext, useEffect, useRef, useState } from "react";
import { ChevronRightIcon, PencilIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { saveSettings } from "../../store";
import { entryOf, FieldStatus, SettingsView, useRowMatch } from "./SettingRows";
import { Highlight } from "./Highlight";
import { useFieldSave } from "./useFieldSave";

/** The first letter of the name, or null while there is none. */
const initialOf = (name: string) => Array.from(name.trim())[0]?.toLocaleUpperCase() ?? null;

function Initial({ name, size }: { name: string; size: number }) {
  const letter = initialOf(name);
  return (
    <span
      aria-hidden="true"
      data-profile-initial
      style={{ width: size, height: size, fontSize: size * 0.42 }}
      className="kin-profile-initial grid shrink-0 place-items-center rounded-full bg-bot font-display font-semibold text-on-bot"
    >
      {letter ?? "·"}
    </span>
  );
}

/** The phone's first card: tapping it opens General. */
export function ProfileLink({ name, onOpen }: { name: string; onOpen: () => void }) {
  return (
    <button
      type="button"
      data-profile-link
      onClick={onOpen}
      className="kin-profile-card flex min-h-[72px] w-full items-center gap-3.5 rounded-[20px] border border-line px-4 py-3 text-left"
    >
      <Initial name={name} size={48} />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-display text-[19px] leading-6 font-semibold">
          {name.trim() || t("settings.profile.noName")}
        </span>
        <span className="block truncate text-[13px] text-text-subtle">{t("settings.profile.help")}</span>
      </span>
      <ChevronRightIcon size={17} aria-hidden="true" className="shrink-0 text-text-subtle" />
    </button>
  );
}

/** The "Your name" row: the top card of Your account, on an install that has no account yet. */
export function NameCard({ name, id = "account.name" }: { name: string; id?: string }) {
  const entry = entryOf(id);
  const { query } = useContext(SettingsView);
  const hit = useRowMatch(id);
  const field = useFieldSave();
  const [draft, setDraft] = useState(name);
  const input = useRef<HTMLInputElement>(null);
  const settled = useRef(name);
  // A change from elsewhere shows through, unless the person is in the middle of typing something else.
  useEffect(() => {
    setDraft((current) => (current === settled.current ? name : current));
    settled.current = name;
  }, [name]);
  const commit = () => {
    const next = draft.trim();
    setDraft(next);
    if (next === name && field.state.kind !== "error") return;
    void field.run(() => saveSettings({ userName: next }));
  };
  const failed = field.state.kind === "error";
  return (
    <section
      data-setting={id}
      data-match={hit || undefined}
      className={clsx(
        "kin-profile-card mb-7 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-[24px] border border-line p-5",
        hit && "bg-bot-bg",
      )}
    >
      <Initial name={name} size={64} />
      <div className="min-w-0 flex-1 basis-[220px]">
        <span className="sr-only">
          <Highlight text={entry.label} query={hit ? query : null} />
        </span>
        <input
          ref={input}
          type="text"
          autoComplete="off"
          aria-label={entry.label}
          value={draft}
          placeholder={t("settings.profile.noName")}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key !== "Escape") return;
            event.stopPropagation();
            setDraft(name);
          }}
          className="kin-profile-name -mx-2 h-10 w-full max-w-[360px] rounded-lg px-2 font-display text-[24px] font-semibold"
        />
        <div className="text-[13.5px] text-text-subtle">
          <Highlight text={t("settings.profile.help")} query={hit ? query : null} />
        </div>
        {failed && (
          <div className="mt-1.5">
            <FieldStatus field={field} />
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-3">
        {!failed && <FieldStatus field={field} />}
        <button
          type="button"
          data-profile-edit
          onClick={() => {
            input.current?.focus();
            input.current?.select();
          }}
          className="kin-press inline-flex h-10 items-center gap-2 rounded-xl border border-line-strong px-3.5 text-[13.5px] font-medium hover:bg-hover max-md:h-11"
        >
          <PencilIcon size={14} aria-hidden="true" />
          {t("settings.profile.change")}
        </button>
      </div>
    </section>
  );
}
