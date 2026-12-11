// What "Your accounts" and its two dialogs (AddAccount, AccountDetails) share: an account's tile in its colour, what a provider is in one
// plain line, how to go on in T3 Code, and the bits of paper when an account is connected.
import { clsx } from "clsx";
import { type CSSProperties, type ReactNode } from "react";
import { ExternalLinkIcon } from "../../icons";
import { t3ProvidersLink } from "../../lib/botThreads";
import { t } from "../../lib/i18n";
import type { ProviderInfo } from "../../lib/kinbot/providersModel";
import { ProviderInstanceIcon } from "../ProviderInstanceIcon";

/** The colour an account wears, by what runs it. Others are neutral. */
const TINT: Record<string, string> = {
  claudeAgent: "#e07a4f",
  codex: "#2fc59a",
  antigravity: "#3b8cff",
  gemini: "#3b8cff",
  opencode: "#8f6bff",
  kiro: "#9046ff",
  cursor: "#9aa0a6",
};
export const tintOf = (driver: string) =>
  ({ ["--tint" as string]: TINT[driver] ?? "var(--text-subtle)" }) as CSSProperties;

export function AccountTile({ provider, size = 11 }: { provider: ProviderInfo; size?: 10 | 11 | 14 }) {
  return (
    <span
      style={tintOf(provider.driver)}
      className={clsx(
        "kin-account-tile grid shrink-0 place-items-center",
        size === 10 && "size-10 rounded-[13px]",
        size === 11 && "size-11 rounded-[14px]",
        size === 14 && "size-14 rounded-[18px]",
      )}
      aria-hidden="true"
    >
      <ProviderInstanceIcon
        driver={provider.driver}
        displayName={provider.name}
        className={size === 14 ? "size-7" : "size-5"}
        iconClassName={size === 14 ? "size-7" : "size-5"}
      />
    </span>
  );
}

const KNOWN = ["claudeAgent", "codex", "antigravity", "cursor", "opencode", "kiro", "pi"] as const;
const known = (driver: string) => KNOWN.find((one) => one === driver);

/** What connecting it takes, in one plain line. */
export function plainLine(driver: string): string {
  const one = known(driver);
  return one ? t(`accounts.line.${one}`) : t("accounts.line.other");
}

/** How to do in T3 Code what can't be done here, and the way there. */
export function InT3({ children }: { children: ReactNode }) {
  const coarse = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true;
  return (
    <div className="kin-account-howto flex flex-col gap-3 rounded-2xl border border-line p-4" data-in-t3>
      <div className="text-[13.5px] leading-5 text-text-subtle">{children}</div>
      <ol className="flex flex-col gap-2 text-[13.5px] leading-5">
        {[t("accounts.t3.step1"), t("accounts.t3.step2"), t("accounts.t3.step3")].map((step, index) => (
          <li key={step} className="flex gap-2.5">
            <span className="grid size-5 shrink-0 place-items-center rounded-full bg-fill-2 text-[11.5px] font-semibold">
              {index + 1}
            </span>
            <span className="min-w-0">{step}</span>
          </li>
        ))}
      </ol>
      <div>
        <a
          href={t3ProvidersLink(coarse)}
          target={coarse ? "_blank" : undefined}
          rel="noreferrer"
          className="kin-press inline-flex h-10 items-center gap-2 rounded-xl bg-fill-2 px-3.5 text-[13.5px] font-medium hover:bg-hover max-md:h-11"
        >
          {t("accounts.t3.open")}
          <ExternalLinkIcon size={14} aria-hidden="true" />
        </a>
      </div>
    </div>
  );
}

const PAPER = ["#00c972", "#ff9800", "#9159fe", "#1084fe", "#ff309b", "#3be39a"];

/** Twelve bits of paper, as when a person signs in to Kinbot. Decoration: none with reduced motion. */
export function Paper() {
  return (
    <span className="kin-account-paper" aria-hidden="true">
      {[...PAPER, ...PAPER].map((color, i) => (
        <i
          key={i}
          style={
            {
              background: color,
              "--x": `${(i - 5.5) * 34}px`,
              "--y": `${(i % 4) * 26 - 110}px`,
              "--r": `${i * 123 - 300}deg`,
              animationDelay: `${(i % 3) * 50}ms`,
            } as CSSProperties
          }
        />
      ))}
    </span>
  );
}
