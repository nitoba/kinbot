// The secret card (board 27 · Requests · Cards, "Senha ou chave"): the bot asks for a key or a password and Kinbot draws the
// field. Under the seal the words are Kinbot's (#234): the bot's reason is above the card, and the name it gave the key and the
// address it sends the person to are shown as data. What is typed never reaches React state: each input is uncontrolled and read from its node only when sent, then
// cleared. Once answered it is one receipt row that never holds the value, only that it was saved (or not).
import { t } from "../../lib/i18n";
import { useEffect, useId, useState } from "react";
import { ArrowUpRightIcon, EyeIcon, EyeOffIcon, GlobeIcon, KeyRoundIcon, LockIcon } from "../../icons";
import { botOfProject } from "../../lib/kinbot/access";
import { dataLine, helperBlock } from "../../lib/kinbot/helpers";
import { secretInputs, secretLink, secretStatus, type SecretInput } from "../../lib/runtimeRequests";
import type { Entry } from "../../lib/transcript";
import { answerSecret, useApp } from "../../store";
import { Pill } from "../ui";
import { Asked, SaidValue, useAsker } from "./HelperAsk";
import { OptionRow } from "./OptionRow";
import { Receipt } from "./Receipt";
import { ResponseError, ResponseHint, useRequestResponse } from "./requestResponse";
import { RequestSeal } from "./RequestSeal";
import { IconTile, InsetPanel, RichBody, RichCard, RichFooter, RichHeader, Settle } from "./RichCard";

type SecretProps = { entry: Extract<Entry, { kind: "secret" }>; threadId: string };
export function SecretCard(props: SecretProps) {
  const asker = useAsker(props.threadId);
  return (
    <Asked asker={asker} text={helperBlock(props.entry.item.reason, 600).trim()}>
      <SecretRequestCard key={`${props.threadId}:${props.entry.item.id}`} {...props} byHelper={asker.byHelper} />
    </Asked>
  );
}

/** A long host keeps its end: that is the part that says whose site it is. */
const shortHost = (host: string) => (host.length > 60 ? `…${host.slice(-60)}` : host);
/** Enough for any host, which always shows whole: only what follows it is cut. */
const ADDRESS_CAP = 300;

const toggle = (set: ReadonlySet<string>, key: string, on: boolean) => {
  const next = new Set(set);
  if (on) next.add(key);
  else next.delete(key);
  return next;
};

