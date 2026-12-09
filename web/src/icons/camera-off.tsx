import { createIcon } from "./create-icon";

/** Camera off */
export const CameraOffIcon = /* @__PURE__ */ createIcon(
  "camera-off",
  "CameraOffIcon",
  () => (
    <>
      <path
        d="M16.5 6.5L17.57 6.61L18.6 6.92L19.56 7.43L20.39 8.11L21.07 8.94L21.58 9.9L21.89 10.93L22 12L22 15.5L21.89 16.57L21.58 17.6L21.58 17.62L10.46 6.5zM16.99 20.95L16.5 21L7.5 21L6.43 20.89L5.4 20.58L4.44 20.07L3.61 19.39L2.93 18.56L2.42 17.6L2.11 16.57L2 15.5L2 12L2.11 10.93L2.42 9.9L2.93 8.94L3.61 8.11L3.91 7.87z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M13.4 3.4L13.87 3.45L14.32 3.58L14.73 3.8L15.1 4.1L15.4 4.47L15.62 4.88L15.75 5.33L15.8 5.8L15.8 6L15.75 6.47L15.62 6.92L15.4 7.33L15.1 7.7L14.73 8L14.32 8.22L13.87 8.35L13.4 8.4L12.36 8.4L8.54 4.58L8.6 4.47L8.9 4.1L9.27 3.8L9.68 3.58L10.13 3.45L10.6 3.4z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M13.1 9.14L13.55 9.24L14.27 9.54L14.94 9.95L15.54 10.46L16.05 11.06L16.46 11.73L16.76 12.45L16.86 12.9zM14.41 18.37L14.27 18.46L13.55 18.76L12.78 18.94L12 19L11.22 18.94L10.45 18.76L9.73 18.46L9.06 18.05L8.46 17.54L7.95 16.94L7.54 16.27L7.24 15.55L7.06 14.78L7 14L7.06 13.22L7.24 12.45L7.54 11.73L7.63 11.59zM12.4 16.36L12.38 16.37L12 16.4L11.62 16.37L11.26 16.28L10.91 16.14L10.59 15.94L10.3 15.7L10.06 15.41L9.86 15.09L9.72 14.74L9.63 14.38L9.6 14L9.63 13.62L9.64 13.6z"
        stroke="none"
        fillRule="evenodd"
        clipRule="evenodd"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M4 4l16 16"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.4],
);
