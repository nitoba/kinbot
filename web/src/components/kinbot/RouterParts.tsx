// (#125) The small pieces of Settings › Room router: what a test says in words, the provider's card with its state,
// and the sentence that says what is stored. The words come from `lib/kinbot/router.ts`; this only draws them.
import { clsx } from "clsx";
import { CheckIcon, LockIcon, SplitIcon } from "../../icons";
import type { ReactNode } from "react";
import { cardLine, cardState, cardTitle, type RouterView, type TestResult } from "../../lib/kinbot/router";
import { Pill } from "../ui";
import { Checking, Notice } from "./ConnectorParts";
import { t } from "../../lib/i18n";

const BAD = new Set(["auth", "credits", "redirect", "rejected"]);

/** One test's result: green with what it proved, red for what the person gave, amber for what isn't answering. */
export function TestNotice({
  result,
  testing,
  action,
}: {
  result: TestResult | null;
  testing: boolean;
  /** A way to fix it from the notice: the provider's keys page, or the address field. */
  action?: ReactNode;
}) {
  if (testing) return <Checking>{t("routerParts.testing")}</Checking>;
  if (!result) return null;
  if (result.ok)
    return (
      <Notice tone="good" title={t("routerParts.works")}>
        {t("routerParts.result", { summary: result.summary, ms: result.ms })}
      </Notice>
    );
  return (
    <div data-test-result={result.kind} className="flex flex-col gap-2">
      <Notice tone={BAD.has(result.kind) ? "bad" : "warn"} title={result.title}>
        {result.detail}
      </Notice>
      {action}
    </div>
  );
}

/** The provider card: its tile, its name and line, the state it is in and the buttons that go with it. */
export function ProviderCard({
  view,
  busy,
  onTest,
  onEdit,
  onFix,
}: {
  view: RouterView;
  busy: boolean;
  onTest: () => void;
  onEdit: () => void;
  onFix: (id: "try-now" | "raise-limit" | "paste-key") => void;
}) {
  const provider = view.provider!;
  const state = cardState(view);
  const stopped = state.tone !== "good";
  return (
    <div
      data-router-card
      data-state={view.status}
      className="settings-card flex flex-wrap items-center gap-x-3 gap-y-3 rounded-[16px] px-4 py-3.5"
    >
      <span
        aria-hidden="true"
        className="grid size-9 shrink-0 place-items-center rounded-[10px] bg-fill-2 text-text-subtle"
      >
        <SplitIcon size={16} />
      </span>
      <div className="min-w-0 flex-1 basis-[240px]">
        <div className="truncate text-[14px] font-semibold">{cardTitle(provider)}</div>
        <div
          className={clsx(
            "truncate font-mono text-[12px] text-text-subtle",
            !(stopped && state.count) && "max-md:hidden",
          )}
        >
          {stopped && state.count ? state.count : cardLine(provider)}
        </div>
        {/* On a phone the state is a line under the name, as the phone board draws it. */}
        <div
          data-status-line
          className={clsx(
            "mt-0.5 text-[12.5px] md:hidden",
            state.tone === "good" ? "text-success-text" : "text-text-subtle",
          )}
        >
          {state.pill}
        </div>
      </div>
      <span
        key={state.pill}
        data-status-tone={state.tone}
        className={clsx(
          "kin-swap inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium max-md:hidden",
          state.tone === "good" && "bg-success-bg text-success-text",
          state.tone === "warn" && "bg-warn-bg text-warn-text",
          state.tone === "bad" && "bg-danger-bg text-danger-text",
          state.tone === "quiet" && "bg-fill-2 text-text-subtle",
        )}
      >
        {state.tone === "good" && <CheckIcon size={12} aria-hidden="true" className="kin-count" />}
        {state.pill}
      </span>
      {state.note && (
        <p data-card-note className="basis-full pl-12 text-[12.5px] leading-[18px] text-text-subtle max-md:pl-0">
          {state.note}
        </p>
      )}
      <div className="flex shrink-0 gap-2 max-md:w-full max-md:[&>*]:flex-1">
        {state.fix ? (
          <Pill
            variant={state.fix.id === "paste-key" ? "primary" : "soft"}
            disabled={busy}
            onClick={() => onFix(state.fix!.id)}
            className="max-md:h-11"
          >
            {state.fix.label}
          </Pill>
        ) : (
          <>
            <Pill variant="soft" disabled={busy} onClick={onTest} className="max-md:h-11">
              {t("words.test")}
            </Pill>
            <Pill variant="soft" disabled={busy} onClick={onEdit} className="max-md:h-11">
              {t("words.edit")}
            </Pill>
          </>
        )}
      </div>
    </div>
  );
}

/** Under the page: where the key lives and what the router reads. On a phone too: what is sent is not something to hide. */
export function KeptNote() {
  return (
    <p
      data-router-note
      className="flex items-start gap-2.5 rounded-xl bg-fill-1 px-3.5 py-2.5 text-[12px] leading-[18px] text-text-subtle"
    >
      <LockIcon size={13} aria-hidden="true" className="mt-[3px] shrink-0" />
      {t("routerParts.keyKept")}
    </p>
  );
}
