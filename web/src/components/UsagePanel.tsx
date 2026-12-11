import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { watchProviderData } from "../lib/providerData";
import {
  parseProviderUsage,
  peakUsage,
  resetsIn,
  limitGroups,
  groupUsage,
  totalIn,
  formatTokens,
  readBotUsage,
  readUsageAccounts,
  type BotUsage,
  type UsageAccount,
  type UsageAccounts,
  type ProviderUsage,
  type UsageLimitCard,
  type UsageSeries,
} from "../lib/usageApi";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { Avatar } from "./Avatar";
import { Bone, BoneCards, BoneChart, BoneRows, ErrorNote, Loading, Tile } from "./kinbot/finish";
import { Segmented } from "./kinbot/SettingsKit";
import { useApp } from "../store";
import { botColor } from "../lib/character";
import { getLocale, t } from "../lib/i18n";

/** The most-used limit across providers, for the Settings row. */
export function useUsagePeak() {
  const [peak, setPeak] = useState<number | null>(null);
  useEffect(
    () =>
      watchProviderData(
        (value) => {
          try {
            setPeak(peakUsage(parseProviderUsage(value)));
          } catch {
            setPeak(null);
          }
        },
        () => setPeak(null),
      ),
    [],
  );
  return peak;
}

const fmtDay = (day: string) =>
  new Intl.DateTimeFormat(getLocale(), { month: "short", day: "numeric", timeZone: "UTC" }).format(
    new Date(`${day}T00:00:00Z`),
  );
const sourceNames = () => ({
  you: t("usage.source.you"),
  routine: t("usage.source.routine"),
  bot: t("usage.source.bot"),
});
const seriesColor = (series: UsageSeries, index: number) =>
  series.color ?? (series.key === "other" ? "var(--fg-faint)" : `var(--usage-s${(index % 4) + 1})`);
/** By Bot, each series wears its Bot's own colour; a colour already taken falls back to the palette so two Bots never look alike. */
function withBotColors(series: UsageSeries[], bots: Record<string, { color?: string }>): UsageSeries[] {
  const taken = new Set<string>();
  return series.map((s) => {
    const color = s.key === "other" ? undefined : bots[s.key] ? botColor(bots[s.key].color) : undefined;
    if (!color || taken.has(color)) return s;
    taken.add(color);
    return { ...s, color };
  });
}

function LimitCard({ card }: { card: UsageLimitCard }) {
  return (
    <section className="kf-card usage-limits">
      <h3>{card.title}</h3>
      {card.rows.map((row, index) => {
        const percent = Math.round(row.percent);
        return (
          <div className="usage-prov" key={`${row.provider}:${index}`}>
            <Tile size={34}>
              <ProviderInstanceIcon driver={row.kind} displayName={row.provider} iconClassName="size-[18px]" />
            </Tile>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-3">
                <span className="usage-name flex-1" title={row.provider}>
                  {row.provider}
                </span>
                <span className="usage-pct" data-warn={row.percent >= 80 || undefined}>
                  {percent}%
                </span>
              </div>
              <div
                className="kf-meter usage-bar"
                data-tone={row.percent >= 80 ? "warn" : undefined}
                role="meter"
                aria-label={`${row.provider} ${card.title}`}
                aria-valuenow={percent}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <span style={{ ["--value" as string]: Math.min(100, Math.max(1, percent)) }} />
              </div>
              {row.resetsAt && <div className="usage-reset">{resetsIn(row.resetsAt)}</div>}
            </div>
          </div>
        );
      })}
    </section>
  );
}

/** What the cards can't show: providers without limits, reset credits, where to manage usage, and how fresh the limits are. */
function LimitNotes({ providers }: { providers: ProviderUsage[] }) {
  const notes = providers.filter((p) => !p.windows.length || p.resetCredits !== null || p.externalUrl);
  const checked = providers
    .map((p) => p.checkedAt)
    .filter((at): at is string => !!at && Number.isFinite(Date.parse(at)))
    .sort()[0];
  if (!notes.length && !checked) return null;
  return (
    <div className="usage-notes">
      {notes.map((p) => (
        <p key={p.id}>
          <span>{p.name}</span>
          {!p.windows.length && <span>{p.unavailable ? t("usage.noLimitsReported") : t("usage.noWindows")}</span>}
          {p.resetCredits !== null && <span>{t("usage.credits", { count: p.resetCredits })}</span>}
          {p.externalUrl && (
            <a href={p.externalUrl} target="_blank" rel="noreferrer">
              {t("usage.manage")}
            </a>
          )}
        </p>
      ))}
      {checked && <p>{t("usage.updated", { when: new Date(checked).toLocaleString(getLocale()) })}</p>}
    </div>
  );
}

