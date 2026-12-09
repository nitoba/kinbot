import { createIcon } from "./create-icon";

/** Up and right */
export const ArrowUpRightIcon = /* @__PURE__ */ createIcon(
  "arrow-up-right",
  "ArrowUpRightIcon",
  () => (
    <>
      <path
        d="M6 18L18 6"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M10 6h8v8"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, 0.7],
);
