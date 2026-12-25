// Executor set up from the app (issue #82, part 1; "11 · Connectors · First time" and "· states"). Executor has no sign-in
// an app like Kinbot can start to get a token, so the card does the part it can: a button that opens the page where the
// token is made, a field to paste it, and Test & save, which asks Executor before anything is kept. The organization is
// read from the token when Executor says it; a self-hosted Executor adds its address. The token is never shown back.
import { clsx } from "clsx";
import { ExternalLinkIcon } from "../../icons";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "../../lib/i18n";
import {
  executorSetupApi,
  isSoftFailure,
  SetupFailure,
  type Backend,
  type ExecutorSettings,
  type SetupInput,
} from "../../lib/kinbot/connectors";
import { Pill } from "../ui";
import { Checking, Notice, Tile } from "./ConnectorParts";
import { Segmented } from "./Segmented";

const backends = () =>
  [
    { id: "cloud", label: t("connectors.executor.cloud") },
    { id: "self-hosted", label: t("connectors.setup.selfHosted") },
  ] as const;

const CLOUD_TOKENS = "https://app.executor.sh/account/tokens";

function Step({ n, children, aside }: { n: number; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 max-md:items-baseline">
      <span aria-hidden="true" className="w-3 shrink-0 text-[12px] text-text-subtle tabular-nums">
        {n}
      </span>
      <span className="min-w-0 flex-1 basis-[220px] max-sm:basis-[calc(100%-2rem)] text-[13px]">{children}</span>
      {aside}
    </div>
  );
}

const failureOf = (error: unknown): SetupFailure =>
  error instanceof SetupFailure
    ? error
    : new SetupFailure(t("connectors.setup.checkFailed.title"), t("connectors.setup.failed.text"), "failed");

/**
 * `current` is what is set up now, when the card replaces a token (it keeps the backend the person had). `onSaved` gets
 * what the gateway answered once Executor accepted the token and it was saved.
 */
