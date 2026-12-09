import { createIcon } from "./create-icon";

/** New folder */
export const FolderPlusIcon = /* @__PURE__ */ createIcon(
  "folder-plus",
  "FolderPlusIcon",
  () => (
    <>
      <rect
        x="2"
        y="6"
        width="20"
        height="15"
        rx="5"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M2 11V7a3 3 0 0 1 3-3h3.6c.8 0 1.5.3 2 .9L11.8 6H17a5 5 0 0 1 5 5z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M15.5 17.8L20.1 17.8"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M17.8 15.5L17.8 20.1"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.9],
);
