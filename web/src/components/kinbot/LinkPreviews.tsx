// (#302) Link cards under a bot's reply (Pencil section 42, frame 02 and state sheet 6): the picture, the site with its icon,
// the title and a line of description, so a reply with three links reads as three places. The gateway fetches them behind its
// guard (server/link-preview.mts); the picture comes from the gateway too, drawn again there, never from the site. A link it
// can't preview is a plain link with "no preview"; with previews off in Settings › Appearance nothing is drawn and nothing asked.
import { useState } from "react";
import { GlobeIcon, LinkIcon } from "../../icons";
import { isExecutorUrl } from "../../lib/executor";
import { t } from "../../lib/i18n";
import { previewImageUrl, previewLinks, useLinkPreview, type LinkPreview } from "../../lib/kinbot/linkPreviews";
import { siteIconUrl } from "../../lib/siteIcons";
import { useApp } from "../../store";
import "./hold-links-location.css";

/** "exemplo.com.br/oferta": the address as a person reads it, without the scheme and "www.". */
const readable = (url: string) => {
  const parsed = new URL(url);
  const path = `${parsed.pathname === "/" ? "" : parsed.pathname}${parsed.search}`;
  return `${parsed.hostname.replace(/^www\./, "")}${path}`;
};

function SiteMark({ host }: { host: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? (
    <GlobeIcon size={12} aria-hidden="true" className="kin-link-favicon" />
  ) : (
    <img
      src={siteIconUrl(host)}
      alt=""
      aria-hidden="true"
      loading="lazy"
      className="kin-link-favicon"
      onError={() => setFailed(true)}
    />
  );
}

function Card({ preview }: { preview: LinkPreview }) {
  const [pictureFailed, setPictureFailed] = useState(false);
  const host = new URL(preview.url).hostname;
  const picture = preview.image && !pictureFailed;
  return (
    <a
      href={preview.url}
      target="_blank"
      rel="noreferrer noopener"
      className="kin-link-card"
      data-has-picture={picture ? "" : undefined}
    >
      {picture && (
        <img
          src={previewImageUrl(preview.url)}
          alt=""
          loading="lazy"
          decoding="async"
          className="kin-link-picture"
          onError={() => setPictureFailed(true)}
        />
      )}
      <span className="kin-link-text">
        <span className="kin-link-site">
          <SiteMark host={host} />
          <span className="truncate">{preview.site}</span>
        </span>
        <span className="kin-link-title">{preview.title}</span>
        {preview.description && <span className="kin-link-description">{preview.description}</span>}
      </span>
    </a>
  );
}

function Preview({ url }: { url: string }) {
  const state = useLinkPreview(url);
  if (state === "loading")
    return (
      <span className="kin-link-card kin-link-loading shimmer-container" aria-hidden="true">
        <span className="kin-link-text">
          <span className="kin-skeleton shimmer shimmer-bg h-3 w-28" />
          <span className="kin-skeleton shimmer shimmer-bg h-3.5 w-52" />
          <span className="kin-skeleton shimmer shimmer-bg h-3 w-40" />
        </span>
      </span>
    );
  if (state === "none")
    return (
      <a href={url} target="_blank" rel="noreferrer noopener" className="kin-link-plain">
        <LinkIcon size={14} aria-hidden="true" />
        <span className="kin-link-plain-url">{readable(url)}</span>
        <span className="kin-link-plain-note">{t("linkPreview.noPreview")}</span>
      </a>
    );
  return <Card preview={state} />;
}

export function LinkPreviews({ text }: { text: string }) {
  const on = useApp((state) => state.settings?.linkPreviews !== false);
  const executorUrl = useApp((state) => state.executorUrl);
  if (!on) return null;
  // A sign-in link to the person's Executor is a Connect card already; it is never fetched.
  const links = previewLinks(text, (url) => isExecutorUrl(url, executorUrl));
  if (!links.length) return null;
  return (
    <ul className="kin-link-previews" aria-label={t("linkPreview.list")}>
      {links.map((url) => (
        <li key={url}>
          <Preview url={url} />
        </li>
      ))}
    </ul>
  );
}
