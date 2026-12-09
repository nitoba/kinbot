import { createIcon } from "./create-icon";

/** Open folder */
export const FolderOpenIcon = /* @__PURE__ */ createIcon(
  "folder-open",
  "FolderOpenIcon",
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
        d="M9.6 13.4L19.6 13.4Q21.8 13.4 20.9 15.41L19.46 18.63Q18.4 21 15.8 21L5 21Q2.4 21 3.83 18.83L6.19 15.24Q7.4 13.4 9.6 13.4z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.7],
);
