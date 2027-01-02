import React, { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Files,
  FolderOpen,
  Gauge,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Square,
} from "lucide-react";
import { DownloadTask, Locale, TorrentFileEntry } from "../types/app";
import { formatBytes, formatEta, formatSpeed } from "../utils/formatters";
import { MiniWindowAction } from "../utils/miniWindow";
import { base64ToArrayBuffer, parseTorrentBuffer } from "../utils/torrentParser";
import { TorrentFileTreePicker } from "./TorrentFileTree";

interface TorrentMiniWindowProps {
  locale: Locale;
  task: DownloadTask;
  bodyRef: React.RefObject<HTMLDivElement | null>;
  confirmingCancel: boolean;
  speedModalOpen: boolean;
  hasAnyCap: boolean;
  hasSpeedLimit?: boolean;
  formattedSpeedLimit?: string;
  onOpenSpeedModal: () => void;
  onRequestConfirmCancel: () => void;
  onAction: (action: MiniWindowAction) => void;
  onFilesPanelToggle?: (open: boolean) => void;
  overlays?: React.ReactNode;
}

function parseFilesSafely(json?: string): TorrentFileEntry[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((f, idx) => ({
      index: typeof f.index === "number" ? f.index : idx + 1,
      path: String(f.path || `file_${idx + 1}`),
      length: Math.max(0, Number(f.length) || 0),
    }));
  } catch {
    return [];
  }
}

function resolveSelectedIndexes(files: TorrentFileEntry[], json?: string): number[] {
  const all = files.map((f, idx) => f.index ?? idx + 1);
  if (!json) return all;
  try {
    const parsed = JSON.parse(json);
    if (Array.isArray(parsed)) {
      const validSet = new Set(all);
      const filtered = parsed.filter(
        (n): n is number => typeof n === "number" && validSet.has(n)
      );
      if (filtered.length > 0) return filtered;
    }
  } catch {
    // ignore malformed json
  }
  return all;
}

function sameIndexSelection(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort((x, y) => x - y);
  const sb = [...b].sort((x, y) => x - y);
  return sa.every((val, i) => val === sb[i]);
}

