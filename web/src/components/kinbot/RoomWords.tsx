// What a bot says in a room or a topic. As in its own chat, its files open here and the pictures, videos and sounds it shows are
// shown: they are in its folder, or in the project folder the room works in together.
import { useContext, useMemo, useState, type ComponentPropsWithoutRef } from "react";
import { parseThreadLink } from "../../lib/botMessages";
import type { MemberView, RoomView } from "../../lib/rooms";
import { defaultUrlTransform } from "../../lib/safeUrl";
import { WorkspaceFileContext, useWorkspaceFile } from "../../lib/workspaceFile";
import { messageMediaPath, workspaceFileKind } from "../../lib/workspaceLinks";
import { useApp } from "../../store";
import { MessageFileStack } from "../MessageFileStack";
import { MessageImages } from "../ImageViewer";
import { MessageMedia } from "../MessageMedia";
import { RichMarkdown } from "../RichMarkdown";
import { WorkspaceResourceViewer } from "../WorkspaceResource";
import { RoomBotLink } from "./RoomBotLink";

function RoomLink(props: ComponentPropsWithoutRef<"a"> & { node?: unknown }) {
  const workspace = useContext(WorkspaceFileContext);
  const { href, children } = props;
  const path = href && workspace ? messageMediaPath(href, workspace.workspaceRoot) : null;
  if (path)
    return (
      <button type="button" className="text-left underline" onClick={() => workspace!.openFile(path)}>
        {children}
      </button>
    );
  // A file nobody can open from here is its name, not an address of the app's.
  if (href && !/^[a-z][a-z\d+.-]*:|^\/\/|^[?#]/i.test(href) && /\.[a-z\d]{1,12}$/i.test(href)) return <>{children}</>;
  return <RoomBotLink {...props} />;
}
const COMPONENTS = { a: RoomLink, img: MessageMedia };

function OpenFile({ path, onClose }: { path: string; onClose: () => void }) {
  const resource = useWorkspaceFile(path);
  if (!resource) return null;
  return (
    <WorkspaceResourceViewer
      resource={resource}
      title={path.split("/").at(-1)!}
      fileKind={workspaceFileKind(path)}
      onClose={onClose}
      renderText={
        /\.(md|markdown)$/i.test(path) ? (content) => <RichMarkdown bots={[]}>{content}</RichMarkdown> : undefined
      }
    />
  );
}

export function RoomWords({
  room,
  member,
  bots,
  text,
  className,
}: {
  room: Pick<RoomView, "id" | "folder">;
  member: Pick<MemberView, "slug" | "threadId">;
  bots: { slug: string; name: string }[];
  text: string;
  className: string;
}) {
  const workspaceRoot = useApp((state) => state.bots[member.slug]?.workspaceRoot);
  const [open, setOpen] = useState<string | null>(null);
  const folderOf = room.folder?.usable ? room.id : undefined;
  const workspace = useMemo(
    () => (workspaceRoot ? { workspaceRoot, threadId: member.threadId, openFile: setOpen, folderOf } : null),
    [workspaceRoot, member.threadId, folderOf],
  );
  const urlTransform = useMemo(
    () => (url: string) =>
      parseThreadLink(url) || url.startsWith("bot:") || (workspaceRoot && messageMediaPath(url, workspaceRoot))
        ? url
        : defaultUrlTransform(url),
    [workspaceRoot],
  );
  return (
    <WorkspaceFileContext value={workspace}>
      <MessageImages>
        <div data-message-body="markdown" className={className}>
          <RichMarkdown bots={bots} components={COMPONENTS} urlTransform={urlTransform}>
            {text}
          </RichMarkdown>
        </div>
        {/* The files of the room's folder have their cards under the reply (RoomReplyFiles.tsx). */}
        {!folderOf && <MessageFileStack text={text} mediaOnly />}
      </MessageImages>
      {open && <OpenFile path={open} onClose={() => setOpen(null)} />}
    </WorkspaceFileContext>
  );
}
