import { createIcon } from "./create-icon";

/** Bot */
export const BotIcon = /* @__PURE__ */ createIcon(
  "bot",
  "BotIcon",
  () => (
    <>
      <rect
        x="2.5"
        y="7"
        width="19"
        height="15"
        rx="7"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M12 5v3"
        fill="none"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="12"
        cy="4"
        r="2"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="7.2"
        y="11.2"
        width="3.4"
        height="6"
        rx="1.7"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="13.4"
        y="11.2"
        width="3.4"
        height="6"
        rx="1.7"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.8],
);
