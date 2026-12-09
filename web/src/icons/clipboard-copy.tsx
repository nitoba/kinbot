import { createIcon } from "./create-icon";

/** Copy to clipboard */
export const ClipboardCopyIcon = /* @__PURE__ */ createIcon(
  "clipboard-copy",
  "ClipboardCopyIcon",
  () => (
    <>
      <rect
        x="3.5"
        y="4"
        width="17"
        height="18"
        rx="5"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <rect
        x="8"
        y="2"
        width="8"
        height="5.4"
        rx="2.2"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M7.6 11.6h6"
        fill="none"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M13.4 16.6Q13.4 14 16 14L19.2 14Q21.8 14 21.8 16.6L21.8 19.4Q21.8 22 19.2 22L16 22Q13.4 22 13.4 19.4zM15.9 17.2Q15.9 16.2 16.9 16.2L19.5 16.2Q20.5 16.2 20.5 17.2L20.5 18.8Q20.5 19.8 19.5 19.8L16.9 19.8Q15.9 19.8 15.9 18.8z"
        stroke="none"
        fillRule="evenodd"
        clipRule="evenodd"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [-0.7, -0.4],
);
