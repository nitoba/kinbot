import { createIcon } from "./create-icon";

/** Car */
export const CarIcon = /* @__PURE__ */ createIcon(
  "car",
  "CarIcon",
  () => (
    <>
      <path
        d="M2.4 15.3L2.4 15.3Q2.4 12.6 4 11.4L4.48 11.04Q5.6 10.2 6.27 8.97L7.04 7.56Q8 5.8 10 5.8L14 5.8Q16 5.8 16.96 7.56L17.73 8.97Q18.4 10.2 19.52 11.04L20 11.4Q21.6 12.6 21.6 15.3L21.6 15.3Q21.6 18 18.6 18L5.4 18Q2.4 18 2.4 15.3z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M7.44 9.43L8.16 8.57Q8.8 7.8 9.8 7.8L14.2 7.8Q15.2 7.8 15.84 8.57L16.56 9.43Q17.2 10.2 16.2 10.2L7.8 10.2Q6.8 10.2 7.44 9.43z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M3.8 13.6H4.6"
        fill="none"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M19.4 13.6H20.2"
        fill="none"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="7"
        cy="18.2"
        r="3.3"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="7"
        cy="18.2"
        r="1.2"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <circle
        cx="17"
        cy="18.2"
        r="3.3"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="17"
        cy="18.2"
        r="1.2"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
    </>
  ),
  [0, -1.4],
);
