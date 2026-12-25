import { useEffect, useState } from "react";
import {
  ArchiveIcon,
  ArrowUpRightIcon,
  BookOpenIcon,
  BriefcaseBusinessIcon,
  CheckIcon,
  CodeIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  StarIcon,
  TrashIcon,
  UserRoundIcon,
} from "../icons";
import {
  api,
  type EditProfilePatch,
  type ProfileAvatar,
  type ProfileColor,
  type ProfileConnection,
  type ProfileDirectory,
  type UserProfile,
} from "../lib/api";
import { Modal, Pill } from "./ui";
import { Card, ErrorNote } from "./kinbot/finish";
import { Checkbox } from "./kinbot/Checkbox"; // The app's checkbox, not the browser's
import { NumberField } from "./kinbot/NumberField";
import { t } from "../lib/i18n"; // The app's number field, not the browser's

const palette: Record<ProfileColor, string> = {
  slate: "#64748b",
  blue: "#2563eb",
  green: "#15803d",
  purple: "#7e22ce",
  rose: "#be185d",
  amber: "#a16207",
};
import { ProfilesBecameOrganizations, WhenProfileMoves } from "./kinbot/Organizations";
import { MoveProfileButton, ProfileMovePane } from "./kinbot/ProfileMove";
import { readProfileMoves } from "../lib/kinbot/profileMove";
const avatarIcons = {
  person: UserRoundIcon,
  work: BriefcaseBusinessIcon,
  book: BookOpenIcon,
  code: CodeIcon,
  star: StarIcon,
};
const avatarChoices = (): [ProfileAvatar, string][] => [
  ["initials", t("profiles.avatar.initials")],
  ["person", t("profiles.avatar.person")],
  ["work", t("profiles.avatar.work")],
  ["book", t("profiles.avatar.book")],
  ["code", t("profiles.avatar.code")],
  ["star", t("profiles.avatar.star")],
];

export type ProfilePane =
  | "manage"
  | "pick"
  | "add"
  | { edit: UserProfile }
  | { archive: UserProfile }
  | { delete: UserProfile }
  | { token: UserProfile }
  | { move: UserProfile };
type Props = {
  pane: ProfilePane;
  setPane: (pane: ProfilePane | null) => void;
  directory: ProfileDirectory;
  setDirectory: (directory: ProfileDirectory) => void;
  startup: boolean;
  setStartup: (value: boolean) => void;
};

export function profileDestination(profile: UserProfile) {
  const url = new URL(profile.url);
  if (profile.id === "personal") url.searchParams.set("profiles", "switch");
  return url.href;
}

/** Opens a profile. The default one hands a new profile's setup link over on the way (issue #240). */
export async function openProfile(profile: UserProfile, current: string, newTab = false) {
  // A tab opened after the answer would be taken for a popup.
  const tab = newTab ? window.open("", "_blank") : null;
  if (tab) tab.opener = null;
  let url = profileDestination(profile);
  if (current === "personal" && profile.id !== "personal") url = await api.profileLink(profile.id).catch(() => url); // its own address still opens it
  (tab ?? window).location.href = url;
}

export function ProfileIcon({ profile, small = false }: { profile: UserProfile; small?: boolean }) {
  const initials = Array.from(
    profile.name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((word) => Array.from(word)[0])
      .join("")
      .toUpperCase(),
  ).slice(0, 2);
  const Icon = profile.avatar && profile.avatar !== "initials" ? avatarIcons[profile.avatar] : undefined;
  return (
    <span
      aria-hidden="true"
      className={`grid shrink-0 place-items-center rounded-full font-semibold text-white ${small ? "size-6 text-[10px]" : "size-11"}`}
      style={{ backgroundColor: palette[profile.color ?? "slate"] }}
    >
      {Icon ? <Icon size={small ? 13 : 21} /> : initials}
    </span>
  );
}

const connectionLabels: Record<ProfileConnection["status"], string> = {
  get connected() {
    return t("words.connected");
  },
  get offline() {
    return t("words.offline");
  },
  get "different-environment"() {
    return t("profiles.envChanged");
  },
  get "token-required"() {
    return t("profiles.tokenRejected");
  },
  get unchecked() {
    return t("profiles.unverified");
  },
  get archived() {
    return t("words.archivedState");
  },
};

