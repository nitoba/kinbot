// Settings › Organization for somebody whose role has Settings: the owner's name, logo and colour, the names of the rooms in reach, and
// the switches of private chats and of who approves. The AI account, the connections, and making, switching or deleting an
// organization are the server owner's.
import { useState } from "react";
import { t } from "../../../lib/i18n";
import { useCurrentOrganization } from "../../../lib/kinbot/organizations";
import { saidAs } from "../../../lib/kinbot/people/roleRequest";
import { loadRooms, saveRoom, useApp } from "../../../store";
import { OrgIdentity } from "../OrganizationSettings";
import { Note, Saved, Section } from "../finish";
import { PrivateRulesSection } from "./PrivateRules";

export function RoleOrganizationSection() {
  const org = useCurrentOrganization();
  const byId = useApp((s) => s.rooms);
  /** The room just renamed, and how many were: the switches below name them, and are read again. */
  const [renamed, setRenamed] = useState({ id: "", times: 0 });
  if (!org) return null;
  const rooms = Object.values(byId).map(({ id, name }) => ({ id, name }));
  return (
    <div className="people-set role-org" data-kin-trusted="">
      <Section title={t("roleOrg.look")}>
        <OrgIdentity key={org.id} org={org} />
      </Section>
      {rooms.length > 0 && (
        <Section title={t("roleOrg.rooms")} hint={t("roleOrg.rooms.hint")}>
          <ul className="role-org-rooms">
            {rooms.map((room) => (
              <RoomName
                key={`${room.id} ${room.name}`}
                room={room}
                saved={renamed.id === room.id}
                onSaved={() => setRenamed(({ times }) => ({ id: room.id, times: times + 1 }))}
              />
            ))}
          </ul>
        </Section>
      )}
      <PrivateRulesSection key={renamed.times} orgId={org.id} />
    </div>
  );
}

function RoomName({
  room,
  saved,
  onSaved,
}: {
  room: { id: string; name: string };
  saved: boolean;
  onSaved: () => void;
}) {
  const [name, setName] = useState(room.name);
  const [state, setState] = useState<"saving" | { error: string } | null>(null);
  const save = async () => {
    const next = name.trim();
    if (state === "saving" || next === room.name) return;
    if (!next) return setName(room.name);
    setState("saving");
    try {
      await saveRoom(room.id, { name: next });
      onSaved();
    } catch (error) {
      const { status } = error as { status?: number };
      setState({ error: saidAs(status === 409 ? { status, code: "name-unavailable" } : error).message });
      if (status === 404) void loadRooms().catch(() => {});
    }
  };
  return (
    <li data-room={room.id}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <span aria-hidden="true">#</span>
        <input
          className="kf-input"
          aria-label={t("roleOrg.room.name", { name: room.name })}
          aria-invalid={typeof state === "object" && state !== null ? true : undefined}
          value={name}
          maxLength={60}
          onChange={(event) => {
            setName(event.currentTarget.value);
            setState(null);
          }}
          onBlur={() => void save()}
        />
        <span className="org-saved-slot" aria-live="polite">
          {saved && name === room.name && <Saved />}
        </span>
      </form>
      {typeof state === "object" && state !== null && (
        <Note tone="warn" role="alert">
          {state.error}
        </Note>
      )}
    </li>
  );
}
