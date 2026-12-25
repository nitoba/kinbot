// (#125) Add or edit the decision model (`16 · Router` boards: Built in, Custom, On this computer). The form
// shows exactly what will be sent, tests with two fixed sample messages, and saves only what passed. The key is typed here
// and never read back: editing leaves it blank to keep the one that is saved.
import { clsx } from "clsx";
import { InfoIcon, ShieldAlertIcon } from "../../icons";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  PROTOCOL_LABELS,
  TABS,
  VENDOR_LIST,
  blankForm,
  formOf,
  formReady,
  inputOf,
  keysLink,
  keyStillApplies,
  pickProtocol,
  pickVendor,
  previewOf,
  routerApi,
  RouterFailure,
  type FormState,
  type Protocol,
  type ProviderView,
  type RouterView,
  type Tab,
  type TestResult,
} from "../../lib/kinbot/router";
import { Pill } from "../ui";
import { Card } from "./finish";
import { useThumb } from "./finish/useThumb";
import { Segmented as Choice } from "./SettingsKit";
import { TestNotice } from "./RouterParts";
import { t } from "../../lib/i18n";

const PROTOCOLS = (Object.keys(PROTOCOL_LABELS) as Protocol[]).map((id) => [id, PROTOCOL_LABELS[id]] as const);

function Label({ htmlFor, children }: { htmlFor?: string; children: ReactNode }) {
  return (
    <label htmlFor={htmlFor} className="mb-2 block text-[13px] leading-[18px] font-medium">
      {children}
    </label>
  );
}

/** The three ways to add a decision model: a tablist with the way and, under it, how much it asks of the person. */
function Tabs({ value, onChange }: { value: Tab; onChange: (tab: Tab) => void }) {
  const row = useRef<HTMLDivElement>(null);
  const thumb = useThumb(row, value, TABS.length);
  return (
    <div
      ref={row}
      role="tablist"
      aria-label={t("routerForm.kind")}
      className="kf-seg grid! grid-cols-[repeat(auto-fit,minmax(112px,1fr))]"
    >
      {thumb && <span aria-hidden="true" className="kf-seg-thumb" style={thumb} />}
      {TABS.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          data-id={tab.id}
          aria-selected={value === tab.id}
          onClick={() => onChange(tab.id)}
          className="kf-seg-item h-[52px]! max-sm:h-11! flex-col gap-0! px-2"
        >
          <span>{tab.label}</span>
          <span className="text-[11.5px] font-normal text-muted max-sm:hidden">{tab.hint}</span>
        </button>
      ))}
    </div>
  );
}

function BuiltIn({ form, set }: { form: FormState; set: (next: FormState) => void }) {
  const chosen = VENDOR_LIST.find((vendor) => vendor.id === form.vendor)!;
  return (
    <>
      <div role="radiogroup" aria-label={t("words.provider")} className="grid grid-cols-2 gap-2 md:grid-cols-4">
        {VENDOR_LIST.map((vendor) => (
          <Card
            key={vendor.id}
            role="radio"
            aria-checked={form.vendor === vendor.id}
            selected={form.vendor === vendor.id}
            data-vendor={vendor.id}
            onClick={() => set(pickVendor(form, vendor.id))}
            className="flex min-h-[64px] flex-col justify-center rounded-[14px]! px-3.5 py-2"
          >
            <span className="text-[13.5px] font-medium">{vendor.label}</span>
            <span className="truncate text-[12px] text-muted">{vendor.tagline}</span>
          </Card>
        ))}
      </div>
      <div>
        <Label>{t("words.model")}</Label>
        <div role="radiogroup" aria-label={t("words.model")} className="flex flex-wrap gap-1.5">
          {chosen.models.map((model) => (
            <button
              key={model}
              type="button"
              role="radio"
              aria-checked={form.model === model}
              onClick={() => set({ ...form, model })}
              className={clsx(
                "h-9 rounded-[10px] border px-3 font-mono text-[12px] transition-colors max-md:h-11",
                form.model === model
                  ? "border-bot bg-bot-bg text-fg"
                  : "border-line bg-fill-1 text-muted hover:border-line-strong hover:text-fg",
              )}
            >
              {model}
            </button>
          ))}
        </div>
      </div>
    </>
  );
}

function Custom({
  form,
  set,
  address,
}: {
  form: FormState;
  set: (next: FormState) => void;
  address: React.Ref<HTMLInputElement>;
}) {
  return (
    <>
      <div>
        <Label htmlFor="router-address">{t("words.address")}</Label>
        <input
          id="router-address"
          ref={address}
          type="url"
          autoComplete="off"
          spellCheck={false}
          placeholder="https://decide.mycompany.dev/v1/systemone" // i18n-ok
          value={form.url}
          onChange={(event) => set({ ...form, url: event.target.value })}
          className="settings-input w-full font-mono text-[12.5px]"
        />
      </div>
      <Speaks form={form} set={set} />
    </>
  );
}

