import { createIcon } from "./create-icon";

/** Person */
export const UserRoundIcon = /* @__PURE__ */ createIcon(
  "user-round",
  "UserRoundIcon",
  () => (
    <>
      <path
        d="M3.6 22v-2.2a6.6 6.6 0 0 1 6.6-6.6h3.6a6.6 6.6 0 0 1 6.6 6.6V22z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <circle
        cx="12"
        cy="7.4"
        r="4.6"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M5.2 20.6V19.6a4.6 4.6 0 0 1 4.6-4.6h4.4a4.6 4.6 0 0 1 4.6 4.6v1"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -1.2],
);
