import { createIcon } from "./create-icon";

/** Unread message */
export const MessageSquareDotIcon = /* @__PURE__ */ createIcon(
  "message-square-dot",
  "MessageSquareDotIcon",
  () => (
    <>
      <rect
        x="2"
        y="4.2"
        width="19"
        height="14.4"
        rx="5.5"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M2.27 14.8L2.13 20.4Q2.1 21.7 3.2 21.01L7.12 18.59A5.5 5.5 0 0 1 2.27 14.8z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="18.4"
        cy="5.8"
        r="3.4"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, 0.4],
);
