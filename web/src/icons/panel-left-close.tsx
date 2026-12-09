import { createIcon } from "./create-icon";

/** Close sidebar */
export const PanelLeftCloseIcon = /* @__PURE__ */ createIcon("panel-left-close", "PanelLeftCloseIcon", () => (
  <>
    <rect
      x="2"
      y="3.5"
      width="20"
      height="17"
      rx="5"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M7 3.5h2.6v17H7a5 5 0 0 1-5-5v-7a5 5 0 0 1 5-5z"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M17.4 8.8L14.4 12L17.4 15.2"
      fill="none"
      strokeWidth="2.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
