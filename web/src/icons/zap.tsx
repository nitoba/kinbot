import { createIcon } from "./create-icon";

/** Fast */
export const ZapIcon = /* @__PURE__ */ createIcon("zap", "ZapIcon", () => (
  <>
    <circle
      cx="12"
      cy="12"
      r="9"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M13.54 3.37L5.46 12.43Q4.6 13.4 5.9 13.4L9.5 13.4Q10.8 13.4 10.61 14.69L9.79 20.31Q9.6 21.6 10.46 20.62L18.54 11.38Q19.4 10.4 18.1 10.4L14.5 10.4Q13.2 10.4 13.39 9.11L14.21 3.69Q14.4 2.4 13.54 3.37z"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
