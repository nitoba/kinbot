// Every shared piece, in every state, on one page: what a new screen is made of, and where a theme is checked. It talks to
// nothing. The look comes from the address: ?palette=midnight&mode=dark&lead=%231ec7b4&only=loading&hold (hold keeps the shapes up).
import "../src/index.css";
import "../src/kinbot.css";
import "../src/foundations.css";
import "../src/icons.css";
import { StrictMode, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { PRESET_IDS, isPresetId, type PresetId } from "../../shared/theme-presets.mts";
import {
  BellIcon,
  CheckIcon,
  ClockIcon,
  CloudIcon,
  GlobeIcon,
  KeyRoundIcon,
  LanguagesIcon,
  MailIcon,
  MicIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  ServerIcon,
  TrashIcon,
} from "../src/icons";
import { ModalFooter } from "../src/components/kinbot/ModalFooter";
import { RichBody, RichCard, RichFooter, RichHeader, IconTile, InsetPanel } from "../src/components/kinbot/RichCard";
import { richButton } from "../src/components/kinbot/richButton";
import { Select } from "../src/components/kinbot/Select";
import { Segmented, MoreMenu } from "../src/components/kinbot/SettingsKit";
import {
  Badge,
  BoneCards,
  BoneChart,
  BoneList,
  BoneMeter,
  BoneRows,
  BoneText,
  Bone,
  BoneFace,
  Card,
  Chip,
  Count,
  Empty,
  ErrorNote,
  Inset,
  Loading,
  Meter,
  Note,
  PageHead,
  Row,
  Rows,
  Saved,
  Section,
  Slot,
  Tile,
  Tip,
  useListMotion,
} from "../src/components/kinbot/finish";
import { IconButton, Modal, Pill, Switch } from "../src/components/ui";
import { applyLook } from "../src/lib/kinbot/themeLook";

const params = new URLSearchParams(location.search);
const palette = params.get("palette");
const first = {
  palette: (isPresetId(palette) ? palette : "kinbot") as PresetId,
  dark: params.get("mode") !== "light",
  lead: params.get("lead") ?? "#00c972",
};
const look = ({ palette, dark, lead }: typeof first) => {
  applyLook({ dark, palette, theme: null, corners: "soft", sides: "split", font: "geist", scale: 100 });
  const { style } = document.documentElement;
  if (lead) style.setProperty("--lead", lead);
  else style.removeProperty("--lead");
  style.setProperty("--bot-fill", lead || "");
};
look(first);

const LEADS = [
  ["#00c972", "Green"],
  ["#1ec7b4", "Teal"],
  ["#0a84ff", "Blue"],
  ["#ff6a13", "Orange"],
  ["#8f5bff", "Purple"],
  ["", "The theme's"],
] as const;

function Part({ id, title, hint, children }: { id: string; title: string; hint?: string; children: ReactNode }) {
  const only = params.get("only");
  if (only && !only.split(",").includes(id)) return null;
  return (
    <Section title={title} hint={hint} id={id}>
      {children}
    </Section>
  );
}

function Fields() {
  const [value, setValue] = useState("sp");
  const [seg, setSeg] = useState<"a" | "b" | "c">("b");
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Select
        aria-label="City"
        className="settings-select w-44"
        value={value}
        onChange={setValue}
        options={[
          { value: "sp", label: "São Paulo" },
          { value: "ft", label: "Fortaleza" },
          { value: "ny", label: "New York" },
        ]}
      />
      <Select
        aria-label="Off"
        disabled
        className="settings-select w-40"
        value="x"
        onChange={() => {}}
        options={[{ value: "x", label: "Can't change" }]}
      />
      <Segmented
        label="Level"
        value={seg}
        onChange={setSeg}
        options={[
          ["a", "Ask"],
          ["b", "Review"],
          ["c", "Full access"],
        ]}
      />
      <input className="kf-input w-48" placeholder="Your name" aria-label="Name" />
      <input className="kf-input w-48" defaultValue="not an address" aria-invalid="true" aria-label="Wrong" />
      <label className="kf-search w-52">
        <SearchIcon size={15} aria-hidden="true" />
        <input type="search" placeholder="Search in 9" aria-label="Search" />
      </label>
    </div>
  );
}

