// fork: the sidebar's collapse and expand (Guide · Sidebar). The two rails are one <aside>, so a toggle is a width
// change and the CSS animates it with keyframes (fork-motion.css). The rail only needs two facts from here: which way
// it just moved, and a signal to stop calling it "moving" once the animation ends, so nothing stays clipped after it.
import { useState, type AnimationEvent, type CSSProperties } from "react";

export type SidebarMotion = "expanding" | "collapsing";

/** The collapsed rail's width in px: the column of faces is centred in it and never moves. */
export const RAIL_WIDTH = 72;

/** `--kin-sidebar-w` is the width the rail grows to or shrinks from (the user's own width), which keyframes cannot know. */
export type SidebarMotionStyle = CSSProperties & { "--kin-sidebar-w": string };

/**
 * `compact` is the rail's state, `enabled` is false where the sidebar is a full-screen list (a phone) and has no rail.
 * The motion is derived while rendering, so the class lands on the same commit as the new width: no flash of the end state.
 */
export function useSidebarMotion(compact: boolean, enabled: boolean, expandedWidth: number) {
  const [state, setState] = useState<{ compact: boolean; motion?: SidebarMotion }>({ compact });
  if (state.compact !== compact)
    setState({ compact, motion: enabled ? (compact ? "collapsing" : "expanding") : undefined });
  const style: SidebarMotionStyle = { "--kin-sidebar-w": `${expandedWidth}px` };
  return {
    className: state.motion && `kin-sidebar-${state.motion}`,
    style,
    // Animations of faces and shimmers bubble up here: only the rail's own end clears the class.
    onAnimationEnd: (event: AnimationEvent) => {
      if (event.target === event.currentTarget)
        setState((current) => (current.motion ? { compact: current.compact } : current));
    },
  };
}
