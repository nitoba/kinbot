import { createIcon } from "./create-icon";

/** Conversation */
export const MessagesSquareIcon = /* @__PURE__ */ createIcon(
  "messages-square",
  "MessagesSquareIcon",
  () => (
    <>
      <rect
        x="8"
        y="2.5"
        width="14"
        height="11"
        rx="5"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <rect
        x="2"
        y="8.6"
        width="14.5"
        height="10.6"
        rx="4.6"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M2.23 16.02L2.13 20.7Q2.1 22 3.18 21.27L6.28 19.19A4.6 4.6 0 0 1 2.23 16.02z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, 0.3],
);
