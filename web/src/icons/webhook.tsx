import { createIcon } from "./create-icon";

/** Webhook */
export const WebhookIcon = /* @__PURE__ */ createIcon(
  "webhook",
  "WebhookIcon",
  () => (
    <>
      <path
        d="M10.36 8.78L7.24 14.42Q5.6 17.4 9 17.4L15 17.4Q18.4 17.4 16.76 14.42L13.64 8.78Q12 5.8 10.36 8.78z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M12 5.8L5.6 17.4H18.4"
        fill="none"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="12"
        cy="5.8"
        r="3.1"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="5.6"
        cy="17.4"
        r="3"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="18.4"
        cy="17.4"
        r="3"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.3],
);
