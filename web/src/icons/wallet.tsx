import { createIcon } from "./create-icon";

/** Wallet */
export const WalletIcon = /* @__PURE__ */ createIcon(
  "wallet",
  "WalletIcon",
  () => (
    <>
      <rect
        x="2.5"
        y="4.5"
        width="19"
        height="16.5"
        rx="5.5"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M2.5 10V10a5.5 5.5 0 0 1 5.5-5.5h8a5.5 5.5 0 0 1 5.5 5.5V10z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M16.3 12.4H18.9A3.1 3.1 0 0 1 22 15.5V15.5A3.1 3.1 0 0 1 18.9 18.6H16.3A3.1 3.1 0 0 1 13.2 15.5V15.5A3.1 3.1 0 0 1 16.3 12.4zM15.9 15.5a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0 -2.6 0z"
        stroke="none"
        fillRule="evenodd"
        clipRule="evenodd"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [-0.2, -0.8],
);
