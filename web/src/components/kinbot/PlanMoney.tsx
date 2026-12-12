// The money on Settings › Usage and limits (issue #290): the band that says a plan already paid for itself (only with a week
// of data and a price), this month in money, the providers paid by use, and the fields where a plan's price and a monthly
// limit are typed. Amounts in reais are the same dollars at a day's quote: they say so, and never promise to be exact.
import { useRef, useState } from "react";
import { CoinsIcon, KeyRoundIcon, WalletIcon } from "../../icons";
import { getLocale, t } from "../../lib/i18n";
import { parseLimit } from "../../lib/kinbot/spend";
import { savePlanSettings } from "../../lib/kinbot/planUsage";
import type { ApiItem, MonthRow, PlanModel } from "../../lib/kinbot/planModel";
import { amountText, moneyIn, ratioText } from "../../lib/kinbot/planWords";
import { currencyOf, type Money, type PlanUsageView } from "../../../../shared/plan-usage.mts";
import { ProviderInstanceIcon } from "../ProviderInstanceIcon";
import { Card, Chip, Row, Tile } from "./finish";
import { FieldStatus } from "./SettingRows";
import { useFieldSave } from "./useFieldSave";

/** "Your plan already paid for itself": what the month's use would have cost at API prices, against what the plan costs. */
export function PaidBand({ model, view }: { model: PlanModel; view: PlanUsageView }) {
  const { paid, currency } = model;
  if (!paid) return null;
  const { rate, facts, settings } = view;
  const month = new Intl.DateTimeFormat(getLocale(), { month: "long", timeZone: "UTC" }).format(
    new Date(`${facts.today}T12:00:00Z`),
  );
  // Reais come from dollars at the quote, so they are approximate; a plan priced in dollars, counted in dollars, is exact.
  const inReais = currency === "BRL";
  return (
    <Card tint="var(--action)" className="kin-paid" data-paid="">
      <Tile size={44} tint="success">
        <CoinsIcon size={22} />
      </Tile>
      <div className="kin-paid-copy">
        <p className="kin-paid-says">{t("plan.paid.body", { month, api: moneyIn(paid.apiUsd, currency, rate) })}</p>
        <p className="kin-paid-detail">
          {t("plan.paid.costs", { count: paid.plans, price: moneyIn(paid.priceUsd, currency, rate) })}{" "}
          {t(inReais || settings.unit === "percent" ? "plan.paid.approxRate" : "plan.paid.approx")}
        </p>
      </div>
      <Chip tone="ok">{t("plan.paid.ratio", { ratio: ratioText(paid.ratio) })}</Chip>
    </Card>
  );
}

/** This month in money, against what the plan costs: shown while limits are counted in reais or dollars. */
export function MonthRowView({ month, model, view }: { month: MonthRow; model: PlanModel; view: PlanUsageView }) {
  const { rate, settings } = view;
  const { currency } = model;
  const approximate = currency === "BRL";
  return (
    <div className="kf-rows settings-card" data-month="">
      <Row
        lead={
          <Tile>
            <WalletIcon size={19} />
          </Tile>
        }
        title={t("plan.month.title")}
        detail={t(approximate ? "plan.month.detail" : "plan.month.detailExact", {
          spent: moneyIn(month.spentUsd, currency, rate),
          price: moneyIn(month.priceUsd, currency, rate),
        })}
        end={
          <Chip tone={month.percent >= settings.warnAt && month.percent < 100 ? "warn" : undefined}>
            {t("plan.share", { percent: month.percent })}
          </Chip>
        }
      />
    </div>
  );
}

