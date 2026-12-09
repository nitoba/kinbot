import { createIcon } from "./create-icon";

/** Share */
export const Share2Icon = /* @__PURE__ */ createIcon("share2", "Share2Icon", () => (
  <>
    <circle
      cx="12.5"
      cy="12"
      r="6.2"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M6.2 12L17.8 5.6"
      fill="none"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M6.2 12L17.8 18.4"
      fill="none"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <circle
      cx="17.8"
      cy="5.6"
      r="3.2"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <circle
      cx="6.2"
      cy="12"
      r="3.2"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <circle
      cx="17.8"
      cy="18.4"
      r="3.2"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