function Buttons() {
  const [busy, setBusy] = useState(params.has("hold"));
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2.5">
        <Pill>Connect</Pill>
        <Pill variant="soft">Set up again</Pill>
        <Pill variant="tonal">
          <PlusIcon size={14} aria-hidden="true" /> Add account
        </Pill>
        <Pill variant="ghost">Not now</Pill>
        <Pill variant="danger">Sign out</Pill>
        <IconButton aria-label="Edit">
          <PencilIcon size={16} />
        </IconButton>
        <MoreMenu
          label="More"
          items={[
            { label: "Rename", icon: <PencilIcon size={14} />, onSelect() {} },
            { label: "Delete", icon: <TrashIcon size={14} />, danger: true, separated: true, onSelect() {} },
          ]}
        />
        <Tip text="Only your devices can open it">
          <IconButton aria-label="Who can open it">
            <GlobeIcon size={16} />
          </IconButton>
        </Tip>
      </div>
      <div className="flex flex-wrap items-center gap-2.5">
        <Pill disabled>Connect</Pill>
        <Pill variant="soft" disabled>
          Set up again
        </Pill>
        <Pill loading={busy} onClick={() => setBusy(true)}>
          {busy ? "Saving…" : "Save (busy)"}
        </Pill>
        <Pill variant="soft" loading={busy} onClick={() => setBusy(true)}>
          {busy ? "Saving…" : "Save (busy)"}
        </Pill>
        <Pill variant="tonal" loading={busy} onClick={() => setBusy(true)}>
          {busy ? "Saving…" : "Save (busy)"}
        </Pill>
        <Pill variant="ghost" onClick={() => setBusy(false)}>
          Stop
        </Pill>
      </div>
    </div>
  );
}

function RowsPart() {
  const [on, setOn] = useState(true);
  const [off, setOff] = useState(false);
  const [lang, setLang] = useState("pt");
  return (
    <div className="flex flex-col gap-4">
      <Rows>
        <Row
          lead={
            <Tile>
              <LanguagesIcon size={19} />
            </Tile>
          }
          title="Language"
          detail="The whole app changes right away"
          status={<Saved />}
          end={
            <Select
              aria-label="Language"
              className="settings-select"
              value={lang}
              onChange={setLang}
              options={[
                { value: "pt", label: "Português (Brasil)" },
                { value: "en", label: "English" },
              ]}
            />
          }
        />
        <Row
          lead={
            <Tile>
              <ClockIcon size={19} />
            </Tile>
          }
          title="Time zone"
          detail="From this computer"
          end={
            <Select
              aria-label="Zone"
              className="settings-select"
              value="sp"
              onChange={() => {}}
              options={[{ value: "sp", label: "São Paulo" }]}
            />
          }
        />
        <Row
          lead={
            <Tile tint="bot">
              <MicIcon size={19} />
            </Tile>
          }
          title="Transcribe on this computer"
          detail="The audio never leaves it"
          end={<Switch checked={on} onChange={setOn} label="Transcribe" />}
        />
        <Row
          lead={
            <Tile>
              <CloudIcon size={19} />
            </Tile>
          }
          title="Cloud transcription"
          detail="Didn't save. T3 Code didn't answer."
          detailTone="danger"
          end={<Pill variant="soft">Try again</Pill>}
        />
        <Row
          lead={
            <Tile>
              <BellIcon size={19} />
            </Tile>
          }
          title="Notifications"
          detail="Off"
          end={<Switch checked={off} onChange={setOff} label="Notifications" />}
        />
      </Rows>
      <Rows>
        <Row
          lead={
            <Tile>
              <ServerIcon size={19} />
            </Tile>
          }
          title="Filesystem"
          detail="On this computer, from Claude Code"
          end={
            <Chip plain dot tone="ok">
              Ready
            </Chip>
          }
          onClick={() => {}}
        />
        <Row
          lead={
            <Tile tint="danger">
              <KeyRoundIcon size={19} />
            </Tile>
          }
          title="Sign out"
          detail="Your bots go on working"
          end={<Pill variant="danger">Sign out</Pill>}
        />
      </Rows>
    </div>
  );
}

