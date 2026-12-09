// (#125) Settings › Room router (`16 · Router` boards). Optional: without a decision model the lead answers a message
// that names nobody, as before. First time: one card that says what it is and a button. After: the provider's card (its
// state, Test and Edit, or the one button that fixes what stopped it), the daily limit and where the key lives. Adding
// and editing is one form; Remove asks first and names the rooms that go back to their lead.
import { GaugeIcon, KeyRoundIcon, PlusIcon, ShieldIcon, SplitIcon } from "../../icons";
import { useEffect, useRef, useState } from "react";
import {
  draftOf,
  formOf,
  removeText,
  routerApi,
  RouterFailure,
  routerChanged,
  type RouterView,
  type TestResult,
} from "../../lib/kinbot/router";
import { setRouterView, useRouterView } from "../../lib/kinbot/routerStore";
import { MAX_LIMIT, MIN_LIMIT } from "../../../../shared/router.mts";
import { Pill } from "../ui";
import { CardSkeleton, Group } from "./SettingsKit";
import { Setting } from "./SettingRows";
import { useFieldSave } from "./useFieldSave";
import { KeptNote, ProviderCard, TestNotice } from "./RouterParts";
import { RouterForm } from "./RouterForm";

function FirstTime({ onAdd }: { onAdd: () => void }) {
  const lines = [
    [KeyRoundIcon, "Bring a key from TypeSafe, OpenRouter, Google or OpenAI, or your own address"],
    [GaugeIcon, "It decides in a fraction of a second, before any bot starts"],
    [ShieldIcon, "Bots never see the key, and it only reads the room's last few messages"],
  ] as const;
  return (
    <div data-router-first className="settings-card rounded-[16px] p-4">
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="grid size-10 shrink-0 place-items-center rounded-[10px] bg-fill-2 text-text-subtle"
        >
          <SplitIcon size={17} />
        </span>
        <div className="min-w-0">
          <div className="text-[14px] font-semibold">
            Smarter replies in rooms <span className="text-text-subtle">· optional</span>
          </div>
          <div className="text-[12.5px] text-text-subtle">
            Rooms work without this. The lead answers when nobody is @mentioned.
          </div>
        </div>
      </div>
      <ul className="m-0 mt-3 flex list-none flex-col gap-2.5 p-0">
        {lines.map(([Icon, text]) => (
          <li key={text} className="flex items-center gap-2.5 text-[12.5px] text-text-subtle">
            <Icon size={13} aria-hidden="true" className="shrink-0" />
            {text}
          </li>
        ))}
      </ul>
      <Pill variant="soft" onClick={onAdd} className="mt-3.5 max-md:h-11 max-md:w-full">
        <PlusIcon size={14} aria-hidden="true" /> Add a decision model
      </Pill>
    </div>
  );
}

/** The daily limit: a number the person sets, saved on blur or Enter, with the count that has been used today beside it. */
function LimitRow({ view, inputRef }: { view: RouterView; inputRef: React.Ref<HTMLInputElement> }) {
  const field = useFieldSave();
  const [draft, setDraft] = useState(String(view.limit));
  const settled = useRef(view.limit);
  useEffect(() => {
    setDraft((current) => (current === String(settled.current) ? String(view.limit) : current));
    settled.current = view.limit;
  }, [view.limit]);
  const [invalid, setInvalid] = useState<string | null>(null);
  const commit = () => {
    const next = Number(draft);
    if (String(next) === String(view.limit)) return setInvalid(null);
    if (!Number.isInteger(next) || next < MIN_LIMIT || next > MAX_LIMIT) {
      setInvalid(`Between ${MIN_LIMIT} and ${MAX_LIMIT}`);
      return;
    }
    setInvalid(null);
    void field.run(async () => setRouterView(await routerApi.setLimit(next)));
  };
  return (
    <Setting id="room-router.limit" field={field}>
      <span className="flex items-center gap-2">
        {invalid && (
          <span role="alert" className="text-[12px] text-danger-text">
            {invalid}
          </span>
        )}
        <input
          ref={inputRef}
          inputMode="numeric"
          aria-label="Daily limit"
          aria-invalid={!!invalid || undefined}
          value={draft}
          onChange={(event) => setDraft(event.target.value.replace(/[^0-9]/g, ""))}
          onBlur={commit}
          onKeyDown={(event) => event.key === "Enter" && commit()}
          className="settings-input h-8 w-20 text-right font-mono text-[12.5px]"
        />
        <span className="font-mono text-[12px] text-text-subtle max-md:hidden">decisions</span>
      </span>
    </Setting>
  );
}

