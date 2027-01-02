import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import {
  AppWindow, Archive, ArrowLeft, Check, ChevronDown, Copy, File, FileText, Film, FolderTree,
  Gauge, Link2, Loader2, Magnet, Music, Pause, Play, RefreshCw, X,
} from "lucide-react";
import { fetchNetworkInterfaces, parseEnabledInterfaceIps, resolveEffectiveInterfaceLimits } from "../../engine/downloadEngine";
import { CATEGORY_LABELS } from "../../i18n/translations";
import { AppSettings, DownloadCategory, DownloadStatus, DownloadTask, InterfaceTrafficStat, Locale, NetworkInterfaceInfo, NetworkInterfaceType, StateFilter, TorrentFileEntry } from "../../types/app";
import { formatBytes, formatLastTry, formatSpeed, parseSegmentsSafely } from "../../utils/formatters";
import { base64ToArrayBuffer, parseTorrentBuffer } from "../../utils/torrentParser";
import { TorrentFileTreePicker } from "../TorrentFileTree";

export const FL_TEXT = {
  ar: {
    settings: "الإعدادات",
    Videos: "فيديو", Audio: "صوت", Compressed: "مضغوطات", Documents: "مستندات", Programs: "برامج", Torrent: "تورنت", Other: "أخرى",
  },
  en: {
    settings: "Settings",
    Videos: "Videos", Audio: "Audio", Compressed: "Compressed", Documents: "Documents", Programs: "Programs", Torrent: "Torrent", Other: "Other",
  },
} as const;

export const CAT_ICON: Record<DownloadCategory, typeof File> = {
  Videos: Film, Audio: Music, Compressed: Archive, Documents: FileText, Programs: AppWindow, Torrent: Magnet, Other: File,
};

export const L = {
  ar: {
    empty: "لا توجد تنزيلات — أسقط رابطاً هنا أو اضغط إضافة",
    conns: "عدد الاتصالات",
    bw: "حد السرعة (KB/s أو MB/s، 0 = غير محدود)",
    props: "الخصائص",
    miniWindow: "النافذة المصغرة",
    copy: "نسخ الرابط",
    copied: "تم النسخ",
    del: "حذف",
    savePath: "مسار الحفظ",
    sourceUrl: "الرابط المصدر",
    pause: "إيقاف",
    resume: "استئناف",
    drop: "أسقط الروابط للإضافة",
    showMore: "عرض المزيد",
    showLess: "إخفاء التفاصيل",
    openFile: "فتح الملف",
    showInFolder: "عرض في المجلد",
    st: {
      downloading: "جارٍ التنزيل",
      paused: "متوقف",
      complete: "مكتمل",
      error: "فشل",
      error_410: "انتهى الرابط",
      queued: "منتظر",
      merging: "جارٍ الدمج",
    },
  },
  en: {
    empty: "No downloads — drop a link here or press Add",
    conns: "Connections",
    bw: "Speed limit (KB/s or MB/s, 0 = unlimited)",
    props: "Properties",
    miniWindow: "Mini-Window",
    copy: "Copy URL",
    copied: "Copied",
    del: "Delete",
    savePath: "Save Path",
    sourceUrl: "Source URL",
    pause: "Pause",
    resume: "Resume",
    drop: "Drop links to add",
    showMore: "Show details",
    showLess: "Hide details",
    openFile: "Open file",
    showInFolder: "Show in folder",
    st: {
      downloading: "Downloading",
      paused: "Paused",
      complete: "Complete",
      error: "Failed",
      error_410: "Link expired",
      queued: "Queued",
      merging: "Merging",
    },
  },
} as const;

export const ST_COLOR: Record<DownloadStatus, string> = {
  downloading: "#2563EB",
  paused: "#F59E0B",
  complete: "#10B981",
  error: "#EF4444",
  error_410: "#EF4444",
  queued: "#F59E0B",
  merging: "#2563EB",
};

export interface SparkSeries {
  id: string;
  name: string;
  type?: NetworkInterfaceType;
  color: string;
  data: number[];
  speedBps?: number;
  downloadedBytes?: number;
  sharePct?: number;
  online?: boolean;
}

const STABLE_NET_PALETTE = [
  "#2563EB", // Cobalt
  "#10B981", // Emerald
  "#0EA5E9", // Sky
  "#F59E0B", // Amber
  "#14B8A6", // Teal
  "#EC4899", // Pink
  "#84CC16", // Lime
  "#F97316", // Orange
];
const FALLBACK_IFACE_COLORS = STABLE_NET_PALETTE;

function normalizeNetworkColorKey(raw: string): string {
  return (raw || "")
    .trim()
    .toLowerCase()
    .replace(/\s*\([^)]*\)\s*$/g, "")
    .replace(/wi-?fi/g, "wifi")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Deterministic color assigned to a network adapter by canonical key (name/IP)
 * so the exact same network keeps the exact same color across every chart, bar, card, and meter.
 * Avoids error-red and legacy purple hues so healthy adapters never look like errors.
 */
export function getStableNetworkColor(key: string, type?: NetworkInterfaceType): string {
  const norm = normalizeNetworkColorKey(key);
  if (!norm) {
    if (type === "wifi") return "#10B981";
    if (type === "usb") return "#F59E0B";
    return "#2563EB";
  }

  // Extract trailing adapter number (e.g. "ethernet 2" -> 2, "eth1" -> 1)
  const numMatch = /(?:^|\D)(\d+)$/.exec(norm);
  const num = numMatch ? Number(numMatch[1]) : 1;
  const effectiveType: NetworkInterfaceType | undefined =
    type ||
    (/wifi|wlan|wireless|airport/.test(norm)
      ? "wifi"
      : /usb|rndis|tether/.test(norm)
      ? "usb"
      : /eth|lan|enp|eno|en\d/.test(norm)
      ? "ethernet"
      : undefined);

  if (effectiveType === "ethernet") {
    if (num <= 1) return "#2563EB"; // Cobalt
    if (num === 2) return "#0EA5E9"; // Sky
    if (num === 3) return "#14B8A6"; // Teal
  }
  if (effectiveType === "wifi") {
    if (num <= 1) return "#10B981"; // Emerald
    if (num === 2) return "#84CC16"; // Lime
    if (num === 3) return "#14B8A6"; // Teal
  }
  if (effectiveType === "usb") {
    if (num <= 1) return "#F59E0B"; // Amber
    if (num === 2) return "#F97316"; // Orange
  }

  let hash = 2166136261;
  for (let i = 0; i < norm.length; i++) {
    hash ^= norm.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return STABLE_NET_PALETTE[Math.abs(hash >>> 0) % STABLE_NET_PALETTE.length];
}

export function getInterfaceColor(index: number, type?: NetworkInterfaceType, used?: Set<string>, key?: string): string {
  if (key) {
    return getStableNetworkColor(key, type);
  }
  const byType: Record<NetworkInterfaceType, string> = {
    ethernet: "#2563EB",
    wifi: "#10B981",
    usb: "#F59E0B",
    other: "#0EA5E9",
  };
  const preferred = type ? byType[type] : FALLBACK_IFACE_COLORS[index % FALLBACK_IFACE_COLORS.length];
  if (!used || !used.has(preferred)) {
    used?.add(preferred);
    return preferred;
  }
  const alt = FALLBACK_IFACE_COLORS.find((c) => !used.has(c)) || FALLBACK_IFACE_COLORS[index % FALLBACK_IFACE_COLORS.length];
  used.add(alt);
  return alt;
}

export function parseInterfaceStatsSafely(raw?: string): InterfaceTrafficStat[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function isTaskFailed(task: DownloadTask): boolean {
  const hasErrorMessage = Boolean(task.errorMessage?.trim());
  const isActiveOrQueuedOrDone =
    task.status === "downloading" ||
    task.status === "merging" ||
    task.status === "complete" ||
    task.status === "queued";
  return (
    task.status === "error" ||
    task.status === "error_410" ||
    (!isActiveOrQueuedOrDone && hasErrorMessage)
  );
}

export interface Props {
  locale: Locale;
  settings?: AppSettings;
  tasks: DownloadTask[];
  allTasks: DownloadTask[];
  stateFilter: StateFilter;
  categoryFilter?: DownloadCategory | null;
  expandedId: string | null;
  speedHistoryMap: Record<string, number[]>;
  ifaceSpeedHistoryMap?: Record<string, SparkSeries[]>;
  onChangeStateFilter: (f: StateFilter) => void;
  onSelectCategory?: (c: DownloadCategory | null) => void;
  onExpand: (id: string | null) => void;
  onOpenProperties: (t: DownloadTask) => void;
  onPauseTask: (t: DownloadTask) => void;
  onResumeTask: (t: DownloadTask) => void;
  onDeleteTask: (t: DownloadTask) => void;
  onSaveFile: (t: DownloadTask) => void;
  onOpenFolder?: (t: DownloadTask) => void;
  onCopyUrl: (url: string) => Promise<boolean>;
  onUpdateLiveParams: (
    id: string,
    bw: number,
    conns: number,
    interfaceLimitsKbps?: Record<string, number>,
    notify?: boolean
  ) => Promise<void>;
  onOpenAddUrl: () => void;
  onPauseAll?: () => void;
  onResumeAll?: () => void;
  searchQuery?: string;
  onSearchChange?: (v: string) => void;
  onChangeViewMode?: (mode: "list" | "columns") => void;
  onDropUrls: (urls: string[]) => void;
  onClearCompleted?: () => void;
  onOpenMiniMonitor?: (task: DownloadTask) => void;
  onUpdateTorrentFiles?: (
    task: DownloadTask,
    selectedIndexes: number[],
    fetchedFiles?: TorrentFileEntry[],
    torrentBase64?: string
  ) => Promise<void> | void;
  /** multi-select: click the file-type icon of a row */
  selectedIds?: string[];
  onToggleSelect?: (id: string) => void;
  /** Adaptive telemetry drawer/widget controls */
  isTelemetryOpen?: boolean;
  telemetryMode?: "floating" | "docked";
  aggregateSpeedBps?: number;
  activeDownloadsCount?: number;
  onToggleTelemetry?: () => void;
  speedPillRef?: RefObject<HTMLButtonElement | null>;
  isMaximized?: boolean;
}

export function Spark({
  data,
  color,
  series,
  compact = false,
  heightClass,
}: {
  data: number[];
  color: string;
  series?: SparkSeries[];
  compact?: boolean;
  heightClass?: string;
}) {
  const activeSeries = (series || []).filter((s) => s.data.length > 0);
  const allValues = [
    ...data,
    ...activeSeries.flatMap((s) => s.data),
  ];
  const max = Math.max(1, ...allValues);

  const toPoints = (arr: number[]) =>
    arr
      .map((v, i) => `${(i / Math.max(1, arr.length - 1)) * 100},${28 - (v / max) * 24}`)
      .join(" ");

  const pts = toPoints(data.length > 1 ? data : [0, data[0] ?? 0]);

  return (
    <div className={`relative w-full ${heightClass ?? (compact ? "h-10" : "h-11")}`}>
      <svg
        viewBox="0 0 100 30"
        preserveAspectRatio="none"
        className="w-full h-full overflow-visible"
      >
        <polyline points={`0,30 ${pts} 100,30`} fill={color} opacity={activeSeries.length > 1 ? ".07" : ".12"} />
        <polyline
          points={pts}
          fill="none"
          stroke={color}
          strokeWidth={activeSeries.length > 1 ? "1.2" : "1.6"}
          strokeDasharray={activeSeries.length > 1 ? "2.5 2" : undefined}
          opacity={activeSeries.length > 1 ? "0.55" : "1"}
          vectorEffect="non-scaling-stroke"
        />
        {activeSeries.map((s) => {
          const sPts = toPoints(s.data.length > 1 ? s.data : [0, s.data[0] ?? 0]);
          return (
            <polyline
              key={s.id}
              points={sPts}
              fill="none"
              stroke={s.color}
              strokeWidth="1.75"
              vectorEffect="non-scaling-stroke"
            />
          );
        })}
      </svg>

      {/* Crisp non-stretched circular live speed markers on the active edge */}
      {activeSeries.map((s) => {
        const lastVal = s.data[s.data.length - 1] ?? 0;
        if (lastVal <= 0 && (s.speedBps ?? 0) <= 0) return null;
        const yPct = ((28 - (lastVal / max) * 24) / 30) * 100;
        return (
          <span
            key={`${s.id}-dot`}
            className="pointer-events-none absolute end-0 -translate-y-1/2 translate-x-1/2 rtl:-translate-x-1/2 flex items-center justify-center"
            style={{ top: `${Math.max(8, Math.min(92, yPct))}%` }}
          >
            <span
              className="w-2 h-2 rounded-full ring-[1.5px] ring-[var(--fl-bg)]"
              style={{ backgroundColor: s.color }}
            />
          </span>
        );
      })}
    </div>
  );
}

function parseTorrentFilesSafely(raw?: string): TorrentFileEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function resolveSelectedIndexes(
  files: TorrentFileEntry[],
  selectedJson?: string
): number[] {
  const all = files.map((f, idx) => f.index ?? idx + 1);
  if (!selectedJson) return all;
  try {
    const parsed = JSON.parse(selectedJson);
    if (Array.isArray(parsed) && parsed.length > 0) {
      const valid = parsed.filter((n): n is number => typeof n === "number" && n > 0);
      if (valid.length > 0) return valid;
    }
  } catch {
    // fallback to all
  }
  return all;
}

type SpeedUnit = "kbps" | "mbps";

function formatMbFromKbps(kbps: number): string {
  if (!kbps || kbps <= 0) return "0";
  return String(Number((kbps / 1024).toFixed(5)));
}

function initialUnitForKbps(kbps: number): SpeedUnit {
  return kbps >= 1024 ? "mbps" : "kbps";
}

function sanitizeSpeedInput(raw: string, unit: SpeedUnit): string {
  const normalized = raw.replace(/[٫,]/g, ".");
  if (unit === "kbps") {
    return normalized.replace(/[^0-9]/g, "");
  }
  let out = "";
  let seenDot = false;
  for (const ch of normalized) {
    if (ch >= "0" && ch <= "9") {
      out += ch;
    } else if (ch === "." && !seenDot) {
      seenDot = true;
      out += ".";
    }
  }
  return out;
}

function parseInputToKbps(raw: string, unit: SpeedUnit): number {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === ".") return 0;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return unit === "mbps" ? Math.max(0, Math.round(n * 1024)) : Math.max(0, Math.round(n));
}

function formatMiddleHash(hash: string): string {
  const clean = hash.trim();
  if (!clean || clean === "-") return "-";
  if (clean.length <= 15) return clean;
  return `${clean.slice(0, 6)}...${clean.slice(-6)}`;
}

function formatTrailingSavePath(rawPath?: string): string {
  const trimmed = (rawPath || "").trim();
  if (!trimmed) return "—";
  const sep = trimmed.includes("\\") ? "\\" : "/";
  const parts = trimmed.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0) return trimmed;
  const nonRoot =
    /^[A-Za-z]:$/.test(parts[0]) && parts.length > 2 ? parts.slice(1) : parts;
  if (nonRoot.length <= 3) return nonRoot.join(sep);
  return nonRoot.slice(-3).join(sep);
}

