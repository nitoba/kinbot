import { createIcon } from "./create-icon";

/** Pending */
export const CircleDashedIcon = /* @__PURE__ */ createIcon("circle-dashed", "CircleDashedIcon", () => (
  <>
    <circle
      cx="12"
      cy="12"
      r="6.4"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M10.32 4.08A8.1 8.1 0 0 1 13.68 4.08M18.02 6.58A8.1 8.1 0 0 1 19.7 9.5M19.7 14.5A8.1 8.1 0 0 1 18.02 17.42M13.68 19.92A8.1 8.1 0 0 1 10.32 19.92M5.98 17.42A8.1 8.1 0 0 1 4.3 14.5M4.3 9.5A8.1 8.1 0 0 1 5.98 6.58"
      fill="none"
      strokeWidth="2.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
