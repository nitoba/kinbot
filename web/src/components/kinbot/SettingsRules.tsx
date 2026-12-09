// a list of rules as the boards draw it ("07 · Settings · Permissions" and its phone detail): one row per rule with
// edit and delete, and a last row, "+ Add a rule", that opens the editor in place. Always Ask and Allow without asking are
// both this. A rule is up to 1000 characters and a list holds twenty; `save` is the caller's and throws when it fails.
import { PencilIcon, PlusIcon, TrashIcon } from "../../icons";
import { clsx } from "clsx";
import { useId, useRef, useState } from "react";
import { Pill } from "../ui";
import { FieldStatus, Target } from "./SettingRows";
import { Group, Panel } from "./SettingsKit";
import { useFieldSave } from "./useFieldSave";

export const MAX_RULES = 20;

export function RuleRows({
  id,
  title,
  hint,
  example,
  rules,
  save,
  phone,
}: {
  id: string;
  title: string;
  hint: string;
  /** "Deleting files outside ~/bots": what an example of a rule looks like, in the add row. */
  example: string;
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
        Applies to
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
      <p id={hintId} className="text-[12.5px] text-text-subtle">
        Name the action and who or what it affects, like “Emails to team@example.com”.
      </p>
      <div className="flex justify-end gap-2">
        <Pill type="button" variant="ghost" onClick={close}>
          Cancel
        </Pill>
        <Pill type="submit" disabled={!draft.trim()}>
          {saveLabel}
        </Pill>
      </div>
    </form>
  );
  return (
    <Target id={id}>
      <div ref={root}>
        <Group
          title={title}
          hint={hint}
          action={field.state.kind !== "idle" ? <FieldStatus field={field} /> : undefined}
        >
          <Panel>
            {rules.map((rule, index) => (
              <div key={index} className="border-b border-line last:border-b-0">
                <div hidden={editor === index} data-rule className="flex min-h-[54px] items-center gap-2 px-4 py-2.5">
                  <span className="min-w-0 flex-1 text-[13.5px] whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {rule}
                  </span>
                  <button
                    type="button"
                    aria-label="Edit rule"
                    disabled={editor !== null}
                    data-rule-edit={index}
                    onClick={() => open(index)}
                    className="grid size-8 place-items-center rounded-lg text-text-subtle hover:bg-hover hover:text-fg disabled:opacity-40"
                  >
                    <PencilIcon size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label="Delete rule"
                    disabled={editor !== null}
                    onClick={() =>
                      void apply(rules.filter((_, i) => i !== index)).then(() =>
                        requestAnimationFrame(() =>
                          root.current?.querySelector<HTMLElement>("[data-rule-add]")?.focus({ preventScroll: true }),
                        ),
                      )
                    }
                    className="grid size-8 place-items-center rounded-lg text-text-subtle hover:bg-hover hover:text-fg disabled:opacity-40"
                  >
                    <TrashIcon size={14} aria-hidden="true" />
                  </button>
                </div>
                {editor === index && form("Save")}
              </div>
            ))}
            {editor === "add" ? (
              form("Add rule")
            ) : (
              <button
                type="button"
                aria-label="Add a rule"
                disabled={editor !== null || rules.length >= MAX_RULES}
                data-rule-add
                onClick={() => open("add")}
                className={clsx(
                  "flex min-h-[48px] w-full items-center gap-2 px-4 text-left text-[13px] hover:bg-hover disabled:opacity-50",
                  phone ? "text-bot-text" : "text-text-subtle",
                )}
              >
                <PlusIcon size={14} aria-hidden="true" className="shrink-0" />
                <span className="min-w-0 truncate">{phone ? "Add a rule" : `Add a rule, e.g. “${example}”`}</span>
              </button>
            )}
          </Panel>
        </Group>
      </div>
    </Target>
  );
}