function DetailedSpeedChart({
  taskId,
  data,
  liveSpeedBps,
  running,
  color,
  series,
  locale,
}: {
  taskId: string;
  data: number[];
  liveSpeedBps: number;
  running: boolean;
  color: string;
  series?: SparkSeries[];
  locale: Locale;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  useEffect(() => {
    setHoverIdx(null);
  }, [taskId]);

  const rawSamples = data.length > 0 ? data : [running ? liveSpeedBps : 0];
  const plotData =
    rawSamples.length > 1 ? rawSamples : [rawSamples[0] ?? 0, rawSamples[0] ?? 0];
  const activeSeries = (series || []).filter((s) => s.data.length > 0);
  const currentBps = running
    ? liveSpeedBps > 0
      ? liveSpeedBps
      : plotData[plotData.length - 1] ?? 0
    : 0;
  const nonZero = rawSamples.filter((v) => v > 0);
  const avgBps =
    nonZero.length > 0 ? nonZero.reduce((sum, v) => sum + v, 0) / nonZero.length : 0;
  const peakBps = Math.max(
    0,
    currentBps,
    ...plotData,
    ...activeSeries.flatMap((s) => s.data)
  );
  const scaleMax = Math.max(1, peakBps);

  const toPoints = (arr: number[]) =>
    arr
      .map(
        (v, i) =>
          `${(i / Math.max(1, arr.length - 1)) * 100},${36 - (Math.max(0, v) / scaleMax) * 32}`
      )
      .join(" ");

  const pts = toPoints(plotData);
  const clampedHoverIdx =
    hoverIdx !== null ? Math.max(0, Math.min(plotData.length - 1, hoverIdx)) : null;
  const hoveredBps = clampedHoverIdx !== null ? plotData[clampedHoverIdx] ?? 0 : null;
  const hoverXPct =
    clampedHoverIdx !== null
      ? (clampedHoverIdx / Math.max(1, plotData.length - 1)) * 100
      : 0;
  const hoverYPct =
    hoveredBps !== null ? ((36 - (Math.max(0, hoveredBps) / scaleMax) * 32) / 40) * 100 : 0;

  const tooltipTransform =
    hoverXPct <= 22
      ? "translateX(0%)"
      : hoverXPct >= 78
      ? "translateX(-100%)"
      : "translateX(-50%)";

  return (
    <div className="flex-1 min-h-[86px] rounded-xl border border-[var(--fl-stroke)] fl-recessed px-2.5 py-1.5 flex flex-col justify-between gap-1 min-w-0">
      {/* Header Readout: Current, Average & Peak */}
      <div className="flex items-center justify-between gap-2 text-[10.5px] leading-tight min-w-0">
        <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
          <span className="inline-flex items-center gap-1 text-[var(--fl-sub)] whitespace-nowrap">
            <span>{locale === "ar" ? "الحالي:" : "Now:"}</span>
            <span dir="ltr" className="font-mono-tabular font-semibold text-[var(--fl-text)]">
              {formatSpeed(currentBps)}
            </span>
          </span>
          <span className="inline-flex items-center gap-1 text-[var(--fl-sub)] whitespace-nowrap">
            <span>{locale === "ar" ? "المتوسط:" : "Avg:"}</span>
            <span dir="ltr" className="font-mono-tabular font-medium text-[var(--fl-text)]">
              {formatSpeed(avgBps)}
            </span>
          </span>
        </div>
        <span className="inline-flex items-center gap-1 text-[10px] text-[var(--fl-sub)] whitespace-nowrap shrink-0">
          <span>{locale === "ar" ? "الذروة:" : "Peak:"}</span>
          <span dir="ltr" className="font-mono-tabular font-medium text-[var(--fl-text)]">
            {peakBps > 0 ? formatSpeed(peakBps) : "0 KB/s"}
          </span>
        </span>
      </div>

      {/* Interactive Chart Area with Y-Axis Scale + Faint Horizontal Gridlines */}
      <div dir="ltr" className="flex-1 min-h-[54px] flex items-stretch gap-1.5 min-w-0">
        <div className="flex flex-col justify-between items-end text-[9.5px] leading-none font-mono-tabular text-[var(--fl-sub)]/85 py-[3px] shrink-0 select-none">
          <span>{peakBps > 0 ? formatSpeed(peakBps) : "0 KB/s"}</span>
          <span>0</span>
        </div>

        <div
          className="relative flex-1 min-w-0 cursor-crosshair select-none"
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const relX = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
            setHoverIdx(Math.round(relX * Math.max(1, plotData.length - 1)));
          }}
          onMouseLeave={() => setHoverIdx(null)}
        >
          <div className="absolute inset-0 rounded-md bg-[var(--fl-card)]/45 border border-[var(--fl-stroke)]/60 overflow-hidden">
            <svg
              viewBox="0 0 100 40"
              preserveAspectRatio="none"
              className="w-full h-full block"
            >
              {/* Faint Horizontal Reference Gridlines */}
              <line
                x1="0"
                y1="4"
                x2="100"
                y2="4"
                stroke="var(--fl-stroke-strong)"
                strokeWidth="0.75"
                strokeDasharray="2 2"
                opacity="0.45"
                vectorEffect="non-scaling-stroke"
              />
              <line
                x1="0"
                y1="20"
                x2="100"
                y2="20"
                stroke="var(--fl-stroke-strong)"
                strokeWidth="0.75"
                strokeDasharray="2 2"
                opacity="0.45"
                vectorEffect="non-scaling-stroke"
              />
              <line
                x1="0"
                y1="36"
                x2="100"
                y2="36"
                stroke="var(--fl-stroke-strong)"
                strokeWidth="0.75"
                opacity="0.55"
                vectorEffect="non-scaling-stroke"
              />

              {/* Area Tint */}
              <polygon
                points={`0,36 ${pts} 100,36`}
                fill={color}
                opacity={activeSeries.length > 1 ? 0.08 : 0.14}
              />

              {/* Total Speed Curve */}
              <polyline
                points={pts}
                fill="none"
                stroke={color}
                strokeWidth={activeSeries.length > 1 ? "1.3" : "1.8"}
                strokeDasharray={activeSeries.length > 1 ? "2.5 2" : undefined}
                opacity={activeSeries.length > 1 ? "0.6" : "1"}
                vectorEffect="non-scaling-stroke"
              />

              {/* Per-Interface Series */}
              {activeSeries.map((s) => {
                const sArr =
                  s.data.length > 1 ? s.data : [s.data[0] ?? 0, s.data[0] ?? 0];
                return (
                  <polyline
                    key={s.id}
                    points={toPoints(sArr)}
                    fill="none"
                    stroke={s.color}
                    strokeWidth="1.65"
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}
            </svg>
          </div>

          {/* Crisp Non-Stretched Live Edge Dot(s) */}
          {clampedHoverIdx === null &&
            (activeSeries.length > 0 ? (
              activeSeries.map((s) => {
                const lastVal = s.data[s.data.length - 1] ?? 0;
                if (lastVal <= 0 && (s.speedBps ?? 0) <= 0) return null;
                const yPct = ((36 - (Math.max(0, lastVal) / scaleMax) * 32) / 40) * 100;
                return (
                  <span
                    key={`${s.id}-live-dot`}
                    className="pointer-events-none absolute right-0 -translate-y-1/2 translate-x-1/2 flex items-center justify-center"
                    style={{ top: `${Math.max(8, Math.min(92, yPct))}%` }}
                  >
                    <span
                      className="w-2 h-2 rounded-full ring-[1.5px] ring-[var(--fl-bg)]"
                      style={{ backgroundColor: s.color }}
                    />
                  </span>
                );
              })
            ) : currentBps > 0 ? (
              <span
                className="pointer-events-none absolute right-0 -translate-y-1/2 translate-x-1/2 flex items-center justify-center"
                style={{
                  top: `${Math.max(
                    8,
                    Math.min(
                      92,
                      ((36 - (Math.max(0, plotData[plotData.length - 1] ?? 0) / scaleMax) * 32) /
                        40) *
                        100
                    )
                  )}%`,
                }}
              >
                <span
                  className="w-2 h-2 rounded-full ring-[1.5px] ring-[var(--fl-bg)]"
                  style={{ backgroundColor: color }}
                />
              </span>
            ) : null)}

          {/* Hover Crosshair & Sample Tooltip */}
          {clampedHoverIdx !== null && hoveredBps !== null && (
            <>
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 w-px bg-[var(--fl-accent)]/55"
                style={{ left: `${hoverXPct}%` }}
              />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full ring-2 ring-[var(--fl-bg)]"
                style={{
                  left: `${hoverXPct}%`,
                  top: `${Math.max(8, Math.min(92, hoverYPct))}%`,
                  backgroundColor: color,
                }}
              />
              <div
                className="pointer-events-none absolute top-1 z-10 px-1.5 py-0.5 rounded-md border border-[var(--fl-stroke-strong)] bg-white dark:bg-[#18181B] text-[10px] font-mono-tabular font-semibold text-[var(--fl-text)] shadow-sm whitespace-nowrap"
                style={{
                  left: `${hoverXPct}%`,
                  transform: tooltipTransform,
                }}
              >
                {formatSpeed(hoveredBps)}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function SpeedUnitDropdown({
  value,
  open,
  onToggle,
  onSelect,
  onClose,
  ariaLabel,
  compact = false,
}: {
  value: SpeedUnit;
  open: boolean;
  onToggle: () => void;
  onSelect: (unit: SpeedUnit) => void;
  onClose: () => void;
  ariaLabel: string;
  compact?: boolean;
}) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const activeOptionRef = useRef<HTMLButtonElement | null>(null);
  const alternativeOptionRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    width: number;
    rowHeight: number;
    flipUp: boolean;
  } | null>(null);

  const activeLabel = value === "mbps" ? "MB/s" : "KB/s";
  const altUnit: SpeedUnit = value === "mbps" ? "kbps" : "mbps";
  const altLabel = altUnit === "mbps" ? "MB/s" : "KB/s";

  useEffect(() => {
    if (!open) {
      setCoords(null);
      return;
    }
    const updatePosition = () => {
      const el = triggerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const rowHeight = Math.max(28, Math.round(rect.height));
      const isRtl = window.getComputedStyle(el).direction === "rtl";
      const width = rect.width + 1;
      const left = isRtl ? rect.left - 1 : rect.left;
      const spaceBelow = window.innerHeight - rect.bottom;
      const flipUp = spaceBelow < rowHeight + 10 && rect.top > rowHeight + 10;
      const top = flipUp ? rect.bottom + 1 : rect.top - 1;
      setCoords({ top, left, width, rowHeight, flipUp });
    };

    updatePosition();

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      onCloseRef.current();
    };
    const onScrollOrResize = (e: Event) => {
      if (e.type === "scroll" && menuRef.current?.contains(e.target as Node)) return;
      onCloseRef.current();
    };

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [open]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            onToggle();
            window.setTimeout(() => alternativeOptionRef.current?.focus(), 0);
          }
        }}
        className={`h-full inline-flex items-center justify-center border-s border-[var(--fl-stroke)] bg-[var(--fl-card)]/60 hover:bg-[var(--fl-card-hover)] focus-visible:bg-[var(--fl-accent-soft)]/70 focus-visible:text-[var(--fl-accent)] text-[var(--fl-text)] font-mono-tabular font-semibold outline-none transition-colors cursor-pointer shrink-0 select-none ${
          compact ? "w-[56px] px-1 text-[10.5px]" : "w-[66px] px-2 text-[11px]"
        }`}
      >
        <span dir="ltr" className="inline-flex items-center justify-center gap-1">
          <span>{activeLabel}</span>
          <ChevronDown
            size={11}
            className={`text-[var(--fl-sub)] transition-transform duration-150 ${
              open ? "rotate-180 text-[var(--fl-accent)]" : ""
            }`}
          />
        </span>
      </button>

      {open &&
        coords &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            aria-label={ariaLabel}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                onCloseRef.current();
                triggerRef.current?.focus();
              } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const target = e.target === activeOptionRef.current
                  ? alternativeOptionRef.current
                  : activeOptionRef.current;
                target?.focus();
              }
            }}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: "fixed",
              top: coords.top,
              left: coords.left,
              width: coords.width,
              transform: coords.flipUp ? "translateY(-100%)" : undefined,
            }}
            className={`z-[90] flex ${
              coords.flipUp
                ? "flex-col-reverse rounded-t-lg rounded-es-none rounded-ee-lg"
                : "flex-col rounded-ss-none rounded-se-lg rounded-b-lg"
            } border border-[var(--fl-stroke-strong)] bg-white dark:bg-[#18181B] text-[var(--fl-text)] shadow-md overflow-hidden`}
          >
            {/* Active unit top header segment (matches closed slot seamlessly) */}
            <button
              ref={activeOptionRef}
              type="button"
              role="option"
              aria-selected={true}
              onClick={() => onCloseRef.current()}
              style={{ height: coords.rowHeight, outlineOffset: "-2px" }}
              className={`fl-focus w-full inline-flex items-center justify-center bg-white dark:bg-[#18181B] hover:bg-slate-50 dark:hover:bg-[#1F1F23] text-[var(--fl-text)] font-mono-tabular font-semibold transition-colors cursor-pointer select-none ${
                compact ? "px-1 text-[10.5px]" : "px-2 text-[11px]"
              }`}
            >
              <span dir="ltr" className="inline-flex items-center justify-center gap-1">
                <span>{activeLabel}</span>
                <ChevronDown
                  size={11}
                  className="rotate-180 text-[var(--fl-accent)] transition-transform duration-150 shrink-0"
                />
              </span>
            </button>

            {/* Unselected alternative unit directly underneath with hairline divider */}
            <button
              ref={alternativeOptionRef}
              type="button"
              role="option"
              aria-selected={false}
              onClick={() => {
                onSelect(altUnit);
                onCloseRef.current();
              }}
              style={{ height: coords.rowHeight, outlineOffset: "-2px" }}
              className={`fl-focus w-full inline-flex items-center justify-center ${
                coords.flipUp ? "border-b" : "border-t"
              } border-[var(--fl-stroke)] bg-white dark:bg-[#18181B] hover:bg-[var(--fl-accent-soft)] hover:text-[var(--fl-accent)] text-[var(--fl-sub)] font-mono-tabular font-semibold transition-colors cursor-pointer select-none ${
                compact ? "px-1 text-[10.5px]" : "px-2 text-[11px]"
              }`}
            >
              <span dir="ltr" className="inline-flex items-center justify-center gap-1">
                <span>{altLabel}</span>
                <ChevronDown
                  size={11}
                  aria-hidden="true"
                  className="opacity-0 pointer-events-none shrink-0"
                />
              </span>
            </button>
          </div>,
          document.body
        )}
    </>
  );
}

