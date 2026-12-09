import { createIcon } from "./create-icon";

/** Right panel */
export const PanelRightIcon = /* @__PURE__ */ createIcon("panel-right", "PanelRightIcon", () => (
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
      d="M17 3.5h-2.6v17H17a5 5 0 0 0 5-5v-7a5 5 0 0 0-5-5z"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