/** A provider with no plan, paid by use: this month, and the limit the person put on it. */
export function ApiRows({ items, view }: { items: readonly ApiItem[]; view: PlanUsageView }) {
  const { rate, settings } = view;
  const currency = currencyOf(settings.unit, getLocale());
  return (
    <div className="kf-rows settings-card">
      {items.map((item) => {
        const spent = item.spentUsd === null ? null : moneyIn(item.spentUsd, currency, rate);
        const detail =
          spent === null
            ? t("plan.api.unknown")
            : item.limit
              ? t("plan.api.limit", { spent, limit: amountText(item.limit.amount, item.limit.currency) })
              : t("plan.api.noLimit", { spent });
        return (
          <Row
            key={item.id}
            data-provider={item.id}
            lead={
              <Tile>
                <KeyRoundIcon size={19} />
              </Tile>
            }
            title={t("plan.api.title", { name: item.name })}
            detail={detail}
            detailTone={item.percent !== null && item.percent >= settings.warnAt ? "warn" : undefined}
            end={
              item.percent === null ? undefined : (
                <Chip tone={item.percent >= 100 ? "bad" : item.percent >= settings.warnAt ? "warn" : undefined}>
                  {t("plan.share", { percent: item.percent })}
                </Chip>
              )
            }
          />
        );
      })}
    </div>
  );
}

/** What a field shows for money kept as `value`: the number, as it is typed in this language. */
const typedAmount = (value: Money | null) =>
  value ? String(value.amount).replace(".", getLocale() === "pt-BR" ? "," : ".") : "";

/**
 * A money field in a row: a sign, a number. It saves when it loses focus or on Enter, says "Saved", and removes the price when
 * emptied. The currency is the one it was saved in; a new amount takes the one the person counts in.
 */
function MoneyField({
  value,
  fallback,
  label,
  placeholder,
  save,
  status,
  problem,
  setProblem,
}: {
  value: Money | null;
  fallback: Money["currency"];
  label: string;
  placeholder: string;
  save: (money: Money | null) => Promise<unknown>;
  status: ReturnType<typeof useFieldSave>;
  problem: boolean;
  setProblem: (problem: boolean) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const currency = value?.currency ?? fallback;
  const text = draft ?? typedAmount(value);
  const commit = () => {
    if (draft === null) return;
    const amount = parseLimit(draft);
    if (amount === undefined) return setProblem(true);
    setProblem(false);
    if (amount === (value?.amount ?? null)) return setDraft(null);
    void status.run(() => save(amount === null ? null : { amount, currency })).then((ok) => ok && setDraft(null));
  };
  return (
    <span className="kin-money">
      <span aria-hidden="true">{currency === "BRL" ? "R$" : "US$"}</span>
      <input
        ref={input}
        inputMode="decimal"
        autoComplete="off"
        placeholder={placeholder}
        value={text}
        aria-label={label}
        aria-invalid={problem || undefined}
        onChange={(event) => {
          setDraft(event.target.value);
          setProblem(false);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") input.current?.blur();
          if (event.key === "Escape") {
            event.stopPropagation();
            setDraft(null);
            setProblem(false);
          }
        }}
      />
    </span>
  );
}

/** One row of "What you pay": a plan's monthly price, or the monthly limit on a provider paid by use. */
export function PriceRow({
  id,
  name,
  driver,
  kind,
  view,
}: {
  id: string;
  name: string;
  driver: string;
  kind: "plan" | "api";
  view: PlanUsageView;
}) {
  const status = useFieldSave();
  const field = kind === "plan" ? "plans" : "apiLimits";
  const value = view.settings[field][id] ?? null;
  const fallback = currencyOf(view.settings.unit, getLocale());
  const [problem, setProblem] = useState(false);
  return (
    <Row
      data-price={id}
      lead={
        <Tile>
          <ProviderInstanceIcon driver={driver} displayName={name} iconClassName="size-[19px]" />
        </Tile>
      }
      title={t("plan.price.title", { name })}
      detail={problem ? t("plan.price.invalid") : t(kind === "plan" ? "plan.price.detail" : "plan.price.apiDetail")}
      detailTone={problem ? "danger" : undefined}
      status={<FieldStatus field={status} />}
      end={
        <MoneyField
          value={value}
          fallback={fallback}
          label={t(kind === "plan" ? "plan.price.label" : "plan.price.apiLabel", { name })}
          placeholder={t(kind === "plan" ? "plan.price.placeholder" : "plan.price.apiPlaceholder")}
          status={status}
          problem={problem}
          setProblem={setProblem}
          save={(money) => savePlanSettings({ [field]: { [id]: money } })}
        />
      }
    />
  );
}