function Cards() {
  const [picked, setPicked] = useState(1);
  const providers = [
    ["Claude", "Max plan", "#e07a4f", 62],
    ["ChatGPT", "Pro plan", "#2fc59a", 18],
  ] as const;
  return (
    <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
      {providers.map(([name, plan, tint, left]) => (
        <Card key={name} tint={tint} pad className="flex min-h-[130px] flex-col justify-between gap-3">
          <div className="flex items-center gap-3.5">
            <Tile size={44} tint={tint}>
              <ServerIcon size={22} />
            </Tile>
            <div className="min-w-0 flex-1">
              <div className="text-[15px] font-semibold">{name}</div>
              <div className="text-[12.5px] text-muted">{plan}</div>
            </div>
          </div>
          <Meter
            value={left}
            tone={left < 20 ? "warn" : undefined}
            name={name}
            label={`${left}% left`}
            end="renews at 17:40"
          />
        </Card>
      ))}
      <Card tint="#3b8cff" tone="warn" pad className="flex items-center gap-3.5">
        <Tile size={44} tint="#3b8cff">
          <MailIcon size={22} />
        </Tile>
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-semibold">Waits for you</div>
          <div className="text-[12.5px] text-warn-text">The account signed out</div>
        </div>
        <Pill>Sign in</Pill>
      </Card>
      <Card tone="danger" pad className="flex items-center gap-3.5">
        <Tile size={44} tint="danger">
          <CloudIcon size={22} />
        </Tile>
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-semibold">Failed</div>
          <div className="text-[12.5px] text-danger-text">Not enough room on the disk</div>
        </div>
        <Pill variant="soft">Try again</Pill>
      </Card>
      {["Ask first", "Automatic review"].map((name, index) => (
        <Card
          key={name}
          pad
          onClick={() => setPicked(index)}
          selected={picked === index}
          aria-pressed={picked === index}
        >
          <div className="text-[15px] font-semibold">{name}</div>
          <div className="text-[12.5px] text-muted">{picked === index ? "Selected" : "Press to choose"}</div>
        </Card>
      ))}
      <Card dashed pad onClick={() => {}} className="flex items-center gap-3.5">
        <Tile size={44}>
          <PlusIcon size={20} />
        </Tile>
        <div className="text-[15px] font-semibold">Connect an app</div>
      </Card>
      <Card pad>
        <div className="text-[15px] font-semibold">Plain, with an inset</div>
        <Inset className="mt-3 font-mono text-[12.5px]">kinbot service status</Inset>
      </Card>
    </div>
  );
}

function Notes() {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      <Note title="Saved to this computer">Nothing left it.</Note>
      <Note tone="success" title="Connected">
        Your bots can use it now.
      </Note>
      <Note tone="warn" action={<Pill variant="soft">How</Pill>}>
        This browser blocks notifications. Allow them in the padlock beside the address.
      </Note>
      <ErrorNote title="Couldn't read your accounts" onRetry={() => {}}>
        T3 Code didn't answer.
      </ErrorNote>
      <div>
        <Pill variant="soft" onClick={() => setOpen((was) => !was)}>
          A late block: {open ? "close" : "open"}
        </Pill>
      </div>
      <div>
        <Slot open={open}>
          <Note tone="warn" title="Needs you" className="mb-3">
            It opens its room instead of shoving the page.
          </Note>
        </Slot>
        <Card pad>What is under it moves with it.</Card>
      </div>
    </div>
  );
}

function LoadingPart() {
  const [loading, setLoading] = useState(params.has("hold"));
  const again = () => {
    setLoading(true);
    setTimeout(() => setLoading(false), 1400);
  };
  return (
    <div className="flex flex-col gap-5">
      <div>
        <Pill variant="soft" onClick={again}>
          Load again
        </Pill>
      </div>
      <Loading loading={loading} skeleton={<BoneRows rows={3} />}>
        <Rows>
          {["Filesystem", "Playwright", "Postgres"].map((name) => (
            <Row
              key={name}
              lead={
                <Tile>
                  <ServerIcon size={19} />
                </Tile>
              }
              title={name}
              detail="On this computer"
              onClick={() => {}}
            />
          ))}
        </Rows>
      </Loading>
      <div className="shimmer-container grid grid-cols-2 gap-5 max-sm:grid-cols-1">
        <BoneCards count={2} className="col-span-full grid grid-cols-2 gap-3 max-sm:grid-cols-1" />
        <BoneList rows={3} />
        <div className="flex flex-col gap-4">
          <BoneText lines={3} />
          <BoneMeter />
          <div className="flex items-center gap-3">
            <BoneFace size={44} /> <Bone width={140} height={12} radius={6} />
          </div>
          <BoneChart height={70} />
        </div>
      </div>
    </div>
  );
}

function ListPart() {
  const [items, setItems] = useState(["Atlas", "Dev", "Finance", "Research"]);
  const list = useListMotion<HTMLDivElement>();
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Pill variant="soft" onClick={() => setItems((now) => [`Bot ${now.length + 1}`, ...now])}>
          Add
        </Pill>
        <Pill variant="soft" onClick={() => setItems((now) => now.toReversed())}>
          Turn round
        </Pill>
        <Pill variant="soft" onClick={() => setItems((now) => now.slice(1))}>
          Remove
        </Pill>
        <Badge tone="warn">{items.length}</Badge>
        <Count value={items.length * 137} />
      </div>
      <div ref={list} className="relative flex flex-wrap gap-2">
        {items.map((name) => (
          <div key={name} data-key={name}>
            <Chip>{name}</Chip>
          </div>
        ))}
      </div>
    </div>
  );
}

