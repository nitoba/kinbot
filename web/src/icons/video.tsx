import { createIcon } from "./create-icon";

/** Video */
export const VideoIcon = /* @__PURE__ */ createIcon("video", "VideoIcon", () => (
  <>
    <rect
      x="2"
      y="6.5"
      width="14.5"
      height="11"
      rx="4.5"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M6.5 6.5H12A4.5 4.5 0 0 1 16.5 11V13A4.5 4.5 0 0 1 12 17.5H6.5A4.5 4.5 0 0 1 2 13V11A4.5 4.5 0 0 1 6.5 6.5zM6.5 9.1H12A1.9 1.9 0 0 1 13.9 11V13A1.9 1.9 0 0 1 12 14.9H6.5A1.9 1.9 0 0 1 4.6 13V11A1.9 1.9 0 0 1 6.5 9.1z"
      stroke="none"
      fillRule="evenodd"
      clipRule="evenodd"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M18.93 8.61L20.77 7.19Q21.8 6.4 21.8 7.7L21.8 16.3Q21.8 17.6 20.77 16.81L18.93 15.39Q17.9 14.6 17.9 13.3L17.9 10.7Q17.9 9.4 18.93 8.61z"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
