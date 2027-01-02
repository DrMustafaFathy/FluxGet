import React, { useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  FolderOpen,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { CATEGORY_LABELS } from "../../i18n/translations";
import {
  DownloadTask,
  InterfaceTrafficStat,
  Locale,
  SegmentProgress,
  TorrentFileEntry,
} from "../../types/app";
import {
  formatBytes,
  formatEta,
  formatLastTry,
  formatSpeed,
  parseSegmentsSafely,
} from "../../utils/formatters";
import { TorrentFileTreePicker } from "../TorrentFileTree";
import { SmoothTelemetryChart, type BezierSeries } from "./SmoothTelemetryChart";
import { getStableNetworkColor, type SparkSeries } from "./FluentTransfers";

interface DownloadDetailsPageProps {
  locale: Locale;
  task: DownloadTask;
  backLabel: string;
  speedHistory: number[];
  ifaceSeries: SparkSeries[];
  onBack: () => void;
  onPause: (task: DownloadTask) => void;
  onResume: (task: DownloadTask) => void;
  onOpenFile: (task: DownloadTask) => void;
  onOpenFolder: (task: DownloadTask) => void;
  onOpenProperties: (task: DownloadTask) => void;
  onDelete: (task: DownloadTask) => void;
  onCopyUrl: (url: string) => Promise<boolean> | boolean;
  onUpdateLiveParams: (
    id: string,
    bandwidthLimitKbps: number,
    connections: number
  ) => void;
  onUpdateTorrentFiles?: (task: DownloadTask, selectedIndexes: number[]) => void;
  onOpenMiniMonitor?: (task: DownloadTask) => void;
}

function getFileExt(name: string, isTorrent?: boolean): string {
  if (isTorrent) return "TOR";
  const m = /\.([a-z0-9]{1,5})$/i.exec(name.trim());
  return m ? m[1].toUpperCase() : "FILE";
}

function parseInterfaceStats(raw?: string): InterfaceTrafficStat[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseTorrentFiles(raw?: string): TorrentFileEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseSelectedIndexes(raw?: string, files?: TorrentFileEntry[]): number[] {
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter((n): n is number => typeof n === "number");
      }
    } catch {
      // fallback to all
    }
  }
  return (files || []).map((f, idx) => f.index ?? idx + 1);
}

