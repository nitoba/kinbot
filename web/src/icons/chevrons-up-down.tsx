import { createIcon } from "./create-icon";

/** Select */
export const ChevronsUpDownIcon = /* @__PURE__ */ createIcon("chevrons-up-down", "ChevronsUpDownIcon", () => (
  <>
    <path
      d="M7 9.5l5-5 5 5"
      fill="none"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M7 14.5l5 5 5-5"
      fill="none"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
