import { createIcon } from "./create-icon";

/** Down */
export const ArrowDownIcon = /* @__PURE__ */ createIcon(
  "arrow-down",
  "ArrowDownIcon",
  () => (
    <>
      <path
        d="M12 4.5v15"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M6 13.5l6 6 6-6"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.8],
);
