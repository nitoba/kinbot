import { createIcon } from "./create-icon";

/** Muted */
export const VolumeXIcon = /* @__PURE__ */ createIcon(
  "volume-x",
  "VolumeXIcon",
  () => (
    <>
      <circle
        cx="11.8"
        cy="12"
        r="7.6"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M4.3 9.4L6 9.4Q6.8 9.4 7.39 8.86L10.62 5.88Q11.8 4.8 11.8 6.4L11.8 17.6Q11.8 19.2 10.62 18.12L7.39 15.14Q6.8 14.6 6 14.6L4.3 14.6Q2.8 14.6 2.8 13.1L2.8 10.9Q2.8 9.4 4.3 9.4z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M15.3 9.5L20.3 14.5"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M20.3 9.5L15.3 14.5"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [-0.2, 0],
);
