import { createIcon } from "./create-icon";

/** Board folder */
export const FolderKanbanIcon = /* @__PURE__ */ createIcon(
  "folder-kanban",
  "FolderKanbanIcon",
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
      <rect
        x="6.2"
        y="13.8"
        width="2.8"
        height="5.6"
        rx="1.4"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="10.6"
        y="13.8"
        width="2.8"
        height="4"
        rx="1.4"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="15"
        y="13.8"
        width="2.8"
        height="5.6"
        rx="1.4"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.7],
);
