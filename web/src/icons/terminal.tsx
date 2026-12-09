import { createIcon } from "./create-icon";

/** Terminal */
export const TerminalIcon = /* @__PURE__ */ createIcon("terminal", "TerminalIcon", () => (
  <>
    <rect
      x="2.5"
      y="3.5"
      width="19"
      height="17"
      rx="6"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M7 8.6L10.6 12L7 15.4"
      fill="none"
      strokeWidth="2.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M13 15.6H17.4"
      fill="none"
      strokeWidth="2.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
