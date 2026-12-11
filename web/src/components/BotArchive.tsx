import { useEffect, useState } from "react";
import { strFromU8, unzipSync } from "fflate";
import { Avatar } from "./Avatar";
import { Modal, Pill, Spinner } from "./ui";
import { MAX_ZIP_BYTES, ZipDrop } from "./kinbot/ZipDrop"; // a drop zone and a file chip, not the browser's file field
import { refreshBots, select } from "../store";
import type { Bot, ScheduledTask } from "../lib/types";
import { scheduleText } from "../lib/routines";
import { t } from "../lib/i18n";

type Report = { included: string[]; excluded: string[]; redacted: string[]; warnings: string[] };
type Preview = {
  name: string;
  label: string;
  shape: string;
  color: string;
  avatarImage?: string;
  avatarDefinition?: Bot["avatarDefinition"];
  material?: Bot["material"];
  instructions: string;
  memory: string;
  skills: string[];
  routines?: { title: string; prompt: string; schedule: ScheduledTask["schedule"] }[];
  report: Report;
};

async function responseJson<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || t("words.requestFailed", { status: response.status }));
  return body as T;
}
function ReportView({ report }: { report: Report }) {
  return (
    <div className="space-y-3 text-[13px]">
      <div>
        <strong>{t("botZip.included")}</strong>
        <ul className="list-disc pl-5">
          {report.included.map((item, i) => (
            <li key={i} className="break-all">
              {item}
            </li>
          ))}
        </ul>
      </div>
      <div>
        <strong>{t("botZip.excluded")}</strong>
        <ul className="list-disc pl-5">
          {report.excluded.map((item, i) => (
            <li key={i} className="break-all">
              {item}
            </li>
          ))}
        </ul>
      </div>
      {report.redacted.length > 0 && (
        <div>
          <strong>{t("botZip.redacted")}</strong>
          <ul className="list-disc pl-5">
            {report.redacted.map((item, i) => (
              <li key={i} className="break-all">
                {item}
              </li>
            ))}
          </ul>
        </div>
      )}
      {report.warnings.map((warning, i) => (
        <p key={i}>{warning}</p>
      ))}
    </div>
  );
}

