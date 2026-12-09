import { createIcon } from "./create-icon";

/** Git folder */
export const FolderGit2Icon = /* @__PURE__ */ createIcon(
  "folder-git2",
  "FolderGit2Icon",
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
        d="M5.4 16.6L8.6 16.6"
        fill="none"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M15.4 16.6L18.6 16.6"
        fill="none"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M8.6 16.6a3.4 3.4 0 1 0 6.8 0a3.4 3.4 0 1 0 -6.8 0zM10.6 16.6a1.4 1.4 0 1 1 2.8 0a1.4 1.4 0 1 1 -2.8 0z"
        stroke="none"
        fillRule="evenodd"
        clipRule="evenodd"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.7],
);
