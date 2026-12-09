import { createIcon } from "./create-icon";

/** Sound on */
export const Volume2Icon = /* @__PURE__ */ createIcon("volume2", "Volume2Icon", () => (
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
      d="M15.19 9.35A4.3 4.3 0 0 1 15.19 14.65"
      fill="none"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M18.42 6.83A8.4 8.4 0 0 1 18.42 17.17"
      fill="none"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
