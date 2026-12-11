// a list of rules as the boards draw it ("07 · Settings · Permissions" and its phone detail): one row per rule with
// edit and delete, and a last row, "+ Add a rule", that opens the editor in place. Always Ask and Allow without asking are
// both this. A rule is up to 1000 characters and a list holds twenty; `save` is the caller's and throws when it fails.
import { PencilIcon, PlusIcon, TrashIcon } from "../../icons";
import { clsx } from "clsx";
import { useId, useRef, useState, type ReactNode } from "react";
import { Pill } from "../ui";
import { Tile } from "./finish";
import { FieldStatus, Target } from "./SettingRows";
import { useFieldSave } from "./useFieldSave";
import { t } from "../../lib/i18n";

export const MAX_RULES = 20;

export function RuleRows({
  id,
  title,
  hint,
  example,
  rules,
  save,
  phone,
  icon,
  tone,
}: {
  id: string;
  title: string;
  hint: string;
  /** "Deleting files outside ~/bots": what an example of a rule looks like, in the add row. */
  example: string;
  /** The mark before the card's title: amber asks, green goes on. */
  icon?: ReactNode;
  tone?: "warn" | "ok";
  rules: readonly string[];
  save: (next: string[]) => Promise<unknown>;
  phone?: boolean;
}) {
  const field = useFieldSave();
  const apply = (next: string[]) => field.run(() => save(next));
  const [editor, setEditor] = useState<"add" | number | null>(null);
  const [draft, setDraft] = useState("");
  const opener = useRef<{ kind: "add" } | { kind: "edit"; index: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const label = useId();
  const hintId = useId();
  const open = (index: "add" | number) => {
    opener.current = index === "add" ? { kind: "add" } : { kind: "edit", index };
    setDraft(index === "add" ? "" : rules[index]);
    setEditor(index);
  };
  /** Closes the editor and puts the focus back on what opened it, once the row it hid is back. */
  const close = () => {
    setEditor(null);
    const from = opener.current;
    opener.current = null;
    // The add row is a new element once the form closes, so it is found again, not kept.
    requestAnimationFrame(() =>
      root.current
        ?.querySelector<HTMLElement>(from?.kind === "edit" ? `[data-rule-edit="${from.index}"]` : "[data-rule-add]")
        ?.focus({ preventScroll: true }),
    );
  };
  const commit = async () => {
    const value = draft.trim();
    if (editor === null || !value) return;
    const next = editor === "add" ? [...rules, value] : rules.map((rule, index) => (index === editor ? value : rule));
    if (await apply(next)) close();
  };
  const form = (saveLabel: string) => (
    <form
      className="flex flex-col gap-2.5 px-4 py-3.5"
      onSubmit={(event) => {
        event.preventDefault();
        void commit();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        close();
      }}
    >
      <label htmlFor={label} className="text-[13px] font-medium">
        {t("rules.appliesTo")}
      </label>
      <textarea
        id={label}
        aria-describedby={hintId}
        autoFocus
        value={draft}
        maxLength={1000}
        rows={3}
        onChange={(event) => setDraft(event.target.value)}
        placeholder={example}
        className="settings-input h-auto w-full resize-y py-2"
      />
      <p id={hintId} className="text-[12.5px] text-muted">
        {t("rules.hint")}
      </p>
      <div className="flex justify-end gap-2">
        <Pill type="button" variant="ghost" onClick={close}>
          {t("rules.cancel")}
        </Pill>
        <Pill type="submit" disabled={!draft.trim()}>
          {saveLabel}
        </Pill>
      </div>
    </form>
  );
  return (
    <Target id={id} className="h-full">
      <div ref={root} className="h-full">
        <section aria-label={title} data-rules-card={tone} className="settings-card flex h-full flex-col overflow-clip">
          <div className="flex items-start gap-3 px-4 pt-4 pb-2.5">
            {icon && <Tile tint={tone === "warn" ? "warn" : "success"}>{icon}</Tile>}
            <div className="min-w-0 flex-1">
              <h4 className="text-[15px] leading-6 font-semibold">{title}</h4>
              <p className="text-[12.5px] leading-[18px] text-pretty text-muted">{hint}</p>
            </div>
            {field.state.kind !== "idle" && <FieldStatus field={field} />}
          </div>
          <div>
            {rules.map((rule, index) => (
              <div key={index} className="kin-rule">
                <div
                  hidden={editor === index}
                  data-rule
                  className="flex min-h-[58px] items-center gap-1 py-2.5 pr-3 pl-4"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-[14px] leading-5 font-medium whitespace-pre-wrap [overflow-wrap:anywhere]">
                      {rule}
                    </span>
                    <span className="block text-[12.5px] text-muted">{t("rules.allBots")}</span>
                  </span>
                  <button
                    type="button"
                    aria-label={t("rules.edit")}
                    disabled={editor !== null}
                    data-rule-edit={index}
                    onClick={() => open(index)}
                    className="kf-icon-btn"
                  >
                    <PencilIcon size={16} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label={t("rules.delete")}
                    disabled={editor !== null}
                    onClick={() =>
                      void apply(rules.filter((_, i) => i !== index)).then(() =>
                        requestAnimationFrame(() =>
                          root.current?.querySelector<HTMLElement>("[data-rule-add]")?.focus({ preventScroll: true }),
                        ),
                      )
                    }
                    className="kf-icon-btn"
                  >
                    <TrashIcon size={16} aria-hidden="true" />
                  </button>
                </div>
                {editor === index && form(t("rules.save"))}
              </div>
            ))}
            {editor === "add" ? (
              form(t("rules.addRule"))
            ) : (
              <button
                type="button"
                aria-label={t("rules.add")}
                disabled={editor !== null || rules.length >= MAX_RULES}
                data-rule-add
                onClick={() => open("add")}
                className={clsx(
                  "kin-rule-add flex min-h-[52px] w-full items-center gap-2.5 px-4 text-left text-[13px] hover:text-fg disabled:opacity-50",
                  phone ? "text-bot-text" : "text-muted",
                )}
              >
                <PlusIcon size={14} aria-hidden="true" className="shrink-0" />
                <span className="min-w-0 truncate">{phone ? t("rules.add") : t("rules.addExample", { example })}</span>
              </button>
            )}
          </div>
        </section>
      </div>
    </Target>
  );
}
