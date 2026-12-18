// The tables of people, roles and invites (organizations stage 2), in `account.db` next to the accounts: the keys' folder,
// which isolated bots can't read. Made when missing, like the page keys and access keys (account-store.mts), with no version
// step: a Kinbot from before them opens the file as before and ignores the tables, so going back loses nothing (but see
// docs/internals.md: it then knows only the first account, the server's owner).
//
// An organization's id is not a foreign key: organizations live in `organizations.db`, a file of its own.
export const PEOPLE_TABLES = `
  -- A person in an organization: the role, and the rooms (ids, JSON) a visitor or member may open. [] for an admin or owner
  -- means every room. The server's owner has no row: they own every organization they made.
  create table if not exists kinbot_membership (
    person_id text not null references "user" ("id") on delete cascade,
    org_id text not null,
    role text not null check (role in ('visitor', 'member', 'admin', 'owner')),
    rooms text not null default '[]',
    invited_by text,
    created_at integer not null,
    primary key (person_id, org_id)
  );
  create index if not exists kinbot_membership_org on kinbot_membership (org_id);
  -- An invite link. Only the hash of its secret is kept; the secret is shown once, when it is made.
  create table if not exists kinbot_invite (
    id text primary key,
    org_id text not null,
    token_hash text not null unique,
    role text not null check (role in ('visitor', 'member', 'admin')),
    rooms text not null default '[]',
    created_by text not null,
    created_at integer not null,
    expires_at integer not null,
    validity_ms integer not null,
    uses integer not null,
    used integer not null default 0,
    cancelled_at integer
  );
  create index if not exists kinbot_invite_org on kinbot_invite (org_id);
  -- Who used which invite (never the secret).
  create table if not exists kinbot_invite_use (
    invite_id text not null references kinbot_invite (id) on delete cascade,
    person_id text not null references "user" ("id") on delete cascade,
    used_at integer not null,
    primary key (invite_id, person_id)
  );
  -- A one-use link for a person to choose a new password: one at a time per person, hash only.
  create table if not exists kinbot_reset (
    person_id text primary key references "user" ("id") on delete cascade,
    token_hash text not null unique,
    org_id text not null,
    created_by text not null,
    expires_at integer not null
  );
`;
