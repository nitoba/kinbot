// Settings › Usage and limits (issue #290; board "03 · Uso e limites" and section 4 of the states sheet): one sentence per plan
// about whether it will last, from what your bots really used these days; the band that says a plan paid for itself (only
// with the data to say it); what you pay and how limits are counted; and who used most this week. The facts are the
// gateway's (`/api/plan-usage`), what T3 reports about each plan is `useQuotaRows`, and `planModel.ts` decides what to say.
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { fmt, t } from "../../lib/i18n";
import { buildPlanModel, type PlanModel } from "../../lib/kinbot/planModel";
import { loadPlanUsage, savePlanSettings, usePlanUsage, useWatchPlanUsage } from "../../lib/kinbot/planUsage";
import type { QuotaRow } from "../../lib/kinbot/quota";
import { botTokens } from "../../lib/kinbot/botTokens";
import { PAUSE_CHOICES, WARN_CHOICES, type PlanUsageView, type Unit } from "../../../../shared/plan-usage.mts";
import { useApp } from "../../store";
import { Avatar } from "../Avatar";
import { Bone, BoneCard, BoneRows, Card, Empty, ErrorNote, Loading, Rows, Section } from "./finish";
import { renewalText } from "./HomeUsage";
import { PlanCard } from "./PlanCard";
import { ReserveSection } from "./ReserveSection";
import { ApiRows, MonthRowView, PaidBand, PriceRow } from "./PlanMoney";
import { useQuotaRows } from "./QuotaRings";
import { SegmentedSetting, SettingsCard, Target } from "./SettingRows";

function Shapes() {
  return (
    <div className="flex flex-col gap-8" aria-hidden="true">
      <div className="flex flex-col gap-3">
        <Bone width={104} height={14} radius={7} />
        <BoneCard height={126} />
        <BoneCard height={126} />
      </div>
      <div className="flex flex-col gap-3">
        <Bone width={150} height={14} radius={7} />
        <BoneRows rows={3} lead="tile" end={120} />
      </div>
    </div>
  );
}

/** The line under the limits: the day's quote, when reais are on the page. */
function rateNote(view: PlanUsageView): string | null {
  const reais =
    view.settings.unit === "brl" || Object.values(view.settings.plans).some((plan) => plan.currency === "BRL");
  if (!reais) return null;
  const brl = fmt.money(view.rate.usdBrl, "BRL");
  return view.rate.source === "default"
    ? t("plan.rate.default", { brl })
    : t("plan.rate.live", { brl, date: fmt.date(Date.parse(view.rate.at), "monthDay") });
}

const choices = (values: readonly number[]) => values.map((value) => [String(value), `${value}%`] as const);

function Limits({ view }: { view: PlanUsageView }) {
  const { settings } = view;
  const units: readonly (readonly [Unit, string])[] = [
    ["percent", t("plan.unit.percent")],
    ["brl", t("plan.unit.brl")],
    ["usd", t("plan.unit.usd")],
  ];
  return (
    <SettingsCard title={t("plan.section.limit")} hint={t("plan.section.limit.hint")} note={rateNote(view)}>
      <SegmentedSetting
        id="usage.unit"
        label={t("plan.unit.label")}
        value={settings.unit}
        options={units}
        save={(unit) => savePlanSettings({ unit })}
      />
      <SegmentedSetting
        id="usage.warn"
        label={t("plan.warn.label")}
        value={String(settings.warnAt)}
        options={choices(WARN_CHOICES)}
        save={(value) => savePlanSettings({ warnAt: Number(value) })}
      />
      <SegmentedSetting
        id="usage.pause"
        label={t("plan.pause.label")}
        value={String(settings.pauseAt)}
        options={choices(PAUSE_CHOICES)}
        save={(value) => savePlanSettings({ pauseAt: Number(value) })}
      />
    </SettingsCard>
  );
}

