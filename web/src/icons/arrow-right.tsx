import { createIcon } from "./create-icon";

/** Right */
export const ArrowRightIcon = /* @__PURE__ */ createIcon("arrow-right", "ArrowRightIcon", () => (
  <>
    <path
      d="M4.5 12h15"
      fill="none"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M13.5 6l6 6-6 6"
      fill="none"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
