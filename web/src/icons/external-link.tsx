import { createIcon } from "./create-icon";

/** Open in new tab */
export const ExternalLinkIcon = /* @__PURE__ */ createIcon(
  "external-link",
  "ExternalLinkIcon",
  () => (
    <>
      <rect
        x="2.5"
        y="8.5"
        width="13.5"
        height="13"
        rx="4.6"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M11.5 12.5l8-8"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M13.5 4.5h6v6"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0.2, -0.5],
);