function Top({ model }: { model: PlanModel }) {
  const bots = useApp((state) => state.bots);
  return (
    <Target id="usage.top">
      <Section
        title={t("plan.section.top")}
        note={model.sharesBy === "tokens" && model.shares.length ? t("plan.top.tokens") : undefined}
      >
        {model.shares.length === 0 ? (
          <Card dashed pad>
            <p className="text-[13px] text-muted">{t("plan.top.empty")}</p>
          </Card>
        ) : (
          <div className="kf-rows settings-card" role="list">
            {model.shares.map((share, index) => {
              const bot = bots[share.bot];
              const name = bot?.name ?? share.bot;
              return (
                <div
                  key={share.bot}
                  role="listitem"
                  className="kin-top-row"
                  data-bot={share.bot}
                  aria-label={t("plan.top.row", { name, percent: share.percent })}
                  style={bot ? botTokens(bot.color) : undefined}
                >
                  <Avatar shape={bot?.shape} color={bot?.color} picture={bot?.avatarImage} size={28} />
                  <span className="kin-top-name">{name}</span>
                  <span className="kin-top-bar" aria-hidden="true">
                    <i style={{ "--w": share.fraction, "--i": index } as CSSProperties} />
                  </span>
                  <span className="kin-top-share">{t("plan.share", { percent: share.percent })}</span>
                </div>
              );
            })}
          </div>
        )}
      </Section>
    </Target>
  );
}

function Body({
  rows,
  failed,
  view,
  now,
}: {
  rows: readonly QuotaRow[] | null;
  failed: boolean;
  view: PlanUsageView;
  now: number;
}) {
  const model = useMemo(
    () => buildPlanModel({ rows: rows ?? [], view, now, renewal: (iso) => renewalText(iso, now) }),
    [rows, view, now],
  );
  const providers = rows ?? [];
  // T3 answers a moment after the gateway does: what depends on it holds its place meanwhile, and nothing else waits.
  const waiting = !rows && !failed;
  const priced = providers.filter((row) => !(row.noData && !row.lastKnown));
  const apis = providers.filter((row) => row.noData && !row.lastKnown);
  return (
    <div className="kf-enter flex flex-col">
      <Target id="usage.forecast">
        <Section title={t("plan.section.plans")}>
          {waiting ? (
            <Loading
              loading
              skeleton={
                <div className="kin-plans">
                  <BoneCard height={126} />
                  <BoneCard height={126} />
                </div>
              }
            >
              {null}
            </Loading>
          ) : failed && !rows ? (
            <ErrorNote onRetry={() => void loadPlanUsage()}>{t("plan.failedProvider")}</ErrorNote>
          ) : model.plans.length === 0 && model.api.length === 0 ? (
            <Card>
              <Empty title={t("plan.none")}>{t("plan.none.hint")}</Empty>
            </Card>
          ) : (
            <div className="kin-plans">
              {model.plans.map((item, index) => (
                <PlanCard key={item.id} item={item} index={index} />
              ))}
              {model.month && <MonthRowView month={model.month} model={model} view={view} />}
            </div>
          )}
        </Section>
      </Target>
      <ReserveSection />
      {model.api.length > 0 && (
        <Section title={t("plan.section.use")} note={t("plan.api.note")}>
          <ApiRows items={model.api} view={view} />
        </Section>
      )}
      {model.paid && (
        <Section title={t("plan.section.paid")}>
          <PaidBand model={model} view={view} />
        </Section>
      )}
      <Target id="usage.prices">
        <Section title={t("plan.section.prices")} hint={t("plan.section.prices.hint")}>
          {waiting ? (
            <BoneRows rows={3} lead="tile" end={120} />
          ) : providers.length === 0 ? (
            <Card dashed pad>
              <p className="text-[13px] text-muted">{t("plan.price.none")}</p>
            </Card>
          ) : (
            <Rows>
              {priced.map((row) => (
                <PriceRow key={row.id} id={row.id} name={row.name} driver={row.kind} kind="plan" view={view} />
              ))}
              {apis.map((row) => (
                <PriceRow key={row.id} id={row.id} name={row.name} driver={row.kind} kind="api" view={view} />
              ))}
            </Rows>
          )}
        </Section>
      </Target>
      <Limits view={view} />
      <Top model={model} />
    </div>
  );
}

export function UsageSection() {
  useWatchPlanUsage();
  const { rows, failed } = useQuotaRows();
  const view = usePlanUsage((state) => state.view);
  const error = usePlanUsage((state) => state.error);
  // "Renews in…" and "lasts until…" follow the clock between T3's updates.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  if (!view && error)
    return (
      <ErrorNote title={t("plan.failed")} onRetry={() => void loadPlanUsage()}>
        {error}
      </ErrorNote>
    );
  return (
    <Loading loading={!view} skeleton={<Shapes />}>
      {() => view && <Body rows={rows} failed={failed} view={view} now={now} />}
    </Loading>
  );
}
