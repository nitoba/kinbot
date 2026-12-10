// (#125) "What each bot is good at" (`16 · Router · What each bot is good at`): one line per member, in the room's
// own words. The router reads these lines; they start from each bot's role the first time and are the person's to edit. A bot
// can't change its own: they live in the room, written only through the room's settings.
import { MAX_LINE } from "../../lib/kinbot/router";
import type { MemberView } from "../../lib/rooms";
import { Avatar } from "../Avatar";
import { t } from "../../lib/i18n";

export function RoomGoodAt({
  roomName,
  members,
  lines,
  onChange,
  disabled,
}: {
  roomName: string;
  members: readonly (Pick<MemberView, "slug" | "name" | "color" | "shape"> & { avatarImage?: string | null })[];
  lines: Record<string, string>;
  onChange: (slug: string, line: string) => void;
  disabled?: boolean;
}) {
  return (
    <section data-good-at aria-label={t("goodAt.title")} className="rounded-xl border border-line p-3">
      <h4 className="m-0 text-[13px] font-semibold">
        {t("goodAt.who", { prefix: roomName ? `#${roomName} · ` : "" })}
      </h4>
      <ul className="m-0 mt-2.5 flex list-none flex-col gap-2 p-0">
        {members.map((member) => (
          <li key={member.slug} className="flex items-center gap-2.5">
            <span className="flex w-24 shrink-0 items-center gap-2 text-[12.5px]">
              <Avatar shape={member.shape} color={member.color} picture={member.avatarImage} size={20} />
              <span className="min-w-0 truncate">{member.name}</span>
            </span>
            <input
              aria-label={t("goodAt.whatIs", { name: member.name })}
              value={lines[member.slug] ?? ""}
              maxLength={MAX_LINE}
              disabled={disabled}
              placeholder={t("goodAt.ask")}
              onChange={(event) => onChange(member.slug, event.target.value)}
              className="settings-input h-9 min-w-0 flex-1 text-[13px]"
            />
          </li>
        ))}
      </ul>
      <p className="mt-2 mb-0 text-[11.5px] text-text-subtle">{t("goodAt.hint")}</p>
    </section>
  );
}