export function ExecutorSetup({
  current,
  onSaved,
  onCancel,
}: {
  current?: ExecutorSettings | null;
  onSaved: (settings: ExecutorSettings, apps: number) => void;
  onCancel?: () => void;
}) {
  const [backend, setBackend] = useState<Backend>(current?.backend ?? "cloud");
  const [token, setToken] = useState("");
  const [url, setUrl] = useState(current?.backend === "self-hosted" ? (current.url ?? "") : "");
  const [organization, setOrganization] = useState("");
  const [detected, setDetected] = useState<string | null>(null);
  const [askOrganization, setAskOrganization] = useState(false);
  const [testing, setTesting] = useState(false);
  const [failure, setFailure] = useState<SetupFailure | null>(null);
  const alive = useRef(true);
  const detecting = useRef<AbortController | null>(null);
  const tokenField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      detecting.current?.abort();
    };
  }, []);

  const input = (): SetupInput => ({
    backend,
    token,
    ...(backend === "self-hosted" ? { url } : {}),
    ...(organization.trim() || detected ? { organization: organization.trim() || detected! } : {}),
  });
  const ready = token.trim().length > 0 && (backend === "cloud" || url.trim().length > 0);

  // When the token is in, Executor is asked who it is for, so the person doesn't have to say. Quietly: a token Executor
  // refuses is told at once, anything else waits for Test & save.
  // `latest` is what the field holds right now: a paste fires before React has re-rendered, so the `token` of this render is stale.
  const detect = async (latest: { token?: string; url?: string } = {}) => {
    detecting.current?.abort();
    const asked = { token: latest.token ?? token, url: latest.url ?? url };
    if (!asked.token.trim() || (backend === "self-hosted" && !asked.url.trim()) || testing) return;
    const request = new AbortController();
    detecting.current = request;
    try {
      const found = await executorSetupApi.detect(
        { backend, token: asked.token, ...(backend === "self-hosted" ? { url: asked.url } : {}) },
        request.signal,
      );
      if (!alive.current || request.signal.aborted) return;
      setDetected(found);
      if (found) setAskOrganization(false);
    } catch (error) {
      if (!alive.current || request.signal.aborted) return;
      const known = failureOf(error);
      if (!isSoftFailure(known)) setFailure(known);
      // Executor named an organization Kinbot can't use: say so, and ask for the name.
      if (known.code === "needs-organization") setAskOrganization(true);
    }
  };

  const edit = (change: () => void) => {
    change();
    setFailure(null);
  };

  const save = async () => {
    if (!ready || testing) return;
    detecting.current?.abort();
    setTesting(true);
    setFailure(null);
    try {
      const saved = await executorSetupApi.save(input());
      if (alive.current) onSaved(saved.settings, saved.apps);
    } catch (error) {
      if (!alive.current) return;
      const known = failureOf(error);
      setFailure(known);
      if (known.code === "needs-organization" || known.code === "wrong-org") setAskOrganization(true);
    } finally {
      if (alive.current) setTesting(false);
    }
  };

  const fieldClass = "settings-input h-9 min-w-0 flex-1 basis-[220px] font-mono text-[12.5px]";
  const tokenInput = (
    <input
      ref={tokenField}
      type="password"
      name="executor-token"
      aria-label={t("connectors.setup.tokenLabel")}
      autoComplete="off"
      spellCheck={false}
      autoCapitalize="off"
      data-1p-ignore
      data-lpignore="true"
      disabled={testing}
      value={token}
      placeholder={t("connectors.setup.tokenPlaceholder")}
      onChange={(event) =>
        edit(() => {
          setToken(event.target.value);
          setDetected(null);
        })
      }
      onPaste={(event) => void detect({ token: event.clipboardData.getData("text") })}
      onBlur={(event) => void detect({ token: event.currentTarget.value })}
      onKeyDown={(event) => event.key === "Enter" && void save()}
      className={clsx(fieldClass, failure && !isSoftFailure(failure) && "border-danger-text!")} // i18n-ok
    />
  );
  const saveButton = (
    <Pill loading={testing} disabled={!ready} onClick={() => void save()} className="max-md:h-11">
      {testing ? t("connectors.checking") : t("connectors.setup.save")}
    </Pill>
  );

  return (
    <div data-executor-setup className="flex flex-col gap-4 px-4 py-4 sm:px-5">
      <div className="flex items-center gap-3">
        <Tile>E</Tile>
        <div className="min-w-0">
          <div className="text-[15px] font-semibold">
            {current?.hasToken ? t("connectors.setup.replaceTitle") : t("connectors.setup.title")}
          </div>
          <div className="text-[12.5px] text-text-subtle">{t("connectors.setup.lead")}</div>
        </div>
      </div>

      <Segmented
        label={t("connectors.setup.where")}
        items={backends()}
        value={backend}
        onChange={(next) =>
          edit(() => {
            setBackend(next);
            setDetected(null);
            setAskOrganization(false);
          })
        }
        className="w-fit max-sm:w-full"
      />

      {backend === "cloud" ? (
        <>
          <Step
            n={1}
            aside={
              <Pill
                variant="soft"
                onClick={() => window.open(current?.tokensUrl ?? CLOUD_TOKENS, "_blank", "noopener,noreferrer")}
                className="max-md:h-11"
              >
                <ExternalLinkIcon size={13} aria-hidden="true" /> {t("connectors.setup.createToken")}
              </Pill>
            }
          >
            {t("connectors.setup.step.create")}
          </Step>
          <Step n={2}>{t("connectors.setup.step.paste")}</Step>
        </>
      ) : (
        <>
          <Step n={1}>{t("connectors.setup.step.address")}</Step>
          <div className="pl-6">
            <input
              type="url"
              aria-label={t("connectors.setup.addressLabel")}
              autoComplete="off"
              spellCheck={false}
              disabled={testing}
              value={url}
              placeholder="https://executor.home.lan" // i18n-ok
              onChange={(event) =>
                edit(() => {
                  setUrl(event.target.value);
                  setDetected(null);
                })
              }
              onBlur={(event) => void detect({ url: event.currentTarget.value })}
              className="settings-input h-9 w-full font-mono text-[12.5px]"
            />
          </div>
          <Step n={2}>{t("connectors.setup.step.pasteSelf")}</Step>
        </>
      )}
      <div className="flex flex-wrap items-center gap-2 pl-6">
        {tokenInput}
        {saveButton}
        {onCancel && (
          <Pill variant="ghost" onClick={onCancel} disabled={testing} className="max-md:h-11">
            {t("connectors.cancel")}
          </Pill>
        )}
      </div>

      {(askOrganization || backend === "self-hosted") && (
        <div className="flex flex-wrap items-center gap-2 pl-6">
          <label htmlFor="executor-organization" className="text-[12.5px] text-text-subtle">
            {backend === "self-hosted" ? t("connectors.setup.orgSelfHosted") : t("connectors.setup.org")}
          </label>
          <input
            id="executor-organization"
            autoComplete="off"
            spellCheck={false}
            disabled={testing}
            value={organization}
            placeholder={detected ?? "acme-home"}
            onChange={(event) => edit(() => setOrganization(event.target.value))}
            onKeyDown={(event) => event.key === "Enter" && void save()}
            className="settings-input h-9 w-48 font-mono text-[12.5px]"
          />
        </div>
      )}

      <div aria-live="polite" className="pl-6">
        {testing ? (
          <Checking>{t("connectors.setup.checking")}</Checking>
        ) : failure ? (
          <Notice tone={isSoftFailure(failure) ? "warn" : "bad"} title={failure.title}>
            {failure.message}
          </Notice>
        ) : detected ? (
          <p key={detected} className="kin-swap text-[12.5px] text-text-subtle">
            {t("connectors.setup.detected", { name: detected })}
          </p>
        ) : (
          <p className="text-[12.5px] text-text-subtle">
            {backend === "cloud" ? t("connectors.setup.hint.cloud") : t("connectors.setup.hint.selfHosted")}
          </p>
        )}
      </div>
    </div>
  );
}
