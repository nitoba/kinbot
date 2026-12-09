import { createIcon } from "./create-icon";

/** Read */
export const CheckCheckIcon = /* @__PURE__ */ createIcon(
  "check-check",
  "CheckCheckIcon",
  () => (
    <>
      <path
        d="M3.6 12.4l3.4 3.4 5.8-6.2"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M11 12.4l3.4 3.4 5.8-6.2"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.8],
);