function T3Connection({
  connection,
  loading,
  archived,
}: {
  connection?: ProfileConnection;
  loading: boolean;
  archived?: boolean;
}) {
  const state = archived ? "archived" : connection?.status;
  const unavailable = connection?.gateway === "unavailable";
  const color = state === "connected" ? "bg-success" : state === "archived" || !state ? "bg-muted" : "bg-attention";
  const diagnostic = connection?.gatewayError ?? null;
  const retryText = connection?.retryInMs
    ? t("profiles.retrying", { seconds: Math.ceil(connection.retryInMs / 1000) })
    : null;
  return (
    <div className="kf-inset mt-3.5 flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[12.5px] leading-[18px]">
      <div className="min-w-0">
        <div className="truncate font-medium" title={connection?.label ?? undefined}>
          T3 Code{connection?.label ? ` · ${connection.label}` : ""}
        </div>
        {connection && (
          <div className="truncate text-muted" title={connection.url}>
            {new URL(connection.url).host}
            {connection.version ? ` · ${connection.version}` : ""}
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-muted">
        <span className="inline-flex shrink-0 items-center gap-1.5">
          <span aria-hidden="true" className={`size-2 rounded-full ${color}`} />
          {state ? connectionLabels[state] : loading ? t("words.checkingMore") : t("profiles.statusUnavailable")}
        </span>
        {unavailable && <span className="font-medium text-warn-text">{t("profiles.gatewayDown")}</span>}
      </div>
      {(diagnostic || retryText) && (
        <div role="status" className="w-full text-[12px] text-danger-text">
          {[diagnostic, retryText].filter(Boolean).join(" · ")}
        </div>
      )}
    </div>
  );
}

export function ProfileManager({ pane, setPane, directory, setDirectory, startup, setStartup }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [connections, setConnections] = useState<Record<string, ProfileConnection>>({});
  const [checking, setChecking] = useState(false);
  const [checkCount, setCheckCount] = useState(0);
  const showingList = pane === "manage" || pane === "pick";
  // Where each profile that was moved went: the list says it beside the button.
  useEffect(() => {
    if (pane === "manage") void readProfileMoves();
  }, [pane]);
  useEffect(() => {
    if (!showingList) return;
    const request = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    async function check(remaining: number) {
      try {
        const result = await api.profileConnections(request.signal);
        if (request.signal.aborted) return;
        const connections = result.connections ?? {};
        setConnections(connections);
        // A restored gateway can still be starting when the profile edit returns.
        if (remaining > 0 && Object.values(connections).some((connection) => connection.gateway === "unavailable")) {
          retry = setTimeout(() => void check(remaining - 1), 1000);
        }
      } catch {
        if (!request.signal.aborted) setConnections({});
      } finally {
        if (!request.signal.aborted) setChecking(false);
      }
    }
    setChecking(true);
    void check(6);
    return () => {
      request.abort();
      clearTimeout(retry);
    };
  }, [showingList, directory, checkCount]);
  const close = () => {
    if (!busy) setPane(null);
  };
  const openPane = (next: ProfilePane) => {
    setError("");
    setPane(next);
  };
  const manage = () => openPane("manage");
  const update = async (operation: () => Promise<ProfileDirectory>) => {
    setBusy(true);
    setError("");
    try {
      setDirectory(await operation());
      manage();
    } catch (error) {
      setError(error instanceof Error ? error.message : t("profiles.updateFailed"));
    } finally {
      setBusy(false);
    }
  };

  const title =
    pane === "pick"
      ? t("profiles.choose")
      : pane === "manage"
        ? t("profiles.manage")
        : pane === "add"
          ? t("profiles.add")
          : "edit" in pane
            ? t("profiles.edit")
            : "token" in pane
              ? t("profiles.renew")
              : "move" in pane
                ? t("org.profiles.move")
                : "delete" in pane
                  ? t("profiles.deleteTitle")
                  : t("profiles.archiveTitle");
  return (
    <Modal
      title={title}
      label={title}
      onClose={close}
      onBack={!busy && title !== t("profiles.manage") && title !== t("profiles.choose") ? manage : undefined}
      className="w-[min(calc(var(--screen-w)*0.94),610px)]"
    >
      <div className="space-y-4 px-5 pt-1 pb-5">
        {error && <ErrorNote>{error}</ErrorNote>}
        {pane === "manage" || pane === "pick" ? (
          <>
            {pane === "manage" && (
              <div className="flex items-center justify-between gap-3">
                <p className="text-[13.5px] leading-5 text-muted">{t("profiles.intro")}</p>
                <Pill
                  variant="soft"
                  className="shrink-0"
                  loading={checking}
                  onClick={() => setCheckCount((count) => count + 1)}
                >
                  <RefreshCwIcon size={13} /> {checking ? t("words.checkingMore") : t("profiles.checkConnections")}
                </Pill>
              </div>
            )}
            {pane === "manage" && <ProfilesBecameOrganizations />}
            <ul className={pane === "manage" ? "grid gap-3" : "grid gap-3 sm:grid-cols-2"}>
              {directory.entries
                .filter((profile) => pane === "manage" || !profile.archived)
                .map((profile) => {
                  const connection = connections[profile.id];
                  const canOpenT3 =
                    connection && ["connected", "unchecked", "token-required"].includes(connection.status);
                  return (
                    <Card
                      as="li"
                      key={profile.id}
                      tint={palette[profile.color ?? "slate"]}
                      selected={profile.id === directory.current}
                      className="p-4"
                    >
                      <div className="flex min-w-0 items-center gap-3.5">
                        <ProfileIcon profile={profile} />
                        <div className="min-w-0">
                          <div className="truncate text-[15px] leading-5 font-semibold" title={profile.name}>
                            {profile.name}
                          </div>
                          {profile.id === directory.current && (
                            <div className="text-[12.5px] text-muted">{t("profiles.currentProfile")}</div>
                          )}
                        </div>
                      </div>
                      <T3Connection connection={connection} loading={checking} archived={profile.archived} />
                      <div className="mt-3.5 flex flex-wrap items-center gap-2">
                        {profile.archived ? (
                          <>
                            <Pill
                              variant="soft"
                              disabled={busy}
                              onClick={() => void update(() => api.editProfile(profile.id, { archived: false }))}
                            >
                              <RotateCcwIcon size={13} /> {t("words.restore")}
                            </Pill>
                            {pane === "manage" && profile.id !== "personal" && (
                              <MoveProfileButton profile={profile} onOpen={() => openPane({ move: profile })} />
                            )}
                            {pane === "manage" && profile.id !== "personal" && (
                              <Pill variant="danger" disabled={busy} onClick={() => openPane({ delete: profile })}>
                                <TrashIcon size={13} /> {t("words.delete")}
                              </Pill>
                            )}
                          </>
                        ) : (
                          <>
                            {profile.id === directory.current ? (
                              pane === "pick" && (
                                <Pill variant="soft" onClick={close}>
                                  {t("words.continue")}
                                </Pill>
                              )
                            ) : connection?.gateway === "unavailable" ? null : (
                              <a
                                data-pill="soft"
                                className="kf-btn"
                                href={profileDestination(profile)}
                                onClick={(event) => {
                                  if (event.metaKey || event.ctrlKey || event.shiftKey) return;
                                  event.preventDefault();
                                  void openProfile(profile, directory.current);
                                }}
                              >
                                {t("words.switch")}
                              </a>
                            )}
                            {pane === "manage" && canOpenT3 && (
                              <a
                                data-pill="soft"
                                className="kf-btn"
                                href={connection.url}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                <ArrowUpRightIcon size={13} /> {t("profiles.openT3")}
                              </a>
                            )}
                            {connection?.gateway !== "unavailable" && (
                              <a
                                data-pill="ghost"
                                className="kf-btn"
                                href={profileDestination(profile)}
                                onClick={(event) => {
                                  event.preventDefault();
                                  void openProfile(profile, directory.current, true);
                                }}
                                target="_blank"
                                rel="noopener"
                              >
                                <ArrowUpRightIcon size={13} /> {t("profiles.newTab")}
                              </a>
                            )}
                            {pane === "manage" && profile.id !== "personal" && (
                              <Pill
                                variant="soft"
                                disabled={busy}
                                onClick={() => void update(() => api.restartProfile(profile.id))}
                              >
                                <RefreshCwIcon size={13} /> {t("words.restart")}
                              </Pill>
                            )}
                            {pane === "manage" && (
                              <button
                                type="button"
                                className="kf-icon-btn"
                                aria-label={t("profiles.editNamed", { name: profile.name })}
                                onClick={() => openPane({ edit: profile })}
                              >
                                <PencilIcon size={16} />
                              </button>
                            )}
                            {pane === "manage" && profile.id !== "personal" && (
                              <button
                                type="button"
                                className="kf-icon-btn"
                                aria-label={t("profiles.archiveNamed", { name: profile.name })}
                                onClick={() => openPane({ archive: profile })}
                              >
                                <ArchiveIcon size={16} />
                              </button>
                            )}
                            {pane === "manage" && profile.id !== "personal" && (
                              <MoveProfileButton profile={profile} onOpen={() => openPane({ move: profile })} />
                            )}
                            {pane === "manage" &&
                              profile.id !== "personal" &&
                              connection?.status === "token-required" && (
                                <Pill variant="soft" onClick={() => openPane({ token: profile })}>
                                  {t("profiles.renewToken")}
                                </Pill>
                              )}
                          </>
                        )}
                      </div>
                    </Card>
                  );
                })}
            </ul>
            {pane === "manage" && <WhenProfileMoves />}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-[13px]">
                <Checkbox checked={startup} onChange={(event) => setStartup(event.target.checked)} />{" "}
                {t("profiles.onStartup")}
              </label>
              <Pill onClick={() => openPane("add")}>
                <PlusIcon size={14} /> {t("profiles.add")}
              </Pill>
            </div>
          </>
        ) : pane === "add" || "edit" in pane ? (
          <ProfileForm
            key={pane === "add" ? "new" : pane.edit.id}
            profile={pane === "add" ? undefined : pane.edit}
            busy={busy}
            onCancel={manage}
            onRenew={pane !== "add" && pane.edit.id !== "personal" ? () => openPane({ token: pane.edit }) : undefined}
            onSave={(form) =>
              void update(() => {
                if (pane === "add") {
                  return api.addProfile({
                    name: form.name,
                    color: form.color,
                    avatar: form.avatar,
                    t3Url: form.t3Url,
                    token: form.token,
                    ...(form.t3SecretsDir.trim() ? { t3SecretsDir: form.t3SecretsDir.trim() } : {}),
                  });
                }
                const patch: EditProfilePatch = { name: form.name, color: form.color, avatar: form.avatar };
                if (pane.edit.id !== "personal") {
                  const prevPort = pane.edit.port ? String(pane.edit.port) : "";
                  if (form.port.trim() !== prevPort && form.port.trim()) {
                    const parsedPort = Number(form.port.trim());
                    if (Number.isInteger(parsedPort) && parsedPort > 0) patch.port = parsedPort;
                  }
                  if (form.t3Url.trim() !== (pane.edit.t3Url ?? "") && form.t3Url.trim())
                    patch.t3Url = form.t3Url.trim();
                  if (form.t3SecretsDir.trim() !== (pane.edit.t3SecretsDir ?? ""))
                    patch.t3SecretsDir = form.t3SecretsDir.trim();
                  if (form.t3Token.trim()) patch.t3Token = form.t3Token.trim();
                }
                return api.editProfile(pane.edit.id, patch);
              })
            }
          />
        ) : "move" in pane ? (
          <ProfileMovePane key={pane.move.id} profile={pane.move} onClose={manage} />
        ) : "token" in pane ? (
          <RenewTokenForm
            key={pane.token.id}
            profile={pane.token}
            busy={busy}
            onCancel={manage}
            onSave={(t3Token) => void update(() => api.editProfile(pane.token.id, { t3Token }))}
          />
        ) : "delete" in pane ? (
          <>
            <p className="text-[13.5px] leading-5 text-muted">{t("profiles.deleteText", { name: pane.delete.name })}</p>
            <div className="flex justify-end gap-2">
              <Pill variant="soft" onClick={manage} disabled={busy}>
                {t("words.cancel")}
              </Pill>
              <Pill
                variant="danger"
                disabled={busy}
                onClick={() => void update(() => api.deleteProfile(pane.delete.id))}
              >
                {busy ? t("words.deleting") : t("words.deletePermanently")}
              </Pill>
            </div>
          </>
        ) : (
          <>
            <p className="text-[13.5px] leading-5 text-muted">
              {t("profiles.archiveText", { name: pane.archive.name })}
            </p>
            <div className="flex justify-end gap-2">
              <Pill variant="soft" onClick={manage} disabled={busy}>
                {t("words.cancel")}
              </Pill>
              <Pill
                variant="danger"
                disabled={busy}
                onClick={() => void update(() => api.editProfile(pane.archive.id, { archived: true }))}
              >
                {busy ? t("words.archiving") : t("profiles.archiveTitle")}
              </Pill>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

type ProfileFormData = {
  name: string;
  color: ProfileColor;
  avatar: ProfileAvatar;
  t3Url: string;
  token: string;
  t3SecretsDir: string;
  port: string;
  t3Token: string;
};
function ProfileForm({
  profile,
  busy,
  onSave,
  onCancel,
  onRenew,
}: {
  profile?: UserProfile;
  busy: boolean;
  onSave: (form: ProfileFormData) => void;
  onCancel: () => void;
  onRenew?: () => void;
}) {
  const [form, setForm] = useState<ProfileFormData>({
    name: profile?.name ?? "",
    color: profile?.color ?? "slate",
    avatar: profile?.avatar ?? "initials",
    t3Url: profile?.t3Url ?? "",
    token: "",
    t3SecretsDir: profile?.t3SecretsDir ?? "",
    port: profile?.port ? String(profile.port) : "",
    t3Token: "",
  });
  const set = <K extends keyof ProfileFormData>(key: K, value: ProfileFormData[K]) =>
    setForm((current) => ({ ...current, [key]: value }));
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(form);
      }}
    >
      <div className="flex items-center gap-3">
        <ProfileIcon
          profile={{ id: "", url: "", name: form.name || t("words.newOne"), color: form.color, avatar: form.avatar }}
        />
        <label className="grid flex-1 gap-2 text-[13px] font-medium">
          {t("profiles.name")}
          <input
            className="settings-input w-full"
            maxLength={40}
            required
            value={form.name}
            onChange={(event) => set("name", event.target.value)}
            disabled={busy}
          />
        </label>
      </div>
      {!profile && <p className="text-[13.5px] leading-5 text-muted">{t("profiles.eachHas")}</p>}
      <fieldset disabled={busy}>
        <legend className="mb-2.5 text-[13px] font-medium">{t("profiles.color")}</legend>
        <div className="flex flex-wrap gap-2">
          {(Object.keys(palette) as ProfileColor[]).map((color) => (
            <label key={color} className="relative">
              <input
                type="radio"
                className="peer absolute inset-0 size-full cursor-pointer opacity-0"
                name="profile-color"
                aria-label={color}
                checked={form.color === color}
                onChange={() => set("color", color)}
              />
              <span
                className="grid size-8 cursor-pointer place-items-center rounded-full text-white peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent"
                style={{ backgroundColor: palette[color] }}
              >
                {form.color === color && <CheckIcon size={15} aria-hidden="true" />}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset disabled={busy}>
        <legend className="mb-2.5 text-[13px] font-medium">{t("profiles.avatarLabel")}</legend>
        <div className="flex flex-wrap gap-2">
          {avatarChoices().map(([avatar, label]) => {
            const Icon = avatar === "initials" ? undefined : avatarIcons[avatar];
            return (
              <label key={avatar} className="relative" title={label}>
                <input
                  type="radio"
                  className="peer absolute inset-0 size-full cursor-pointer opacity-0"
                  name="profile-avatar"
                  aria-label={label}
                  checked={form.avatar === avatar}
                  onChange={() => set("avatar", avatar)}
                />
                <span className="grid size-8 cursor-pointer place-items-center rounded-full border border-line bg-card text-[12px] peer-checked:border-accent peer-checked:text-accent peer-focus-visible:outline-2 peer-focus-visible:outline-accent">
                  {Icon ? <Icon size={15} aria-hidden="true" /> : "Aa"}
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
      {!profile && (
        <div className="kf-inset space-y-3.5 p-4">
          <label className="grid gap-2 text-[13px] font-medium">
            {t("profiles.t3Url")}
            <input
              className="settings-input w-full"
              type="url"
              placeholder="http://127.0.0.1:4773" // i18n-ok
              required
              value={form.t3Url}
              disabled={busy}
              onChange={(event) => set("t3Url", event.target.value)}
            />
          </label>
          <label className="grid gap-2 text-[13px] font-medium">
            {t("profiles.t3Token")}
            <input
              className="settings-input w-full"
              type="password"
              autoComplete="off"
              required
              value={form.token}
              disabled={busy}
              onChange={(event) => set("token", event.target.value)}
            />
          </label>
          <label className="grid gap-2 text-[13px] font-medium">
            {t("profiles.secretsDir")}
            <input
              className="settings-input w-full"
              type="text"
              placeholder="/path/to/.t3-extra/userdata/secrets/files" // i18n-ok
              value={form.t3SecretsDir}
              disabled={busy}
              onChange={(event) => set("t3SecretsDir", event.target.value)}
            />
            <span className="text-[12px] text-muted">{t("profiles.secretsHint")}</span>
          </label>
          <details className="kin-disclosure text-[12.5px] text-muted">
            <summary className="cursor-pointer">{t("profiles.separate")}</summary>
            <p className="mt-2">{t("profiles.separatePort")}</p>
            <pre className="mt-1 kf-inset overflow-auto">
              {'t3 serve --base-dir "$HOME/.t3-extra" --host 127.0.0.1 --port 4773 --no-browser'}
            </pre>
            <p className="mt-2">{t("profiles.separateToken")}</p>
            <pre className="mt-1 kf-inset overflow-auto">
              {'t3 auth session issue --base-dir "$HOME/.t3-extra" --ttl 365d --token-only'}
            </pre>
          </details>
        </div>
      )}
      {profile && profile.id !== "personal" && (
        <div className="kf-inset space-y-3.5 p-4">
          <label className="grid gap-2 text-[13px] font-medium">
            {t("profiles.port")}
            <NumberField
              inputClassName="settings-input w-full"
              className="w-full"
              min={1024}
              max={65535}
              placeholder="3781"
              value={form.port}
              disabled={busy}
              onValue={(value) => set("port", value)}
            />
          </label>
          <label className="grid gap-2 text-[13px] font-medium">
            {t("profiles.t3Url")}
            <input
              className="settings-input w-full"
              type="url"
              placeholder="http://127.0.0.1:4773" // i18n-ok
              value={form.t3Url}
              disabled={busy}
              onChange={(event) => set("t3Url", event.target.value)}
            />
          </label>
          <label className="grid gap-2 text-[13px] font-medium">
            {t("profiles.secretsDir")}
            <input
              className="settings-input w-full"
              type="text"
              placeholder="/path/to/.t3-extra/userdata/secrets/files" // i18n-ok
              value={form.t3SecretsDir}
              disabled={busy}
              onChange={(event) => set("t3SecretsDir", event.target.value)}
            />
          </label>
          <label className="grid gap-2 text-[13px] font-medium">
            {t("profiles.newTokenForUrl")}
            <input
              className="settings-input w-full"
              type="password"
              autoComplete="off"
              value={form.t3Token}
              disabled={busy}
              onChange={(event) => set("t3Token", event.target.value)}
            />
          </label>
        </div>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {onRenew && (
          <Pill variant="ghost" className="mr-auto" onClick={onRenew} disabled={busy}>
            {t("profiles.renew")}
          </Pill>
        )}
        <Pill variant="soft" onClick={onCancel} disabled={busy}>
          {t("words.cancel")}
        </Pill>
        <Pill type="submit" disabled={busy || !form.name.trim()}>
          {busy ? t("words.saving") : profile ? t("words.save") : t("profiles.add")}
        </Pill>
      </div>
    </form>
  );
}

function RenewTokenForm({
  profile,
  busy,
  onSave,
  onCancel,
}: {
  profile: UserProfile;
  busy: boolean;
  onSave: (token: string) => void;
  onCancel: () => void;
}) {
  const [token, setToken] = useState("");
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(token);
      }}
    >
      <p className="text-[13.5px] leading-5 text-muted">{t("profiles.renewText", { name: profile.name })}</p>
      <label className="grid gap-2 text-[13px] font-medium">
        {t("profiles.newToken")}
        <input
          className="settings-input w-full"
          type="password"
          autoComplete="off"
          required
          value={token}
          disabled={busy}
          onChange={(event) => setToken(event.target.value)}
        />
      </label>
      <div className="flex justify-end gap-2">
        <Pill variant="soft" onClick={onCancel} disabled={busy}>
          {t("words.cancel")}
        </Pill>
        <Pill type="submit" disabled={busy || !token.trim()}>
          {busy ? t("profiles.checkingToken") : t("profiles.reconnect")}
        </Pill>
      </div>
    </form>
  );
}
