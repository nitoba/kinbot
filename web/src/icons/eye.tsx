import { createIcon } from "./create-icon";

/** Show */
export const EyeIcon = /* @__PURE__ */ createIcon("eye", "EyeIcon", () => (
  <>
    <path
      d="M12 5C8 5 4.6 7 2.4 10.8Q1.8 12 2.4 13.2C4.6 17 8 19 12 19C16 19 19.4 17 21.6 13.2Q22.2 12 21.6 10.8C19.4 7 16 5 12 5Z"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M4.4 11.2C6 8.8 8.7 7.4 12 7.4C15.3 7.4 18 8.8 19.6 11.2"
      fill="none"
      strokeWidth="2.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <circle
      cx="12"
      cy="13"
      r="3.3"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