function SecretRequestCard({ entry, threadId, byHelper }: SecretProps & { byHelper: boolean }) {
  const { item } = entry;
  const bot = useApp((state) => botOfProject(state.bots, state.threads[threadId]?.projectId));
  const { multiple, inputs } = secretInputs(item);
  // Inputs stay uncontrolled so typed values never sit in React state (this Map holds the nodes, never their values).
  // Each ref callback is
  // stable while typing and clears its detached node before effects run when another client
  // resolves the request or the card unmounts.
  const [privateInputs] = useState(() => new Map<string, HTMLInputElement>());
  const [attachers] = useState(() => new Map<string, (element: HTMLInputElement | null) => void>());
  const attachPrivateInput = (key: string) => {
    let attach = attachers.get(key);
    if (!attach) {
      attach = (element) => {
        const previous = privateInputs.get(key);
        if (previous && previous !== element) previous.value = "";
        if (element) privateInputs.set(key, element);
        else privateInputs.delete(key);
      };
      attachers.set(key, attach);
    }
    return attach;
  };
  const [filled, setFilled] = useState<ReadonlySet<string>>(new Set());
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const status = secretStatus(item);
  const pending = status === "pending";
  const response = useRequestResponse(pending);
  const formId = useId();
  // Clear private input as soon as the authoritative card closes, including
  // cancellation by another client while a save is still in flight.
  const clearPrivateInput = () => {
    for (const element of privateInputs.values()) element.value = "";
    setFilled(new Set());
    setShown(new Set());
  };
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- the server's snapshot closes the card from outside: the private input is wiped as it goes
    if (!pending) clearPrivateInput();
    // oxlint-disable-next-line react-hooks/exhaustive-deps, react/exhaustive-effect-dependencies -- wiping is the same every render; only the card closing matters
  }, [pending]);
  const save = (answer: string | Record<string, string> | null) =>
    response.send(() => answerSecret(threadId, item.id, answer), clearPrivateInput);
  const submit = () => {
    if (!multiple) {
      const secret = privateInputs.get("")?.value;
      if (secret) void save(secret);
      return;
    }
    const values = Object.fromEntries(
      inputs.map((input) => [input.key, privateInputs.get(input.key)?.value.trim() ?? ""]),
    );
    if (Object.values(values).every(Boolean)) void save(values);
  };
  const canSave = inputs.every((input) => filled.has(input.key));
  const link = pending ? secretLink(item) : null;
  const name = dataLine(item.label);
  const field = (input: SecretInput, index: number) => {
    const label = multiple ? `${t("secret.field", { n: index + 1 })}: ${dataLine(input.label)}` : t("secret.value");
    const visible = !input.secret || shown.has(input.key);
    return (
      <div key={input.key} className="rich-field" data-secret-field="">
        {input.secret && <LockIcon size={16} aria-hidden="true" className="rich-field-icon" />}
        <input
          ref={attachPrivateInput(input.key)}
          type={visible ? "text" : "password"}
          autoComplete="off"
          spellCheck={false}
          disabled={response.disabled}
          onChange={(e) => {
            const has = multiple ? e.target.value.trim().length > 0 : e.target.value.length > 0;
            setFilled((set) => toggle(set, input.key, has));
          }}
          placeholder={t("secret.paste")}
          aria-label={label}
          className="outline-none"
        />
        {input.secret && (
          <button
            type="button"
            disabled={response.disabled}
            onClick={() => setShown((set) => toggle(set, input.key, !visible))}
            aria-label={t(visible ? "card.s.hide" : "card.s.show", { label })}
            className="rich-field-eye"
          >
            {visible ? <EyeOffIcon size={16} aria-hidden="true" /> : <EyeIcon size={16} aria-hidden="true" />}
          </button>
        )}
      </div>
    );
  };
  const who = byHelper
    ? bot
      ? t("approval.helperOf", { bot: bot.name })
      : t("approval.aHelper")
    : (bot?.name ?? t("approval.theBot"));
  const title = t(multiple ? "secret.titleMany" : "secret.title", { who });
  if (!pending) {
    const saved = status === "saved";
    return (
      <Settle stateKey="resolved">
        <Receipt
          data-kin-trusted=""
          aria-label={title}
          data-state="resolved"
          color={bot?.color}
          tone={saved ? "success" : "neutral"}
          icon={<KeyRoundIcon size={18} />}
          title={
            saved
              ? t("card.s.savedPrivate")
              : status === "declined"
                ? t("card.s.none")
                : status === "cancelled"
                  ? t("receipt.cancelled")
                  : status === "expired"
                    ? t("receipt.expired")
                    : t("receipt.unavailable")
          }
          subtitle={
            name ? (
              <>
                {t("secret.called")}: <SaidValue value={name} />
              </>
            ) : undefined
          }
        />
      </Settle>
    );
  }
  return (
    <Settle stateKey="pending">
      <RichCard data-kin-trusted="" data-state="pending" color={bot?.color} aria-label={title}>
        <RichHeader
          tile={
            <IconTile>
              <KeyRoundIcon size={20} />
            </IconTile>
          }
          title={title}
          subtitle={t("secret.kept")}
          aside={<RequestSeal />}
        />
        <RichBody>
          {name && (
            <InsetPanel label={t("secret.called")}>
              <pre>
                <SaidValue value={name} />
              </pre>
            </InsetPanel>
          )}
          {link && (
            <div className="flex min-w-0 flex-col gap-1">
              <OptionRow
                as="a"
                href={link.href}
                target="_blank"
                rel="noopener noreferrer"
                lead={<GlobeIcon size={15} />}
                title={t("card.s.open", { host: shortHost(link.host) })}
                description={t("secret.linkHint")}
                trailing={<ArrowUpRightIcon size={16} aria-hidden="true" />}
              />
              <div className="px-1 font-mono text-[11.5px] break-all text-faint">
                <SaidValue value={link.href} cap={ADDRESS_CAP} />
              </div>
            </div>
          )}
          <form
            id={formId}
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
            className="flex flex-col gap-3"
          >
            {multiple
              ? inputs.map((input, index) => (
                  <div key={input.key} className="flex min-w-0 flex-col">
                    <span aria-hidden="true" className="rich-field-label">
                      {t("secret.field", { n: index + 1 })} · <SaidValue value={input.label} />
                    </span>
                    {field(input, index)}
                  </div>
                ))
              : field(inputs[0], 0)}
          </form>
          <ResponseError pending={pending} state={response.state} />
        </RichBody>
        <RichFooter
          primaryFirst
          seal={<RequestSeal />}
          hint={
            response.state === "submitting" || response.state === "submitted" ? (
              <ResponseHint pending={pending} state={response.state} />
            ) : (
              <>
                <LockIcon size={14} aria-hidden="true" />
                {t("secret.hint")}
              </>
            )
          }
        >
          {/* The main answer first (it is the first stop for the keyboard); the footer draws it at the end of the row. */}
          <Pill
            type="submit"
            form={formId}
            className="rich-primary"
            disabled={!canSave || response.disabled}
            loading={response.state === "submitting"}
          >
            {t("card.s.save")}
          </Pill>
          <Pill variant="soft" className="rich-outline" disabled={response.disabled} onClick={() => void save(null)}>
            {t("approval.decline")}
          </Pill>
        </RichFooter>
      </RichCard>
    </Settle>
  );
}