export const TorrentMiniWindow: React.FC<TorrentMiniWindowProps> = ({
  locale,
  task,
  bodyRef,
  confirmingCancel,
  speedModalOpen,
  hasAnyCap,
  hasSpeedLimit,
  formattedSpeedLimit,
  onOpenSpeedModal,
  onRequestConfirmCancel,
  onAction,
  onFilesPanelToggle,
  overlays,
}) => {
  const isAr = locale === "ar";
  const isActiveOrQueuedOrDone =
    task.status === "downloading" ||
    task.status === "merging" ||
    task.status === "complete" ||
    task.status === "queued";
  const isFailed =
    task.status === "error" ||
    task.status === "error_410" ||
    (!isActiveOrQueuedOrDone && Boolean(task.errorMessage?.trim()));
  const isPaused = !isFailed && task.status === "paused";
  const isQueued = task.status === "queued";
  const isActive = task.status === "downloading" || task.status === "merging";
  const fallbackLimitKbps = Math.max(0, Number(task.bandwidthLimitKbps) || 0);
  const effectiveHasSpeedLimit = hasSpeedLimit ?? fallbackLimitKbps > 0;
  const effectiveSpeedLimitText =
    formattedSpeedLimit || (effectiveHasSpeedLimit ? formatSpeed(fallbackLimitKbps * 1024) : "");

  const [filesOpen, setFilesOpen] = useState(false);
  const [fetchedFiles, setFetchedFiles] = useState<TorrentFileEntry[]>([]);
  const [fetchedBase64, setFetchedBase64] = useState<string | undefined>(undefined);
  const [fetchingFiles, setFetchingFiles] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const taskFiles = useMemo(() => parseFilesSafely(task.torrentFilesJson), [task.torrentFilesJson]);
  const activeFiles = taskFiles.length > 0 ? taskFiles : fetchedFiles;

  const committedSelected = useMemo(
    () => resolveSelectedIndexes(activeFiles, task.torrentSelectedFilesJson),
    [activeFiles, task.torrentSelectedFilesJson]
  );

  const [draftSelected, setDraftSelected] = useState<number[]>(committedSelected);

  useEffect(() => {
    setFilesOpen(false);
    setFetchedFiles([]);
    setFetchedBase64(undefined);
    setFetchError(null);
    onFilesPanelToggle?.(false);
  }, [task._id, onFilesPanelToggle]);

  useEffect(() => {
    setDraftSelected(committedSelected);
  }, [committedSelected]);

  const selectedTotalBytes = useMemo(() => {
    if (activeFiles.length === 0) return task.totalBytes;
    const selSet = new Set(committedSelected);
    const sum = activeFiles.reduce(
      (acc, f, idx) => (selSet.has(f.index ?? idx + 1) ? acc + f.length : acc),
      0
    );
    return sum > 0 ? sum : task.totalBytes;
  }, [activeFiles, committedSelected, task.totalBytes]);

  const displayTotalBytes = task.totalBytes > 0 ? task.totalBytes : selectedTotalBytes;
  const pct =
    displayTotalBytes > 0
      ? Math.min(100, Math.round((task.downloadedBytes / displayTotalBytes) * 100))
      : 0;

  const progressFillClass = isFailed
    ? "bg-[#EF4444]"
    : isPaused || isQueued
    ? "bg-[#F59E0B]"
    : isActive
    ? "bg-[#2563EB]"
    : "bg-[#10B981]";

  const ifaceSumSpeed = useMemo(() => {
    if (!task.interfaceStatsJson) return 0;
    try {
      const parsed = JSON.parse(task.interfaceStatsJson);
      if (!Array.isArray(parsed)) return 0;
      return parsed.reduce((sum, item) => sum + Math.max(0, Number(item?.speedBps) || 0), 0);
    } catch {
      return 0;
    }
  }, [task.interfaceStatsJson]);

  const effectiveSpeedBps = isActive
    ? Math.max(Math.max(0, Number(task.speedBps) || 0), ifaceSumSpeed)
    : 0;

  const statusLabel = isFailed
    ? isAr
      ? "فشل"
      : "Failed"
    : isPaused
    ? isAr
      ? "متوقف مؤقتاً"
      : "Paused"
    : isQueued
    ? isAr
      ? "في الانتظار"
      : "Queued"
    : isActive
    ? effectiveSpeedBps > 0 || (task.peersCount || 0) > 0
      ? isAr
        ? "جارٍ التنزيل"
        : "Downloading"
      : isAr
      ? "جارٍ الاتصال بالأقران..."
      : "Connecting to peers..."
    : isAr
    ? "مكتمل"
    : "Complete";

  const speedText =
    isActive && effectiveSpeedBps > 0 ? formatSpeed(effectiveSpeedBps) : "0 KB/s";

  const isDirty =
    activeFiles.length > 0 && !sameIndexSelection(draftSelected, committedSelected);

  const loadFilesFromMetadata = async () => {
    setFetchError(null);
    if (task.torrentBase64 && activeFiles.length === 0) {
      try {
        const meta = await parseTorrentBuffer(
          base64ToArrayBuffer(task.torrentBase64),
          task.fileName
        );
        if (meta.files.length > 0) {
          setFetchedFiles(meta.files);
          setDraftSelected(resolveSelectedIndexes(meta.files, task.torrentSelectedFilesJson));
          return;
        }
      } catch {
        // fall through to desktop metadata fetch
      }
    }

    if (!window.fluxRealm?.fetchTorrentMetadata) {
      setFetchError(
        isAr
          ? "جلب قائمة ملفات Magnet متاح في تطبيق سطح المكتب (Windows)"
          : "Fetching magnet file trees requires the Windows desktop app"
      );
      return;
    }

    setFetchingFiles(true);
    try {
      const res = await window.fluxRealm.fetchTorrentMetadata(task.url);
      if (!res?.ok || !res.torrentBase64) {
        setFetchError(
          res?.error ||
            (isAr
              ? "تعذر جلب قائمة الملفات من الأقران حالياً"
              : "Could not retrieve file list from peers yet")
        );
        return;
      }
      const meta = await parseTorrentBuffer(
        base64ToArrayBuffer(res.torrentBase64),
        task.fileName
      );
      setFetchedFiles(meta.files);
      setFetchedBase64(res.torrentBase64);
      setDraftSelected(resolveSelectedIndexes(meta.files, task.torrentSelectedFilesJson));
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : "Failed to load torrent files");
    } finally {
      setFetchingFiles(false);
    }
  };

  const handleToggleFiles = () => {
    const next = !filesOpen;
    setFilesOpen(next);
    onFilesPanelToggle?.(next);
    if (next && activeFiles.length === 0 && !fetchingFiles) {
      void loadFilesFromMetadata();
    }
  };

  const handleApplyFiles = () => {
    if (draftSelected.length === 0) return;
    onAction({
      type: "updateTorrentFiles",
      taskId: task._id,
      selectedIndexes: draftSelected,
      fetchedFiles: activeFiles.length > 0 ? activeFiles : undefined,
      torrentBase64: fetchedBase64 || task.torrentBase64,
    });
    setFilesOpen(false);
    onFilesPanelToggle?.(false);
  };

  return (
    <>
      {/* Clean Compact Torrent Body + Inline File Selection */}
      <div
        ref={bodyRef}
        className={`relative flex-1 min-w-0 flex flex-col justify-center overflow-y-auto ${
          confirmingCancel || speedModalOpen ? "min-h-[196px]" : "min-h-[120px]"
        }`}
      >
        <div className="px-3.5 py-2.5 space-y-2 text-xs min-w-0">
          {/* Status + Speed */}
          <div className="flex items-baseline justify-between gap-2 min-w-0">
            <span
              className="text-[13px] font-semibold inline-flex items-center gap-1.5 tracking-tight min-w-0 truncate"
              style={{
                color: isFailed
                  ? "#EF4444"
                  : isPaused || isQueued
                  ? "#F59E0B"
                  : isActive
                  ? "#2563EB"
                  : "#10B981",
              }}
              title={task.errorMessage || undefined}
            >
              {isFailed && <AlertCircle className="w-3.5 h-3.5 shrink-0" />}
              <span className="truncate">{statusLabel}</span>
            </span>

            <span
              dir="ltr"
              className="text-[12.5px] font-semibold font-mono-tabular text-[var(--fl-text)] shrink-0"
            >
              {speedText}
            </span>
          </div>

          {/* Sleek 10px Progress Bar + High-Contrast Percentage */}
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              role="progressbar"
              aria-valuenow={pct}
              aria-valuemin={0}
              aria-valuemax={100}
              className="h-2.5 flex-1 min-w-0 rounded-full bg-slate-200 dark:bg-[#46464E] overflow-hidden"
            >
              <div
                className={`h-full rounded-full transition-[width] duration-200 ease-out ${progressFillClass}`}
                style={{ width: `${pct}%` }}
              />
            </div>
            <span
              dir="ltr"
              className="text-[11.5px] font-bold font-mono-tabular tabular-nums text-slate-900 dark:text-[#E3E1EC] shrink-0"
            >
              {pct}%
            </span>
          </div>

          {/* Downloaded / Selected Size + ETA */}
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span dir="ltr" className="inline-flex items-baseline gap-1 font-mono-tabular">
              <span className="text-[12px] font-bold text-[var(--fl-text)]">
                {formatBytes(task.downloadedBytes)}
              </span>
              {displayTotalBytes > 0 && (
                <>
                  <span className="text-[var(--fl-sub)]/60">/</span>
                  <span className="text-[11px] font-medium text-[var(--fl-sub)]">
                    {formatBytes(displayTotalBytes)}
                  </span>
                </>
              )}
            </span>
            {isActive && task.etaSeconds > 0 && (
              <span className="inline-flex items-center gap-1 font-mono-tabular text-[10.5px] text-[var(--fl-sub)] shrink-0">
                <span>{isAr ? "المتبقي" : "ETA"}</span>
                <span dir="ltr">{formatEta(task.etaSeconds)}</span>
              </span>
            )}
          </div>

          {/* Select Files Toggle Bar */}
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <button
              type="button"
              onClick={handleToggleFiles}
              className={`fl-focus inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-medium cursor-pointer transition ${
                filesOpen
                  ? "border-[var(--fl-accent)]/55 bg-[var(--fl-accent-soft)] text-[var(--fl-accent)]"
                  : "border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)]"
              }`}
            >
              <Files className="w-3.5 h-3.5 shrink-0 text-[var(--fl-accent)]" />
              <span>
                {filesOpen
                  ? isAr
                    ? "إخفاء الملفات"
                    : "Hide files"
                  : isAr
                  ? "تحديد ملفات التورنت"
                  : "Select torrent files"}
              </span>
              {activeFiles.length > 0 && (
                <span dir="ltr" className="text-[10px] font-mono-tabular opacity-80">
                  ({committedSelected.length}/{activeFiles.length})
                </span>
              )}
              {filesOpen ? (
                <ChevronUp className="w-3 h-3 shrink-0" />
              ) : (
                <ChevronDown className="w-3 h-3 shrink-0" />
              )}
            </button>

            {isFailed && task.errorMessage && (
              <span
                className="text-[10.5px] text-[#EF4444] truncate font-medium"
                title={task.errorMessage}
              >
                {task.errorMessage}
              </span>
            )}
          </div>

          {/* Expandable Live File Selector */}
          {filesOpen && (
            <div className="space-y-1.5 pt-0.5">
              {fetchingFiles ? (
                <div className="flex items-center justify-center gap-2 py-4 rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-card)] text-[11px] text-[var(--fl-sub)]">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--fl-accent)]" />
                  <span>
                    {isAr ? "جارٍ جلب قائمة الملفات..." : "Loading torrent files..."}
                  </span>
                </div>
              ) : activeFiles.length > 0 ? (
                <>
                  <TorrentFileTreePicker
                    locale={locale}
                    files={activeFiles}
                    selectedIndexes={draftSelected}
                    onChangeSelected={setDraftSelected}
                    maxHeightClass="max-h-24"
                  />
                  {isDirty && (
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setDraftSelected(committedSelected)}
                        className="fl-focus px-2.5 py-1 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-bg)] hover:bg-[var(--fl-card-hover)] text-[10.5px] font-medium text-[var(--fl-text)] cursor-pointer transition"
                      >
                        {isAr ? "تراجع" : "Reset"}
                      </button>
                      <button
                        type="button"
                        disabled={draftSelected.length === 0}
                        onClick={handleApplyFiles}
                        className="fl-focus inline-flex items-center gap-1 px-3 py-1 rounded-lg fl-brand-primary disabled:opacity-45 text-[10.5px] font-semibold cursor-pointer transition"
                      >
                        <Check className="w-3 h-3 shrink-0" />
                        <span>{isAr ? "تطبيق" : "Apply"}</span>
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <div className="px-2.5 py-2 rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-card)] flex items-center justify-between gap-2">
                  <span className="text-[10.5px] text-[var(--fl-sub)] truncate">
                    {fetchError ||
                      (isAr
                        ? "لم يتم تحميل قائمة الملفات بعد."
                        : "File list not loaded yet.")}
                  </span>
                  <button
                    type="button"
                    onClick={() => void loadFilesFromMetadata()}
                    className="fl-focus inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-bg)] hover:bg-[var(--fl-card-hover)] text-[10.5px] font-medium text-[var(--fl-text)] shrink-0 cursor-pointer transition"
                  >
                    <RefreshCw className="w-3 h-3 text-[var(--fl-accent)]" />
                    <span>{isAr ? "جلب" : "Fetch"}</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
        {overlays}
      </div>

      {/* Dedicated Torrent Footer */}
      <div className="shrink-0 px-3.5 py-2 border-t border-[var(--fl-stroke)] bg-[var(--fl-card)] flex items-center justify-between gap-1.5">
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={confirmingCancel || speedModalOpen}
            onClick={onOpenSpeedModal}
            title={isAr ? "تحديد حد السرعة" : "Set speed limits"}
            className={`fl-focus whitespace-nowrap inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-medium cursor-pointer transition disabled:opacity-45 disabled:pointer-events-none ${
              effectiveHasSpeedLimit || hasAnyCap
                ? "border-[var(--fl-accent)]/50 bg-[var(--fl-accent-soft)] text-[var(--fl-accent)]"
                : "border-[var(--fl-stroke)] bg-[var(--fl-modal)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)]"
            }`}
          >
            <Gauge className="w-3.5 h-3.5 shrink-0" />
            {effectiveHasSpeedLimit && effectiveSpeedLimitText ? (
              <span dir="ltr" className="font-mono-tabular">
                {effectiveSpeedLimitText}
              </span>
            ) : (
              <span>{isAr ? "حد السرعة" : "Speed Limit"}</span>
            )}
          </button>

          <button
            type="button"
            disabled={confirmingCancel || speedModalOpen}
            onClick={() => onAction({ type: "openFolder", task })}
            title={isAr ? "فتح مجلد التورنت" : "Open Torrent folder"}
            className="fl-focus p-1.5 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-modal)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)] cursor-pointer transition disabled:opacity-45 disabled:pointer-events-none"
          >
            <FolderOpen className="w-3.5 h-3.5 text-[var(--fl-accent)]" />
          </button>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isActive || isQueued ? (
            <button
              type="button"
              onClick={() => onAction({ type: "pauseTask", taskId: task._id })}
              className="fl-focus whitespace-nowrap inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-modal)] hover:bg-[var(--fl-card-hover)] text-[11px] font-medium text-[var(--fl-text)] cursor-pointer transition"
            >
              <Pause className="w-3 h-3 shrink-0" />
              <span>{isAr ? "إيقاف" : "Pause"}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onAction({ type: "resumeTask", taskId: task._id })}
              className="fl-focus whitespace-nowrap inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-modal)] hover:bg-[var(--fl-card-hover)] text-[11px] font-medium text-[var(--fl-text)] cursor-pointer transition"
            >
              <Play className="w-3 h-3 shrink-0" />
              <span>{isAr ? "استئناف" : "Resume"}</span>
            </button>
          )}

          <button
            type="button"
            disabled={confirmingCancel}
            onClick={onRequestConfirmCancel}
            className="fl-focus whitespace-nowrap inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#F43F5E] hover:bg-[#E11D48] text-white text-[11px] font-semibold cursor-pointer transition disabled:opacity-45 disabled:pointer-events-none"
          >
            <Square className="w-3 h-3 shrink-0" />
            <span>{isAr ? "إلغاء" : "Cancel"}</span>
          </button>
        </div>
      </div>
    </>
  );
};
