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
import { useApp } from "../../store";
import { Avatar } from "../Avatar";
import { BoneCard, Loading, Rows, Tile } from "./finish";
import { Group, Hero } from "./SettingsKit";
import { Setting } from "./SettingRows";
import { useFieldSave } from "./useFieldSave";
import { KeptNote, ProviderCard, TestNotice } from "./RouterParts";
import { RouterForm } from "./RouterForm";
import { t } from "../../lib/i18n";

function FirstTime({ onAdd }: { onAdd: () => void }) {
  const lines = [
    [KeyRoundIcon, t("router.line.key")],
    [GaugeIcon, t("router.line.fast")],
    [ShieldIcon, t("router.line.safe")],
  ] as const;
  return (
    <div data-router-first>
      <Hero
        tint="var(--bot)"
        art={<RoomArt />}
        title={
          <>
            {t("router.smarter")} <span className="font-normal text-muted">{t("router.optional")}</span>
          </>
        }
        below={
          <>
            <ul className="kin-router-lines">
              {lines.map(([Icon, text]) => (
                <li key={text}>
                  <Tile size={30}>
                    <Icon size={16} />
                  </Tile>
                  {text}
                </li>
              ))}
            </ul>
            <div className="px-6 pb-6 max-sm:px-[18px]">
              <Pill onClick={onAdd} className="max-md:h-11 max-md:w-full">
                <PlusIcon size={14} aria-hidden="true" /> {t("router.add")}
              </Pill>
            </div>
          </>
        }
      >
        {t("router.without")}
      </Hero>
    </div>
  );
}

/** A room deciding: your bots look up, and one of them steps forward. */
function RoomArt() {
  const bots = useApp((state) => state.bots);
  const shown = Object.values(bots)
    .filter((bot) => !bot.hidden)
    .slice(0, 3);
  if (!shown.length)
    return (
      <Tile size={56} tint="bot">
        <SplitIcon size={26} />
      </Tile>
    );
  return (
    <span aria-hidden="true" className="kin-room-art" style={{ "--n": shown.length } as React.CSSProperties}>
      {shown.map((bot, index) => (
        <span key={bot.slug} style={{ "--i": index } as React.CSSProperties}>
          <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={46} state="idle" />
        </span>
      ))}
    </span>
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
      setInvalid(t("router.between", { min: MIN_LIMIT, max: MAX_LIMIT }));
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
          aria-label={t("router.dailyLimit")}
          aria-invalid={!!invalid || undefined}
          value={draft}
          onChange={(event) => setDraft(event.target.value.replace(/[^0-9]/g, ""))}
          onBlur={commit}
          onKeyDown={(event) => event.key === "Enter" && commit()}
          className="settings-input w-24 text-right tabular-nums"
        />
        <span className="text-[13px] text-muted max-md:hidden">{t("router.decisions")}</span>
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
      setProblem(error instanceof RouterFailure ? error.message : t("router.removeFailed"));
      setBusy(false);
    }
  };
  return (
    <div
      data-router-remove
      data-kin-trusted
      role="alertdialog"
      aria-label={text.title}
      data-tone="danger"
      className="kf-card kin-swap p-4"
    >
      <div className="text-[15px] font-semibold">{text.title}</div>
      <p className="mt-1 text-[13px] leading-[19px] text-muted">{text.body}</p>
      {problem && (
        <p role="alert" className="mt-2 text-[12.5px] text-danger-text">
          {problem}
        </p>
      )}
      <div className="mt-3 flex justify-end gap-2">
        <Pill variant="soft" onClick={onKeep} disabled={busy} className="max-md:h-11">
          {t("router.keep")}
        </Pill>
        <Pill variant="danger" onClick={() => void remove()} loading={busy} className="max-md:h-11">
          {t("router.remove")}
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
          title: t("router.cantDo"),
          detail: error instanceof RouterFailure ? error.message : t("router.wentWrong"),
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

  if (!loaded)
    return (
      <Loading loading label={t("router.loading")} skeleton={<BoneCard height={118} meter={false} />}>
        {null}
      </Loading>
    );

  if (mode.kind === "add" || (mode.kind === "edit" && provider))
    return (
      <div data-setting="room-router.model" role="group" aria-label={t("router.model")} className="fade-up">
        <Group title={mode.kind === "add" ? t("router.add") : t("router.edit")}>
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
      <div data-setting="room-router.model" role="group" aria-label={t("router.model")}>
        <FirstTime onAdd={() => setMode({ kind: "add" })} />
      </div>
    );

  return (
    <>
      <div data-setting="room-router.model" role="group" aria-label={t("router.model")}>
        <Group title={t("router.model")}>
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
      <Group title={t("router.limits")}>
        <Rows>
          <LimitRow view={view} inputRef={limit} />
        </Rows>
      </Group>
      <KeptNote />
    </>
  );
}
