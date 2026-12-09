import { createIcon } from "./create-icon";

/** Back */
export const ChevronLeftIcon = /* @__PURE__ */ createIcon(
  "chevron-left",
  "ChevronLeftIcon",
  () => (
    <>
      <path
        d="M14.4 5.8l-6.2 6.2 6.2 6.2"
        fill="none"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0.7, 0],
);
