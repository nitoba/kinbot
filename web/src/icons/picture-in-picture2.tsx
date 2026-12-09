import { createIcon } from "./create-icon";

/** Picture in picture */
export const PictureInPicture2Icon = /* @__PURE__ */ createIcon("picture-in-picture2", "PictureInPicture2Icon", () => (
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
    <path
      d="M7 4H17A5 5 0 0 1 22 9V15A5 5 0 0 1 17 20H7A5 5 0 0 1 2 15V9A5 5 0 0 1 7 4zM7 6.6H17A2.4 2.4 0 0 1 19.4 9V15A2.4 2.4 0 0 1 17 17.4H7A2.4 2.4 0 0 1 4.6 15V9A2.4 2.4 0 0 1 7 6.6z"
      stroke="none"
      fillRule="evenodd"
      clipRule="evenodd"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <rect
      x="10.4"
      y="10"
      width="7.6"
      height="5.8"
      rx="2.2"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
