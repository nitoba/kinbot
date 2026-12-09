import { createIcon } from "./create-icon";

/** Close */
export const XIcon = /* @__PURE__ */ createIcon("x", "XIcon", () => (
  <>
    <path
      d="M6.8 6.8l10.4 10.4"
      fill="none"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M17.2 6.8L6.8 17.2"
      fill="none"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
