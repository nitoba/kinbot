import { createIcon } from "./create-icon";

/** Cake */
export const CakeIcon = /* @__PURE__ */ createIcon(
  "cake",
  "CakeIcon",
  () => (
    <>
      <rect
        x="3"
        y="10.6"
        width="18"
        height="10.4"
        rx="4.6"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <rect
        x="3"
        y="10.6"
        width="18"
        height="3.8"
        rx="1.9"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="8"
        cy="14.6"
        r="1.6"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="15.6"
        cy="14.6"
        r="1.6"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="10.7"
        y="7.6"
        width="2.6"
        height="4"
        rx="1.3"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M12 2.1C13.4 3.5 14 4.3 14 5.3a2 2 0 0 1-4 0C10 4.3 10.6 3.5 12 2.1z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.4],
);
