import { createIcon } from "./create-icon";

/** People */
export const UsersIcon = /* @__PURE__ */ createIcon(
  "users",
  "UsersIcon",
  () => (
    <>
      <path
        d="M16.4 14.8a4 4 0 0 1 4.2 4v1.4"
        fill="none"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="17.2"
        cy="8.8"
        r="3"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M3.2 22v-2.4a5.4 5.4 0 0 1 5.4-5.4h2.6a5.4 5.4 0 0 1 5.4 5.4V22z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <circle
        cx="9.8"
        cy="7.6"
        r="4"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M4.6 20.4V19.6a4.2 4.2 0 0 1 4.2-4.2h2.4a4.2 4.2 0 0 1 4.2 4.2v.8"
        fill="none"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [-0.5, -1.4],
);
