import { createIcon } from "./create-icon";

/** Square x */
export const SquareXIcon = /* @__PURE__ */ createIcon("square-x", "SquareXIcon", () => (
  <>
    <rect
      x="3"
      y="3"
      width="18"
      height="18"
      rx="6"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M9 3H15A6 6 0 0 1 21 9V15A6 6 0 0 1 15 21H9A6 6 0 0 1 3 15V9A6 6 0 0 1 9 3zM9 5.8H15A3.2 3.2 0 0 1 18.2 9V15A3.2 3.2 0 0 1 15 18.2H9A3.2 3.2 0 0 1 5.8 15V9A3.2 3.2 0 0 1 9 5.8z"
      stroke="none"
      fillRule="evenodd"
      clipRule="evenodd"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M8.9 8.9L15.1 15.1"
      fill="none"
      strokeWidth="2.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M15.1 8.9L8.9 15.1"
      fill="none"
      strokeWidth="2.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
