import { createIcon } from "./create-icon";

/** Library */
export const LibraryIcon = /* @__PURE__ */ createIcon("library", "LibraryIcon", () => (
  <>
    <rect
      x="2.5"
      y="2.5"
      width="19"
      height="19"
      rx="6"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <rect
      x="5.2"
      y="6.6"
      width="3.2"
      height="12.2"
      rx="1.6"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <rect
      x="9.8"
      y="4.8"
      width="3.2"
      height="14"
      rx="1.6"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M15.9 18.8L16.1 18.8Q17.6 18.8 18.01 17.36L19.79 11.04Q20.2 9.6 18.74 9.24L18.46 9.16Q17 8.8 16.62 10.25L14.78 17.35Q14.4 18.8 15.9 18.8z"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M4.6 18.8L19.8 18.8"
      fill="none"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