/** T3's totals for every transcript on the computer, per account, so Bot use can be read against all use. */
function AccountTotals({ accounts, botTokens }: { accounts: UsageAccounts; botTokens: number }) {
  const tokens = (a: UsageAccount) => a.input + a.cached + a.cacheWrite + a.output;
  const rows = [...accounts.accounts].sort((a, b) => tokens(b) - tokens(a));
  const all = rows.reduce((sum, a) => sum + tokens(a), 0);
  const unpriced = rows.reduce((sum, a) => sum + a.unpricedRecords, 0);
  return (
    <section className="kf-card usage-card">
      {!rows.length ? (
        <p className="usage-empty">{t("usage.noRecords")}</p>
      ) : (
        <>
          {rows.map((a) => (
            <div className="usage-acct" key={a.account}>
              <span className="usage-name">{a.account}</span>
              <span className="usage-vals">{t("usage.tokens", { count: formatTokens(tokens(a)) })}</span>
              <span className="usage-vals">≈ ${a.costUsd.toFixed(2)}</span>
            </div>
          ))}
          <p className="usage-accounts">
            {t(unpriced ? "usage.botsUsedUnpriced" : "usage.botsUsed", {
              bots: formatTokens(botTokens),
              all: formatTokens(all),
              count: unpriced,
            })}
          </p>
        </>
      )}
    </section>
  );
}

