import { createIcon } from "./create-icon";

/** Vault */
export const VaultIcon = /* @__PURE__ */ createIcon("vault", "VaultIcon", () => (
  <>
    <rect
      x="2.5"
      y="2.8"
      width="19"
      height="17.4"
      rx="5.5"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M5.7 11.5a4.7 4.7 0 1 0 9.4 0a4.7 4.7 0 1 0 -9.4 0zM8.3 11.5a2.1 2.1 0 1 0 4.2 0a2.1 2.1 0 1 0 -4.2 0z"
      stroke="none"
      fillRule="evenodd"
      clipRule="evenodd"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M18.4 8.4V14.6"
      fill="none"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <rect
      x="5.6"
      y="19.2"
      width="3.6"
      height="2.8"
      rx="1.4"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <rect
      x="14.8"
      y="19.2"
      width="3.6"
      height="2.8"
      rx="1.4"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
