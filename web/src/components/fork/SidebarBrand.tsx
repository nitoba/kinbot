// fork: the sidebar's brand row (Guide · Sidebar): the ball and the name. On the rail the ball is the Expand button:
// on hover or focus it turns into the Expand icon (a cross-fade), as the guide's "Hover brand" frame shows.
import { type Ref, type ReactNode } from "react";
import { PanelLeftOpen } from "lucide-react";
import { PRODUCT_NAME } from "../../../../shared/brand.mts";

function Ball({ size }: { size: number }) {
  return (
    <span
      className="kin-brand-ball grid shrink-0 place-items-center rounded-full font-display font-semibold text-app"
      style={{ width: size, height: size, fontSize: size * 0.46 }}
      aria-hidden="true"
    >
      {PRODUCT_NAME[0]}
    </span>
  );
}

/** Expanded: the ball, the name and what sits at the right (search, collapse). */
export function SidebarBrand({ children, profile }: { children: ReactNode; profile?: ReactNode }) {
  return (
    <div className="sidebar-header kin-brand flex h-[52px] shrink-0 items-center gap-2.5 pr-3 pl-[22px]">
      <Ball size={28} />
      <span className="font-display min-w-0 flex-1 truncate text-[15px] font-semibold text-fg">{PRODUCT_NAME}</span>
      {profile}
      {children}
    </div>
  );
}

/** Collapsed: the ball that expands the sidebar. */
export function RailBrand({ onExpand, buttonRef }: { onExpand: () => void; buttonRef?: Ref<HTMLButtonElement> }) {
  return (
    <div className="flex h-[60px] shrink-0 items-center justify-center">
      <button
        ref={buttonRef}
        type="button"
        onClick={onExpand}
        title="Expand sidebar (⌘B)"
        aria-label="Expand sidebar"
        aria-keyshortcuts="Meta+B"
        className="kin-brand-toggle relative grid size-9 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <span className="kin-brand-face">
          <Ball size={34} />
        </span>
        <span className="kin-brand-expand absolute inset-0 grid place-items-center rounded-full border border-line bg-elevated text-fg">
          <PanelLeftOpen size={16} aria-hidden="true" />
        </span>
      </button>
    </div>
  );
}