function UsageChart({ series, days }: { series: UsageSeries[]; days: string[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  useLayoutEffect(() => {
    const measure = () => setWidth(box.current?.getBoundingClientRect().width || 700);
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  const W = width || 700,
    H = 200,
    L = 44,
    R = 12,
    B = 26,
    T = 8;
  const perDay = series.map((s) => days.map((_, i) => s.inp[i] + s.out[i]));
  const peak = Math.max(0, ...perDay.flat());
  const pow = 10 ** Math.floor(Math.log10(Math.max(peak, 1) / 4));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= Math.max(peak, 1) / 4) ?? 10 * pow;
  const max = Math.max(step, Math.ceil(peak / step) * step);
  const x = (i: number) => L + ((W - L - R) * (i + 0.5)) / days.length;
  const y = (v: number) => H - B - (v / max) * (H - B - T);
  // A day label is about 50px wide: label every day when they fit, else every few (Nov 11, Nov 16, …).
  const every = Math.max(1, Math.ceil((days.length * 54) / Math.max(1, W - L - R)));
  return (
    <div className="usage-chart" ref={box} onMouseLeave={() => setHover(null)}>
      <svg role="img" aria-label={t("usage.perDay")} viewBox={`0 0 ${W} ${H}`}>
        {Array.from({ length: Math.floor(max / step) + 1 }, (_, i) => i * step).map((v) => (
          <g key={v}>
            <line className="usage-grid" x1={L} x2={W - R} y1={y(v)} y2={y(v)} />
            <text x={L - 10} y={y(v) + 4} textAnchor="end">
              {formatTokens(v)}
            </text>
          </g>
        ))}
        {days.map((day, i) =>
          i % every === 0 ? (
            <text key={day} x={x(i)} y={H - 6} textAnchor="middle">
              {fmtDay(day)}
            </text>
          ) : null,
        )}
        {hover !== null && <line className="usage-cursor" x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} />}
        {series.map((s, k) => (
          <g key={s.key} fill="none" stroke={seriesColor(s, k)}>
            <polygon
              className="usage-area"
              stroke="none"
              fill={seriesColor(s, k)}
              points={[
                `${x(0)},${y(0)}`,
                ...perDay[k].map((v, i) => `${x(i)},${y(v)}`),
                `${x(days.length - 1)},${y(0)}`,
              ].join(" ")}
            />
            <polyline
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
              points={perDay[k].map((v, i) => `${x(i)},${y(v)}`).join(" ")}
            />
            {/* The day under the pointer, and today. */}
            {perDay[k].map((v, i) =>
              i === hover || (hover === null && i === days.length - 1) ? (
                <circle
                  key={i}
                  cx={x(i)}
                  cy={y(v)}
                  r={4.5}
                  fill={seriesColor(s, k)}
                  stroke="var(--surface-raised)"
                  strokeWidth={2.5}
                />
              ) : null,
            )}
          </g>
        ))}
        {days.map((day, i) => (
          <rect
            key={day}
            data-day={day}
            x={L + ((W - L - R) * i) / days.length}
            y={0}
            width={(W - L - R) / days.length}
            height={H - B}
            fill="transparent"
            onMouseEnter={() => setHover(i)}
          />
        ))}
      </svg>
      {/* Centred on its day; in the first and last third it sits against that side of the chart so a phone doesn't clip it. */}
      {hover !== null && (
        <div
          className="usage-tip"
          style={
            hover < days.length / 3
              ? { left: 0, top: 4, transform: "none" }
              : hover >= (days.length * 2) / 3
                ? { right: 0, top: 4, transform: "none" }
                : { left: `${((hover + 0.5) / days.length) * 100}%`, top: 4 }
          }
        >
          <b>{fmtDay(days[hover])}</b>
          {series.map((s, k) => (
            <div className="usage-tiprow" key={s.key}>
              <span>
                <i className="usage-sq" style={{ background: seriesColor(s, k) }} />
                {s.name}
              </span>
              <span>{t("usage.inOut", { in: formatTokens(s.inp[hover]), out: formatTokens(s.out[hover]) })}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function UsagePanel() {
  const [providers, setProviders] = useState<ProviderUsage[] | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [range, setRange] = useState<"7" | "30">("7");
  const [by, setBy] = useState<"bot" | "source" | "model">("bot");
  const [usage, setUsage] = useState<BotUsage | null>(null);
  const [usageError, setUsageError] = useState("");
  const [accounts, setAccounts] = useState<UsageAccounts | null>(null);
  const [accountsError, setAccountsError] = useState(false);
  const bots = useApp((s) => s.bots);
  const cards = useMemo(() => (providers ? limitGroups(providers) : []), [providers]);
  const names = useMemo(() => {
    if (by === "source") return sourceNames();
    if (by === "bot") return Object.fromEntries(Object.values(bots).map((bot) => [bot.slug, bot.name]));
    return {};
  }, [by, bots]);
  const series = useMemo(() => {
    const grouped = usage ? groupUsage(usage.rows, by, names, usage.days) : [];
    return by === "bot" ? withBotColors(grouped, bots) : grouped;
  }, [usage, by, names, bots]);
  const days = usage?.days ?? [];
  const allIn = series.reduce((sum, s) => sum + s.totalIn, 0),
    allOut = series.reduce((sum, s) => sum + s.totalOut, 0);
  const allTokens = usage?.rows.reduce((sum, row) => sum + totalIn(row) + row.output, 0) ?? 0;
  const allCached = usage?.rows.reduce((sum, row) => sum + row.cached, 0) ?? 0;
  useEffect(
    () =>
      watchProviderData(
        (value) => {
          try {
            setProviders(parseProviderUsage(value));
            setError("");
          } catch {
            setError(t("usage.readFailed"));
          }
        },
        () => setError(t("usage.loadFailed")),
      ),
    [attempt],
  );
  useEffect(() => {
    let live = true;
    setUsageError("");
    setUsage(null);
    setAccounts(null);
    setAccountsError(false);
    const days = range === "7" ? 7 : 30;
    readBotUsage(days)
      .then((value) => {
        if (live) setUsage(value);
      })
      .catch(() => {
        if (live) setUsageError(t("usage.botFailed"));
      });
    readUsageAccounts(days)
      .then((value) => {
        if (live) setAccounts(value);
      })
      .catch(() => {
        if (live) setAccountsError(true);
      });
    return () => {
      live = false;
    };
  }, [range, attempt]);
  const retry = () => setAttempt((n) => n + 1);
  return (
    <div className="usage-panel">
      <h4 className="usage-label">{t("usage.limits")}</h4>
      {error ? (
        <ErrorNote onRetry={retry} retry={t("usage.retry")}>
          {error}
        </ErrorNote>
      ) : (
        <Loading
          loading={!providers}
          skeleton={<BoneCards count={2} height={178} meter={false} className="usage-cards" />}
        >
          <div className="usage-cards">
            {cards.map((card) => (
              <LimitCard key={card.title} card={card} />
            ))}
          </div>
          {providers?.length === 0 && <p className="usage-empty">{t("usage.none")}</p>}
          {providers && <LimitNotes providers={providers} />}
        </Loading>
      )}

      <h4 className="usage-label">{t("usage.botUsage")}</h4>
      {usageError ? (
        <ErrorNote onRetry={retry} retry={t("usage.retry")}>
          {usageError}
        </ErrorNote>
      ) : (
        <section className="kf-card usage-card">
          <div className="usage-top">
            {/* The switches stay when a period is empty, so 30 days is one tap away from an empty week. */}
            <div className="usage-words">
              {!usage ? (
                <div className="shimmer-container flex min-h-[62px] flex-col justify-center gap-3">
                  <Bone width={170} height={26} radius={8} />
                  <Bone width={240} height={10} radius={5} className="max-w-full" />
                </div>
              ) : !usage.rows.length ? (
                <p className="usage-empty">{t("usage.noTurns")}</p>
              ) : (
                <div className="kin-swap">
                  <div className="usage-big">{t("usage.tokens", { count: formatTokens(allIn + allOut) })}</div>
                  <div className="usage-sub">
                    {t("usage.summary", {
                      in: formatTokens(allIn),
                      out: formatTokens(allOut),
                      cache: allTokens ? Math.round((allCached / allTokens) * 100) : 0,
                      since: fmtDay(usage.since),
                      until: fmtDay(usage.until),
                    })}
                  </div>
                  {usage.ledgerSince.slice(0, 10) > usage.since && (
                    <div className="usage-sub">{t("usage.since", { day: fmtDay(usage.ledgerSince.slice(0, 10)) })}</div>
                  )}
                </div>
              )}
            </div>
            <div className="usage-segs">
              <Segmented
                label={t("usage.groupBy")}
                value={by}
                options={[
                  ["source", t("usage.bySource")],
                  ["bot", t("usage.byBot")],
                  ["model", t("usage.byModel")],
                ]}
                onChange={setBy}
              />
              <Segmented
                label={t("usage.period")}
                value={range}
                options={[
                  ["7", t("usage.d7")],
                  ["30", t("usage.d30")],
                ]}
                onChange={setRange}
              />
            </div>
          </div>
          {!usage && (
            <div className="shimmer-container mt-6">
              <BoneChart height={200} />
            </div>
          )}
          {usage && usage.rows.length > 0 && (
            <div className="kin-swap">
              <div className="usage-stack">
                {series.map((s, i) => (
                  <i key={s.key} style={{ flex: s.totalIn + s.totalOut, background: seriesColor(s, i) }} />
                ))}
              </div>
              <div className="usage-legend">
                {series.map((s, i) => {
                  const bot = by === "bot" ? bots[s.key] : undefined;
                  const total = s.totalIn + s.totalOut;
                  return (
                    <div key={s.key}>
                      {bot ? (
                        <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={30} />
                      ) : (
                        <span className="usage-sq" style={{ background: seriesColor(s, i) }} />
                      )}
                      <span className="min-w-0">
                        <span className="usage-name block">{s.name}</span>
                        <span className="usage-vals block">
                          {t("usage.inOut", { in: formatTokens(s.totalIn), out: formatTokens(s.totalOut) })}
                        </span>
                      </span>
                      <span className="kf-meter usage-share" aria-hidden="true">
                        <span
                          style={{
                            ["--value" as string]:
                              (total / Math.max(1, ...series.map((x) => x.totalIn + x.totalOut))) * 100,
                            ["--tint" as string]: seriesColor(s, i),
                          }}
                        />
                      </span>
                      <span className="usage-total">{formatTokens(total)}</span>
                    </div>
                  );
                })}
              </div>
              <UsageChart series={series} days={days} />
            </div>
          )}
        </section>
      )}

      <h4 className="usage-label">{t("usage.all")}</h4>
      {accountsError ? (
        <p role="status" className="usage-empty">
          {t("usage.unavailable")}
        </p>
      ) : (
        <Loading loading={!accounts} skeleton={<BoneRows rows={2} lead="none" end={60} />}>
          {accounts && <AccountTotals accounts={accounts} botTokens={allIn + allOut} />}
        </Loading>
      )}
    </div>
  );
}
