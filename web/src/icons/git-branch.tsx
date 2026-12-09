import { createIcon } from "./create-icon";

/** Branch */
export const GitBranchIcon = /* @__PURE__ */ createIcon(
  "git-branch",
  "GitBranchIcon",
  () => (
    <>
      <path
        d="M6.4 9.6V14.4"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M17.6 10.2C17.6 12.8 15.4 13.9 12.4 14.2C9.4 14.5 6.4 14.9 6.4 17"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="6.4"
        cy="6"
        r="2.3"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M2.6 6a3.8 3.8 0 1 0 7.6 0a3.8 3.8 0 1 0 -7.6 0zM4.7 6a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0 -3.4 0z"
        stroke="none"
        fillRule="evenodd"
        clipRule="evenodd"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="17.6"
        cy="6"
        r="2.3"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M13.8 6a3.8 3.8 0 1 0 7.6 0a3.8 3.8 0 1 0 -7.6 0zM15.9 6a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0 -3.4 0z"
        stroke="none"
        fillRule="evenodd"
        clipRule="evenodd"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="6.4"
        cy="18"
        r="2.3"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M2.6 18a3.8 3.8 0 1 0 7.6 0a3.8 3.8 0 1 0 -7.6 0zM4.7 18a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0 -3.4 0z"
        stroke="none"
        fillRule="evenodd"
        clipRule="evenodd"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, 0.6],
);
