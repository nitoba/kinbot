import { createIcon } from "./create-icon";

/** Up */
export const ChevronUpIcon = /* @__PURE__ */ createIcon(
  "chevron-up",
  "ChevronUpIcon",
  () => (
    <>
      <path
        d="M5.8 14.4l6.2-6.2 6.2 6.2"
        fill="none"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, 0.5],
);
