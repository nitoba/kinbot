import { createIcon } from "./create-icon";

/** No image */
export const ImageOffIcon = /* @__PURE__ */ createIcon("image-off", "ImageOffIcon", () => (
  <>
    <rect
      x="2"
      y="4"
      width="20"
      height="16"
      rx="5"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <circle
      cx="16.4"
      cy="9.2"
      r="2.3"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M6.49 16.69L8.51 13.16Q9.4 11.6 10.4 13.1L12.22 15.84Q13 17 13.95 15.97L14.45 15.43Q15.4 14.4 16.25 15.51L17.27 16.85Q18.6 18.6 16.4 18.6L7.6 18.6Q5.4 18.6 6.49 16.69z"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M4 4L20 20"
      fill="none"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
