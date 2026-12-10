// "Needs you" at the top of Settings › Connectors (board "32 · Connectors"): what is stuck on the person comes first, an
// app whose sign-in ran out, a tool that has no key or won't start, each with its one button. The apps and the tools
// report what they need; this only draws it. With nothing to do the box isn't there.
import { clsx } from "clsx";
import type { ReactNode } from "react";
import { t } from "../../lib/i18n";
import { Pill } from "../ui";

export type NeedItem = {
  /** "app:gmail", "mcp:brave-search": what a test and the page tell it by. */
  id: string;
  name: string;
  /** Why, in a few words ("Sign-in expired", "BRAVE_API_KEY is missing"). */
  line: string;
  icon: ReactNode;
  /** The button's words; the first kind of need ("sign in") is the main button. */
  action: string;
  main: boolean;
  run: () => void;
};

export function NeedsBox({ items }: { items: readonly NeedItem[] }) {
  if (items.length === 0) return null;
  return (
    <section data-connectors-needs aria-labelledby="connectors-needs-title" className="kin-cx-needs rich-tokens">
      <h3 id="connectors-needs-title" className="kin-cx-needs-title">
        {t("connectors.needs.title")}
        <span className="kin-cx-count" aria-hidden="true">
          {items.length}
        </span>
        <span className="sr-only">{t("connectors.needs.count", { count: items.length })}</span>
      </h3>
      <ul className="kin-cx-needs-list">
        {items.map((item) => (
          <li key={item.id} data-need={item.id} className="kin-cx-need">
            <span className="kin-cx-need-icon" aria-hidden="true">
              {item.icon}
            </span>
            <span className="kin-cx-need-copy">
              <span className="kin-cx-need-name">{item.name}</span>
              <span className="kin-cx-need-line">{item.line}</span>
            </span>
            <Pill
              variant={item.main ? "primary" : "soft"}
              onClick={item.run}
              aria-label={t("connectors.needs.actionFor", { action: item.action, name: item.name })}
              className={clsx("kin-cx-need-action", item.main ? "rich-primary" : "rich-outline")}
            >
              {item.action}
            </Pill>
          </li>
        ))}
      </ul>
    </section>
  );
}
