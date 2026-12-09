import { createIcon } from "./create-icon";

/** Restore from archive */
export const ArchiveRestoreIcon = /* @__PURE__ */ createIcon(
  "archive-restore",
  "ArchiveRestoreIcon",
  () => (
    <>
      <rect
        x="3.5"
        y="8"
        width="17"
        height="14"
        rx="5"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <rect
        x="2"
        y="3"
        width="20"
        height="6.6"
        rx="3.3"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M8.8 17l3.2-3.2 3.2 3.2"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M12 14.4v5.6"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.3],
);