export const DownloadDetailsPage: React.FC<DownloadDetailsPageProps> = ({
  locale,
  task,
  backLabel,
  speedHistory,
  ifaceSeries,
  onBack,
  onPause,
  onResume,
  onOpenFile,
  onOpenFolder,
  onOpenProperties,
  onDelete,
  onCopyUrl,
  onUpdateLiveParams,
  onUpdateTorrentFiles,
  onOpenMiniMonitor,
}) => {
  const isAr = locale === "ar";
  const [copied, setCopied] = useState(false);
  const [limitDraft, setLimitDraft] = useState(String(task.bandwidthLimitKbps || 0));
  const [editingLimit, setEditingLimit] = useState(false);

  const ext = getFileExt(task.fileName, task.isTorrent);
  const pct =
    task.totalBytes > 0
      ? Math.min(100, (task.downloadedBytes / task.totalBytes) * 100)
      : task.status === "complete"
      ? 100
      : 0;
  const isComplete = task.status === "complete";
  const isDownloading = task.status === "downloading" || task.status === "merging";
  const isFailed = task.status === "error" || task.status === "error_410";

  const segments = useMemo(
    () => parseSegmentsSafely(task.segmentsJson) as SegmentProgress[],
    [task.segmentsJson]
  );
  const activeSegmentsCount =
    segments.length > 0
      ? segments.filter((s) => s.state === "active" || s.state === "done").length
      : task.connections;
  const totalSegmentsCount = segments.length > 0 ? segments.length : task.connections;

  const ifaceStats = useMemo(
    () => parseInterfaceStats(task.interfaceStatsJson),
    [task.interfaceStatsJson]
  );

  const chartSeries: Array<BezierSeries & { online?: boolean }> = useMemo(() => {
    if (ifaceSeries && ifaceSeries.length > 0) {
      return ifaceSeries.slice(0, 4).map((s, idx) => ({
        id: s.id || `iface-${idx}`,
        name: s.name || `Link ${idx + 1}`,
        color: s.color || getStableNetworkColor(s.name || s.id, s.type),
        data: s.data && s.data.length > 0 ? s.data : [0],
        speedBps: s.speedBps ?? s.data?.[s.data.length - 1] ?? 0,
        online: s.online,
      }));
    }
    return [
      {
        id: "total",
        name: isAr ? "الإجمالي" : "Total",
        color: "var(--cp-series-primary)",
        data: speedHistory && speedHistory.length > 0 ? speedHistory : [0],
        speedBps: task.speedBps,
        online: true,
      },
    ];
  }, [ifaceSeries, speedHistory, task.speedBps, isAr]);

  const effectiveSpeedBps = useMemo(() => {
    if (!isDownloading) return 0;
    const ifaceSum = ifaceStats.reduce(
      (sum, item) => sum + Math.max(0, Number(item.speedBps) || 0),
      0
    );
    return Math.max(Math.max(0, Number(task.speedBps) || 0), ifaceSum);
  }, [isDownloading, ifaceStats, task.speedBps]);

  const { avgTotalBps, peakTotalBps } = useMemo(() => {
    const seriesToMeasure =
      speedHistory && speedHistory.length > 0
        ? speedHistory
        : chartSeries.flatMap((s) => s.data);
    const nonZero = seriesToMeasure.filter((v) => Number.isFinite(v) && v > 0);
    if (nonZero.length === 0) {
      return { avgTotalBps: effectiveSpeedBps, peakTotalBps: effectiveSpeedBps };
    }
    const peak = Math.max(...nonZero);
    const avg = nonZero.reduce((sum, v) => sum + v, 0) / nonZero.length;
    return { avgTotalBps: avg, peakTotalBps: peak };
  }, [speedHistory, chartSeries, effectiveSpeedBps]);

  const elapsedSeconds = useMemo(() => {
    const refEnd = isComplete ? task.lastTryAt || Date.now() : Date.now();
    const diff = Math.max(0, Math.round((refEnd - task.createdAt) / 1000));
    return diff;
  }, [isComplete, task.lastTryAt, task.createdAt]);

  const elapsedLabel = useMemo(() => {
    if (elapsedSeconds <= 0) return "0s";
    if (elapsedSeconds < 60) return `${elapsedSeconds}s`;
    return formatEta(elapsedSeconds);
  }, [elapsedSeconds]);

  const networkModeLabel = useMemo(() => {
    if (ifaceStats.length >= 2) {
      return isAr ? `دمج شبكتين (${ifaceStats.length} WAN)` : `${ifaceStats.length} WAN Bonded`;
    }
    if (ifaceSeries.length >= 2) {
      return isAr ? `دمج شبكات (${ifaceSeries.length} WAN)` : `${ifaceSeries.length} WAN Bonded`;
    }
    if (task.isTorrent) {
      return isAr ? "شبكة P2P تورنت" : "BitTorrent P2P";
    }
    return isAr ? "اتصال مباشر" : "Direct HTTP";
  }, [ifaceStats.length, ifaceSeries.length, task.isTorrent, isAr]);

  const torrentFiles = useMemo(
    () => (task.isTorrent ? parseTorrentFiles(task.torrentFilesJson) : []),
    [task.isTorrent, task.torrentFilesJson]
  );
  const torrentSelected = useMemo(
    () =>
      task.isTorrent
        ? parseSelectedIndexes(task.torrentSelectedFilesJson, torrentFiles)
        : [],
    [task.isTorrent, task.torrentSelectedFilesJson, torrentFiles]
  );

  const handleCopy = async () => {
    const ok = await onCopyUrl(task.url);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    }
  };

  const commitLimit = () => {
    setEditingLimit(false);
    const parsed = Math.max(0, Math.floor(Number(limitDraft) || 0));
    setLimitDraft(String(parsed));
    if (parsed !== (task.bandwidthLimitKbps || 0)) {
      onUpdateLiveParams(task._id, parsed, task.connections);
    }
  };

  const BackIcon = isAr ? ArrowRight : ArrowLeft;
  const catLabel = CATEGORY_LABELS[task.category]?.[locale] ?? task.category;

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-4">
      {/* Top Action Row */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <button
          type="button"
          onClick={onBack}
          className="fl-focus cp-tonal-btn inline-flex items-center gap-2 h-9 px-3.5 rounded-xl text-[13px] font-medium transition-colors cursor-pointer"
        >
          <BackIcon size={15} />
          <span>{backLabel}</span>
        </button>

        <div className="flex items-center gap-2 flex-wrap">
          {onOpenMiniMonitor && !isComplete && (
            <button
              type="button"
              onClick={() => onOpenMiniMonitor(task)}
              className="fl-focus cp-tonal-btn inline-flex items-center gap-1.5 h-9 px-3 rounded-xl text-[12.5px] font-medium transition-colors cursor-pointer"
            >
              <PictureInPicture2 size={14} />
              <span>{isAr ? "نافذة مصغرة" : "Mini Window"}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onOpenFolder(task)}
            className="fl-focus cp-tonal-btn inline-flex items-center gap-1.5 h-9 px-3 rounded-xl text-[12.5px] font-medium transition-colors cursor-pointer"
          >
            <FolderOpen size={14} />
            <span>{isAr ? "فتح المجلد" : "Open Folder"}</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenProperties(task)}
            className="fl-focus cp-tonal-btn inline-flex items-center gap-1.5 h-9 px-3 rounded-xl text-[12.5px] font-medium transition-colors cursor-pointer"
          >
            <SlidersHorizontal size={14} />
            <span>{isAr ? "الخصائص والرابط" : "Properties & URL"}</span>
          </button>
          <button
            type="button"
            onClick={() => onDelete(task)}
            className="fl-focus inline-flex items-center gap-1.5 h-9 px-3 rounded-xl text-[12.5px] font-medium bg-[var(--cp-error-container)] text-[var(--cp-error)] hover:opacity-90 transition-opacity cursor-pointer"
          >
            <Trash2 size={14} />
            <span>{isAr ? "حذف" : "Delete"}</span>
          </button>
        </div>
      </div>

      {/* Summary Header Card */}
      <section className="cp-group rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-3.5 min-w-0 flex-1">
            <div className="w-11 h-11 rounded-xl bg-[var(--cp-surface-high)] grid place-items-center shrink-0">
              <span className="font-mono-tabular text-[11px] font-semibold text-[var(--cp-primary)]">
                {ext}
              </span>
            </div>
            <div className="min-w-0">
              <h2
                className="font-display text-[17px] font-semibold text-[var(--cp-on-surface)] truncate"
                dir="ltr"
                title={task.fileName}
              >
                {task.fileName}
              </h2>
              <p className="text-[12.5px] text-[var(--cp-on-surface-variant)] mt-0.5 flex items-center gap-2 flex-wrap">
                <span>{catLabel}</span>
                <span aria-hidden="true">•</span>
                <span className="font-mono-tabular">
                  {isComplete
                    ? formatBytes(task.totalBytes || task.downloadedBytes)
                    : `${formatBytes(task.downloadedBytes)} / ${formatBytes(task.totalBytes)}`}
                </span>
                <span aria-hidden="true">•</span>
                <span className="tabular-nums">
                  {isComplete
                    ? `${isAr ? "اكتمل" : "Completed"} ${formatLastTry(task.lastTryAt, locale)}`
                    : isDownloading
                    ? `${effectiveSpeedBps > 0 ? formatSpeed(effectiveSpeedBps) : "0 KB/s"}${
                        task.etaSeconds > 0
                          ? ` • ${formatEta(task.etaSeconds)} ${isAr ? "متبقي" : "left"}`
                          : ""
                      }`
                    : isFailed
                    ? task.errorMessage || (isAr ? "فشل التحميل" : "Download failed")
                    : task.status === "queued"
                    ? isAr
                      ? "في قائمة الانتظار"
                      : "Upcoming"
                    : isAr
                    ? "متوقف مؤقتاً"
                    : "Paused"}
                </span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isComplete ? (
              <button
                type="button"
                onClick={() => onOpenFile(task)}
                className="fl-focus fl-brand-primary inline-flex items-center gap-2 h-9 px-4 rounded-xl text-[13px] font-semibold transition-colors cursor-pointer"
              >
                <ExternalLink size={14} />
                <span>{isAr ? "فتح الملف" : "Open File"}</span>
              </button>
            ) : isDownloading ? (
              <button
                type="button"
                onClick={() => onPause(task)}
                className="fl-focus cp-tonal-btn inline-flex items-center gap-2 h-9 px-4 rounded-xl text-[13px] font-semibold transition-colors cursor-pointer"
              >
                <Pause size={14} />
                <span>{isAr ? "إيقاف مؤقت" : "Pause"}</span>
              </button>
            ) : isFailed ? (
              <button
                type="button"
                onClick={() => onResume(task)}
                className="fl-focus fl-brand-primary inline-flex items-center gap-2 h-9 px-4 rounded-xl text-[13px] font-semibold transition-colors cursor-pointer"
              >
                <RotateCcw size={14} />
                <span>{isAr ? "إعادة المحاولة" : "Retry"}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onResume(task)}
                className="fl-focus fl-brand-primary inline-flex items-center gap-2 h-9 px-4 rounded-xl text-[13px] font-semibold transition-colors cursor-pointer"
              >
                <Play size={14} />
                <span>{isAr ? "استئناف" : "Resume"}</span>
              </button>
            )}
          </div>
        </div>

        {/* Show progress bar only while incomplete */}
        {!isComplete && (
          <div className="flex items-center gap-3">
            <div className="h-2 flex-1 rounded-full bg-[var(--cp-surface-high)] overflow-hidden">
              <div
                className={`h-full rounded-full transition-[width] duration-200 ${
                  isFailed
                    ? "bg-[#EF4444]"
                    : task.status === "paused" || task.status === "queued"
                    ? "bg-[#F59E0B]"
                    : "bg-[var(--cp-primary-container)]"
                }`}
                style={{ width: `${pct}%` }}
              />
            </div>
            <span className="font-mono-tabular text-[12px] font-semibold text-[var(--cp-on-surface)] min-w-[40px] text-end">
              {Math.round(pct)}%
            </span>
          </div>
        )}
      </section>

      {/* Main Two-Column Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Info Column */}
        <div className="lg:col-span-5 space-y-4">
          {/* Source URL */}
          <div className="cp-group rounded-2xl p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[12.5px] font-medium text-[var(--cp-on-surface-variant)]">
                {isAr ? "رابط المصدر" : "Source URL"}
              </h3>
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="fl-focus inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--cp-primary)] hover:opacity-80 cursor-pointer"
              >
                {copied ? <Check size={13} /> : <Copy size={13} />}
                <span>{copied ? (isAr ? "تم النسخ" : "Copied") : isAr ? "نسخ" : "Copy"}</span>
              </button>
            </div>
            <div
              dir="ltr"
              title={task.url || undefined}
              className="cp-input rounded-xl px-3 py-2 font-mono-tabular text-[11.5px] whitespace-nowrap overflow-hidden text-ellipsis select-text"
            >
              {task.url || "—"}
            </div>
          </div>

          {/* Storage & Integrity */}
          <div className="cp-group rounded-2xl p-4 space-y-3">
            <h3 className="text-[14px] font-semibold text-[var(--cp-on-surface)]">
              {isAr ? "التخزين والتحقق" : "Storage & Integrity"}
            </h3>
            <div className="space-y-1">
              <div className="text-[11.5px] text-[var(--cp-on-surface-variant)]">
                {isAr ? "مسار الحفظ" : "Save Path"}
              </div>
              <div
                dir="ltr"
                className="font-mono-tabular text-[11.5px] text-[var(--cp-on-surface)] break-all select-text"
              >
                {task.savePath || "—"}
              </div>
            </div>
            <div className="pt-2 border-t border-[var(--cp-outline-variant)]/50 flex items-center justify-between gap-2 text-[12px]">
              <span className="text-[var(--cp-on-surface-variant)]">
                {isAr ? "بصمة SHA-256" : "SHA-256 Hash"}
              </span>
              <span
                dir="ltr"
                className="font-mono-tabular text-[11.5px] text-[var(--cp-on-surface-variant)] truncate max-w-[200px] select-text"
                title={task.sha256 || task.expectedSha256 || undefined}
              >
                {task.sha256 || task.expectedSha256 || (isAr ? "غير متوفرة" : "Not provided")}
              </span>
            </div>
          </div>

          {/* Connections */}
          <div className="cp-group rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-[14px] font-semibold text-[var(--cp-on-surface)]">
                {task.isTorrent ? (isAr ? "الأقران المتصلون" : "Connected Peers") : isAr ? "الاتصالات" : "Connections"}
              </h3>
              <span className="font-mono-tabular text-[12px] font-semibold text-[var(--cp-primary)]">
                {task.isTorrent
                  ? `${task.peersCount || 0}`
                  : `${activeSegmentsCount} / ${totalSegmentsCount}`}
              </span>
            </div>
            <div className="h-2 rounded-full bg-[var(--cp-surface-high)] overflow-hidden">
              <div
                className="h-full rounded-full bg-[var(--cp-primary-container)]"
                style={{
                  width: `${
                    task.isTorrent
                      ? (task.peersCount || 0) > 0
                        ? Math.min(100, Math.max(8, ((task.peersCount || 0) / 50) * 100))
                        : 0
                      : totalSegmentsCount > 0
                      ? Math.min(100, (activeSegmentsCount / totalSegmentsCount) * 100)
                      : 0
                  }%`,
                }}
              />
            </div>
            <div className="flex items-center justify-between gap-2 text-[12px] pt-1">
              <span className="text-[var(--cp-on-surface-variant)]">
                {isAr ? "حد السرعة" : "Speed Limit"}
              </span>
              <div className="flex items-center gap-1.5">
                {editingLimit ? (
                  <input
                    autoFocus
                    type="number"
                    min={0}
                    dir="ltr"
                    value={limitDraft}
                    onChange={(e) => setLimitDraft(e.target.value)}
                    onBlur={commitLimit}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitLimit();
                      if (e.key === "Escape") {
                        setLimitDraft(String(task.bandwidthLimitKbps || 0));
                        setEditingLimit(false);
                      }
                    }}
                    className="cp-input w-24 h-7 px-2 rounded-lg font-mono-tabular text-[11.5px] text-center"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setLimitDraft(String(task.bandwidthLimitKbps || 0));
                      setEditingLimit(true);
                    }}
                    className="fl-focus cp-tonal-btn h-7 px-2.5 rounded-lg font-mono-tabular text-[11.5px] cursor-pointer"
                  >
                    {task.bandwidthLimitKbps > 0
                      ? String(task.bandwidthLimitKbps)
                      : isAr
                      ? "غير محدود"
                      : "Unlimited"}
                  </button>
                )}
                <span className="font-mono-tabular text-[11px] text-[var(--cp-on-surface-variant)]">
                  KB/s
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Speed Telemetry Column */}
        <div className="lg:col-span-7 space-y-4">
          <div className="cp-group rounded-2xl p-5 space-y-4">
            <div className="flex items-start justify-between gap-4 flex-wrap">
              <div>
                <h3 className="font-display text-[15px] font-semibold text-[var(--cp-on-surface)]">
                  {isAr ? "مؤشر السرعة التفصيلي" : "Speed Telemetry"}
                </h3>
                <p className="text-[12px] text-[var(--cp-on-surface-variant)] mt-0.5">
                  {isAr
                    ? "سجل السرعة لكل شبكة والدمج الكلي"
                    : "Per-network & combined throughput history"}
                </p>
              </div>
              <div className="flex items-center gap-5 shrink-0">
                <div className="text-end">
                  <div className="text-[11px] text-[var(--cp-on-surface-variant)]">
                    {isAr ? "المتوسط الكلي" : "Avg Total"}
                  </div>
                  <div className="font-mono-tabular text-[13px] font-semibold text-[var(--cp-on-surface)]">
                    {avgTotalBps > 0 ? formatSpeed(avgTotalBps) : "0 KB/s"}
                  </div>
                </div>
                <div className="text-end">
                  <div className="text-[11px] text-[var(--cp-on-surface-variant)]">
                    {isAr ? "أقصى سرعة" : "Peak Total"}
                  </div>
                  <div className="font-mono-tabular text-[13px] font-semibold text-[var(--cp-secondary)]">
                    {peakTotalBps > 0 ? formatSpeed(peakTotalBps) : "0 KB/s"}
                  </div>
                </div>
              </div>
            </div>

            {/* Legend */}
            <div className="flex items-center gap-4 flex-wrap text-[12px]">
              {chartSeries.map((s) => {
                const isOffline = s.online === false;
                return (
                  <div
                    key={s.id}
                    className={`inline-flex items-center gap-2 ${isOffline ? "opacity-60" : ""}`}
                  >
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: s.color }}
                    />
                    <span className="text-[var(--cp-on-surface)] font-medium">{s.name}</span>
                    {isOffline ? (
                      <span className="text-[11px] font-medium text-amber-500">
                        {isAr ? "منقطع" : "Offline"}
                      </span>
                    ) : (
                      <span
                        className="font-mono-tabular text-[11.5px]"
                        style={{ color: s.color }}
                      >
                        {s.speedBps && s.speedBps > 0 ? formatSpeed(s.speedBps) : "0 KB/s"}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>

            <SmoothTelemetryChart series={chartSeries} height={200} />

            {/* Footer Metrics */}
            <div className="pt-3 border-t border-[var(--cp-outline-variant)]/60 grid grid-cols-3 gap-4">
              <div>
                <div className="text-[11px] text-[var(--cp-on-surface-variant)]">
                  {isAr ? "وضع الشبكة" : "Network Mode"}
                </div>
                <div className="text-[13px] font-semibold text-[var(--cp-on-surface)] mt-0.5">
                  {networkModeLabel}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[var(--cp-on-surface-variant)]">
                  {task.isTorrent
                    ? isAr
                      ? "الأقران النشطون"
                      : "Active Peers"
                    : isAr
                    ? "الأجزاء النشطة"
                    : "Active Segments"}
                </div>
                <div className="font-mono-tabular text-[13px] font-semibold text-[var(--cp-on-surface)] mt-0.5">
                  {task.isTorrent
                    ? `${task.peersCount || 0}`
                    : `${activeSegmentsCount} / ${totalSegmentsCount}`}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[var(--cp-on-surface-variant)]">
                  {isAr ? "الوقت المستغرق" : "Total Elapsed"}
                </div>
                <div className="font-mono-tabular text-[13px] font-semibold text-[var(--cp-on-surface)] mt-0.5">
                  {elapsedLabel}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Torrent Files Tree Section */}
      {task.isTorrent && torrentFiles.length > 0 && onUpdateTorrentFiles && (
        <section className="cp-group rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display text-[14.5px] font-semibold text-[var(--cp-on-surface)]">
              {isAr ? "ملفات التورنت" : "Torrent Files"}
            </h3>
            <span className="font-mono-tabular text-[12px] text-[var(--cp-on-surface-variant)]">
              {torrentSelected.length} / {torrentFiles.length}
            </span>
          </div>
          <TorrentFileTreePicker
            locale={locale}
            files={torrentFiles}
            selectedIndexes={torrentSelected}
            onChangeSelected={(next) => onUpdateTorrentFiles(task, next)}
            maxHeightClass="max-h-72"
          />
        </section>
      )}
    </div>
  );
};
