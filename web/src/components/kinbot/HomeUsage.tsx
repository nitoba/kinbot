// "Account usage" on Home (board "28 · Home"): what is left of each AI account's plan as a bar, with when it renews.
// T3 reports the limits (`useQuotaRows`); an account that reports none is "No data" with what it said last, so a meter
// that stops reporting is never mistaken for an account that vanished.
import { useEffect, useState } from "react";
import { fmt, getLocale, t } from "../../lib/i18n";
import { clock } from "../../lib/kinbot/home";
import { QUOTA_WARN_PERCENT, type QuotaRing, type QuotaRow } from "../../lib/kinbot/quota";
import { BoneMeter, Loading, useRemembered } from "./finish";
import { Panel } from "./HomeParts";
import { useQuotaRows } from "./QuotaRings";

const startOfDay = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);

/** "Renews today at 5:40 PM", "…tomorrow at…", "…Thursday at…": from the instant the window renews. */
export function renewalText(iso: string | null, now: number) {
  const at = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(at)) return t("home.usage.noReset");
  if (at <= now) return t("home.usage.renewsSoon");
  const apart = Math.round((startOfDay(at) - startOfDay(now)) / 86_400_000);
  const time = clock(at, Intl.DateTimeFormat().resolvedOptions().timeZone);
  if (apart <= 0) return t("home.usage.renewsToday", { time });
  if (apart === 1) return t("home.usage.renewsTomorrow", { time });
  // A week or more away a weekday alone would name the wrong one.
  if (apart >= 7) return t("home.usage.renewsDate", { date: fmt.date(at, "monthDay"), time });
  return t("home.usage.renewsDay", { day: new Intl.DateTimeFormat(getLocale(), { weekday: "long" }).format(at), time });
}

const windowName = (ring: QuotaRing) =>
  ring.label === "5-hour"
    ? t("home.usage.window.session")
    : ring.label === "Weekly"
      ? t("home.usage.window.week")
      : ring.label;

/** The bar fills from empty when it arrives and follows the number when it changes. */
function UsageBar({ left, warn, label }: { left: number; warn: boolean; label: string }) {
  const [drawn, setDrawn] = useState(0);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setDrawn(left));
    return () => cancelAnimationFrame(frame);
  }, [left]);
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuenow={left}
      aria-valuemin={0}
      aria-valuemax={100}
      className="home-bar"
      data-warn={warn || undefined}
    >
      <span className="home-bar-fill" style={{ transform: `scaleX(${drawn / 100})` }} />
    </div>
  );
}

function Window({
  row,
  ring,
  many,
  now,
  first,
}: {
  row: QuotaRow;
  ring: QuotaRing;
  many: boolean;
  now: number;
  first: boolean;
}) {
  const used = Math.min(100, Math.max(0, ring.percent));
  const left = 100 - used;
  const warn = used >= QUOTA_WARN_PERCENT;
  const name = many ? t("home.usage.rowLabel", { name: row.name, window: windowName(ring) }) : row.name;
  return (
    <li className="home-usage-row" data-provider={row.id} data-warn={warn || undefined}>
      <div className="flex items-baseline gap-2">
        {/* A long name is what gets cut, never which window the bar is of. */}
        <span className="flex min-w-0 flex-1 items-baseline text-[15px] font-medium" title={name}>
          <span className="truncate">{row.name}</span>
          {many && <span className="shrink-0 whitespace-pre"> · {windowName(ring)}</span>}
        </span>
        {first && row.externalUrl && (
          <a
            href={row.externalUrl}
            target="_blank"
            rel="noreferrer"
            className="shrink-0 text-[12.5px] text-muted hover:text-fg"
          >
            {t("home.usage.manage")} ↗
          </a>
        )}
        <span key={left} className="kin-count tabular shrink-0 text-[14px] font-semibold" data-left="">
          {t("home.usage.left", { percent: left })}
        </span>
      </div>
      <UsageBar left={left} warn={warn} label={`${name}: ${t("home.usage.left", { percent: left })}`} />
      <p className="text-[12.5px] text-muted">{renewalText(ring.resetsAt, now)}</p>
    </li>
  );
}

function NoData({ row }: { row: QuotaRow }) {
  return (
    <li className="home-usage-row" data-provider={row.id} data-nodata="">
      <div className="flex items-baseline gap-2">
        <span className="kf-two min-w-0 flex-1 truncate text-[15px] font-medium">{row.name}</span>
        <span className="shrink-0 text-[14px] text-muted">{t("home.usage.noData")}</span>
      </div>
      {/* No number, so no meter: an empty one would say the account is used up. */}
      <span aria-hidden="true" className="home-bar" />
      <p className="text-[12.5px] text-muted">
        {row.lastKnown
          ? t("home.usage.noDataSeen", { name: row.name, percent: row.lastKnown.percent })
          : t("home.usage.noDataText", { name: row.name })}
      </p>
    </li>
  );
}

/** The panel, and its shapes until T3 has answered. */
export function AccountUsage() {
  const { rows, failed } = useQuotaRows();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  // As many bars as last time, so the panel comes at its size and nothing moves.
  const bars = useRemembered(
    "home.usage",
    rows?.reduce((sum, row) => sum + Math.max(row.rings.length, 1), 0),
    2,
  );
  return (
    <Panel title={t("home.usage.title")} className="min-w-0" data-home-usage={rows ? "" : undefined}>
      <Loading
        loading={!rows && !failed}
        skeleton={
          <div className="home-usage flex flex-col gap-5">
            {Array.from({ length: bars }, (_, index) => (
              <BoneMeter key={index} />
            ))}
          </div>
        }
      >
        {!rows ? (
          <p role="status" className="text-[13px] text-muted">
            {t("home.usage.failed")}
          </p>
        ) : rows.length === 0 ? (
          <p className="text-[13px] text-muted">{t("home.usage.none")}</p>
        ) : (
          <ul className="home-usage flex flex-col gap-4">
            {rows.flatMap((row) =>
              row.noData
                ? [<NoData key={row.id} row={row} />]
                : [
                    ...row.rings.map((ring, index) => (
                      <Window
                        key={`${row.id}:${ring.id}`}
                        row={row}
                        ring={ring}
                        many={row.rings.length > 1}
                        now={now}
                        first={index === 0}
                      />
                    )),
                    ...(row.note
                      ? [
                          <li key={`${row.id}:note`} className="-mt-2 text-[12px] leading-4 text-muted">
                            {t("home.usage.claudeNote")}
                          </li>,
                        ]
                      : []),
                  ],
            )}
          </ul>
        )}
      </Loading>
    </Panel>
  );
}
