import { createIcon } from "./create-icon";

/** Message */
export const MessageSquareIcon = /* @__PURE__ */ createIcon(
  "message-square",
  "MessageSquareIcon",
  () => (
    <>
      <rect
        x="2"
        y="2.5"
        width="20"
        height="16"
        rx="6"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M2.29 14.35L2.13 20.3Q2.1 21.6 3.23 20.96L7.58 18.49A6 6 0 0 1 2.29 14.35z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M8 10.5L16 10.5"
        fill="none"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, 0.6],
);
