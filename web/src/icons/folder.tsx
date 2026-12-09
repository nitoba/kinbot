import { createIcon } from "./create-icon";

/** Folder */
export const FolderIcon = /* @__PURE__ */ createIcon(
  "folder",
  "FolderIcon",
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
        d="M7 6h10a5 5 0 0 1 5 5v5a5 5 0 0 1-5 5H7a5 5 0 0 1-5-5v-5a5 5 0 0 1 5-5zM7.2 8.6a2.6 2.6 0 0 0-2.6 2.6v4.6a2.6 2.6 0 0 0 2.6 2.6h9.6a2.6 2.6 0 0 0 2.6-2.6v-4.6a2.6 2.6 0 0 0-2.6-2.6z"
        stroke="none"
        fillRule="evenodd"
        clipRule="evenodd"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M2 11V7a3 3 0 0 1 3-3h3.6c.8 0 1.5.3 2 .9L11.8 6H17a5 5 0 0 1 5 5z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.7],
);
