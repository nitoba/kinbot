// (beta) The files of the room's project folder that a reply names, as cards under it that open here. Which of them are there is the
// gateway's to say (server/room-folder-files.mts), and it gives the address each opens at.
import { useEffect, useState } from "react";
import { FileTextIcon, ImageIcon, VideoIcon, Volume2Icon } from "../../icons";
import type { RoomFolderFile } from "../../../../shared/room-folder.mts";
import { formatSize } from "../../lib/fileCards";
import { t } from "../../lib/i18n";
import { namedFiles } from "../../lib/kinbot/roomFolder";
import { fetchFolderFiles, type RoomView } from "../../lib/rooms";
import { RichMarkdown } from "../RichMarkdown";
import { WorkspaceResourceViewer } from "../WorkspaceResource";
import { Tile } from "./finish";
import { botTokens } from "../../lib/kinbot/botTokens";

const ICONS = { text: FileTextIcon, image: ImageIcon, audio: Volume2Icon, video: VideoIcon };

export function RoomReplyFiles({
  room,
  text,
  color,
}: {
  room: Pick<RoomView, "id" | "folder">;
  text: string;
  /** The bot's, who wrote it. */
  color: string;
}) {
  const [found, setFound] = useState<{ asked: string; files: RoomFolderFile[] }>({ asked: "", files: [] });
  const [open, setOpen] = useState<RoomFolderFile | null>(null);
  const folder = room.folder?.usable ? room.folder.path : null;
  const asked = folder ? JSON.stringify([folder, ...namedFiles(text)]) : "";
  useEffect(() => {
    const [, ...named] = asked ? (JSON.parse(asked) as string[]) : [];
    if (!named.length) return;
    let live = true;
    fetchFolderFiles(room.id, named).then(
      (files) => live && setFound({ asked, files }),
      () => {}, // the reply itself still says their names
    );
    return () => {
      live = false;
    };
  }, [room.id, asked]);
  const files = found.asked === asked ? found.files : [];
  if (!files.length) return null;
  return (
    <>
      <ul className="kin-room-files" style={botTokens(color)}>
        {files.map((file) => {
          const Icon = ICONS[file.kind];
          const at = file.path.lastIndexOf("/");
          const name = file.path.slice(at + 1);
          return (
            <li key={file.path}>
              <button
                type="button"
                className="kf-card kin-room-file"
                data-press=""
                aria-label={t("roomFile.label", { name })}
                onClick={() => setOpen(file)}
              >
                <Tile size={36} tint="bot">
                  <Icon size={18} />
                </Tile>
                <span className="min-w-0 flex-1">
                  <span className="kin-folder-name">{name}</span>
                  <span className="kin-folder-text">
                    {[at > 0 ? file.path.slice(0, at).replaceAll("/", " › ") : null, formatSize(file.size)]
                      .filter(Boolean)
                      .join("\u00a0·\u00a0")}
                  </span>
                </span>
                <span className="kin-room-file-open">{t("roomFile.open")}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {open && (
        <WorkspaceResourceViewer
          resource={{ _tag: "room-file", roomId: room.id, path: open.path }}
          title={open.path.split("/").at(-1)!}
          fileKind={open.kind}
          onClose={() => setOpen(null)}
          renderText={
            /\.(md|markdown)$/i.test(open.path)
              ? (content) => <RichMarkdown bots={[]}>{content}</RichMarkdown>
              : undefined
          }
        />
      )}
    </>
  );
}
