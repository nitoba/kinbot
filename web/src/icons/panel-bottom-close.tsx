import { createIcon } from "./create-icon";

/** Close bottom panel */
export const PanelBottomCloseIcon = /* @__PURE__ */ createIcon("panel-bottom-close", "PanelBottomCloseIcon", () => (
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
      d="M2 12.9h20v2.6a5 5 0 0 1-5 5H7a5 5 0 0 1-5-5z"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M8.8 6.4L12 9.6L15.2 6.4"
      fill="none"
      strokeWidth="2.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
