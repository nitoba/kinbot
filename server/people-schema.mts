// The tables of people, roles and invites (organizations stage 2), in `account.db` next to the accounts: the keys' folder,
// which isolated bots can't read. Made when missing, like the page keys and access keys (account-store.mts), with no version
// step: a Kinbot from before them opens the file as before and ignores the tables, so going back loses nothing (but see
// docs/internals.md: it then knows only the first account, the server's owner).
//
// A custom role (stage 4) is named by `role_id`, a column added to the tables that were there; `role` then says `visitor`
// and `rooms` nothing, so a Kinbot from before custom roles shows such a person nothing rather than more.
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
  -- A custom role of an organization (stage 4): its name, colour and permissions (JSON, shared/permissions.mts). The four
  -- built-in roles have no row. \`version\` goes up with each save, so two people editing one can't overwrite each other.
  create table if not exists kinbot_role (
    id text primary key,
    org_id text not null,
    name text not null,
    name_key text not null,
    color text not null,
    permissions text not null,
    version integer not null default 1,
    updated_by text,
    updated_at integer not null,
    created_at integer not null
  );
  create unique index if not exists kinbot_role_name on kinbot_role (org_id, name_key);
  -- A one-use link for a person to choose a new password: one at a time per person, hash only.
  create table if not exists kinbot_reset (
    person_id text primary key references "user" ("id") on delete cascade,
    token_hash text not null unique,
    org_id text not null,
    created_by text not null,
    expires_at integer not null
  );
`;

/** Columns added to tables that older files already have: added when missing, again with no version step. */
export const PEOPLE_COLUMNS = [
  { table: "kinbot_membership", column: "role_id", type: "text" },
  { table: "kinbot_invite", column: "role_id", type: "text" },
] as const;