export function BotExportDialog({ bot, onClose }: { bot: Bot; onClose: () => void }) {
  const [report, setReport] = useState<Report | null>(null);
  const [archive, setArchive] = useState<Blob | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const base = `/api/bots/${encodeURIComponent(bot.slug)}/export`;
  // Explicit action loads a report from the same server-side selection used by the download.
  const inspect = async () => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(base, { cache: "no-store" });
      if (!response.ok) {
        await responseJson(response);
        return;
      }
      const blob = await response.blob();
      const entries = unzipSync(new Uint8Array(await blob.arrayBuffer()));
      const manifest = JSON.parse(strFromU8(entries["kinbot-export.json"]));
      setReport(manifest.report as Report);
      setArchive(blob);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("botZip.inspectFailed"));
    } finally {
      setBusy(false);
    }
  };
  const download = async () => {
    setBusy(true);
    setError("");
    try {
      if (!archive) throw new Error(t("botZip.reviewFirst"));
      const objectUrl = URL.createObjectURL(archive);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = `${bot.slug}.zip`;
      link.click();
      URL.revokeObjectURL(objectUrl);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("botZip.exportFailed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={t("words.exportNamed", { name: bot.name })}
      onClose={onClose}
      className="archive-dialog w-[480px] max-w-full"
    >
      <div className="min-h-0 space-y-3 overflow-y-auto p-4">
        <p className="text-[13px]">{t("botZip.reviewText")}</p>
        {!report && (
          <button
            type="button"
            className="min-h-11 rounded-xl border border-line px-3"
            disabled={busy}
            onClick={() => void inspect()}
          >
            {busy && <Spinner />} {t("botZip.review")}
          </button>
        )}
        {report && <ReportView report={report} />}
        {error && (
          <p role="alert" className="font-semibold text-fg">
            {error}
          </p>
        )}
      </div>
      <div className="kin-modal-foot kin-modal-foot-end sticky bottom-0 shrink-0">
        <Pill variant="soft" onClick={onClose}>
          {t("words.cancel")}
        </Pill>
        <Pill disabled={!report || busy} onClick={() => void download()}>
          {busy && <Spinner />} {t("botZip.download")}
        </Pill>
      </div>
    </Modal>
  );
}

// `initialFile`, a ZIP already chosen (New bot's one import button takes the JSON template or the ZIP)
export function BotImportPreview({
  onClose,
  onComplete,
  initialFile,
}: {
  onClose: () => void;
  onComplete: () => void;
  initialFile?: File;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [name, setName] = useState("");
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const choose = async (chosen: File | undefined) => {
    if (!chosen) return;
    setFile(chosen);
    setPreview(null);
    setReport(null);
    setError("");
    setBusy(true);
    try {
      if (chosen.size > MAX_ZIP_BYTES) throw new Error(t("botZip.tooBig"));
      const data = await responseJson<Preview>(
        await fetch("/api/bots/import/preview", {
          method: "POST",
          headers: { "content-type": "application/zip" },
          body: chosen,
        }),
      );
      setPreview(data);
      setName(data.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("botZip.invalid"));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (initialFile) void choose(initialFile);
  }, []);
  const removeFile = () => {
    setFile(null);
    setPreview(null);
    setError("");
  }; // The chip's remove button
  const run = async () => {
    if (!file || !preview || !name.trim()) return;
    setBusy(true);
    setError("");
    try {
      const data = await responseJson<{ bot: Bot; report: Report }>(
        await fetch(`/api/bots/import?name=${encodeURIComponent(name.trim())}`, {
          method: "POST",
          headers: { "content-type": "application/zip" },
          body: file,
        }),
      );
      await refreshBots();
      select(data.bot.slug);
      setReport(data.report);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("botZip.incomplete"));
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    if (!busy) {
      if (report) onComplete();
      else onClose();
    }
  };
  return (
    <Modal title={t("botZip.importTitle")} onClose={close} className="archive-dialog w-[520px] max-w-full">
      <div className="min-h-0 space-y-4 overflow-y-auto p-4">
        {!report && (
          <ZipDrop file={file} disabled={busy} onFile={(chosen) => void choose(chosen)} onRemove={removeFile} />
        )}
        {busy && (
          <p role="status" className="text-[13px]">
            <Spinner /> {preview ? t("botZip.importing") : t("botZip.validating")}
          </p>
        )}
        {error && (
          <p role="alert" className="font-semibold text-fg">
            {error}
          </p>
        )}
        {preview && !report && (
          <>
            <div className="flex items-center gap-4">
              <Avatar
                shape={preview.shape}
                color={preview.color}
                material={preview.material}
                picture={preview.avatarImage}
                definition={preview.avatarDefinition}
                size={64}
              />
              <label className="flex-1 text-[13px]">
                {t("botZip.name")}
                <input
                  autoFocus
                  value={name}
                  maxLength={100}
                  onChange={(e) => setName(e.target.value)}
                  className="mt-1 h-11 w-full rounded-xl border border-line bg-transparent px-3"
                />
              </label>
            </div>
            <details className="kin-disclosure">
              <summary className="flex min-h-11 cursor-pointer items-center">{t("words.instructions")}</summary>
              <pre className="mt-2 whitespace-pre-wrap break-words text-[12px]">
                {preview.instructions || t("botZip.noInstructions")}
              </pre>
            </details>
            <details className="kin-disclosure">
              <summary className="flex min-h-11 cursor-pointer items-center">{t("words.memory")}</summary>
              <pre className="mt-2 whitespace-pre-wrap break-words text-[12px]">
                {preview.memory || t("botZip.noMemory")}
              </pre>
            </details>
            <div className="text-[13px]">
              <strong>{t("botZip.skills", { count: preview.skills.length })}</strong>
              {preview.skills.map((skill) => (
                <div className="break-all" key={skill}>
                  {skill}
                </div>
              ))}
            </div>
            {/* Its routines travel too; each comes in paused, so the person reads what it will say first */}
            {!!preview.routines?.length && (
              <details className="kin-disclosure">
                <summary className="flex min-h-11 cursor-pointer items-center">
                  {t("botZip.routines", { count: preview.routines.length })}
                </summary>
                <ul className="mt-2 space-y-3 text-[13px]">
                  {preview.routines.map((routine, index) => (
                    <li key={index}>
                      <strong className="break-words">{routine.title}</strong>{" "}
                      <span className="text-muted">{scheduleText({ schedule: routine.schedule })}</span>
                      <pre className="mt-1 whitespace-pre-wrap break-words text-[12px]">{routine.prompt}</pre>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <ReportView report={preview.report} />
          </>
        )}
        {report && (
          <>
            <p role="status">{t("botZip.imported")}</p>
            <ReportView report={report} />
          </>
        )}
      </div>
      <div className="kin-modal-foot kin-modal-foot-end sticky bottom-0 shrink-0">
        <Pill variant="soft" disabled={busy} onClick={close}>
          {report ? t("words.done") : t("words.cancel")}
        </Pill>
        {!report && (
          <Pill disabled={!preview || !name.trim() || busy} onClick={() => void run()}>
            {t("botZip.importBot")}
          </Pill>
        )}
      </div>
    </Modal>
  );
}
