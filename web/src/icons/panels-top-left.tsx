import { createIcon } from "./create-icon";

/** Panels */
export const PanelsTopLeftIcon = /* @__PURE__ */ createIcon("panels-top-left", "PanelsTopLeftIcon", () => (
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
      d="M7 3.5h10a5 5 0 0 1 5 5V9H9.6v11.5H7a5 5 0 0 1-5-5v-7a5 5 0 0 1 5-5z"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
