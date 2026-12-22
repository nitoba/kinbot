// Settings › People, below the people: what an admin switches about private chats and about who approves (board "46 · Aprovações, uso
// e ajustes · estados": "Membros desta sala aprovam pedidos dos bots"). Falar a sós com bots: Membros podem, com todos os bots das salas
// deles; the admin turns it off per bot and per room. Per room too: Members approve what that room's bots ask. Full access and
// "approve everything" are never here: they stay the server owner's. The gateway keeps the rules; this reads them and sends a click.
import { useEffect, useState } from "react";
import { LockIcon, ShieldCheckIcon } from "../../../icons";
import { t } from "../../../lib/i18n";
import { fetchRules, saveRules, type PrivateRules, type RuleChange } from "../../../lib/kinbot/people/privateChats";
import { Switch } from "../../ui";
import { Note } from "../finish";

type Named = { bots: { slug: string; name: string }[]; rooms: { id: string; name: string }[] };

export function PrivateRulesSection({ orgId }: { orgId: string }) {
  const [rules, setRules] = useState<PrivateRules | null>(null);
  const [named, setNamed] = useState<Named>({ bots: [], rooms: [] });
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void fetchRules(orgId).then((view) => {
      if (!live) return;
      setFailed(!view);
      if (view) {
        setRules(view.rules);
        setNamed({ bots: view.bots, rooms: view.rooms });
      }
    });
    return () => {
      live = false;
    };
  }, [orgId]);

  const set = async (key: string, change: RuleChange) => {
    if (busy) return;
    setBusy(key);
    const view = await saveRules(orgId, change);
    setBusy(null);
    if (view) {
      setRules(view.rules);
      setNamed({ bots: view.bots, rooms: view.rooms });
      setFailed(false);
    } else setFailed(true);
  };

  return (
    <section className="people-block private-rules" aria-label={t("private.rules.title")} data-testid="private-rules">
      <header className="private-rules-head">
        <h2>
          <LockIcon size={15} aria-hidden="true" /> {t("private.rules.title")}
        </h2>
        <p>{t("private.rules.sub")}</p>
      </header>
      {failed && (
        <Note tone="warn" role="alert">
          {t("private.rules.failed")}
        </Note>
      )}
      {!rules ? (
        !failed && <p className="private-quiet">{t("private.rules.loading")}</p>
      ) : (
        <>
          <h3>{t("private.rules.talk")}</h3>
          <p className="private-quiet">{t("private.rules.talk.text")}</p>
          <p className="private-quiet">{t("memory.shown.any")}</p>
          <ul className="private-rules-list" aria-label={t("private.rules.bots")}>
            {named.bots.map((bot) => {
              const off = rules.bots[bot.slug];
              return (
                <li key={bot.slug} data-bot={bot.slug}>
                  <span>
                    <b>{t("private.rules.bot.on", { name: bot.name })}</b>
                    {off && <i>{t("private.rules.bot.off", { admin: off.by ?? "" })}</i>}
                  </span>
                  <Switch
                    checked={!off}
                    busy={busy === `bot:${bot.slug}`}
                    label={t("private.rules.bot.on", { name: bot.name })}
                    onChange={(on) => void set(`bot:${bot.slug}`, { bots: { [bot.slug]: !on } })}
                  />
                </li>
              );
            })}
          </ul>
          <h3>{t("private.rules.rooms")}</h3>
          {named.rooms.length === 0 && <p className="private-quiet">{t("private.rules.empty")}</p>}
          <ul className="private-rules-list" aria-label={t("private.rules.rooms")}>
            {named.rooms.map((room) => {
              const closed = !!rules.rooms[room.id];
              const approves = rules.membersApprove.includes(room.id);
              return (
                <li key={room.id} data-room={room.id} className="private-rule-room">
                  <b># {room.name}</b>
                  <span className="private-rule-row">
                    <span>{t("private.rules.room.talk")}</span>
                    <Switch
                      checked={!closed}
                      busy={busy === `room:${room.id}`}
                      label={`${room.name}: ${t("private.rules.room.talk")}`}
                      onChange={(on) => void set(`room:${room.id}`, { rooms: { [room.id]: !on } })}
                    />
                  </span>
                  <span className="private-rule-row">
                    <span>
                      <ShieldCheckIcon size={13} aria-hidden="true" /> {t("private.rules.room.approve")}
                      <i>{approves ? t("private.rules.room.approve.on") : t("private.rules.room.approve.off")}</i>
                    </span>
                    <Switch
                      checked={approves}
                      busy={busy === `approve:${room.id}`}
                      label={`${room.name}: ${t("private.rules.room.approve")}`}
                      onChange={(on) => void set(`approve:${room.id}`, { membersApprove: { [room.id]: on } })}
                    />
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
