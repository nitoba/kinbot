import { createIcon } from "./create-icon";

/** Left */
export const ArrowLeftIcon = /* @__PURE__ */ createIcon("arrow-left", "ArrowLeftIcon", () => (
  <>
    <path
      d="M19.5 12h-15"
      fill="none"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M10.5 6l-6 6 6 6"
      fill="none"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
