import { createIcon } from "./create-icon";

/** Bank */
export const LandmarkIcon = /* @__PURE__ */ createIcon(
  "landmark",
  "LandmarkIcon",
  () => (
    <>
      <rect
        x="4.4"
        y="9"
        width="15.2"
        height="10"
        rx="2.4"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M13.34 3.28L20.23 7.83Q21.4 8.6 20 8.6L4 8.6Q2.6 8.6 3.77 7.83L10.66 3.28Q12 2.4 13.34 3.28z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M7.6 11.2V16.4"
        fill="none"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M12 11.2V16.4"
        fill="none"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M16.4 11.2V16.4"
        fill="none"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="2.6"
        y="18.6"
        width="18.8"
        height="3.2"
        rx="1.6"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -1.0],
);
