import { createIcon } from "./create-icon";

/** Health */
export const HeartPulseIcon = /* @__PURE__ */ createIcon(
  "heart-pulse",
  "HeartPulseIcon",
  () => (
    <>
      <path
        d="M12 21.2C5 16.5 2.4 13 2.4 8.9 2.4 5.7 4.8 3.4 7.6 3.4c1.9 0 3.6 1 4.4 2.8.8-1.8 2.5-2.8 4.4-2.8 2.8 0 5.2 2.3 5.2 5.5 0 4.1-2.6 7.6-9.6 12.3z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M5.2 12.4L8.6 12.4L10.6 8.2L13.4 15.6L15.2 12.4L18.8 12.4"
        fill="none"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, 0.3],
);
