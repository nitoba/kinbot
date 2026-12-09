import { createIcon } from "./create-icon";

/** Down */
export const ChevronDownIcon = /* @__PURE__ */ createIcon(
  "chevron-down",
  "ChevronDownIcon",
  () => (
    <>
      <path
        d="M5.8 9.6l6.2 6.2 6.2-6.2"
        fill="none"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.5],
);
