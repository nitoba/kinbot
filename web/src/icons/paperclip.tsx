import { createIcon } from "./create-icon";

/** Attach */
export const PaperclipIcon = /* @__PURE__ */ createIcon(
  "paperclip",
  "PaperclipIcon",
  () => (
    <>
      <path
        d="M17 6.8V15.4a5 5 0 0 1-10 0V7a2.5 2.5 0 0 1 5 0V14.6"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.5],
);
