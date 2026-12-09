import { createIcon } from "./create-icon";

/** Add user */
export const UserPlusIcon = /* @__PURE__ */ createIcon(
  "user-plus",
  "UserPlusIcon",
  () => (
    <>
      <path
        d="M2.4 22v-2.2a6 6 0 0 1 6-6h2a6 6 0 0 1 6 6V22z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <circle
        cx="9.4"
        cy="7.4"
        r="4.4"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M17.75 15.4V20.6"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M15.15 18H20.35"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -1.3],
);
