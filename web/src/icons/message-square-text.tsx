import { createIcon } from "./create-icon";

/** Message text */
export const MessageSquareTextIcon = /* @__PURE__ */ createIcon(
  "message-square-text",
  "MessageSquareTextIcon",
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
        d="M7 8L17 8"
        fill="none"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M7 12.8L13 12.8"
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