function Speaks({ form, set }: { form: FormState; set: (next: FormState) => void }) {
  return (
    <>
      <div>
        <Label>{t("routerForm.speaks")}</Label>
        <Choice
          label={t("routerForm.speaks")}
          value={form.protocol}
          options={PROTOCOLS}
          onChange={(protocol) => set(pickProtocol(form, protocol))}
        />
      </div>
      <div>
        <Label htmlFor="router-model">
          {t("routerForm.modelOptional", { hint: form.protocol === "chat-json" ? "" : t("routerForm.optional") })}
        </Label>
        <input
          id="router-model"
          autoComplete="off"
          spellCheck={false}
          placeholder={form.protocol === "chat-json" ? t("routerForm.modelName") : t("routerForm.leaveIt")}
          value={form.model}
          onChange={(event) => set({ ...form, model: event.target.value })}
          className="settings-input w-full font-mono text-[12.5px]"
        />
      </div>
    </>
  );
}

function KeyPlace({ form, set }: { form: FormState; set: (next: FormState) => void }) {
  return (
    <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
      <div>
        <Label>{t("routerForm.keyGoes")}</Label>
        <Choice
          label={t("routerForm.keyGoes")}
          value={form.where}
          options={
            [
              ["header", t("routerForm.header")],
              ["query", t("routerForm.query")],
            ] as const
          }
          onChange={(where) => set({ ...form, where, name: where === "query" ? "key" : "authorization" })}
        />
      </div>
      <div className="min-w-[140px] flex-1 basis-[160px]">
        <Label htmlFor="router-key-name">{t("words.name")}</Label>
        <input
          id="router-key-name"
          autoComplete="off"
          spellCheck={false}
          value={form.name}
          onChange={(event) => set({ ...form, name: event.target.value })}
          className="settings-input w-full font-mono text-[12.5px]"
        />
      </div>
      {form.where === "header" && (
        <div>
          <Label>{t("routerForm.writtenAs")}</Label>
          <Choice
            label={t("routerForm.writtenAs")}
            value={form.scheme}
            options={
              [
                ["Bearer", t("routerForm.bearer")],
                ["raw", t("routerForm.justKey")],
                ["prefix", t("routerForm.prefix")],
              ] as const
            }
            onChange={(scheme) => set({ ...form, scheme })}
          />
        </div>
      )}
      {form.where === "header" && form.scheme === "prefix" && (
        <div className="min-w-[120px] basis-[140px]">
          <Label htmlFor="router-prefix">{t("routerForm.wordBefore")}</Label>
          <input
            id="router-prefix"
            autoComplete="off"
            spellCheck={false}
            placeholder="Api-Key" // i18n-ok
            value={form.prefix}
            onChange={(event) => set({ ...form, prefix: event.target.value })}
            className="settings-input w-full font-mono text-[12.5px]"
          />
        </div>
      )}
    </div>
  );
}

const failureOf = (error: unknown): TestResult => ({
  ok: false,
  kind: "unreachable",
  title: t("routerForm.couldnt"),
  detail: error instanceof RouterFailure ? error.message : t("words.somethingRetry"),
});

