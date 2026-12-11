// "Needs you" at the top of Settings › Connectors (board "32 · Connectors"): what is stuck on the person comes first, an
// app whose sign-in ran out, a tool that has no key or won't start, each with its one button. The apps and the tools
// report what they need; this only draws it. With nothing to do the box isn't there.
import type { ReactNode } from "react";
import { t } from "../../lib/i18n";
import { Pill } from "../ui";
import { Badge, Bone, Card, useListMotion } from "./finish";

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
  const list = useListMotion<HTMLUListElement>();
  if (items.length === 0) return null;
  // One main button: the first thing to sign in to. The others are quieter.
  const first = items.find((item) => item.main)?.id;
  return (
    <Card
      as="section"
      tone="warn"
      data-connectors-needs
      aria-labelledby="connectors-needs-title"
      className="kin-cx-needs rich-tokens"
    >
      <h3 id="connectors-needs-title" className="kin-cx-needs-title">
        {t("connectors.needs.title")}
        <span aria-hidden="true">
          <Badge tone="warn">{items.length}</Badge>
        </span>
        <span className="sr-only">{t("connectors.needs.count", { count: items.length })}</span>
      </h3>
      <ul ref={list} className="kin-cx-needs-list">
        {items.map((item) => (
          <li key={item.id} data-key={item.id} data-need={item.id} className="kin-cx-need">
            <span className="kin-cx-need-icon" aria-hidden="true">
              {item.icon}
            </span>
            <span className="kin-cx-need-copy">
              <span className="kin-cx-need-name">{item.name}</span>
              <span className="kin-cx-need-line">{item.line}</span>
            </span>
            <Pill
              variant={item.id === first ? "primary" : "soft"}
              onClick={item.run}
              aria-label={t("connectors.needs.actionFor", { action: item.action, name: item.name })}
              className="kin-cx-need-action"
            >
              {item.action}
            </Pill>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** The box's shape while the page finds out: as many rows as last time. */
export function NeedsShape({ rows }: { rows: number }) {
  return (
    <Card className="kin-cx-needs">
      <div className="kin-cx-needs-title h-6">
        <Bone width={128} height={12} radius={6} />
      </div>
      <div className="kin-cx-needs-list">
        {Array.from({ length: rows }, (_, index) => (
          <div key={index} className="kin-cx-need">
            <Bone width={40} height={40} radius={12} className="shrink-0" />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <Bone width={112} height={11} radius={6} />
              <Bone width={176} height={9} radius={5} />
            </div>
            <Bone width={92} height={38} radius={10} className="max-sm:hidden" />
          </div>
        ))}
      </div>
    </Card>
  );
}
