// What `![name](address)` shows in a message. Bots write it for a video or a sound as they do for a picture, and for a file of theirs or
// one they left elsewhere on their computer: each plays or opens here.
import { useContext, useState } from "react";
import { mediaFileKind } from "../lib/fileCards";
import { t } from "../lib/i18n";
import { WorkspaceFileContext, useFileAddress } from "../lib/workspaceFile";
import { messageMediaPath } from "../lib/workspaceLinks";
import { WorkspaceMessageImage } from "./WorkspaceResource";

const isWeb = (src: string) => /^(https?:)?\/\//i.test(src);

/** The first picture of a video: a phone draws none before it plays unless it is asked for a moment of it. */
export const firstFrame = (url: string) => (url.includes("#") ? url : `${url}#t=0.001`);

export function MessageMedia({ src, alt }: { src?: string | Blob; alt?: string }) {
  const workspace = useContext(WorkspaceFileContext);
  const path =
    typeof src === "string" && workspace ? messageMediaPath(src, workspace.workspaceRoot, workspace.fromPath) : null;
  const web = !path && typeof src === "string" && isWeb(src) ? src : null;
  const kind = mediaFileKind(path ?? web?.split(/[?#]/, 1)[0] ?? "");
  if ((path || web) && (kind === "video" || kind === "audio"))
    return <Player kind={kind} path={path} web={web} name={alt?.trim() || (path ?? web)!.split("/").at(-1)!} />;
  return <WorkspaceMessageImage src={src} alt={alt} />;
}

function Player({
  kind,
  path,
  web,
  name,
}: {
  kind: "video" | "audio";
  path: string | null;
  web: string | null;
  name: string;
}) {
  const file = useFileAddress(path);
  const [webFailed, setWebFailed] = useState(false);
  const url = web ?? file.url;
  if (webFailed)
    return (
      <a className="md-link" href={web!} target="_blank" rel="noreferrer">
        {name}
      </a>
    );
  if (file.failed)
    return (
      <span role="status">
        {t("res.mediaFailed", { name })}{" "}
        <button type="button" className="underline" onClick={file.retry}>
          {t("res.retry")}
        </button>
      </span>
    );
  const failed = () => (web ? setWebFailed(true) : file.fail());
  return kind === "video" ? (
    <video
      className="chat-inline-video"
      src={url ? firstFrame(url) : undefined}
      controls
      playsInline
      preload="metadata"
      aria-label={name}
      onError={failed}
    />
  ) : (
    <audio
      className="chat-inline-audio"
      src={url ?? undefined}
      controls
      preload="metadata"
      aria-label={name}
      onError={failed}
    />
  );
}