function RemoveConfirm({ view, onKeep, onRemoved }: { view: RouterView; onKeep: () => void; onRemoved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const text = removeText(`${view.provider!.label} · ${view.provider!.model.replace(/^.*\//, "")}`, view.rooms);
  const remove = async () => {
    setBusy(true);
    try {
      setRouterView(await routerApi.remove());
      routerChanged();
      onRemoved();
    } catch (error) {
      setProblem(error instanceof RouterFailure ? error.message : "Couldn't remove it. Try again.");
      setBusy(false);
    }
  };
  return (
    <div
      data-router-remove
      data-kin-trusted
      role="alertdialog"
      aria-label={text.title}
      className="settings-card rounded-[16px] p-4"
    >
      <div className="text-[14px] font-semibold">{text.title}</div>
      <p className="mt-1 text-[12.5px] text-text-subtle">{text.body}</p>
      {problem && (
        <p role="alert" className="mt-2 text-[12.5px] text-danger-text">
          {problem}
        </p>
      )}
      <div className="mt-3 flex justify-end gap-2">
        <Pill variant="soft" onClick={onKeep} disabled={busy} className="max-md:h-11">
          Keep it
        </Pill>
        <Pill variant="soft" onClick={() => void remove()} loading={busy} className="text-danger-text max-md:h-11">
          Remove
        </Pill>
      </div>
    </div>
  );
}

type Mode = { kind: "view" } | { kind: "add" } | { kind: "edit"; focusKey?: boolean } | { kind: "remove" };

export function RouterSection() {
  const { view, loaded } = useRouterView();
  const [mode, setMode] = useState<Mode>({ kind: "view" });
  const [busy, setBusy] = useState(false);
  const [tested, setTested] = useState<{ result: TestResult } | null>(null);
  const limit = useRef<HTMLInputElement>(null);

  const provider = view?.provider ?? null;
  // The card's own test: the saved provider with the saved key, two sample messages.
  const test = async () => {
    if (!provider || busy) return;
    setBusy(true);
    setTested(null);
    try {
      setTested({ result: await routerApi.test({ provider: draftOf(formOf(provider)) }) });
      routerChanged();
    } catch (error) {
      setTested({
        result: {
          ok: false,
          kind: "unreachable",
          title: "Kinbot couldn't do that",
          detail: error instanceof RouterFailure ? error.message : "Something went wrong.",
        },
      });
    } finally {
      setBusy(false);
    }
  };
  const fix = async (id: "try-now" | "raise-limit" | "paste-key") => {
    if (id === "paste-key") return setMode({ kind: "edit", focusKey: true });
    if (id === "raise-limit") {
      limit.current?.focus();
      limit.current?.select();
      return;
    }
    setBusy(true);
    try {
      setRouterView(await routerApi.resume());
    } catch {
      /* the card keeps what it showed */
    } finally {
      setBusy(false);
    }
  };

  const done = (next: RouterView) => {
    setRouterView(next);
    routerChanged();
    setTested(null);
    setMode({ kind: "view" });
  };

  if (!loaded) return <CardSkeleton label="Loading the room router" />;

  if (mode.kind === "add" || (mode.kind === "edit" && provider))
    return (
      <div data-setting="room-router.model" role="group" aria-label="Decision model" className="fade-up">
        <Group title={mode.kind === "add" ? "Add a decision model" : "Edit the decision model"}>
          <RouterForm
            saved={mode.kind === "edit" ? provider : null}
            focusKey={mode.kind === "edit" ? mode.focusKey : false}
            onSaved={done}
            onCancel={() => setMode({ kind: "view" })}
            onRemove={mode.kind === "edit" ? () => setMode({ kind: "remove" }) : undefined}
          />
        </Group>
      </div>
    );

  if (!provider || !view)
    return (
      <div data-setting="room-router.model" role="group" aria-label="Decision model">
        <FirstTime onAdd={() => setMode({ kind: "add" })} />
      </div>
    );

  return (
    <>
      <div data-setting="room-router.model" role="group" aria-label="Decision model">
        <Group title="Decision model">
          {mode.kind === "remove" ? (
            <RemoveConfirm
              view={view}
              onKeep={() => setMode({ kind: "edit" })}
              onRemoved={() => setMode({ kind: "view" })}
            />
          ) : (
            <div className="flex flex-col gap-2.5">
              <ProviderCard
                view={view}
                busy={busy}
                onTest={() => void test()}
                onEdit={() => setMode({ kind: "edit" })}
                onFix={(id) => void fix(id)}
              />
              {(busy || tested) && (
                <div aria-live="polite">
                  <TestNotice result={tested?.result ?? null} testing={busy && !tested} />
                </div>
              )}
            </div>
          )}
        </Group>
      </div>
      <Group title="Limits">
        <div className="settings-card overflow-hidden rounded-[16px]">
          <LimitRow view={view} inputRef={limit} />
        </div>
      </Group>
      <KeptNote />
    </>
  );
}
