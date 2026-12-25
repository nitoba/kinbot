// Choosing where bots go on (#423): "Claude's reserve" from Settings, or one bot's own. A full page on a phone, a dialog on a
// computer. What the owner has to know is said before the button: who else gets the conversations, and what it may cost.
import { useState } from "react";
import {
  type BotReserve,
  type PlanProvider,
  type ReserveAt,
  type ReserveChoice,
  type ReserveSettings,
  type Covered,
} from "../../../../shared/reserve.mts";
import type { ModelSelection } from "../../../../shared/model.mts";
import { sameModel } from "../../../../shared/model.mts";
import { currencyOf, type Money } from "../../../../shared/plan-usage.mts";
import { CoinsIcon, CpuIcon, GlobeIcon, PlusIcon } from "../../icons";
import { getLocale, t } from "../../lib/i18n";
import { refusal, saveReserve, type AskedChoice } from "../../lib/kinbot/reserve";
import { candidatesFor, describe, money, otherCompany, planName, type Candidate } from "../../lib/kinbot/reserveModel";
import { useProviders } from "../../lib/kinbot/providers";
import { pickable } from "../../lib/kinbot/providersModel";
import { useApp } from "../../store";
import { Modal, Pill } from "../ui";
import { Card, Tile } from "./finish";
import { ModalFooter } from "./ModalFooter";
import { ModelSheet } from "./ModelSheet";
import { AtChoices } from "./ReserveParts";

const DEFAULT_LIMIT = 50;
const HUES: Record<string, string> = { claudeAgent: "#e8824a", codex: "#4a9eea" };

export function Choice({
  name,
  line,
  tone,
  icon,
  tint,
  checked,
  disabled,
  onPick,
}: {
  name: string;
  line: string;
  tone?: "warn";
  icon: React.ReactNode;
  tint?: string;
  checked: boolean;
  disabled?: boolean;
  onPick: () => void;
}) {
  return (
    <Card
      as="button"
      type="button"
      role="radio"
      aria-checked={checked}
      disabled={disabled}
      tint={checked ? "var(--rsv-pick)" : undefined}
      selected={checked}
      press
      className="rsv-choice"
      onClick={onPick}
    >
      <Tile size={42} tint={tint}>
        {icon}
      </Tile>
      <span className="rsv-choice-copy">
        <span className="rsv-choice-name">{name}</span>
        <span className="rsv-choice-line" data-tone={tone}>
          {line}
        </span>
      </span>
      <span className="rsv-dot" aria-hidden="true" />
    </Card>
  );
}

