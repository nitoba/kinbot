import { createIcon } from "./create-icon";

/** Next */
export const ChevronRightIcon = /* @__PURE__ */ createIcon(
  "chevron-right",
  "ChevronRightIcon",
  () => (
    <>
      <path
        d="M9.6 5.8l6.2 6.2-6.2 6.2"
        fill="none"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [-0.7, 0],
);
