// What is left of each connected provider's plan, on Home (issue #55): a 5-hour ring and a weekly ring with the time
// each one renews. T3 reports the limits. A provider that reports none is shown as "No data" with what it said last, so a
// meter that stops reporting after an update is never mistaken for a provider that vanished.
import { clsx } from "clsx";
import { InfoIcon } from "../../icons";
import { useEffect, useState } from "react";
import { QUOTA_WARN_PERCENT, quotaRows, type QuotaRing, type QuotaRow, type SeenQuota } from "../../lib/kinbot/quota";
import { watchProviderData } from "../../lib/providerData";
import { parseProviderUsage, type ProviderUsage } from "../../lib/usageApi";
import { ProviderInstanceIcon } from "../ProviderInstanceIcon";
import { t } from "../../lib/i18n";

const SEEN_KEY = "kinbot:quota-seen";

const readSeen = (): Record<string, SeenQuota> => {
  try {
    const value = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "{}") as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, SeenQuota>) : {};
  } catch {
    return {};
  }
};
const writeSeen = (seen: Record<string, SeenQuota>) => {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
  } catch {
    /* Private window or blocked storage: the note about the last number is simply left out. */
  }
};

/** T3's provider limits, as the rows Home draws. `null` until T3 has answered. */
export function useQuotaRows(): { rows: QuotaRow[] | null; failed: boolean } {
  const [rows, setRows] = useState<QuotaRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let providers: ProviderUsage[] | null = null;
    let seen = readSeen();
    // Also on a timer, so "Resets in 2 hours" follows the clock between T3's updates.
    const recompute = () => {
      if (!providers) return;
      const next = quotaRows(providers, seen, Date.now());
      seen = next.seen;
      writeSeen(seen);
      setRows(next.rows);
    };
    const stop = watchProviderData(
      (value) => {
        try {
          providers = parseProviderUsage(value);
          setFailed(false);
          recompute();
        } catch {
          setFailed(true);
        }
      },
      () => setFailed(true),
    );
    const tick = window.setInterval(recompute, 30_000);
    return () => {
      stop();
      window.clearInterval(tick);
    };
  }, []);
  return { rows, failed };
}

const R = 26;
const C = 2 * Math.PI * R;

/** A ring of `percent` used, with the number in the middle. */
export function Ring({ ring, name }: { ring: QuotaRing; name: string }) {
  const used = Math.min(100, Math.max(0, ring.percent));
  const warn = used >= QUOTA_WARN_PERCENT;
  // The ring draws from empty on arrival: the first frame is the track, the next is the used part.
  const [drawn, setDrawn] = useState(0);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setDrawn(used));
    return () => cancelAnimationFrame(frame);
  }, [used]);
  return (
    <div className="flex items-center gap-3">
      <div
        className="kin-ring"
        data-warn={warn || undefined}
        role="meter"
        aria-label={t("rings.used", { name, label: ring.label })}
        aria-valuenow={used}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <svg width="64" height="64" viewBox="0 0 64 64" aria-hidden="true">
          <circle className="kin-ring-track" cx="32" cy="32" r={R} />
          <circle
            className="kin-ring-used"
            cx="32"
            cy="32"
            r={R}
            strokeDasharray={C}
            strokeDashoffset={C * (1 - drawn / 100)}
          />
        </svg>
        <span className="kin-ring-value">{used}%</span>
      </div>
      <div className="min-w-0 text-[12.5px]">
        <div className="font-medium">{ring.label}</div>
        <div className="text-muted">{ring.resets ?? t("rings.noReset")}</div>
      </div>
    </div>
  );
}

function QuotaProvider({ row }: { row: QuotaRow }) {
  return (
    <li
      className={clsx("kin-quota-row flex flex-col gap-3 rounded-2xl bg-card p-4")}
      data-provider={row.id}
      data-nodata={row.noData || undefined}
    >
      <div className="flex items-center gap-2 text-[13.5px] font-medium">
        <span className="grid size-6 place-items-center" aria-hidden="true">
          <ProviderInstanceIcon driver={row.kind} displayName={row.name} iconClassName="size-4" />
        </span>
        <span className="truncate">{row.name}</span>
        {row.externalUrl && (
          <a
            href={row.externalUrl}
            target="_blank"
            rel="noreferrer"
            className="ml-auto text-[12.5px] font-normal text-muted hover:text-fg"
          >
            {t("rings.manage")}
          </a>
        )}
      </div>
      {row.noData ? (
        <div className="flex items-center gap-3">
          <div className="kin-ring" aria-hidden="true">
            <svg width="64" height="64" viewBox="0 0 64 64">
              <circle className="kin-ring-track" cx="32" cy="32" r={R} />
            </svg>
            <span className="kin-ring-value text-muted">–</span>
          </div>
          <div className="text-[12.5px]">
            <div className="font-medium">{t("rings.noData")}</div>
            <div className="text-muted">
              {row.lastKnown
                ? t("rings.stopped", { name: row.name, percent: row.lastKnown.percent })
                : t("rings.notReporting", { name: row.name })}
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-x-6 gap-y-3">
          {row.rings.map((ring) => (
            <Ring key={ring.id} ring={ring} name={row.name} />
          ))}
        </div>
      )}
      {row.note && (
        <p className="flex items-start gap-1.5 text-[12px] leading-4 text-muted">
          <InfoIcon size={13} className="mt-px shrink-0" aria-hidden="true" />
          {row.note}
        </p>
      )}
    </li>
  );
}

/** The rows themselves, for whoever already holds them. */
export function QuotaList({ rows }: { rows: readonly QuotaRow[] }) {
  return rows.length === 0 ? (
    <p className="px-1 text-[13px] text-muted">{t("rings.noProvider")}</p>
  ) : (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3">
      {rows.map((row) => (
        <QuotaProvider key={row.id} row={row} />
      ))}
    </ul>
  );
}

/** The Home section. Nothing while T3 has not answered, so the page does not jump. */
export function QuotaRings() {
  const { rows, failed } = useQuotaRows();
  if (!rows && !failed) return null;
  return (
    <section aria-label={t("rings.plan")} className="flex flex-col gap-2">
      <h2 className="px-1 text-[13px] font-medium text-text-subtle">{t("rings.plan")}</h2>
      {rows ? (
        <QuotaList rows={rows} />
      ) : (
        <p role="status" className="px-1 text-[13px] text-muted">
          {t("rings.failed")}
        </p>
      )}
    </section>
  );
}
