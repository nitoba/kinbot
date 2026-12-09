import { createIcon } from "./create-icon";

/** Chat */
export const MessageCircleIcon = /* @__PURE__ */ createIcon(
  "message-circle",
  "MessageCircleIcon",
  () => (
    <>
      <circle
        cx="12"
        cy="11.2"
        r="9.2"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M3.88 15.52L3.18 20.41Q3 21.7 4.28 21.45L10.4 20.26A9.2 9.2 0 0 1 3.88 15.52z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="7.8"
        cy="11.2"
        r="1.6"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="12"
        cy="11.2"
        r="1.6"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="16.2"
        cy="11.2"
        r="1.6"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, 0.3],
);