export function RouterForm({
  saved,
  focusKey,
  onSaved,
  onCancel,
  onRemove,
}: {
  /** The saved provider being edited; null when adding the first one. */
  saved: ProviderView | null;
  /** The card's "Paste key": land on the key field. */
  focusKey?: boolean;
  onSaved: (view: RouterView) => void;
  onCancel: () => void;
  /** Edit only: Remove goes through the page's confirmation. */
  onRemove?: () => void;
}) {
  const [form, setForm] = useState<FormState>(() => (saved ? formOf(saved) : blankForm()));
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);
  const key = useRef<HTMLInputElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (focusKey) key.current?.focus();
  }, [focusKey]);

  // The saved key stands in for a blank field only where it was meant to go: another host, scheme or place asks for it again.
  const hasSavedKey = keyStillApplies(saved, form);
  const ready = formReady(form, hasSavedKey);
  /** Any edit makes the last result stale. */
  const set = (next: FormState) => {
    setForm(next);
    setResult(null);
  };
  const changeTab = (tab: Tab) => set({ ...blankForm(tab), key: "" });

  const test = async () => {
    if (!ready || testing || saving) return;
    setTesting(true);
    setResult(null);
    try {
      const outcome = await routerApi.test(inputOf(form));
      if (alive.current) setResult(outcome);
    } catch (error) {
      if (alive.current) setResult(failureOf(error));
    } finally {
      if (alive.current) setTesting(false);
    }
  };

  const save = async () => {
    if (!ready || testing || saving) return;
    setSaving(true);
    setResult(null);
    try {
      const answer = await routerApi.save(inputOf(form));
      if (!alive.current) return;
      if (answer.saved) onSaved(answer.router);
      else setResult(answer.result);
    } catch (error) {
      if (alive.current) setResult(failureOf(error));
    } finally {
      if (alive.current) setSaving(false);
    }
  };

  const link = result && !result.ok && result.kind === "auth" ? keysLink(form) : null;
  const action = link ? (
    <div>
      <Pill
        variant="soft"
        onClick={() => window.open(link.url, "_blank", "noopener,noreferrer")}
        className="max-md:h-11"
      >
        {link.label}
      </Pill>
    </div>
  ) : result && !result.ok && result.kind === "redirect" ? (
    <div>
      <Pill variant="soft" onClick={() => address.current?.focus()} className="max-md:h-11">
        {t("routerForm.editAddress")}
      </Pill>
    </div>
  ) : undefined;

  return (
    <div data-router-form data-kin-trusted className="kf-card flex flex-col gap-5 p-5">
      <Tabs value={form.tab} onChange={changeTab} />
      {form.tab === "builtin" && <BuiltIn form={form} set={set} />}
      {form.tab === "custom" && <Custom form={form} set={set} address={address} />}
      {form.tab === "local" && (
        <>
          <p className="kf-inset flex items-center gap-2.5 text-[12.5px] text-muted">
            <InfoIcon size={14} aria-hidden="true" className="shrink-0" />
            {t("routerForm.localHint")}
          </p>
          <div>
            <Label htmlFor="router-address">{t("words.address")}</Label>
            <input
              id="router-address"
              ref={address}
              type="url"
              autoComplete="off"
              spellCheck={false}
              value={form.url}
              onChange={(event) => set({ ...form, url: event.target.value })}
              className="settings-input w-full font-mono text-[12.5px]"
            />
          </div>
          <Speaks form={form} set={set} />
        </>
      )}
      {form.tab !== "local" && (
        <div>
          <Label htmlFor="router-key">{t("words.apiKey")}</Label>
          <input
            id="router-key"
            ref={key}
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={
              hasSavedKey
                ? t("routerForm.replaceKey", { hint: saved?.keyHint ?? t("words.saved") })
                : saved?.hasKey
                  ? t("routerForm.keyMoved")
                  : t("routerForm.pasteKey")
            }
            value={form.key}
            onChange={(event) => set({ ...form, key: event.target.value })}
            className="settings-input w-full font-mono text-[12.5px]"
          />
        </div>
      )}
      {form.tab === "custom" && <KeyPlace form={form} set={set} />}
      <pre
        data-router-preview
        aria-label={t("routerForm.willSend")}
        className="kf-inset m-0 overflow-x-auto font-mono text-[12px] leading-[18px] whitespace-pre-wrap break-all"
      >
        <span className="mb-1 block font-sans text-[12px] text-muted">{t("routerForm.willSend")}</span>
        {previewOf(form, saved).join("\n")}
      </pre>
      {form.tab === "custom" && form.where === "query" && (
        <p className="flex items-center gap-2 text-[12px] text-muted">
          <ShieldAlertIcon size={13} aria-hidden="true" className="shrink-0" />
          {t("routerForm.keyInUrl")}
        </p>
      )}
      <div aria-live="polite">
        <TestNotice result={result} testing={testing || saving} action={action} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Pill
          variant="soft"
          disabled={!ready || saving}
          loading={testing}
          onClick={() => void test()}
          className="max-md:h-11"
        >
          {result || saved ? t("routerForm.testAgain") : t("words.test")}
        </Pill>
        {onRemove && (
          <Pill
            variant="ghost"
            disabled={saving || testing}
            onClick={onRemove}
            className="text-danger-text max-md:h-11"
          >
            {t("words.remove")}
          </Pill>
        )}
        <span className="ml-auto flex items-center gap-2">
          <Pill variant="soft" onClick={onCancel} disabled={saving} className="max-md:h-11">
            {t("words.cancel")}
          </Pill>
          <Pill disabled={!ready || testing} loading={saving} onClick={() => void save()} className="max-md:h-11">
            {t("words.save")}
          </Pill>
        </span>
      </div>
    </div>
  );
}
