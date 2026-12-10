// The sidebar's brand row (Guide · Sidebar): the logo and the name. On the rail the logo is the Expand button:
// on hover or focus it turns into the Expand icon (a cross-fade), as the guide's "Hover brand" frame shows. The logo's
// bulb is the T3 connection and whether a bot works (lib/kinbot/markState.ts).
import { type Ref, type ReactNode } from "react";
import { clsx } from "clsx";
import { PanelLeftOpenIcon } from "../../icons";
import { PRODUCT_NAME } from "../../../../shared/brand.mts";
import { MARK_STATUS, markLabel } from "../../lib/kinbot/markState";
import { useMarkState } from "../../lib/kinbot/useMarkState";
import { useHealthIssue, type HealthIssue } from "../../lib/kinbot/health";
import { openHealth } from "../../store";
import { KinbotMark } from "./KinbotMark";
import { t } from "../../lib/i18n";

/** Expanded: the logo, the name and what sits at the right (search, collapse). */
export function SidebarBrand({ children, profile }: { children: ReactNode; profile?: ReactNode }) {
  const state = useMarkState();
  const issue = useHealthIssue();
  return (
    <div className="sidebar-header kin-brand flex h-12 shrink-0 items-center gap-3 pr-2 pl-4">
      <KinbotMark size={40} state={state} className="shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="font-display block truncate text-base leading-5 font-semibold tracking-[-0.2px]! text-fg">
          {PRODUCT_NAME}
          {/* The footer already says "T3 connected"; the name only adds what is wrong or busy. */}
          {state !== "ok" && <span className="sr-only"> · {MARK_STATUS[state]}</span>}
        </span>
        {/* Something on the Health page isn't fine: the brand says so and opens it (issue #69) */}
        {issue.count > 0 && <HealthLink issue={issue} />}
      </span>
      <div className="flex shrink-0 items-center gap-1">
        {profile}
        {children}
      </div>
    </div>
  );
}

/** "2 need a look": under the name, in the colour of the worst state, one tap to the Health page. */
function HealthLink({ issue }: { issue: HealthIssue }) {
  return (
    <button
      type="button"
      key={`${issue.state}:${issue.count}`}
      data-health-link
      data-state={issue.state}
      onClick={openHealth}
      className={clsx(
        "kin-health-link kin-swap flex max-w-full items-center gap-1.5 truncate rounded text-left text-[11.5px] leading-4 font-medium hover:underline focus-visible:outline-2 focus-visible:outline-accent",
        issue.state === "problem" ? "text-danger-text" : "text-warn-text",
      )}
    >
      <span
        aria-hidden="true"
        className={clsx("size-1.5 shrink-0 rounded-full", issue.state === "problem" ? "bg-danger" : "bg-warn")}
      />
      <span className="truncate">{issue.count === 1 ? "1 needs a look" : `${issue.count} need a look`}</span>
    </button>
  );
}

/** Collapsed: the logo that expands the sidebar. */
export function RailBrand({ onExpand, buttonRef }: { onExpand: () => void; buttonRef?: Ref<HTMLButtonElement> }) {
  const state = useMarkState();
  const issue = useHealthIssue();
  return (
    <div className="flex h-[60px] shrink-0 items-center justify-center">
      <button
        ref={buttonRef}
        type="button"
        onClick={onExpand}
        title={t("sidebar.expandShortcut")}
        aria-label={t("sidebar.expand")}
        aria-keyshortcuts="Meta+B"
        aria-description={`${markLabel(PRODUCT_NAME, state)}${issue.count ? ` · ${issue.count === 1 ? "1 needs a look" : `${issue.count} need a look`}` : ""}`}
        className="kin-brand-toggle relative grid size-9 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <span className="kin-brand-face">
          <KinbotMark size={34} state={state} />
        </span>
        {/* The rail has no room for words, so a dot in the state's colour; opening the sidebar shows the link */}
        {issue.count > 0 && (
          <span
            aria-hidden="true"
            data-health-dot
            data-state={issue.state}
            className={clsx(
              "kin-count absolute -top-0.5 -right-0.5 size-2.5 rounded-full border-2 border-sidebar",
              issue.state === "problem" ? "bg-danger" : "bg-warn",
            )}
          />
        )}
        <span className="kin-brand-expand absolute inset-0 grid place-items-center rounded-full border border-line bg-elevated text-fg">
          <PanelLeftOpenIcon size={16} aria-hidden="true" />
        </span>
      </button>
    </div>
  );
}