/** The limit a month an account paid by use asks for: shown, and changed in place. */
function Limit({
  name,
  limit,
  helpers,
  onChange,
}: {
  name: string;
  limit: Money;
  /** Its helpers' spending is only known when an answer ends. */
  helpers: boolean;
  onChange: (limit: Money | null) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const typed = (text: string) => {
    setDraft(text);
    const amount = Number(text.replace(/\./gu, getLocale() === "pt-BR" ? "" : ".").replace(",", "."));
    onChange(Number.isFinite(amount) && amount > 0 ? { ...limit, amount: Math.round(amount * 100) / 100 } : null);
  };
  return (
    <Card tone="warn" pad className="rsv-paid" data-reserve-state="paid">
      <Tile size={44} tint="warn">
        <CoinsIcon size={20} />
      </Tile>
      <p className="rsv-state-title">{t("reserve.paid.title", { model: name })}</p>
      <p className="rsv-state-text">{t("reserve.paid.text", { limit: money(limit) })}</p>
      {helpers && <p className="rsv-state-text">{t("reserve.paid.helpers")}</p>}
      {draft === null ? (
        <Pill variant="soft" className="rsv-paid-change" onClick={() => setDraft(String(limit.amount))}>
          {t("reserve.paid.change")}
        </Pill>
      ) : (
        <label className="kin-money rsv-paid-field">
          <span aria-hidden="true">{limit.currency === "BRL" ? "R$" : "US$"}</span>
          <input
            autoFocus
            inputMode="decimal"
            autoComplete="off"
            aria-label={t("reserve.paid.field")}
            value={draft}
            onChange={(event) => typed(event.target.value)}
          />
        </label>
      )}
    </Card>
  );
}

export function ReservePick({
  target,
  settings,
  plans,
  covered,
  onClose,
}: {
  /** A plan, or a bot (with the account it runs on). */
  target:
    | { plan: PlanProvider; model: ModelSelection | null }
    | { bot: { slug: string; name: string }; from: PlanProvider | undefined; model: ModelSelection | null };
  settings: ReserveSettings;
  plans: readonly PlanProvider[];
  covered: Covered;
  onClose: () => void;
}) {
  const from = "plan" in target ? target.plan : target.from;
  const own = "bot" in target ? settings.bots[target.bot.slug] : undefined;
  const saved: ReserveChoice | null =
    "plan" in target ? (settings.plans[target.plan.instanceId] ?? null) : own?.mode === "own" ? own.choice : null;
  const [picked, setPicked] = useState<ReserveChoice | null>(saved);
  const [at, setAt] = useState<ReserveAt>(settings.at);
  const [limit, setLimit] = useState<Money | null>(
    saved?.limit ?? { amount: DEFAULT_LIMIT, currency: currencyOf("percent", getLocale()) },
  );
  const [shownLimit, setShownLimit] = useState<Money>(limit!);
  const [more, setMore] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const providers = useApp((state) => state.providers);
  const states = useProviders((state) => state.list);

  const listed = candidatesFor(from, saved, plans, covered, target.model);
  const extra = picked && !listed.some((entry) => sameModel(entry.choice.model, picked.model));
  const candidates: Candidate[] = extra ? [describe(picked, from, plans, covered), ...listed] : listed;
  const current = candidates.find((entry) => picked && sameModel(entry.choice.model, picked.model)) ?? null;
  const company = picked && otherCompany(from, picked, plans);
  const plan = planName(from, from?.instanceId ?? "");
  const title =
    "plan" in target ? t("reserve.pick.title", { plan }) : t("reserve.pick.botTitle", { bot: target.bot.name });

  const save = async (choice: AskedChoice | null) => {
    setSaving(true);
    setProblem(null);
    try {
      if ("plan" in target)
        await saveReserve({
          at,
          plans: { [target.plan.instanceId]: choice },
          // The first reserve turns the switch on: choosing one is asking for it.
          ...(choice && !Object.keys(settings.plans).length ? { on: true } : {}),
        });
      else {
        const rule: BotReserve | null = choice && { mode: "own", choice };
        await saveReserve({ bots: { [target.bot.slug]: rule } });
      }
      onClose();
    } catch (error) {
      setProblem(
        refusal(error) === "no-price"
          ? t("reserve.paid.noPrice", { model: current?.name ?? "" })
          : error instanceof Error && refusal(error)
            ? error.message
            : t("reserve.refused"),
      );
      setSaving(false);
    }
  };
  const use = () => {
    if (!picked) return;
    void save({
      model: picked.model,
      ...(current?.paid && limit ? { limit } : {}),
      ...(company ? { acceptsCompany: company } : {}),
    });
  };
  const label = saving
    ? t("reserve.pick.saving")
    : current?.paid
      ? t("reserve.paid.accept", { limit: money(limit ?? shownLimit) })
      : current
        ? t("reserve.pick.use", { model: current.name })
        : t("reserve.choose");

  return (
    <>
      <Modal onClose={onClose} title={title} className="rsv-sheet w-full sm:w-[520px]">
        <div className="rsv-body">
          <p className="rsv-intro">
            {"plan" in target
              ? t("reserve.pick.intro", { plan })
              : t("reserve.pick.botIntro", { bot: target.bot.name })}
          </p>
          <h3 className="rsv-label">{t("reserve.pick.goOn")}</h3>
          <div role="radiogroup" aria-label={t("reserve.pick.goOn")} className="rsv-choices">
            {candidates.map((entry) => (
              <Choice
                key={`${entry.choice.model.instanceId}/${entry.choice.model.model}`}
                name={entry.name}
                line={entry.line}
                tone={entry.tone}
                icon={entry.paid ? <CoinsIcon size={20} /> : <CpuIcon size={20} />}
                tint={
                  entry.paid
                    ? "warn"
                    : (HUES[plans.find((each) => each.instanceId === entry.choice.model.instanceId)?.driver ?? ""] ??
                      "var(--action)")
                }
                checked={entry === current}
                disabled={entry.blocked}
                onPick={() => setPicked(entry.choice)}
              />
            ))}
            <Card as="button" type="button" press dashed className="rsv-choice" onClick={() => setMore(true)}>
              <Tile size={42}>
                <PlusIcon size={18} />
              </Tile>
              <span className="rsv-choice-copy">
                <span className="rsv-choice-name">{t("reserve.pick.more")}</span>
                <span className="rsv-choice-line">{t("reserve.pick.moreHint")}</span>
              </span>
            </Card>
          </div>
          {"plan" in target && (
            <>
              <h3 className="rsv-label">{t("reserve.pick.at")}</h3>
              <AtChoices value={at} onChange={setAt} />
            </>
          )}
          {current?.paid && (
            <Limit
              key={current.name}
              name={current.name}
              limit={limit ?? shownLimit}
              helpers={
                plans.find((entry) => entry.instanceId === current.choice.model.instanceId)?.driver === "claudeAgent"
              }
              onChange={(next) => {
                setLimit(next);
                if (next) setShownLimit(next);
              }}
            />
          )}
          {current && company && (
            <p className="rsv-note kin-swap" key={company} data-reserve-note="company">
              <GlobeIcon size={18} aria-hidden="true" />
              <span>{t("reserve.pick.company", { model: current.name, company })}</span>
            </p>
          )}
          {problem && (
            <p role="alert" className="rsv-problem">
              {problem}
            </p>
          )}
        </div>
        <ModalFooter className="rsv-foot">
          <Pill variant="soft" disabled={saving} onClick={saved ? () => void save(null) : onClose}>
            {!saved ? t("reserve.pick.notNow") : "plan" in target ? t("reserve.pick.remove") : t("reserve.bot.follow")}
          </Pill>
          <Pill disabled={saving || !current || current.blocked || (current.paid && !limit)} onClick={use}>
            {label}
          </Pill>
        </ModalFooter>
      </Modal>
      {more && (
        <ModelSheet
          providers={pickable(providers, states)}
          value={picked?.model ?? null}
          onChange={(model) => {
            setPicked({ model });
            setMore(false);
          }}
          onClose={() => setMore(false)}
          title={t("reserve.pick.more")}
          note={t("reserve.pick.moreHint")}
        />
      )}
    </>
  );
}
