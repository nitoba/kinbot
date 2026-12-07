// fork: the sidebar's brand row (Guide · Sidebar): the logo and the name. On the rail the logo is the Expand button:
// on hover or focus it turns into the Expand icon (a cross-fade), as the guide's "Hover brand" frame shows. The logo's
// bulb is the T3 connection and whether a bot works (lib/fork/markState.ts).
import { type Ref, type ReactNode } from "react";
import { PanelLeftOpen } from "lucide-react";
import { PRODUCT_NAME } from "../../../../shared/brand.mts";
import { MARK_STATUS, markLabel } from "../../lib/fork/markState";
import { useMarkState } from "../../lib/fork/useMarkState";
import { KinbotMark } from "./KinbotMark";

/** Expanded: the logo, the name and what sits at the right (search, collapse). */
export function SidebarBrand({ children, profile }: { children: ReactNode; profile?: ReactNode }) {
  const state = useMarkState();
  return (
    <div className="sidebar-header kin-brand flex h-12 shrink-0 items-center gap-3 pr-2 pl-4">
      <KinbotMark size={40} state={state} className="shrink-0" />
      <span className="font-display min-w-0 flex-1 truncate text-base font-semibold tracking-[-0.2px]! text-fg">
        {PRODUCT_NAME}
        {/* The footer already says "T3 connected"; the name only adds what is wrong or busy. */}
        {state !== "ok" && <span className="sr-only"> · {MARK_STATUS[state]}</span>}
      </span>
      <div className="flex shrink-0 items-center gap-1">
        {profile}
        {children}
      </div>
    </div>
  );
}

/** Collapsed: the logo that expands the sidebar. */
export function RailBrand({ onExpand, buttonRef }: { onExpand: () => void; buttonRef?: Ref<HTMLButtonElement> }) {
  const state = useMarkState();
  return (
    <div className="flex h-[60px] shrink-0 items-center justify-center">
      <button
        ref={buttonRef}
        type="button"
        onClick={onExpand}
        title="Expand sidebar (⌘B)"
        aria-label="Expand sidebar"
        aria-keyshortcuts="Meta+B"
        aria-description={markLabel(PRODUCT_NAME, state)}
        className="kin-brand-toggle relative grid size-9 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <span className="kin-brand-face">
          <KinbotMark size={34} state={state} />
        </span>
        <span className="kin-brand-expand absolute inset-0 grid place-items-center rounded-full border border-line bg-elevated text-fg">
          <PanelLeftOpen size={16} aria-hidden="true" />
        </span>
      </button>
    </div>
  );
}