function Overlays() {
  const [open, setOpen] = useState(false);
  const [toast, setToast] = useState(false);
  return (
    <div className="flex flex-wrap gap-2.5">
      <Pill variant="soft" onClick={() => setOpen(true)}>
        Open a dialog
      </Pill>
      <Pill
        variant="soft"
        onClick={() => {
          setToast(true);
          setTimeout(() => setToast(false), 2600);
        }}
      >
        Show a toast
      </Pill>
      {toast && (
        <div role="status" className="pop-in kf-toast">
          <CheckIcon size={15} aria-hidden="true" className="text-success-text" /> Copied
        </div>
      )}
      {open && (
        <Modal title="Delete Atlas?" onClose={() => setOpen(false)} className="w-[440px]">
          <div className="px-5 pb-5 text-[13.5px] text-muted">Its chats, its memory and its routines go with it.</div>
          <ModalFooter note="This can't be undone">
            <Pill variant="soft" onClick={() => setOpen(false)}>
              Cancel
            </Pill>
            <Pill variant="danger" onClick={() => setOpen(false)}>
              Delete
            </Pill>
          </ModalFooter>
        </Modal>
      )}
    </div>
  );
}

function App() {
  const [now, setNow] = useState(first);
  const change = (patch: Partial<typeof first>) => {
    const next = { ...now, ...patch };
    look(next);
    setNow(next);
  };
  const page = useRef<HTMLDivElement>(null);
  return (
    <div ref={page} className="h-full overflow-y-auto bg-chat">
      <div className="kf-enter mx-auto w-full max-w-[880px] px-10 py-8 max-sm:px-4">
        <PageHead title="Pieces" subtitle="What every screen is made of, in every state." />
        <div className="mb-8 flex flex-wrap items-center gap-2.5">
          <Select
            aria-label="Theme"
            className="settings-select w-40"
            value={now.palette}
            onChange={(palette) => change({ palette })}
            options={PRESET_IDS.map((id) => ({ value: id, label: id }))}
          />
          <Segmented
            label="Mode"
            value={now.dark ? "dark" : "light"}
            onChange={(mode) => change({ dark: mode === "dark" })}
            options={[
              ["dark", "Dark"],
              ["light", "Light"],
            ]}
          />
          <Segmented
            label="Accent"
            value={now.lead}
            onChange={(lead) => change({ lead })}
            options={LEADS as unknown as [string, string][]}
          />
        </div>
        <Part id="cards" title="Cards" hint="Plain, with a glow, selected, waiting, failed, dashed.">
          <Cards />
        </Part>
        <Part id="rows" title="Rows" hint="Controls line up: the column is as wide as its widest one.">
          <RowsPart />
        </Part>
        <Part id="buttons" title="Buttons" hint="One main button in a view.">
          <Buttons />
        </Part>
        <Part id="fields" title="Fields">
          <Fields />
        </Part>
        <Part id="marks" title="Marks">
          <div className="flex flex-wrap items-center gap-2.5">
            <Chip>Off</Chip>
            <Chip dot>Waiting</Chip>
            <Chip tone="ok" dot>
              Ready
            </Chip>
            <Chip tone="warn">Needs sign-in</Chip>
            <Chip tone="bad">Failed</Chip>
            <Chip tone="bot">New</Chip>
            <Badge>3</Badge>
            <Badge tone="warn">2</Badge>
            <Badge tone="action">9</Badge>
            <Saved />
            <Switch checked={false} onChange={() => {}} label="Off" />
            <Switch checked onChange={() => {}} label="On" />
            <Switch checked disabled onChange={() => {}} label="On, disabled" />
          </div>
        </Part>
        <Part id="notes" title="Banners and errors">
          <Notes />
        </Part>
        <Part id="empty" title="Empty">
          <Card>
            <Empty title="Nothing needs you" action={<Pill variant="soft">See all chats</Pill>}>
              Your bots are working. What they ask for shows up here.
            </Empty>
          </Card>
        </Part>
        <Part id="loading" title="Loading" hint="After 150 ms, for at least 300, then a cross-fade.">
          <LoadingPart />
        </Part>
        <Part id="list" title="A list that moves">
          <ListPart />
        </Part>
        <Part id="overlays" title="Dialog, menu, toast">
          <Overlays />
        </Part>
        <Part id="rich" title="The request card">
          <RichCard tone="warn" waiting>
            <RichHeader
              tile={
                <IconTile>
                  <KeyRoundIcon size={18} />
                </IconTile>
              }
              title="Atlas wants to run a command"
              subtitle="In the folder infra"
            />
            <RichBody>
              <InsetPanel label="Command" mono>
                <pre>git push origin main</pre>
              </InsetPanel>
            </RichBody>
            <RichFooter hint="It waits for you">
              <button type="button" className={richButton("primary")}>
                Allow
              </button>
              <button type="button" className={richButton("outline")}>
                Don't allow
              </button>
            </RichFooter>
          </RichCard>
        </Part>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
