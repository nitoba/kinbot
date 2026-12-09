import { createIcon } from "./create-icon";

/** Slash */
export const SlashIcon = /* @__PURE__ */ createIcon("slash", "SlashIcon", () => (
  <>
    <rect
      x="3"
      y="3"
      width="18"
      height="18"
      rx="6"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M8.4 17.6L15.6 6.4"
      fill="none"
      strokeWidth="3.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
