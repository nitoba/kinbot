import { createIcon } from "./create-icon";

/** Fullscreen */
export const MaximizeIcon = /* @__PURE__ */ createIcon("maximize", "MaximizeIcon", () => (
  <>
    <rect
      x="7.6"
      y="7.6"
      width="8.8"
      height="8.8"
      rx="3.2"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M3.8 9.8V7a3.2 3.2 0 0 1 3.2-3.2h2.8"
      fill="none"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M20.2 9.8V7a3.2 3.2 0 0 0-3.2-3.2h-2.8"
      fill="none"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M3.8 14.2V17a3.2 3.2 0 0 0 3.2 3.2h2.8"
      fill="none"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M20.2 14.2V17a3.2 3.2 0 0 1-3.2 3.2h-2.8"
      fill="none"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
