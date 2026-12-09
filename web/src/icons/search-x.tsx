import { createIcon } from "./create-icon";

/** No results */
export const SearchXIcon = /* @__PURE__ */ createIcon(
  "search-x",
  "SearchXIcon",
  () => (
    <>
      <circle
        cx="10.5"
        cy="10.5"
        r="6.6"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M10.5 2.5a8 8 0 1 0 0 16a8 8 0 1 0 0-16zM10.5 5.6a4.9 4.9 0 1 1 0 9.8a4.9 4.9 0 1 1 0-9.8z"
        stroke="none"
        fillRule="evenodd"
        clipRule="evenodd"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M16.4 16.4l3.7 3.7"
        fill="none"
        strokeWidth="3.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M8.6 8.6L12.4 12.4"
        fill="none"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M12.4 8.6L8.6 12.4"
        fill="none"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, 0.2],
);
