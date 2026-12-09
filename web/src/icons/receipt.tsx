import { createIcon } from "./create-icon";

/** Receipt */
export const ReceiptIcon = /* @__PURE__ */ createIcon(
  "receipt",
  "ReceiptIcon",
  () => (
    <>
      <path
        d="M9.5 2L14.5 2Q19 2 19 6.5L19 20Q19 21.2 18.09 20.42L17.28 19.72Q16.67 19.2 16.06 19.72L14.94 20.68Q14.33 21.2 13.72 20.68L12.61 19.72Q12 19.2 11.39 19.72L10.28 20.68Q9.67 21.2 9.06 20.68L7.94 19.72Q7.33 19.2 6.72 19.72L5.91 20.42Q5 21.2 5 20L5 6.5Q5 2 9.5 2z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M8.8 8H15.2"
        fill="none"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M8.8 12.2H15.2"
        fill="none"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M8.8 16.4H12.4"
        fill="none"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, 0.6],
);
