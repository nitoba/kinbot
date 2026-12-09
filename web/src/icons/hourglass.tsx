import { createIcon } from "./create-icon";

/** Hourglass */
export const HourglassIcon = /* @__PURE__ */ createIcon("hourglass", "HourglassIcon", () => (
  <>
    <path
      d="M8.2 5L15.8 5Q17.4 5 16.61 6.39L13.9 11.13Q13.4 12 13.9 12.87L16.61 17.61Q17.4 19 15.8 19L8.2 19Q6.6 19 7.39 17.61L10.1 12.87Q10.6 12 10.1 11.13L7.39 6.39Q6.6 5 8.2 5z"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M10 19L14 19Q15.4 19 14.54 17.89L12.86 15.71Q12 14.6 11.14 15.71L9.46 17.89Q8.6 19 10 19z"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M9.4 7.2L14.6 7.2Q15.6 7.2 14.93 7.94L12.67 10.46Q12 11.2 11.33 10.46L9.07 7.94Q8.4 7.2 9.4 7.2z"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <rect
      x="4"
      y="2"
      width="16"
      height="3.6"
      rx="1.8"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <rect
      x="4"
      y="18.4"
      width="16"
      height="3.6"
      rx="1.8"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