const SWAP_PANEL_VARIANTS = {
  enter: (dir: number) => ({
    opacity: 0,
    x: dir * 12,
  }),
  center: {
    opacity: 1,
    x: 0,
  },
  exit: (dir: number) => ({
    opacity: 0,
    x: dir * -12,
  }),
};

export function Expanded({ task, p, l }: { task: DownloadTask; p: Props; l: (typeof L)["ar"] | (typeof L)["en"] }) {
  const initialKbps = Math.max(0, task.bandwidthLimitKbps || 0);
  const [conns, setConns] = useState(task.connections);
  const [bw, setBw] = useState(initialKbps);
  const [inlineBwUnit, setInlineBwUnit] = useState<SpeedUnit>(() =>
    initialUnitForKbps(initialKbps)
  );
  const [inlineBwText, setInlineBwText] = useState<string>(() =>
    initialKbps > 0
      ? initialUnitForKbps(initialKbps) === "mbps"
        ? formatMbFromKbps(initialKbps)
        : String(initialKbps)
      : ""
  );
  const inlineInputFocusedRef = useRef(false);
  const inlineBwUnitRef = useRef(inlineBwUnit);
  const inlineCommitPendingRef = useRef(false);
  const isDraggingConnsRef = useRef(false);
  const bwDebounceRef = useRef<number | null>(null);
  const connsDebounceRef = useRef<number | null>(null);
  const latestBwRef = useRef(initialKbps);
  const latestConnsRef = useRef(task.connections);
  const lastCommittedBwRef = useRef(initialKbps);
  const lastCommittedConnsRef = useRef(task.connections);
  const [speedModalOpen, setSpeedModalOpen] = useState(false);
  const [openUnitDropdownId, setOpenUnitDropdownId] = useState<string | null>(null);
  const [multiIfaces, setMultiIfaces] = useState<NetworkInterfaceInfo[]>([]);
  const [draftTotalUnit, setDraftTotalUnit] = useState<SpeedUnit>(() =>
    initialUnitForKbps(task.bandwidthLimitKbps || 0)
  );
  const [draftTotalText, setDraftTotalText] = useState<string>(() => {
    const k = task.bandwidthLimitKbps || 0;
    return initialUnitForKbps(k) === "mbps" ? formatMbFromKbps(k) : String(k);
  });
  const [draftIfaceLimits, setDraftIfaceLimits] = useState<Record<string, number>>({});
  const [draftIfaceUnits, setDraftIfaceUnits] = useState<Record<string, SpeedUnit>>({});
  const [draftIfaceTexts, setDraftIfaceTexts] = useState<Record<string, string>>({});
  const [torrentFilesOpen, setTorrentFilesOpen] = useState(false);
  const [fetchedFiles, setFetchedFiles] = useState<TorrentFileEntry[] | null>(null);
  const [fetchedBase64, setFetchedBase64] = useState<string | undefined>(undefined);
  const [fetchingTorrentFiles, setFetchingTorrentFiles] = useState(false);
  const [applyingTorrentFiles, setApplyingTorrentFiles] = useState(false);
  const [torrentFilesError, setTorrentFilesError] = useState<string | null>(null);

  const swapBodyRef = useRef<HTMLDivElement | null>(null);
  const filesPanelRef = useRef<HTMLDivElement | null>(null);
  const detailsPanelRef = useRef<HTMLDivElement | null>(null);
  const swapStartHeightRef = useRef<number | null>(null);
  const prevSwapTaskIdRef = useRef(task._id);
  const swapAnimTokenRef = useRef(0);
  const swapRaf1Ref = useRef<number | null>(null);
  const swapRaf2Ref = useRef<number | null>(null);
  const swapTimerRef = useRef<number | null>(null);
  const swapCleanupRef = useRef<(() => void) | null>(null);
  const torrentRequestSeqRef = useRef(0);
  const activeTorrentTaskIdRef = useRef(task._id);
  activeTorrentTaskIdRef.current = task._id;

  const cancelSwapHeightAnim = useCallback(() => {
    swapAnimTokenRef.current += 1;
    if (swapRaf1Ref.current !== null) {
      window.cancelAnimationFrame(swapRaf1Ref.current);
      swapRaf1Ref.current = null;
    }
    if (swapRaf2Ref.current !== null) {
      window.cancelAnimationFrame(swapRaf2Ref.current);
      swapRaf2Ref.current = null;
    }
    if (swapTimerRef.current !== null) {
      window.clearTimeout(swapTimerRef.current);
      swapTimerRef.current = null;
    }
    if (swapCleanupRef.current) {
      swapCleanupRef.current();
      swapCleanupRef.current = null;
    }
  }, []);

  const captureSwapStartHeight = useCallback(() => {
    if (swapBodyRef.current) {
      swapStartHeightRef.current = swapBodyRef.current.getBoundingClientRect().height;
    }
  }, []);

  const [copiedUrl, setCopiedUrl] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const [copiedHash, setCopiedHash] = useState(false);
  const copyHashTimerRef = useRef<number | null>(null);
  const taskParsedFiles = useMemo(
    () => parseTorrentFilesSafely(task.torrentFilesJson),
    [task.torrentFilesJson]
  );
  const activeTorrentFiles =
    fetchedFiles && fetchedFiles.length > 0 ? fetchedFiles : taskParsedFiles;
  const savedSelectedIndexes = useMemo(
    () => resolveSelectedIndexes(activeTorrentFiles, task.torrentSelectedFilesJson),
    [activeTorrentFiles, task.torrentSelectedFilesJson]
  );
  const [draftSelectedIndexes, setDraftSelectedIndexes] = useState<number[]>(savedSelectedIndexes);

  useEffect(() => {
    const nextKbps = Math.max(0, task.bandwidthLimitKbps || 0);
    const nextUnit = initialUnitForKbps(nextKbps);
    if (bwDebounceRef.current !== null) {
      window.clearTimeout(bwDebounceRef.current);
      bwDebounceRef.current = null;
    }
    if (connsDebounceRef.current !== null) {
      window.clearTimeout(connsDebounceRef.current);
      connsDebounceRef.current = null;
    }
    inlineInputFocusedRef.current = false;
    isDraggingConnsRef.current = false;
    setConns(task.connections);
    latestConnsRef.current = task.connections;
    lastCommittedConnsRef.current = task.connections;
    setBw(nextKbps);
    latestBwRef.current = nextKbps;
    lastCommittedBwRef.current = nextKbps;
    setInlineBwUnit(nextUnit);
    inlineBwUnitRef.current = nextUnit;
    setInlineBwText(
      nextKbps > 0
        ? nextUnit === "mbps"
          ? formatMbFromKbps(nextKbps)
          : String(nextKbps)
        : ""
    );
    setFetchedFiles(null);
    setFetchedBase64(undefined);
    setTorrentFilesError(null);
    swapStartHeightRef.current = null;
    cancelSwapHeightAnim();
    if (swapBodyRef.current) {
      swapBodyRef.current.style.transition = "";
      swapBodyRef.current.style.height = "";
      swapBodyRef.current.style.overflow = "";
    }
    setTorrentFilesOpen(false);
    setSpeedModalOpen(false);
    setOpenUnitDropdownId(null);
    setCopiedUrl(false);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setCopiedHash(false);
    if (copyHashTimerRef.current !== null) {
      window.clearTimeout(copyHashTimerRef.current);
      copyHashTimerRef.current = null;
    }
  }, [task._id, cancelSwapHeightAnim]);

  useEffect(() => () => {
    torrentRequestSeqRef.current += 1;
  }, []);

  useLayoutEffect(() => {
    const el = swapBodyRef.current;
    if (prevSwapTaskIdRef.current !== task._id) {
      prevSwapTaskIdRef.current = task._id;
      swapStartHeightRef.current = null;
      cancelSwapHeightAnim();
      if (el) {
        el.style.transition = "";
        el.style.height = "";
        el.style.overflow = "";
      }
      return;
    }

    const startHeight = swapStartHeightRef.current;
    swapStartHeightRef.current = null;
    const targetPanel = task.isTorrent && torrentFilesOpen ? filesPanelRef.current : detailsPanelRef.current;
    if (startHeight === null || !el || !targetPanel) {
      return;
    }

    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced) {
      cancelSwapHeightAnim();
      el.style.transition = "";
      el.style.height = "";
      el.style.overflow = "";
      return;
    }

    const targetHeight = targetPanel.getBoundingClientRect().height;
    cancelSwapHeightAnim();

    if (Math.abs(targetHeight - startHeight) < 1) {
      el.style.transition = "";
      el.style.height = "";
      el.style.overflow = "";
      return;
    }

    el.style.transition = "none";
    el.style.overflow = "hidden";
    el.style.height = `${startHeight}px`;
    void el.offsetHeight;
    void window.getComputedStyle(el).height;

    const token = ++swapAnimTokenRef.current;
    swapRaf1Ref.current = window.requestAnimationFrame(() => {
      swapRaf1Ref.current = null;
      if (swapAnimTokenRef.current !== token) return;
      swapRaf2Ref.current = window.requestAnimationFrame(() => {
        swapRaf2Ref.current = null;
        if (swapAnimTokenRef.current !== token) return;
        el.style.transition = "height 240ms cubic-bezier(0.16, 1, 0.3, 1)";
        el.style.height = `${targetHeight}px`;

        const cleanup = () => {
          el.removeEventListener("transitionend", onEnd);
          if (swapCleanupRef.current === cleanup) {
            swapCleanupRef.current = null;
          }
        };
        const finish = () => {
          if (swapAnimTokenRef.current !== token) return;
          cleanup();
          if (swapTimerRef.current !== null) {
            window.clearTimeout(swapTimerRef.current);
            swapTimerRef.current = null;
          }
          el.style.transition = "";
          el.style.height = "";
          el.style.overflow = "";
        };
        const onEnd = (e: TransitionEvent) => {
          if (e.target === el && e.propertyName === "height") {
            finish();
          }
        };
        el.addEventListener("transitionend", onEnd);
        swapCleanupRef.current = cleanup;
        swapTimerRef.current = window.setTimeout(finish, 300);
      });
    });
  }, [torrentFilesOpen, task._id, activeTorrentFiles.length, fetchingTorrentFiles, torrentFilesError, cancelSwapHeightAnim]);

  useEffect(() => {
    const activeTaskId = task._id;
    const onUpdateLive = p.onUpdateLiveParams;
    return () => {
      cancelSwapHeightAnim();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (copyHashTimerRef.current !== null) {
        window.clearTimeout(copyHashTimerRef.current);
      }
      const hadPendingBw = bwDebounceRef.current !== null;
      const hadPendingConns = connsDebounceRef.current !== null;
      if (bwDebounceRef.current !== null) {
        window.clearTimeout(bwDebounceRef.current);
        bwDebounceRef.current = null;
      }
      if (connsDebounceRef.current !== null) {
        window.clearTimeout(connsDebounceRef.current);
        connsDebounceRef.current = null;
      }
      if (
        (hadPendingBw || hadPendingConns) &&
        (latestBwRef.current !== lastCommittedBwRef.current ||
          latestConnsRef.current !== lastCommittedConnsRef.current)
      ) {
        lastCommittedBwRef.current = latestBwRef.current;
        lastCommittedConnsRef.current = latestConnsRef.current;
        void onUpdateLive(activeTaskId, latestBwRef.current, latestConnsRef.current).catch(() => {});
      }
    };
  }, [task._id]);

  useEffect(() => {
    if (!p.settings?.multiWanEnabled && !speedModalOpen) {
      setMultiIfaces([]);
      return;
    }
    let active = true;
    void fetchNetworkInterfaces().then((list) => {
      if (active) setMultiIfaces(list);
    });
    return () => {
      active = false;
    };
  }, [p.settings?.multiWanEnabled, p.settings?.enabledInterfaceIpsJson, speedModalOpen]);

  useEffect(() => {
    if (!speedModalOpen && openUnitDropdownId === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (openUnitDropdownId !== null) {
          setOpenUnitDropdownId(null);
          return;
        }
        if (speedModalOpen) {
          setSpeedModalOpen(false);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [speedModalOpen, openUnitDropdownId]);

  useEffect(() => {
    setDraftSelectedIndexes(savedSelectedIndexes);
  }, [task._id, task.torrentSelectedFilesJson, activeTorrentFiles.length]);

  useEffect(() => {
    if (!isDraggingConnsRef.current && connsDebounceRef.current === null) {
      setConns(task.connections);
      latestConnsRef.current = task.connections;
      lastCommittedConnsRef.current = task.connections;
    }
    if (
      !inlineInputFocusedRef.current &&
      bwDebounceRef.current === null &&
      !inlineCommitPendingRef.current
    ) {
      const nextKbps = Math.max(0, task.bandwidthLimitKbps || 0);
      const nextUnit = inlineBwUnitRef.current;
      setBw(nextKbps);
      latestBwRef.current = nextKbps;
      lastCommittedBwRef.current = nextKbps;
      setInlineBwUnit(nextUnit);
      inlineBwUnitRef.current = nextUnit;
      setInlineBwText(
        nextKbps > 0
          ? nextUnit === "mbps"
            ? formatMbFromKbps(nextKbps)
            : String(nextKbps)
          : ""
      );
    }
  }, [task.connections, task.bandwidthLimitKbps]);

  const selectionDirty = useMemo(() => {
    if (draftSelectedIndexes.length !== savedSelectedIndexes.length) return true;
    const savedSet = new Set(savedSelectedIndexes);
    return draftSelectedIndexes.some((idx) => !savedSet.has(idx));
  }, [draftSelectedIndexes, savedSelectedIndexes]);

  const loadTorrentFileTree = async () => {
    const requestTaskId = task._id;
    const requestSeq = ++torrentRequestSeqRef.current;
    const requestIsCurrent = () =>
      requestSeq === torrentRequestSeqRef.current &&
      activeTorrentTaskIdRef.current === requestTaskId;
    setTorrentFilesError(null);
    if (task.torrentBase64 && activeTorrentFiles.length === 0) {
      try {
        const meta = await parseTorrentBuffer(
          base64ToArrayBuffer(task.torrentBase64),
          task.fileName
        );
        if (!requestIsCurrent()) return;
        if (meta.files.length > 0) {
          captureSwapStartHeight();
          setFetchedFiles(meta.files);
          setDraftSelectedIndexes(resolveSelectedIndexes(meta.files, task.torrentSelectedFilesJson));
          return;
        }
      } catch {
        // continue to desktop metadata fetch
      }
    }
    if (!requestIsCurrent()) return;
    if (!window.fluxRealm?.fetchTorrentMetadata) {
      captureSwapStartHeight();
      setTorrentFilesError(
        p.locale === "ar"
          ? "جلب قائمة ملفات التورنت متاح في تطبيق سطح المكتب (Windows)"
          : "Fetching torrent file trees requires the Windows desktop app"
      );
      return;
    }
    setFetchingTorrentFiles(true);
    try {
      const res = await window.fluxRealm.fetchTorrentMetadata(task.url);
      if (!requestIsCurrent()) return;
      if (!res?.ok || !res.torrentBase64) {
        captureSwapStartHeight();
        setTorrentFilesError(
          res?.error ||
            (p.locale === "ar"
              ? "تعذر جلب قائمة الملفات من الشبكة حالياً"
              : "Could not retrieve torrent file tree from peers")
        );
        return;
      }
      const meta = await parseTorrentBuffer(base64ToArrayBuffer(res.torrentBase64), task.fileName);
      if (!requestIsCurrent()) return;
      captureSwapStartHeight();
      setFetchedFiles(meta.files);
      setFetchedBase64(res.torrentBase64);
      setDraftSelectedIndexes(resolveSelectedIndexes(meta.files, task.torrentSelectedFilesJson));
    } catch (err) {
      if (!requestIsCurrent()) return;
      captureSwapStartHeight();
      setTorrentFilesError(
        err instanceof Error
          ? err.message
          : p.locale === "ar"
          ? "تعذر تحميل ملفات التورنت"
          : "Failed to load torrent files"
      );
    } finally {
      if (requestIsCurrent()) setFetchingTorrentFiles(false);
    }
  };

  const handleToggleTorrentFiles = () => {
    captureSwapStartHeight();
    const nextOpen = !torrentFilesOpen;
    setTorrentFilesOpen(nextOpen);
    if (nextOpen && activeTorrentFiles.length === 0 && !fetchingTorrentFiles) {
      void loadTorrentFileTree();
    }
  };

  const handleCloseTorrentFiles = () => {
    if (!torrentFilesOpen) return;
    captureSwapStartHeight();
    setTorrentFilesOpen(false);
  };

  const handleApplyTorrentFiles = async () => {
    if (!p.onUpdateTorrentFiles || draftSelectedIndexes.length === 0) return;
    setApplyingTorrentFiles(true);
    try {
      await p.onUpdateTorrentFiles(
        task,
        draftSelectedIndexes,
        activeTorrentFiles.length > 0 ? activeTorrentFiles : undefined,
        fetchedBase64 || task.torrentBase64
      );
    } finally {
      setApplyingTorrentFiles(false);
    }
  };

  const segs = parseSegmentsSafely(task.segmentsJson) as {
    startByte: number;
    endByte: number;
    downloadedBytes: number;
    state: string;
    interfaceIp?: string;
    interfaceName?: string;
  }[];
  const displayStatus: DownloadStatus = isTaskFailed(task) ? "error" : task.status;
  const color = ST_COLOR[displayStatus];
  const running = task.status === "downloading";

  const parsedIfaceStats = parseInterfaceStatsSafely(task.interfaceStatsJson);
  const segDerivedStats: InterfaceTrafficStat[] = (() => {
    if (parsedIfaceStats.length > 0) return parsedIfaceStats;
    const byIp = segs.reduce<Record<string, { name: string; bytes: number }>>((acc, s) => {
      if (!s.interfaceIp) return acc;
      if (!acc[s.interfaceIp]) {
        acc[s.interfaceIp] = { name: s.interfaceName || s.interfaceIp, bytes: 0 };
      }
      acc[s.interfaceIp].bytes += s.downloadedBytes || 0;
      return acc;
    }, {});
    const entries = Object.entries(byIp);
    if (entries.length === 0) return [];
    const total = Math.max(
      1,
      entries.reduce((sum, [, v]) => sum + v.bytes, 0)
    );
    return entries.map(([ip, v]) => ({
      ip,
      name: v.name,
      type: "other",
      speedBps: 0,
      downloadedBytes: v.bytes,
      sharePct: Math.round((v.bytes / total) * 100),
    }));
  })();

  const coloredIfaceStats = segDerivedStats.map((st) => ({
    ...st,
    color: getStableNetworkColor(st.name || st.ip, st.type),
  }));

  const enabledMultiIps = p.settings?.multiWanEnabled
    ? parseEnabledInterfaceIps(p.settings)
    : [];
  const effectiveIfaceLimits = useMemo(
    () =>
      resolveEffectiveInterfaceLimits(
        task.interfaceBandwidthLimitsJson,
        p.settings?.interfaceBandwidthLimitsJson
      ),
    [task.interfaceBandwidthLimitsJson, p.settings?.interfaceBandwidthLimitsJson]
  );

  const networkLimitEntries = useMemo(() => {
    const byIp = new Map<string, { ip: string; name: string; color: string }>();
    const paletteUsed = new Set<string>();
    coloredIfaceStats.forEach((st) => {
      paletteUsed.add(st.color);
      byIp.set(st.ip, { ip: st.ip, name: st.name || st.ip, color: st.color });
    });
    if (p.settings?.multiWanEnabled) {
      const enabledSet = new Set(enabledMultiIps);
      multiIfaces.forEach((iface) => {
        if ((enabledSet.size === 0 || enabledSet.has(iface.address)) && !byIp.has(iface.address)) {
          byIp.set(iface.address, {
            ip: iface.address,
            name: iface.name || iface.address,
            color: getStableNetworkColor(iface.name || iface.address, iface.type),
          });
        }
      });
      enabledMultiIps.forEach((ip) => {
        if (!byIp.has(ip)) {
          byIp.set(ip, {
            ip,
            name: ip,
            color: getStableNetworkColor(ip, "other"),
          });
        }
      });
    }
    return Array.from(byIp.values());
  }, [coloredIfaceStats, enabledMultiIps, multiIfaces, p.settings?.multiWanEnabled]);

  const cappedNetworkCount = networkLimitEntries.filter(
    (entry) => (effectiveIfaceLimits[entry.ip] || 0) > 0
  ).length;
  const isMultiNetwork =
    (Boolean(p.settings?.multiWanEnabled) &&
      (enabledMultiIps.length > 1 || networkLimitEntries.length > 1)) ||
    coloredIfaceStats.length > 1;

  const openSpeedModal = () => {
    const initialTotal = task.bandwidthLimitKbps || 0;
    const totalUnit = initialUnitForKbps(initialTotal);
    setDraftTotalUnit(totalUnit);
    setDraftTotalText(totalUnit === "mbps" ? formatMbFromKbps(initialTotal) : String(initialTotal));

    const nextMap: Record<string, number> = { ...effectiveIfaceLimits };
    for (const entry of networkLimitEntries) {
      if (!(entry.ip in nextMap)) {
        nextMap[entry.ip] = 0;
      }
    }
    const nextUnits: Record<string, SpeedUnit> = {};
    const nextTexts: Record<string, string> = {};
    for (const [ip, kbps] of Object.entries(nextMap)) {
      const safeKbps = Math.max(0, Math.round(kbps || 0));
      const u = initialUnitForKbps(safeKbps);
      nextMap[ip] = safeKbps;
      nextUnits[ip] = u;
      nextTexts[ip] = u === "mbps" ? formatMbFromKbps(safeKbps) : String(safeKbps);
    }
    setDraftIfaceLimits(nextMap);
    setDraftIfaceUnits(nextUnits);
    setDraftIfaceTexts(nextTexts);
    setOpenUnitDropdownId(null);
    setSpeedModalOpen(true);
  };

  const switchTotalUnit = (nextUnit: SpeedUnit) => {
    if (nextUnit === draftTotalUnit) return;
    const currentKbps = parseInputToKbps(draftTotalText, draftTotalUnit);
    setDraftTotalUnit(nextUnit);
    setDraftTotalText(
      currentKbps > 0
        ? nextUnit === "mbps"
          ? formatMbFromKbps(currentKbps)
          : String(currentKbps)
        : "0"
    );
  };

  const switchIfaceUnit = (ip: string, nextUnit: SpeedUnit) => {
    const prevUnit = draftIfaceUnits[ip] ?? "kbps";
    if (nextUnit === prevUnit) return;
    const prevText = draftIfaceTexts[ip] ?? String(draftIfaceLimits[ip] ?? 0);
    const currentKbps = parseInputToKbps(prevText, prevUnit);
    setDraftIfaceLimits((prev) => ({ ...prev, [ip]: currentKbps }));
    setDraftIfaceUnits((prev) => ({ ...prev, [ip]: nextUnit }));
    setDraftIfaceTexts((prev) => ({
      ...prev,
      [ip]:
        currentKbps > 0
          ? nextUnit === "mbps"
            ? formatMbFromKbps(currentKbps)
            : String(currentKbps)
          : "0",
    }));
  };

  const commitLiveParams = (nextKbps: number, nextConns: number) => {
    if (
      nextKbps === lastCommittedBwRef.current &&
      nextConns === lastCommittedConnsRef.current
    ) {
      return;
    }
    lastCommittedBwRef.current = nextKbps;
    lastCommittedConnsRef.current = nextConns;
    inlineCommitPendingRef.current = true;
    void p.onUpdateLiveParams(task._id, nextKbps, nextConns)
      .catch(() => {})
      .finally(() => {
        inlineCommitPendingRef.current = false;
      });
  };

  const handleInlineBwChange = (rawValue: string) => {
    const nextText = sanitizeSpeedInput(rawValue, inlineBwUnit);
    setInlineBwText(nextText);
    const nextKbps = parseInputToKbps(nextText, inlineBwUnit);
    setBw(nextKbps);
    latestBwRef.current = nextKbps;
    if (bwDebounceRef.current !== null) {
      window.clearTimeout(bwDebounceRef.current);
    }
    bwDebounceRef.current = window.setTimeout(() => {
      bwDebounceRef.current = null;
      commitLiveParams(nextKbps, latestConnsRef.current);
    }, 350);
  };

  const commitInlineBwImmediate = (normalizeText = false) => {
    if (bwDebounceRef.current !== null) {
      window.clearTimeout(bwDebounceRef.current);
      bwDebounceRef.current = null;
    }
    const finalKbps = parseInputToKbps(inlineBwText, inlineBwUnit);
    setBw(finalKbps);
    latestBwRef.current = finalKbps;
    if (normalizeText) {
      setInlineBwText(
        finalKbps > 0
          ? inlineBwUnit === "mbps"
            ? formatMbFromKbps(finalKbps)
            : String(finalKbps)
          : ""
      );
    }
    commitLiveParams(finalKbps, latestConnsRef.current);
  };

  const switchInlineBwUnit = (nextUnit: SpeedUnit) => {
    if (nextUnit === inlineBwUnit) return;
    if (bwDebounceRef.current !== null) {
      window.clearTimeout(bwDebounceRef.current);
      bwDebounceRef.current = null;
    }
    const currentKbps = parseInputToKbps(inlineBwText, inlineBwUnit);
    setBw(currentKbps);
    latestBwRef.current = currentKbps;
    setInlineBwUnit(nextUnit);
    inlineBwUnitRef.current = nextUnit;
    setInlineBwText(
      currentKbps > 0
        ? nextUnit === "mbps"
          ? formatMbFromKbps(currentKbps)
          : String(currentKbps)
        : ""
    );
    commitLiveParams(currentKbps, latestConnsRef.current);
  };

  const handleConnsChange = (nextConns: number) => {
    setConns(nextConns);
    latestConnsRef.current = nextConns;
    if (connsDebounceRef.current !== null) {
      window.clearTimeout(connsDebounceRef.current);
    }
    connsDebounceRef.current = window.setTimeout(() => {
      connsDebounceRef.current = null;
      commitLiveParams(latestBwRef.current, nextConns);
    }, 140);
  };

  const flushConnsImmediate = () => {
    isDraggingConnsRef.current = false;
    if (connsDebounceRef.current !== null) {
      window.clearTimeout(connsDebounceRef.current);
      connsDebounceRef.current = null;
    }
    commitLiveParams(latestBwRef.current, latestConnsRef.current);
  };

  const taskSeries = p.ifaceSpeedHistoryMap?.[task._id];

  const handleCopySourceUrl = async () => {
    let copied = false;
    try {
      copied = await p.onCopyUrl(task.url);
    } catch {
      copied = false;
    }
    if (!copied) return;
    setCopiedUrl(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedUrl(false);
      copyTimerRef.current = null;
    }, 1500);
  };

  const fileExt = (() => {
    if (task.isHls && task.convertToMp4) return "MP4";
    const cleanName = (task.fileName || "").split(/[?#]/)[0];
    const dot = cleanName.lastIndexOf(".");
    if (dot > 0 && dot < cleanName.length - 1) {
      const ext = cleanName.slice(dot + 1).trim();
      if (/^[a-z0-9]{1,8}$/i.test(ext)) return ext.toUpperCase();
    }
    return "";
  })();
  const fileExtLower = fileExt.toLowerCase();
  const categoryLabel = CATEGORY_LABELS[task.category]?.[p.locale] ?? task.category;
  const fileTypeLabel = task.isTorrent
    ? fileExtLower && fileExtLower !== "torrent"
      ? `${p.locale === "ar" ? "تورنت" : "Torrent"} (.${fileExtLower})`
      : p.locale === "ar"
      ? "تورنت"
      : "Torrent"
    : fileExtLower
    ? `${categoryLabel} (.${fileExtLower})`
    : categoryLabel;

  const magnetInfoHash = (() => {
    if (!task.isTorrent) return "";
    if (task.torrentInfoHash?.trim()) return task.torrentInfoHash.trim();
    const match = (task.url || "").match(/xt=urn:btih:([a-zA-Z0-9]+)/i);
    return match?.[1] || "";
  })();
  const hashValue = task.isTorrent ? magnetInfoHash || "-" : "-";
  const hasCopyableHash = task.isTorrent && hashValue !== "-";
  const displayHash = hasCopyableHash ? formatMiddleHash(hashValue) : "-";
  const displaySavePath = formatTrailingSavePath(task.savePath);
  const addedValue = formatLastTry(task.createdAt, p.locale);

  const handleCopyHash = async () => {
    if (!hasCopyableHash) return;
    try {
      await navigator.clipboard.writeText(hashValue);
    } catch {
      // ignore clipboard denial in restricted contexts
    }
    setCopiedHash(true);
    if (copyHashTimerRef.current !== null) {
      window.clearTimeout(copyHashTimerRef.current);
    }
    copyHashTimerRef.current = window.setTimeout(() => {
      setCopiedHash(false);
      copyHashTimerRef.current = null;
    }, 1500);
  };

  const activeConnections = (() => {
    if (!running) return 0;
    const activeSegCount = segs.filter(
      (s) => s.state === "active" || s.state === "downloading"
    ).length;
    if (activeSegCount > 0) return Math.min(conns, activeSegCount);
    if (task.isTorrent) {
      if (typeof task.peersCount === "number" && task.peersCount > 0) {
        return Math.min(conns, task.peersCount);
      }
      return task.speedBps > 0 ? 1 : 0;
    }
    if (task.speedBps > 0) {
      const incompleteCount = segs.filter(
        (s) => s.state !== "done" && s.state !== "complete"
      ).length;
      return segs.length > 0 ? Math.min(conns, Math.max(1, incompleteCount)) : conns;
    }
    return 0;
  })();

  const showTorrentFiles = task.isTorrent && torrentFilesOpen;
  const swapDirection = (showTorrentFiles ? 1 : -1) * (p.locale === "ar" ? -1 : 1);
  const prefersReducedMotion =
    typeof window !== "undefined" &&
    Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  const swapTransition = prefersReducedMotion
    ? { duration: 0 }
    : { duration: 0.2, ease: [0.16, 1, 0.3, 1] as const };

  return (
    <div className="px-3.5 py-2 space-y-2">
      {/* Fixed Source URL Bar & Torrent Files Toggle */}
      <div className="rounded-xl border border-[var(--fl-stroke)] fl-recessed px-2.5 py-1.5">
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex-1 flex items-center gap-2 px-2 py-0.5 rounded-lg border border-[var(--fl-stroke)]/80 bg-[var(--fl-card)]/60 min-w-0">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--fl-sub)] shrink-0">
              <Link2 size={11.5} className="text-[var(--fl-sub)]" />
              <span>{l.sourceUrl}</span>
            </span>
            <span
              dir="ltr"
              className="flex-1 min-w-0 truncate text-[11.5px] font-mono-tabular text-[var(--fl-text)]"
            >
              {task.url}
            </span>
            <button
              type="button"
              onClick={handleCopySourceUrl}
              title={copiedUrl ? l.copied : l.copy}
              aria-label={copiedUrl ? l.copied : l.copy}
              className={`fl-focus w-6 h-6 rounded-md grid place-items-center shrink-0 border transition-all duration-150 ease-out active:scale-[0.94] cursor-pointer ${
                copiedUrl
                  ? "border-[#10B981]/40 bg-[#10B981]/10 text-[#10B981]"
                  : "border-[var(--fl-stroke)] bg-[var(--fl-bg)] hover:bg-[var(--fl-card-hover)] hover:border-[var(--fl-accent)]/50 text-[var(--fl-sub)] hover:text-[var(--fl-text)]"
              }`}
            >
              {copiedUrl ? <Check size={12.5} /> : <Copy size={12.5} />}
            </button>
          </div>

          {task.isTorrent && p.onUpdateTorrentFiles && (
            <button
              type="button"
              onClick={handleToggleTorrentFiles}
              aria-expanded={torrentFilesOpen}
              className={`fl-focus h-[30px] px-2.5 rounded-lg inline-flex items-center gap-1.5 text-[11.5px] font-medium border active:scale-[.97] transition cursor-pointer whitespace-nowrap shrink-0 ${
                torrentFilesOpen
                  ? "border-[var(--fl-accent)]/40 bg-[var(--fl-accent-soft)] text-[var(--fl-accent)]"
                  : "border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)]"
              }`}
            >
              <FolderTree size={12.5} />
              <span>
                {p.locale === "ar" ? "الملفات" : "Files"}
                {activeTorrentFiles.length > 0
                  ? ` (${savedSelectedIndexes.length}/${activeTorrentFiles.length})`
                  : ""}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Smooth Height + Directional Crossfade Swappable Body (Details <-> Torrent Files) */}
      <div ref={swapBodyRef} className="relative">
        <AnimatePresence initial={false} mode="popLayout" custom={swapDirection}>
          {showTorrentFiles ? (
            <motion.div
              key="torrent-files-panel"
              custom={swapDirection}
              variants={SWAP_PANEL_VARIANTS}
              initial="enter"
              animate="center"
              exit="exit"
              transition={swapTransition}
              className="w-full"
            >
              <div ref={filesPanelRef}>
                <div className="rounded-xl border border-[var(--fl-stroke)] fl-recessed px-2.5 py-2 flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <div className="flex items-center gap-1.5 min-w-0 text-xs">
                      <FolderTree size={13.5} className="text-[var(--fl-accent)] shrink-0" />
                      <span className="font-semibold text-[var(--fl-text)] whitespace-nowrap">
                        {p.locale === "ar" ? "ملفات التورنت" : "Torrent Files"}
                      </span>
                      <span className="text-[11px] text-[var(--fl-sub)] truncate">
                        {p.locale === "ar"
                          ? "يمكنك تغيير الملفات المحددة مع الحفاظ على الأجزاء المحمّلة"
                          : "Adjust selected files while keeping downloaded progress"}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {activeTorrentFiles.length === 0 && (
                        <button
                          type="button"
                          onClick={() => void loadTorrentFileTree()}
                          disabled={fetchingTorrentFiles}
                          className="fl-focus h-6 px-2 rounded-lg inline-flex items-center gap-1 text-[11px] font-medium border border-[var(--fl-stroke)] bg-[var(--fl-bg)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)] disabled:opacity-50 cursor-pointer transition whitespace-nowrap"
                        >
                          {fetchingTorrentFiles ? (
                            <Loader2 size={11.5} className="animate-spin text-[var(--fl-accent)]" />
                          ) : (
                            <RefreshCw size={11.5} className="text-[var(--fl-accent)]" />
                          )}
                          <span>{p.locale === "ar" ? "جلب قائمة الملفات" : "Fetch File List"}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleCloseTorrentFiles}
                        className="fl-focus h-6 px-2 rounded-lg inline-flex items-center gap-1 text-[11px] font-medium border border-[var(--fl-stroke)] bg-[var(--fl-bg)] hover:bg-[var(--fl-card-hover)] hover:border-[var(--fl-accent)]/50 text-[var(--fl-text)] cursor-pointer transition whitespace-nowrap"
                      >
                        <ArrowLeft size={11.5} className="rtl:rotate-180 text-[var(--fl-sub)] shrink-0" />
                        <span>{p.locale === "ar" ? "رجوع للتفاصيل" : "Back to Details"}</span>
                      </button>
                    </div>
                  </div>

                  {fetchingTorrentFiles && activeTorrentFiles.length === 0 && (
                    <div className="min-h-[156px] flex items-center justify-center gap-2 px-3 py-4 rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-bg)] text-xs text-[var(--fl-sub)]">
                      <Loader2 size={14} className="animate-spin text-[var(--fl-accent)] shrink-0" />
                      <span>
                        {p.locale === "ar"
                          ? "جارٍ جلب قائمة ملفات التورنت..."
                          : "Fetching torrent file list..."}
                      </span>
                    </div>
                  )}

                  {torrentFilesError && (
                    <div className="px-3 py-2 rounded-lg border border-[#EF4444]/30 bg-[#EF4444]/10 text-[11px] text-[#EF4444]">
                      {torrentFilesError}
                    </div>
                  )}

                  {!fetchingTorrentFiles && !torrentFilesError && activeTorrentFiles.length === 0 && (
                    <div className="min-h-[156px] flex items-center justify-center px-3 py-4 rounded-xl border border-dashed border-[var(--fl-stroke)] bg-[var(--fl-bg)]/50 text-[11.5px] text-[var(--fl-sub)] text-center">
                      {p.locale === "ar"
                        ? "اضغط «جلب قائمة الملفات» لعرض وتحديد ملفات التورنت"
                        : "Press “Fetch File List” to inspect and select torrent files"}
                    </div>
                  )}

                  {activeTorrentFiles.length > 0 && (
                    <>
                      <TorrentFileTreePicker
                        locale={p.locale}
                        files={activeTorrentFiles}
                        selectedIndexes={draftSelectedIndexes}
                        onChangeSelected={setDraftSelectedIndexes}
                        maxHeightClass="max-h-[132px]"
                      />

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                        <span className="text-[11px] text-[var(--fl-sub)]">
                          {draftSelectedIndexes.length === 0
                            ? p.locale === "ar"
                              ? "اختر ملفاً واحداً على الأقل للتنزيل"
                              : "Select at least 1 file to download"
                            : selectionDirty
                            ? p.locale === "ar"
                              ? "سيتم إعادة تشغيل التورنت لتطبيق الاختيار الجديد"
                              : "Torrent will restart to apply your updated file selection"
                            : p.locale === "ar"
                            ? "الاختيار الحالي مطبّق"
                            : "Current selection is active"}
                        </span>

                        <div className="flex items-center gap-2">
                          {selectionDirty && (
                            <button
                              type="button"
                              onClick={() => setDraftSelectedIndexes(savedSelectedIndexes)}
                              disabled={applyingTorrentFiles}
                              className="fl-focus h-6 px-2.5 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-bg)] hover:bg-[var(--fl-card-hover)] text-[11px] font-medium text-[var(--fl-text)] disabled:opacity-50 cursor-pointer transition"
                            >
                              {p.locale === "ar" ? "تراجع" : "Reset"}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleApplyTorrentFiles()}
                            disabled={!selectionDirty || draftSelectedIndexes.length === 0 || applyingTorrentFiles}
                            className="fl-focus h-6 px-3 rounded-lg inline-flex items-center gap-1.5 bg-[var(--fl-accent)] hover:bg-[var(--fl-accent-hover)] disabled:opacity-50 text-white text-[11px] font-semibold cursor-pointer transition"
                          >
                            {applyingTorrentFiles && <Loader2 size={11.5} className="animate-spin" />}
                            <span>
                              {task.status === "paused" || task.status === "complete"
                                ? p.locale === "ar"
                                  ? "تطبيق واستئناف"
                                  : "Apply & Resume"
                                : p.locale === "ar"
                                ? "تطبيق التغييرات"
                                : "Apply Changes"}
                            </span>
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </motion.div>
          ) : (
            <motion.div
              key="details-panel"
              custom={swapDirection}
              variants={SWAP_PANEL_VARIANTS}
              initial="enter"
              animate="center"
              exit="exit"
              transition={swapTransition}
              className="w-full"
            >
              <div ref={detailsPanelRef} className="space-y-2">
                {/* Decluttered Single-Line Metadata Card: Type • Added -> Save Path -> Hash */}
                <div className="rounded-xl border border-[var(--fl-stroke)] fl-recessed px-2.5 py-2 flex flex-col gap-1.5 min-w-0">
                  {/* Combined Type & Added Date Single Line */}
                  <div className="flex items-center gap-1.5 min-w-0 text-[11.5px] leading-[18px]">
                    <span className="truncate font-medium text-[var(--fl-text)]">
                      {fileTypeLabel}
                    </span>
                    <span aria-hidden="true" className="text-[var(--fl-sub)] opacity-65 shrink-0">
                      •
                    </span>
                    <span className="truncate text-[var(--fl-sub)]">
                      {addedValue}
                    </span>
                  </div>

                  {/* Save Path: Trailing Folders + Click to Open Folder + Full Path Tooltip */}
                  <div className="flex items-center gap-1.5 min-w-0 text-[11.5px] leading-[18px]">
                    <span className="font-medium text-[var(--fl-sub)] shrink-0 whitespace-nowrap">
                      {l.savePath}:
                    </span>
                    {task.savePath && p.onOpenFolder ? (
                      <button
                        type="button"
                        onClick={() => p.onOpenFolder?.(task)}
                        dir="ltr"
                        title={task.savePath}
                        className="fl-focus block min-w-0 max-w-full truncate text-left font-mono-tabular text-[var(--fl-text)] hover:text-[var(--fl-accent)] hover:underline underline-offset-2 cursor-pointer transition-colors rounded-sm"
                      >
                        {displaySavePath}
                      </button>
                    ) : (
                      <span
                        dir="ltr"
                        title={task.savePath || undefined}
                        className="min-w-0 truncate font-mono-tabular text-[var(--fl-text)]"
                      >
                        {displaySavePath}
                      </span>
                    )}
                  </div>

                  {/* Hash: Middle-Truncated With Copy Action for Torrents, "-" for Standard Downloads */}
                  <div className="flex items-center gap-1.5 min-w-0 text-[11.5px] leading-[18px]">
                    <span className="font-medium text-[var(--fl-sub)] shrink-0 whitespace-nowrap">
                      Hash:
                    </span>
                    <span
                      dir="ltr"
                      title={hasCopyableHash ? hashValue : undefined}
                      className="min-w-0 truncate font-mono-tabular text-[var(--fl-text)]"
                    >
                      {displayHash}
                    </span>
                    {hasCopyableHash && (
                      <button
                        type="button"
                        onClick={() => void handleCopyHash()}
                        title={
                          copiedHash
                            ? l.copied
                            : p.locale === "ar"
                            ? "نسخ Hash"
                            : "Copy Hash"
                        }
                        aria-label={
                          copiedHash
                            ? l.copied
                            : p.locale === "ar"
                            ? "نسخ Hash"
                            : "Copy Hash"
                        }
                        className={`fl-focus w-[18px] h-[18px] rounded grid place-items-center shrink-0 border transition-all duration-150 ease-out active:scale-[0.94] cursor-pointer ${
                          copiedHash
                            ? "border-[#10B981]/40 bg-[#10B981]/10 text-[#10B981]"
                            : "border-[var(--fl-stroke)] bg-[var(--fl-bg)] hover:bg-[var(--fl-card-hover)] hover:border-[var(--fl-accent)]/50 text-[var(--fl-sub)] hover:text-[var(--fl-text)]"
                        }`}
                      >
                        {copiedHash ? <Check size={10.5} /> : <Copy size={10.5} />}
                      </button>
                    )}
                  </div>
                </div>

                {/* Two-Column Lower Split: Stacked Controls (Connections + Speed Limit) & Telemetry/Speed Graph */}
                <div className="flex flex-col sm:flex-row gap-2 items-stretch">
                  {/* Controls Column (Compact Proportional Width) */}
                  <div className="w-full sm:w-[252px] md:w-[268px] lg:w-[284px] shrink-0 flex flex-col gap-2">
                    {/* Connections Slider Box (Auto-Applies Live) */}
                    <div className="rounded-xl border border-[var(--fl-stroke)] fl-recessed px-2.5 py-1.5 flex flex-col justify-between gap-1 min-w-0">
                      <div className="flex items-center justify-between gap-2 text-[11.5px] leading-tight">
                        <span className="text-[var(--fl-sub)]">{l.conns}</span>
                        <span dir="ltr" className="font-mono-tabular font-semibold text-[var(--fl-text)]">
                          {activeConnections}/{conns}
                        </span>
                      </div>
                      {(() => {
                        const minConns = 1;
                        const maxConns = 32;
                        const ratio = Math.max(0, Math.min(1, (conns - minConns) / (maxConns - minConns)));
                        const pctStr = (ratio * 100).toFixed(3);
                        const fillAdjustPx = (7 - ratio * 14).toFixed(3);
                        const thumbOffsetPx = (ratio * 14).toFixed(3);
                        return (
                          <div className="relative h-[24px] flex items-center w-full group">
                            <input
                              type="range"
                              min={minConns}
                              max={maxConns}
                              value={conns}
                              aria-label={l.conns}
                              onPointerDown={() => {
                                isDraggingConnsRef.current = true;
                              }}
                              onTouchStart={() => {
                                isDraggingConnsRef.current = true;
                              }}
                              onChange={(e) => handleConnsChange(+e.target.value)}
                              onPointerUp={flushConnsImmediate}
                              onTouchEnd={flushConnsImmediate}
                              onBlur={flushConnsImmediate}
                              className="fl-range-input peer absolute inset-0 z-10 w-full h-full opacity-0 cursor-pointer m-0 outline-none"
                            />
                            <div className="relative w-full h-1.5 rounded-full bg-[var(--fl-stroke-strong)] pointer-events-none">
                              <div
                                className="absolute inset-y-0 start-0 rounded-full bg-[#2563EB] group-hover:bg-[var(--fl-accent-hover)] transition-colors duration-150"
                                style={{
                                  width:
                                    ratio >= 1
                                      ? "100%"
                                      : `calc(${pctStr}% + ${fillAdjustPx}px)`,
                                }}
                              />
                            </div>
                            <div
                              aria-hidden="true"
                              className="pointer-events-none absolute top-1/2 -translate-y-1/2 w-3.5 h-3.5 rounded-full bg-[#2563EB] group-hover:bg-[var(--fl-accent-hover)] transition-[transform,background-color] duration-150 ease-out group-hover:scale-110 group-active:scale-95 peer-focus-visible:ring-2 peer-focus-visible:ring-[#2563EB]"
                              style={{
                                insetInlineStart: `calc(${pctStr}% - ${thumbOffsetPx}px)`,
                              }}
                            />
                          </div>
                        );
                      })()}
                    </div>

                    {/* Clean Two-Row Speed Limit Card (Header + Modal Icon Trigger, Unified Live-Apply Input) */}
                    <div className="flex-1 rounded-xl border border-[var(--fl-stroke)] fl-recessed px-2.5 py-1.5 flex flex-col justify-between gap-1 min-w-0">
                      <div className="flex items-center justify-between gap-2 text-[11.5px] leading-tight">
                        <span className="text-[var(--fl-sub)]">
                          {p.locale === "ar" ? "حد السرعة" : "Speed Limit"}
                        </span>
                        <button
                          type="button"
                          onClick={openSpeedModal}
                          title={
                            isMultiNetwork
                              ? p.locale === "ar"
                                ? "حد السرعة لكل شبكة"
                                : "Per-network speed limit"
                              : p.locale === "ar"
                              ? "حد السرعة (الإجمالي ولكل شبكة)"
                              : "Speed Limit (Total & Per-Network)"
                          }
                          aria-label={
                            isMultiNetwork
                              ? p.locale === "ar"
                                ? "حد السرعة لكل شبكة"
                                : "Per-network speed limit"
                              : p.locale === "ar"
                              ? "حد السرعة (الإجمالي ولكل شبكة)"
                              : "Speed Limit (Total & Per-Network)"
                          }
                          className="fl-focus relative w-5 h-5 rounded-md inline-flex items-center justify-center text-[var(--fl-accent)] hover:bg-[var(--fl-card-hover)] active:scale-[0.94] transition-all cursor-pointer shrink-0"
                        >
                          <Gauge size={13} />
                          {cappedNetworkCount > 0 && (
                            <span
                              aria-hidden="true"
                              className="absolute -top-0.5 -end-0.5 w-1.5 h-1.5 rounded-full bg-[var(--fl-accent)] ring-1 ring-[var(--fl-card)]"
                            />
                          )}
                        </button>
                      </div>

                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="flex items-stretch h-[28px] rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-input)] focus-within:border-[var(--fl-accent)] overflow-hidden transition-colors"
                      >
                        <input
                          type="text"
                          inputMode={inlineBwUnit === "mbps" ? "decimal" : "numeric"}
                          dir="ltr"
                          value={inlineBwText}
                          onFocus={() => {
                            inlineInputFocusedRef.current = true;
                          }}
                          onChange={(e) => handleInlineBwChange(e.target.value)}
                          onBlur={() => {
                            inlineInputFocusedRef.current = false;
                            commitInlineBwImmediate(true);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              commitInlineBwImmediate(true);
                              e.currentTarget.blur();
                            }
                          }}
                          placeholder={p.locale === "ar" ? "غير محدود" : "Unlimited"}
                          aria-label={l.bw}
                          className={`flex-1 min-w-0 h-full px-2.5 bg-transparent text-[11.5px] font-mono-tabular outline-none ${
                            p.locale === "ar" ? "text-right" : "text-left"
                          } placeholder:text-[var(--fl-sub)] placeholder:font-sans placeholder:font-medium placeholder:text-[11px] ${
                            bw > 0
                              ? "font-semibold text-[var(--fl-text)]"
                              : "font-medium text-[var(--fl-sub)]"
                          }`}
                        />
                        <SpeedUnitDropdown
                          compact
                          value={inlineBwUnit}
                          open={openUnitDropdownId === "inline"}
                          onToggle={() =>
                            setOpenUnitDropdownId((prev) => (prev === "inline" ? null : "inline"))
                          }
                          onSelect={switchInlineBwUnit}
                          onClose={() =>
                            setOpenUnitDropdownId((prev) => (prev === "inline" ? null : prev))
                          }
                          ariaLabel={p.locale === "ar" ? "وحدة السرعة" : "Speed unit"}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Telemetry & Readable Speed Graph Column (Remaining Wider Share) */}
                  <div className="flex-1 min-w-0 flex flex-col gap-1.5">
          {segs.length > 0 && (
            <div className="flex items-center gap-2 shrink-0">
              <div className="flex-1 flex gap-[2px] h-1.5">
                {segs.map((s, i) => {
                  const len = Math.max(1, s.endByte - s.startByte + 1);
                  const pct = Math.min(100, (s.downloadedBytes / len) * 100);
                  const ifaceHint = s.interfaceIp
                    ? ` · ${s.interfaceName ? `${s.interfaceName} (${s.interfaceIp})` : s.interfaceIp}`
                    : "";
                  const segColor =
                    s.state === "error"
                      ? "#EF4444"
                      : isMultiNetwork && (s.interfaceName || s.interfaceIp)
                      ? getStableNetworkColor(s.interfaceName || s.interfaceIp || "")
                      : color;
                  return (
                    <div
                      key={i}
                      className="flex-1 rounded-sm bg-[var(--fl-stroke)] overflow-hidden"
                      title={`#${i + 1} · ${pct.toFixed(0)}%${ifaceHint}`}
                    >
                      <div
                        className="h-full transition-[width] duration-500"
                        style={{ width: `${pct}%`, background: segColor }}
                      />
                    </div>
                  );
                })}
              </div>
              <span className="text-[10.5px] font-mono-tabular text-[var(--fl-sub)] shrink-0">
                {segs.length}x
              </span>
            </div>
          )}

          <DetailedSpeedChart
            taskId={task._id}
            data={p.speedHistoryMap[task._id] || []}
            liveSpeedBps={task.speedBps}
            running={running}
            color={color}
            series={taskSeries}
            locale={p.locale}
          />

          {coloredIfaceStats.length > 0 && (
            <div className="space-y-0.5 shrink-0">
              {coloredIfaceStats.length > 1 && (
                <div className="flex h-1.5 rounded-full overflow-hidden bg-[var(--fl-stroke)] gap-[1px]">
                  {coloredIfaceStats.map((st) => (
                    <div
                      key={st.ip}
                      style={{
                        width: `${Math.max(4, st.sharePct ?? 0)}%`,
                        backgroundColor: st.color,
                      }}
                      title={`${st.name}: ${st.sharePct ?? 0}%`}
                    />
                  ))}
                </div>
              )}
              <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10.5px] leading-tight tabular-nums">
                {coloredIfaceStats.map((st) => (
                  <div key={st.ip} className="inline-flex items-center gap-1.5 min-w-0">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: st.color }}
                    />
                    <span className="truncate font-medium text-[var(--fl-text)]" dir="auto">
                      {st.name}
                    </span>
                    <span className="font-mono-tabular text-[var(--fl-sub)]" dir="ltr">
                      {running && st.speedBps > 0
                        ? `${formatSpeed(st.speedBps)} · ${formatBytes(st.downloadedBytes)}`
                        : formatBytes(st.downloadedBytes)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
                  </div>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {speedModalOpen && (
              <motion.div
                key="task-speed-modal-backdrop"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.18 }}
                onClick={() => setSpeedModalOpen(false)}
                className="fixed inset-0 z-[70] flex items-center justify-center bg-black/55 p-4"
              >
                <motion.div
                  key="task-speed-modal-card"
                  role="dialog"
                  aria-modal="true"
                  aria-label={p.locale === "ar" ? "حد السرعة للمهمة" : "Task Speed Limits"}
                  initial={{ opacity: 0, scale: 0.96, y: 8 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.96, y: 8 }}
                  transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                  onClick={(e) => e.stopPropagation()}
                  className="w-full max-w-md rounded-2xl fl-glass-modal text-[var(--fl-text)] overflow-hidden flex flex-col max-h-[88vh]"
                >
                  <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-[var(--fl-stroke)] fl-recessed">
                    <div className="flex items-center gap-2 min-w-0">
                      <Gauge className="w-4 h-4 text-[var(--fl-accent)] shrink-0" />
                      <h3 className="text-xs font-semibold truncate">
                        {p.locale === "ar"
                          ? "حد السرعة (الإجمالي ولكل شبكة)"
                          : "Speed Limit (Total & Per-Network)"}
                      </h3>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSpeedModalOpen(false)}
                      aria-label={p.locale === "ar" ? "إغلاق" : "Close"}
                      className="fl-focus w-8 h-8 inline-flex items-center justify-center rounded-lg text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-card-hover)] cursor-pointer transition"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="p-4 space-y-3.5 overflow-y-auto text-xs">
                    {/* Total Task Speed Limit */}
                    <div className="p-3 rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-card)]/60 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-xs font-semibold text-[var(--fl-text)]">
                        <label htmlFor={`total-speed-limit-${task._id}`}>
                          {p.locale === "ar" ? "الحد الإجمالي للتنزيل" : "Total Download Limit"}
                        </label>
                        <span className="text-[10.5px] font-normal text-[var(--fl-sub)]">
                          {p.locale === "ar" ? "0 = غير محدود" : "0 = unlimited"}
                        </span>
                      </div>
                      <div className="flex items-center h-8 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-input)] focus-within:border-[var(--fl-accent)] overflow-hidden transition-colors">
                        <input
                          id={`total-speed-limit-${task._id}`}
                          type="text"
                          inputMode={draftTotalUnit === "mbps" ? "decimal" : "numeric"}
                          dir="ltr"
                          value={draftTotalText}
                          onChange={(e) => {
                            const nextText = sanitizeSpeedInput(e.target.value, draftTotalUnit);
                            setDraftTotalText(nextText);
                          }}
                          placeholder="0"
                          className="flex-1 min-w-0 h-full px-2.5 bg-transparent text-[var(--fl-text)] text-xs font-mono-tabular outline-none text-start"
                        />
                        <SpeedUnitDropdown
                          value={draftTotalUnit}
                          open={openUnitDropdownId === "total"}
                          onToggle={() =>
                            setOpenUnitDropdownId((prev) => (prev === "total" ? null : "total"))
                          }
                          onSelect={switchTotalUnit}
                          onClose={() =>
                            setOpenUnitDropdownId((prev) => (prev === "total" ? null : prev))
                          }
                          ariaLabel={p.locale === "ar" ? "وحدة السرعة" : "Speed unit"}
                        />
                      </div>
                    </div>

                    {/* Per-Network Limits */}
                    {networkLimitEntries.length > 0 && (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between text-[11px] font-medium text-[var(--fl-sub)]">
                          <span>
                            {p.locale === "ar" ? "حد السرعة لكل شبكة" : "Per-Network Speed Limit"}
                          </span>
                          <span>{p.locale === "ar" ? "0 = غير محدود" : "0 = unlimited"}</span>
                        </div>
                        <div className="space-y-1.5 max-h-56 overflow-y-auto pe-0.5">
                          {networkLimitEntries.map((entry) => {
                            const unit = draftIfaceUnits[entry.ip] ?? "kbps";
                            const textVal =
                              draftIfaceTexts[entry.ip] ?? String(draftIfaceLimits[entry.ip] ?? 0);
                            return (
                              <div
                                key={entry.ip}
                                className="flex items-center justify-between gap-2.5 px-3 py-2 rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-card)]/40"
                              >
                                <div className="flex items-center gap-2 min-w-0 flex-1">
                                  <span
                                    className="w-2.5 h-2.5 rounded-full shrink-0"
                                    style={{ backgroundColor: entry.color }}
                                  />
                                  <div className="min-w-0">
                                    <div className="text-xs font-medium text-[var(--fl-text)] truncate" dir="auto">
                                      {entry.name}
                                    </div>
                                    <div className="text-[10.5px] font-mono-tabular text-[var(--fl-sub)] truncate" dir="ltr">
                                      {entry.ip}
                                    </div>
                                  </div>
                                </div>
                                <div className="flex items-center h-8 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-input)] focus-within:border-[var(--fl-accent)] overflow-hidden shrink-0 transition-colors">
                                  <input
                                    type="text"
                                    inputMode={unit === "mbps" ? "decimal" : "numeric"}
                                    dir="ltr"
                                    value={textVal}
                                    onChange={(e) => {
                                      const nextText = sanitizeSpeedInput(e.target.value, unit);
                                      const nextKbps = parseInputToKbps(nextText, unit);
                                      setDraftIfaceTexts((prev) => ({
                                        ...prev,
                                        [entry.ip]: nextText,
                                      }));
                                      setDraftIfaceLimits((prev) => ({
                                        ...prev,
                                        [entry.ip]: nextKbps,
                                      }));
                                    }}
                                    placeholder="0"
                                    aria-label={`${p.locale === "ar" ? "حد السرعة" : "Speed limit"} ${entry.name}`}
                                    className="w-20 h-full px-2 bg-transparent text-xs font-mono-tabular text-[var(--fl-text)] outline-none text-start"
                                  />
                                  <SpeedUnitDropdown
                                    compact
                                    value={unit}
                                    open={openUnitDropdownId === entry.ip}
                                    onToggle={() =>
                                      setOpenUnitDropdownId((prev) =>
                                        prev === entry.ip ? null : entry.ip
                                      )
                                    }
                                    onSelect={(u) => switchIfaceUnit(entry.ip, u)}
                                    onClose={() =>
                                      setOpenUnitDropdownId((prev) =>
                                        prev === entry.ip ? null : prev
                                      )
                                    }
                                    ariaLabel={`${entry.name} ${p.locale === "ar" ? "الوحدة" : "unit"}`}
                                  />
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-[var(--fl-stroke)] fl-recessed">
                    <button
                      type="button"
                      onClick={() => setSpeedModalOpen(false)}
                      className="fl-focus h-8 px-3.5 text-xs font-medium rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)] cursor-pointer transition"
                    >
                      {p.locale === "ar" ? "إلغاء" : "Cancel"}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        const finalTotalBw = parseInputToKbps(draftTotalText, draftTotalUnit);
                        const finalIfaceLimits: Record<string, number> = { ...draftIfaceLimits };
                        for (const entry of networkLimitEntries) {
                          const unit = draftIfaceUnits[entry.ip] ?? "kbps";
                          const textVal =
                            draftIfaceTexts[entry.ip] ?? String(draftIfaceLimits[entry.ip] ?? 0);
                          finalIfaceLimits[entry.ip] = parseInputToKbps(textVal, unit);
                        }
                        if (bwDebounceRef.current !== null) {
                          window.clearTimeout(bwDebounceRef.current);
                          bwDebounceRef.current = null;
                        }
                        if (connsDebounceRef.current !== null) {
                          window.clearTimeout(connsDebounceRef.current);
                          connsDebounceRef.current = null;
                        }
                        setBw(finalTotalBw);
                        latestBwRef.current = finalTotalBw;
                        lastCommittedBwRef.current = finalTotalBw;
                        lastCommittedConnsRef.current = conns;
                        const nextInlineUnit = initialUnitForKbps(finalTotalBw);
                        setInlineBwUnit(nextInlineUnit);
                        inlineBwUnitRef.current = nextInlineUnit;
                        setInlineBwText(
                          finalTotalBw > 0
                            ? nextInlineUnit === "mbps"
                              ? formatMbFromKbps(finalTotalBw)
                              : String(finalTotalBw)
                            : ""
                        );
                        try {
                          await p.onUpdateLiveParams(task._id, finalTotalBw, conns, finalIfaceLimits, true);
                          setSpeedModalOpen(false);
                        } catch {
                          // Keep the modal open so the user can retry.
                        }
                      }}
                      className="fl-focus h-8 px-4 text-xs font-semibold rounded-lg fl-brand-primary cursor-pointer transition"
                    >
                      {p.locale === "ar" ? "تطبيق" : "Apply"}
                    </button>
                  </div>
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </div>
  );
}
