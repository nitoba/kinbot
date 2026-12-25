// Settings → Usage stats, and the one-time question that asks for them. Off until the user says yes.
import { useEffect, useState } from "react";
import { api, type TelemetryStatus } from "../lib/api";
import { toast, useApp } from "../store";
import { Group, Row } from "./SettingsParts";
import { Modal, Pill, Spinner, Switch } from "./ui";
import { PRODUCT_NAME } from "../../../shared/brand.mts";
import { fmt, t } from "../lib/i18n";
import { Checkbox } from "./kinbot/Checkbox"; // The app's checkbox, not the browser's
import { useStatsPromptMayOpen } from "../lib/kinbot/usageStatsPrompt"; // When the question may open

export const PRIVACY_URL = "https://github.com/nitoba/kinbot/blob/main/PRIVACY.md";
// The product name people see.
const summary = () => t("usageUi.summary", { product: PRODUCT_NAME });

// blockedText is exported for Settings › Usage stats (components/kinbot/SettingsSystem.tsx)
export function blockedText(blockedBy: TelemetryStatus["blockedBy"]) {
  return blockedBy === "DO_NOT_TRACK"
    ? t("stats.blocked.dnt", { product: PRODUCT_NAME })
    : t("stats.blocked.env", { product: PRODUCT_NAME }); // Product name
}

/** The exact JSON of the next ping, gathered on request. */
function NextPing() {
  const [state, setState] = useState<{ kind: "loading" } | { kind: "ready"; json: string } | { kind: "error" }>({
    kind: "loading",
  });
  useEffect(() => {
    let live = true;
    api
      .telemetryPreview()
      .then((value) => {
        if (live) setState({ kind: "ready", json: JSON.stringify(value, null, 2) });
      })
      .catch(() => {
        if (live) setState({ kind: "error" });
      });
    return () => {
      live = false;
    };
  }, []);
  if (state.kind === "loading")
    return (
      <div role="status" className="grid h-20 place-items-center">
        <Spinner />
      </div>
    );
  if (state.kind === "error")
    return (
      <p role="alert" className="text-[12.5px] text-danger">
        {t("usageUi.previewFailed")}
      </p>
    );
  return (
    <pre
      aria-label={t("usageUi.nextPing")}
      className="scroll-thin max-h-72 overflow-auto rounded-xl border border-line bg-app p-3 font-mono text-[11.5px] leading-[1.5]"
    >
      {state.json}
    </pre>
  );
}

export function UsageStatsPane() {
  const [status, setStatus] = useState<TelemetryStatus | null>(null);
  const [error, setError] = useState(false);
  const [showing, setShowing] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.telemetry().then(setStatus, () => setError(true));
  }, []);
  const act = async (change: () => Promise<TelemetryStatus>) => {
    setBusy(true);
    try {
      setStatus(await change());
      setShowing(false);
    } catch (e) {
      toast(e instanceof Error ? e.message : t("words.couldntSave"));
    } finally {
      setBusy(false);
    }
  };
  if (error)
    return (
      <p role="alert" className="text-[13px] text-danger">
        {t("usageUi.loadFailed")}
      </p>
    );
  if (!status)
    return (
      <div role="status" className="grid h-32 place-items-center">
        <Spinner />
      </div>
    );
  const lastSent = status.lastSentAt ? fmt.date(new Date(status.lastSentAt), "dateTime") : t("words.never");
  return (
    <>
      <p className="mb-4 text-[13px] text-muted">
        {t("usageUi.why")}{" "}
        <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
          {t("usageUi.collected")}
        </a>
      </p>
      <Group>
        <Row title={t("usageUi.share")} desc={status.blockedBy ? blockedText(status.blockedBy) : summary()}>
          <Switch
            checked={status.enabled}
            onChange={(on) => {
              if (!busy && !status.blockedBy) void act(() => api.setTelemetry(on));
            }}
            label={t("usageUi.share")}
          />
        </Row>
        <Row
          title={t("usageUi.lastSent")}
          desc={
            status.enabled && !status.endpoint
              ? t("usageUi.noCollector")
              : status.lastError && status.enabled
                ? t("usageUi.lastFailed")
                : undefined
          }
        >
          <span className="text-[13px] text-muted">{lastSent}</span>
        </Row>
        <Row title={t("usageUi.installId")} desc={<span className="font-mono">{status.installId}</span>}>
          <Pill variant="soft" disabled={busy} onClick={() => void act(api.resetTelemetryId)}>
            {t("words.reset")}
          </Pill>
        </Row>
      </Group>
      <Group title={t("usageUi.next")}>
        <div className="p-4">
          {showing ? (
            <NextPing />
          ) : (
            <Pill variant="soft" onClick={() => setShowing(true)}>
              {t("usageUi.see")}
            </Pill>
          )}
        </div>
      </Group>
    </>
  );
}

/** Asked once, for new installs and for installs updating from a version without stats. Closing it counts as no. */
export function UsageStatsPrompt() {
  const dialog = useApp((s) => s.dialog);
  const [open, setOpen] = useState(false);
  const [share, setShare] = useState(false);
  const [showing, setShowing] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let live = true;
    api
      .telemetry()
      .then((s) => {
        if (live && !s.asked && !s.blockedBy && s.endpoint) setOpen(true);
      }) /* No collector, nothing to ask */
      .catch(() => {
        /* Ask next time. */
      });
    return () => {
      live = false;
    };
  }, []);
  const calm = useStatsPromptMayOpen(); // Not over the first-run guide or the session that ended it (lib/kinbot/usageStatsPrompt.ts)
  if (!open || dialog || !calm) return null;
  const done = async (choice: boolean) => {
    if (saving) return;
    setSaving(true);
    try {
      await api.setTelemetry(choice);
      setOpen(false);
    } catch {
      toast(t("usageUi.choiceFailed"));
      setOpen(false);
    }
  };
  return (
    <Modal
      onClose={() => void done(false)}
      title={t("usageUi.ask")}
      className="w-[min(520px,calc(var(--screen-w)*0.94))]"
    >
      <div className="px-5 pb-5">
        <p className="text-[13.5px] text-muted">{summary()}</p>
        <p className="mt-2 text-[13px] text-muted">
          {t("usageUi.changeAnytime")}{" "}
          <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
            {t("usageUi.privacy")}
          </a>
        </p>
        <label className="mt-4 flex cursor-pointer items-center gap-2.5 text-[13.5px]">
          <Checkbox checked={share} onChange={(e) => setShare(e.target.checked)} />
          {t("usageUi.share")}
        </label>
        <div className="mt-4">
          {showing ? (
            <NextPing />
          ) : (
            <button
              type="button"
              className="text-[13px] text-muted underline underline-offset-2 hover:text-fg"
              onClick={() => setShowing(true)}
            >
              {t("usageUi.see")}
            </button>
          )}
        </div>
        <div className="mt-5 flex justify-end">
          <Pill disabled={saving} onClick={() => void done(share)}>
            {t("words.done")}
          </Pill>
        </div>
      </div>
    </Modal>
  );
}
